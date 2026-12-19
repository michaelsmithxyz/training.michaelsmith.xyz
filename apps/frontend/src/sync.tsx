import { SyncEngine, type SyncTransport, type SyncView } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useSyncExternalStore } from 'react';

/**
 * Calls the API at the page's own origin: in production the API is served behind the same Cloudflare
 * Access hostname as the app, and in development Vite proxies the API paths to `wrangler dev`.
 */
async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error(`The server responded ${response.status} ${response.statusText}`);
  const body: unknown = await response.json();
  return body;
}

const transport: SyncTransport = {
  snapshot: (from, to) => request(`/snapshot?from=${from}&to=${to}`),
  pullActions: (since) => request(`/actions?since=${since}`),
  postActions: (actions) =>
    request('/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions }),
    }),
};

/** The app's one sync engine; `main.tsx` starts it. */
export const engine = new SyncEngine(transport);

const getState = () => engine.getView().state;

/** The training state with pending edits applied, or null until the first snapshot loads. */
export function useTrainingState() {
  return useSyncExternalStore(engine.subscribe, getState);
}

/**
 * A small status line in the corner: shown while loading, while edits are unsaved, after a failed sync,
 * and when an edit was discarded. Hidden when everything is saved.
 */
export function SyncIndicator() {
  const view = useSyncExternalStore(engine.subscribe, engine.getView);
  const problem = view.problems.at(-1);
  const message = statusMessage(view);
  if (message === null && problem === undefined) return null;
  return (
    <output {...stylex.props(styles.root)}>
      {message !== null && (
        <div {...stylex.props(view.status === 'failed' && styles.failed)} title={view.error ?? undefined}>
          {message}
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
  if (view.status === 'failed') {
    const unsaved = view.pending > 0 ? `${view.pending} unsaved ${view.pending === 1 ? 'edit' : 'edits'}; ` : '';
    return view.state ? `Sync failed; ${unsaved}will retry` : `Couldn't load the training log: ${view.error ?? ''}`;
  }
  if (view.state === null) return 'Loading…';
  if (view.pending > 0) return 'Saving…';
  return null;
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
