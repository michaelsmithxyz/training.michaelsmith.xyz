import {
  SyncEngine,
  TransportError,
  type SyncStore,
  type SyncTransport,
  type SyncView,
  uuidv7,
} from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useSyncExternalStore } from 'react';

/**
 * Calls the API under /api at the page's own origin: in production the Worker serves both the app and
 * the API behind one Access hostname, and in development Vite proxies /api to `wrangler dev`.
 */
async function request(path: string, init?: RequestInit): Promise<unknown> {
  if (!navigator.onLine) {
    throw new TransportError('offline', 'This device is offline');
  }
  let response: Response;
  try {
    // Cloudflare Access redirects requests without a valid sign-in to its login page on another origin,
    // which `fetch` can't follow; not following it leaves an opaque redirect response to detect.
    response = await fetch(path, { ...init, redirect: 'manual' });
  } catch (error) {
    throw new TransportError('offline', "Couldn't reach the server", { cause: error });
  }
  if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
    throw new TransportError('unauthorized', 'The sign-in expired');
  }
  if (response.status === 400) {
    const body: unknown = await response.json().catch(() => null);
    const error = typeof body === 'object' && body !== null && 'error' in body ? String(body.error) : null;
    throw new TransportError('invalid', error ?? 'The server refused the request');
  }
  if (!response.ok) {
    throw new TransportError('server', `The server responded ${response.status} ${response.statusText}`);
  }
  const body: unknown = await response.json();
  return body;
}

const transport: SyncTransport = {
  snapshot: (from, to) => request(`/api/snapshot?from=${from}&to=${to}`),
  pullActions: (since) => request(`/api/actions?since=${since}`),
  postActions: (actions) =>
    request('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions }),
    }),
};

const DATABASE = 'training-sync';
const RECORDS = 'records';

let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.addEventListener('upgradeneeded', () => {
      open.result.createObjectStore(RECORDS);
    });
    open.addEventListener('success', () => resolve(open.result));
    open.addEventListener('error', () => reject(open.error ?? new Error(`Couldn't open IndexedDB ${DATABASE}`)));
  });
  return database;
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => resolve());
    transaction.addEventListener('abort', () =>
      reject(transaction.error ?? new Error('The IndexedDB transaction aborted')),
    );
  });
}

// Each tab saves its outbox under its own key and holds a Web Lock named after it for as long as the tab
// is open. A tab that starts takes over the outboxes whose lock nobody holds, since their tabs closed.
const TAB_ID = uuidv7();
const OUTBOX_PREFIX = 'outbox:';
const TAB_LOCK_PREFIX = 'training-sync-tab:';
void navigator.locks.request(`${TAB_LOCK_PREFIX}${TAB_ID}`, () => new Promise<never>(() => {}));

/** Keys of closed tabs' outboxes this tab took over, deleted with this tab's next save. */
let adoptedKeys: IDBValidKey[] = [];

/** Whether `key` holds the outbox of a tab that is no longer open. */
function isOrphanedOutbox(key: IDBValidKey, liveTabs: ReadonlySet<string>): boolean {
  return typeof key === 'string' && key.startsWith(OUTBOX_PREFIX) && !liveTabs.has(key.slice(OUTBOX_PREFIX.length));
}

/**
 * Keeps the engine's records in IndexedDB: the confirmed state under one key, shared by every tab, and
 * each tab's outbox under a key of its own. Each save is one transaction, and IndexedDB runs write
 * transactions on the same store in the order they were created, which is the order of the `save`
 * calls because they all wait on the same open database.
 */
const store: SyncStore = {
  async load() {
    const [db, locks] = await Promise.all([openDatabase(), navigator.locks.query()]);
    const liveTabs = new Set(
      (locks.held ?? []).flatMap(({ name }) =>
        name !== undefined && name.startsWith(TAB_LOCK_PREFIX) ? [name.slice(TAB_LOCK_PREFIX.length)] : [],
      ),
    );
    const transaction = db.transaction(RECORDS, 'readonly');
    const records = transaction.objectStore(RECORDS);
    const confirmed: IDBRequest<unknown> = records.get('confirmed');
    const keys = records.getAllKeys();
    const values: IDBRequest<unknown[]> = records.getAll();
    await committed(transaction);
    // Both requests list the records in key order, so their indexes line up.
    const orphans = keys.result.flatMap((key, i) =>
      isOrphanedOutbox(key, liveTabs) ? [{ key, outbox: values.result[i] }] : [],
    );
    adoptedKeys = orphans.map(({ key }) => key);
    return { confirmed: confirmed.result, outboxes: orphans.map(({ outbox }) => outbox) };
  },
  async save({ confirmed, outbox }) {
    const transaction = (await openDatabase()).transaction(RECORDS, 'readwrite', { durability: 'strict' });
    const records = transaction.objectStore(RECORDS);
    if (confirmed) {
      records.put(confirmed, 'confirmed');
    }
    if (outbox.actions.length > 0) {
      records.put(outbox, `${OUTBOX_PREFIX}${TAB_ID}`);
    } else {
      records.delete(`${OUTBOX_PREFIX}${TAB_ID}`);
    }
    // This tab's outbox now holds the adopted actions, so their old records can go in the same transaction.
    const deleting = adoptedKeys;
    for (const key of deleting) {
      records.delete(key);
    }
    await committed(transaction);
    adoptedKeys = adoptedKeys.filter((key) => !deleting.includes(key));
  },
};

/** The app's one sync engine; `main.tsx` starts it. */
export const engine = new SyncEngine(transport, store);

const getState = () => engine.getView().state;

/** The training state with pending edits applied, or null until the first snapshot loads. */
export function useTrainingState() {
  return useSyncExternalStore(engine.subscribe, getState);
}

/**
 * A small status line in the corner: shown while loading, while edits are unsaved, while offline or
 * signed out, after a failed sync, and when an edit was discarded. Hidden when everything is saved.
 */
export function SyncIndicator() {
  const view = useSyncExternalStore(engine.subscribe, engine.getView);
  const problem = view.problems.at(-1);
  const message = statusMessage(view);
  if (message === null && problem === undefined) {
    return null;
  }
  const alarming = view.status === 'failed' || view.status === 'unauthorized';
  return (
    <output {...stylex.props(styles.root)}>
      {message !== null && (
        <div {...stylex.props(alarming && styles.failed)} title={view.error ?? undefined}>
          {message}
          {view.status === 'unauthorized' && (
            <>
              {' '}
              <button type="button" {...stylex.props(styles.dismiss)} onClick={() => location.reload()}>
                Reload
              </button>
            </>
          )}
        </div>
      )}
      {problem !== undefined && (
        <div {...stylex.props(styles.failed)}>
          Discarded an edit: {problem.reason}{' '}
          <button type="button" {...stylex.props(styles.dismiss)} onClick={engine.clearProblems}>
            Dismiss
          </button>
        </div>
      )}
    </output>
  );
}

function statusMessage(view: SyncView): string | null {
  const edits = `${view.pending} ${view.pending === 1 ? 'edit' : 'edits'}`;
  switch (view.status) {
    case 'offline':
      if (view.state === null) {
        return "Offline; can't load the training log";
      }
      return view.pending > 0 ? `Offline — ${edits} pending` : 'Offline';
    case 'unauthorized':
      return view.pending > 0
        ? `Signed out; ${edits} saved on this device. Reload to sign in and send them.`
        : 'Signed out. Reload to sign in.';
    case 'failed':
      if (view.state === null) {
        return `Couldn't load the training log: ${view.error ?? ''}`;
      }
      return `Sync failed; ${view.pending > 0 ? `${edits} pending; ` : ''}will retry`;
    case 'loading':
    case 'syncing':
    case 'synced':
      if (view.state === null) {
        return 'Loading…';
      }
      return view.pending > 0 ? 'Saving…' : null;
  }
}

const styles = stylex.create({
  root: {
    display: 'block',
    position: 'fixed',
    right: '0.75rem',
    bottom: '0.75rem',
    zIndex: 2,
    maxWidth: '28rem',
    padding: '0.35rem 0.6rem',
    font: '12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#444746',
    backgroundColor: '#f8f9fa',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#e1e3e1',
    borderRadius: '4px',
  },
  failed: { color: '#b3261e' },
  dismiss: {
    padding: 0,
    borderWidth: 0,
    font: 'inherit',
    color: '#0b57d0',
    textDecoration: 'underline',
    backgroundColor: 'transparent',
    cursor: 'pointer',
  },
});
