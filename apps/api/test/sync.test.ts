import {
  ActionPageSchema,
  ActionResultsSchema,
  SyncEngine,
  uuidv7,
  type Action,
  type ActionBody,
  type ActionResult,
  type SyncTransport,
} from '@michaelsmithxyz/training-model';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import worker from '../src/index.ts';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Each test syncs as a different athlete, so each gets its own empty, seeded Durable Object.
async function call(athlete: string, path: string, init?: RequestInit<IncomingRequestCfProperties>): Promise<unknown> {
  const response = await worker.fetch(new IncomingRequest(`http://localhost${path}`, init), {
    ...env,
    DEV_ATHLETE_ID: athlete,
  });
  if (!response.ok) throw new Error(`${path} failed with ${response.status}: ${await response.text()}`);
  return response.json<unknown>();
}

/** The engine's transport, calling the real Worker in place of `fetch`. */
function transport(athlete: string): SyncTransport {
  return {
    snapshot: (from, to) => call(athlete, `/snapshot?from=${from}&to=${to}`),
    pullActions: (since) => call(athlete, `/actions?since=${since}&limit=2`),
    postActions: (actions) =>
      call(athlete, '/actions', {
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
        if (loseResponse) throw new Error('The connection dropped');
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
    const log = ActionPageSchema.parse(await call(athlete, '/actions?since=0'));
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
          if (action.name === 'setNote' && action.args.scope === 'week') Object.assign(action, { version: 2 });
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
