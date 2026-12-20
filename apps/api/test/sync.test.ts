import {
  ActionPageSchema,
  ActionResultsSchema,
  SyncEngine,
  TransportError,
  uuidv7,
  type Action,
  type ActionBody,
  type ActionResult,
  type SyncRecords,
  type SyncStore,
  type SyncTransport,
} from '@michaelsmithxyz/training-model';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import worker from '../src/index.ts';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Each test syncs as a different athlete, so each gets its own empty, seeded Durable Object.
async function call(athlete: string, path: string, init?: RequestInit<IncomingRequestCfProperties>): Promise<unknown> {
  const response = await worker.fetch(
    new IncomingRequest(`http://localhost${path}`, init),
    {
      ...env,
      DEV_ATHLETE_ID: athlete,
    },
    createExecutionContext(),
  );
  if (response.status === 400) {
    throw new TransportError('invalid', (await response.json<{ error: string }>()).error);
  }
  if (!response.ok) {
    throw new Error(`${path} failed with ${response.status}: ${await response.text()}`);
  }
  return response.json<unknown>();
}

/** The engine's transport, calling the real Worker in place of `fetch`. */
function transport(athlete: string): SyncTransport {
  return {
    snapshot: (from, to) => call(athlete, `/api/snapshot?from=${from}&to=${to}`),
    pullActions: (since) => call(athlete, `/api/actions?since=${since}&limit=2`),
    postActions: (actions) =>
      call(athlete, '/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions }),
      }),
  };
}

/** A new device: an engine for `athlete` that has loaded its snapshot. */
async function device(athlete: string, sync = transport(athlete)): Promise<SyncEngine> {
  const engine = new SyncEngine(sync);
  await engine.sync();
  expect(engine.getView().status).toBe('synced');
  return engine;
}

/** The state a freshly loaded device sees, which is the server's. */
async function serverState(athlete: string) {
  return (await device(athlete)).getView().state;
}

function stamp(body: ActionBody): Action {
  return { ...body, id: uuidv7(), createdAt: new Date().toISOString() };
}

function createRun(id: string, date: string, position: number, miles: number): Action {
  return stamp({
    name: 'createSession',
    version: 1,
    args: { id, date, position, planned: { typeId: 'easy', distanceM: miles * 1609.344 } },
  });
}

function setNote(scope: 'day' | 'week', date: string, body: string): Action {
  return stamp({ name: 'setNote', version: 1, args: { scope, date, body } });
}

function setMiles(sessionId: string, miles: number): Action {
  return stamp({
    name: 'patchDetail',
    version: 1,
    args: { sessionId, kind: 'planned', fields: { distanceM: miles * 1609.344 } },
  });
}

describe('SyncEngine against the Worker', () => {
  it('converges two devices editing concurrently to the server state', async () => {
    const athlete = 'sync-converge';
    const phone = await device(athlete);
    const laptop = await device(athlete);

    phone.dispatch([createRun('phone-run', '2026-12-14', 0, 6)]);
    phone.dispatch([setNote('week', '2026-12-14', 'Seattle Tues - Friday')]);
    laptop.dispatch([createRun('laptop-run', '2026-12-14', 0, 8)]);
    laptop.dispatch([setNote('day', '2026-12-15', 'Travel')]);
    await Promise.all([phone.sync(), laptop.sync()]);

    // Each device now edits a session the other created, before seeing the other's latest edits.
    phone.dispatch([setMiles('laptop-run', 10)]);
    laptop.dispatch([
      stamp({ name: 'moveSession', version: 1, args: { id: 'phone-run', target: { after: 'laptop-run' } } }),
    ]);
    laptop.dispatch([setNote('week', '2026-12-14', 'Seattle Tues - Thursday')]);
    await Promise.all([phone.sync(), laptop.sync()]);
    await Promise.all([phone.sync(), laptop.sync()]);

    const server = await serverState(athlete);
    for (const engine of [phone, laptop]) {
      expect(engine.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
      expect(engine.getView().state).toEqual(server);
    }
    expect(server?.notes.get('week/2026-12-14')?.body).toBe('Seattle Tues - Thursday');
    expect(server?.details.get('laptop-run/planned')?.distanceM).toBeCloseTo(10 * 1609.344);
    expect([server?.sessions.get('laptop-run')?.position, server?.sessions.get('phone-run')?.position]).toEqual([0, 1]);
  });

  it('drops and reports an action the server rejects while later actions still apply', async () => {
    const athlete = 'sync-reject';
    const engine = await device(athlete);
    const unknownType = stamp({
      name: 'patchDetail',
      version: 1,
      args: { sessionId: 'run', kind: 'planned', fields: { typeId: 'no-such-type' } },
    });

    // The local reducer doesn't check workout type ids, so only the server's foreign key catches this one.
    engine.dispatch([createRun('run', '2026-12-14', 0, 6)]);
    engine.dispatch([unknownType]);
    engine.dispatch([setMiles('run', 7)]);
    engine.dispatch([setNote('day', '2026-12-15', 'Weather')]);
    await engine.sync();

    const view = engine.getView();
    expect(view).toMatchObject({ status: 'synced', pending: 0 });
    expect(view.problems).toEqual([
      { kind: 'rejected', action: unknownType, reason: expect.stringContaining('FOREIGN KEY') as unknown },
    ]);
    expect(view.state?.details.get('run/planned')).toMatchObject({ typeId: 'easy', distanceM: 7 * 1609.344 });
    expect(view.state).toEqual(await serverState(athlete));
  });

  it('discards only the action the server refuses as invalid, sending the rest of its batch', async () => {
    const athlete = 'sync-invalid';
    const real = transport(athlete);
    const refused = setNote('day', '2026-12-15', 'Weather');
    // Stands in for a server older than this client: it answers 400 to any batch containing the note,
    // because it doesn't know that action's version.
    const engine = await device(athlete, {
      ...real,
      postActions: (actions) =>
        real.postActions(
          actions.map((action) => (action.id === refused.id ? Object.assign({ ...action }, { version: 2 }) : action)),
        ),
    });

    engine.dispatch([createRun('run', '2026-12-14', 0, 6), refused, setMiles('run', 7)]);
    await engine.sync();

    const view = engine.getView();
    expect(view).toMatchObject({ status: 'synced', pending: 0 });
    expect(view.problems).toEqual([{ kind: 'rejected', action: refused, reason: expect.any(String) as unknown }]);
    expect(view.state?.notes.size).toBe(0);
    expect(view.state?.details.get('run/planned')).toMatchObject({ distanceM: 7 * 1609.344 });
    expect(view.state).toEqual(await serverState(athlete));
  });

  it('resends an action whose response was lost without applying it twice', async () => {
    const athlete = 'sync-retry';
    const results: ActionResult['status'][] = [];
    let loseResponse = true;
    const real = transport(athlete);
    const engine = await device(athlete, {
      ...real,
      postActions: async (actions) => {
        const body = ActionResultsSchema.parse(await real.postActions(actions));
        results.push(...body.results.map((result) => result.status));
        if (loseResponse) {
          throw new Error('The connection dropped');
        }
        return body;
      },
    });

    const create = createRun('run', '2026-12-14', 0, 6);
    engine.dispatch([create]);
    await engine.sync();
    expect(engine.getView()).toMatchObject({ status: 'failed', pending: 1, error: 'The connection dropped' });

    loseResponse = false;
    await engine.sync();
    expect(results).toEqual(['applied', 'duplicate']);
    expect(engine.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(engine.getView().state).toEqual(await serverState(athlete));
    const log = ActionPageSchema.parse(await call(athlete, '/api/actions?since=0'));
    expect(log.actions.filter(({ action }) => action.id === create.id)).toHaveLength(1);
  });

  it('reloads a snapshot when it pulls an action version it does not understand', async () => {
    const athlete = 'sync-fallback';
    const other = await device(athlete);
    const real = transport(athlete);
    // Stands in for a server newer than this client: week notes arrive as a version the client doesn't know.
    const engine = await device(athlete, {
      ...real,
      pullActions: async (since) => {
        const page = ActionPageSchema.parse(await real.pullActions(since));
        for (const { action } of page.actions) {
          if (action.name === 'setNote' && action.args.scope === 'week') {
            Object.assign(action, { version: 2 });
          }
        }
        return page;
      },
    });

    other.dispatch([createRun('other-run', '2026-12-14', 0, 6)]);
    other.dispatch([setNote('week', '2026-12-14', 'Left 4th metatarsal')]);
    await other.sync();
    engine.dispatch([createRun('own-run', '2026-12-15', 0, 5)]);
    await engine.sync();

    const view = engine.getView();
    expect(view).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(view.state?.notes.get('week/2026-12-14')?.body).toBe('Left 4th metatarsal');
    expect(view.state).toEqual(await serverState(athlete));
  });
});

/** Keeps the engine's records in memory, copied the way IndexedDB copies them. */
class MemoryStore implements SyncStore {
  records: { confirmed?: unknown; outbox?: unknown } = {};

  load() {
    const { confirmed, outbox } = structuredClone(this.records);
    return Promise.resolve({ confirmed, outboxes: outbox === undefined ? [] : [outbox] });
  }

  save(records: SyncRecords) {
    this.records = { ...this.records, ...structuredClone(records) };
    return Promise.resolve();
  }
}

/** The Worker transport, with a switch that makes every request fail the way `fetch` does offline. */
function network(athlete: string) {
  const real = transport(athlete);
  const net = { online: true, transport: real };
  const reach = <T>(request: () => Promise<T>) =>
    net.online ? request() : Promise.reject(new TransportError('offline', 'Failed to fetch'));
  net.transport = {
    snapshot: (from, to) => reach(() => real.snapshot(from, to)),
    pullActions: (since) => reach(() => real.pullActions(since)),
    postActions: (actions) => reach(() => real.postActions(actions)),
  };
  return net;
}

async function loggedIds(athlete: string): Promise<string[]> {
  const log = ActionPageSchema.parse(await call(athlete, '/api/actions?since=0'));
  return log.actions.map(({ action }) => action.id);
}

describe('SyncEngine with a store', () => {
  it('keeps edits made offline across a reload and sends them when the connection returns', async () => {
    const athlete = 'offline-reload';
    const net = network(athlete);
    const store = new MemoryStore();
    const before = new SyncEngine(net.transport, store);
    await before.sync();

    net.online = false;
    before.dispatch([createRun('run', '2026-12-14', 0, 6)]);
    before.dispatch([setNote('week', '2026-12-14', 'Seattle Tues - Friday')]);
    await before.sync();
    expect(before.getView()).toMatchObject({ status: 'offline', pending: 2 });

    // A reload while still offline shows the same edits from the store alone.
    const after = new SyncEngine(net.transport, store);
    await after.sync();
    expect(after.getView()).toMatchObject({ status: 'offline', pending: 2, problems: [] });
    expect(after.getView().state).toEqual(before.getView().state);
    expect((await serverState(athlete))?.sessions.has('run')).toBe(false);

    net.online = true;
    await after.sync();
    const server = await serverState(athlete);
    expect(after.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(after.getView().state).toEqual(server);
    expect(server?.notes.get('week/2026-12-14')?.body).toBe('Seattle Tues - Friday');

    // The store now holds the server state and an empty outbox.
    net.online = false;
    const later = new SyncEngine(net.transport, store);
    await later.sync();
    expect(later.getView()).toMatchObject({ status: 'offline', pending: 0 });
    expect(later.getView().state).toEqual(server);
  });

  it('applies stored edits once when the server applied them before the reload', async () => {
    const athlete = 'offline-duplicate';
    const real = transport(athlete);
    const store = new MemoryStore();
    const before = new SyncEngine(
      {
        ...real,
        postActions: async (actions) => {
          await real.postActions(actions);
          throw new TransportError('offline', 'The connection dropped');
        },
      },
      store,
    );
    await before.sync();
    const edits = [createRun('run', '2026-12-14', 0, 6), setMiles('run', 8)];
    for (const edit of edits) {
      before.dispatch([edit]);
    }
    await before.sync();
    expect(before.getView()).toMatchObject({ status: 'offline', pending: 2 });

    const after = new SyncEngine(real, store);
    await after.sync();
    expect(after.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(after.getView().state).toEqual(await serverState(athlete));
    expect(await loggedIds(athlete)).toEqual(edits.map((edit) => edit.id));
  });

  it('sends the edits left by closed tabs once each, oldest tab first', async () => {
    const athlete = 'offline-tabs';
    const create = { ...createRun('run', '2026-12-14', 0, 6), createdAt: '2026-12-19T08:00:00.000Z' };
    const note = { ...setNote('day', '2026-12-15', 'Travel'), createdAt: '2026-12-19T08:01:00.000Z' };
    const patch = { ...setMiles('run', 8), createdAt: '2026-12-19T09:00:00.000Z' };
    const firstTab = { format: 1, actions: [create, note] };
    const secondTab = { format: 1, actions: [patch] };
    // The second tab's edit depends on the first tab's, and the first tab's outbox appears twice, as it
    // would if another tab had taken it over and also closed before sending it.
    const store: SyncStore = {
      load: () => Promise.resolve({ outboxes: structuredClone([secondTab, firstTab, firstTab]) }),
      save: () => Promise.resolve(),
    };

    const engine = new SyncEngine(transport(athlete), store);
    await engine.sync();

    expect(engine.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(engine.getView().state).toEqual(await serverState(athlete));
    expect(await loggedIds(athlete)).toEqual([create.id, note.id, patch.id]);
  });

  it('loads a snapshot when the stored state is invalid and keeps the stored edits', async () => {
    const athlete = 'offline-invalid';
    const applied = createRun('run', '2026-12-14', 0, 6);
    const pending = setNote('day', '2026-12-15', 'Travel');
    await call(athlete, '/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions: [applied] }),
    });
    const store = new MemoryStore();
    store.records = {
      confirmed: { format: 1, snapshot: { seq: 'not a number' } },
      outbox: { format: 1, actions: [applied, pending] },
    };

    const engine = new SyncEngine(transport(athlete), store);
    await engine.sync();
    const server = await serverState(athlete);
    expect(engine.getView()).toMatchObject({ status: 'synced', pending: 0, problems: [] });
    expect(engine.getView().state).toEqual(server);
    expect(await loggedIds(athlete)).toEqual([applied.id, pending.id]);

    // The loaded snapshot replaced the invalid stored state.
    const net = network(athlete);
    net.online = false;
    const reloaded = new SyncEngine(net.transport, store);
    await reloaded.sync();
    expect(reloaded.getView()).toMatchObject({ status: 'offline', pending: 0 });
    expect(reloaded.getView().state).toEqual(server);
  });
});
