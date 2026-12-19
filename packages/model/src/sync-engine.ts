import { ApplyError, apply, parseAction, type Action } from './actions.ts';
import type { TrainingState } from './state.ts';
import { ActionPageSchema, ActionResultsSchema, SnapshotSchema, stateFromSnapshot } from './sync.ts';

/**
 * The API requests the sync engine makes. Each method resolves with the response's parsed JSON body
 * (the engine validates it) and rejects when the request fails or the response is not a success.
 */
export interface SyncTransport {
  /** `GET /snapshot?from=&to=` */
  snapshot(from: string, to: string): Promise<unknown>;
  /** `GET /actions?since=`, one page. */
  pullActions(since: number): Promise<unknown>;
  /** `POST /actions` with `{ actions }`. */
  postActions(actions: readonly Action[]): Promise<unknown>;
}

/**
 * An edit the engine discarded. `rejected`: the server refused the action. `conflict`: the action no
 * longer applies to the state it would follow, such as a patch to a session another device deleted.
 * `invalid`: the action failed validation when dispatched.
 */
export interface SyncProblem {
  readonly kind: 'rejected' | 'conflict' | 'invalid';
  readonly action: Action;
  readonly reason: string;
}

/**
 * `loading` until the first snapshot arrives, `syncing` while sending or pulling, `failed` when the
 * last attempt failed (`error` says why; pending edits stay queued), and `synced` otherwise.
 */
export type SyncStatus = 'loading' | 'syncing' | 'synced' | 'failed';

export interface SyncView {
  /** The server's state with pending edits applied, or null before the first snapshot loads. */
  readonly state: TrainingState | null;
  readonly status: SyncStatus;
  /** Edits the server has not confirmed yet. */
  readonly pending: number;
  readonly error: string | null;
  /** Discarded edits, oldest first, until `clearProblems` is called. */
  readonly problems: readonly SyncProblem[];
}

// One athlete's log is a few thousand rows, so the engine holds all of it. A partial range would break
// replay, because pulled actions can touch sessions outside the range and `apply` throws on missing rows.
const SNAPSHOT_FROM = '1900-01-01';
const SNAPSHOT_TO = '9999-12-31';

const MAX_BATCH = 100;

interface Confirmed {
  readonly state: TrainingState;
  /** The last logged action `state` includes. */
  readonly seq: number;
}

/**
 * Keeps a copy of the server's training state and applies local edits to it optimistically. Edits
 * queue in an outbox that `sync` sends in order, one request at a time; after each send it pulls the
 * server's newer actions and replays the still-pending edits on top. If a pulled action can't be
 * parsed or replayed, the engine reloads a snapshot instead. Subscribe to observe `getView`.
 */
export class SyncEngine {
  readonly #transport: SyncTransport;
  readonly #listeners = new Set<() => void>();
  #confirmed: Confirmed | null = null;
  #outbox: Action[] = [];
  /** Log seqs of outbox actions the server reported as applied, by action id. */
  readonly #acked = new Map<string, number>();
  /** Set when the optimistic state may no longer equal the confirmed state plus the outbox. */
  #stale = false;
  #view: SyncView = { state: null, status: 'loading', pending: 0, error: null, problems: [] };
  #running: Promise<void> | null = null;
  #again = false;

  constructor(transport: SyncTransport) {
    this.#transport = transport;
  }

  /** Registers a listener for view changes and returns a function that removes it. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Returns the current view; the object changes only when something in it does. */
  readonly getView = (): SyncView => this.#view;

  /**
   * Applies one edit's actions to the optimistic state, queues them, and starts a sync. The actions are
   * discarded together, and reported in `problems`, if any fails validation or doesn't apply.
   */
  readonly dispatch = (actions: readonly Action[]): void => {
    let { state } = this.#view;
    const accepted: Action[] = [];
    for (const action of actions) {
      const parsed = parseAction(action);
      if (!parsed.success) {
        this.#discard([{ kind: 'invalid', action, reason: parsed.error.message }]);
        return;
      }
      if (state) {
        try {
          ({ state } = apply(state, parsed.data));
        } catch (error) {
          if (!(error instanceof ApplyError)) throw error;
          this.#discard([{ kind: 'conflict', action, reason: error.message }]);
          return;
        }
      }
      accepted.push(parsed.data);
    }
    if (accepted.length === 0) return;
    this.#outbox.push(...accepted);
    this.#update({ state, pending: this.#outbox.length });
    void this.sync();
  };

  /**
   * Loads a snapshot if none is loaded, sends the outbox, and pulls newer actions. Calls while a sync is
   * running join it, and it makes one more pass for them. Resolves when done; failures don't reject but
   * set the `failed` status.
   */
  readonly sync = (): Promise<void> => {
    this.#again = true;
    this.#running ??= this.#run().finally(() => {
      this.#running = null;
      // A call that arrived after the last pass checked for more work still needs its own pass.
      if (this.#again) void this.sync();
    });
    return this.#running;
  };

  /** Syncs now and then every `intervalMs`, so edits from other devices appear. Returns a function that stops it. */
  start(intervalMs = 30_000): () => void {
    void this.sync();
    const timer = setInterval(() => void this.sync(), intervalMs);
    return () => clearInterval(timer);
  }

  readonly clearProblems = (): void => {
    if (this.#view.problems.length > 0) this.#update({ problems: [] });
  };

  async #run(): Promise<void> {
    try {
      this.#update({ status: this.#confirmed ? 'syncing' : 'loading' });
      while (this.#again) {
        this.#again = false;
        // oxlint-disable-next-line no-await-in-loop -- each pass must finish before the next starts.
        await this.#syncOnce();
      }
      this.#update({ status: 'synced', error: null });
    } catch (error) {
      this.#again = false;
      this.#update({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }

  async #syncOnce(): Promise<void> {
    if (!this.#confirmed) await this.#reload();
    let sent = false;
    for (;;) {
      const batch = this.#outbox.filter((action) => !this.#acked.has(action.id)).slice(0, MAX_BATCH);
      if (batch.length === 0) break;
      sent = true;
      // oxlint-disable-next-line no-await-in-loop -- the outbox is sent in order, one request at a time.
      const { results } = ActionResultsSchema.parse(await this.#transport.postActions(batch));
      if (results.length === 0) throw new Error('The server handled none of the posted actions');
      const rejected = new Map<string, string>();
      for (const result of results) {
        if (result.status === 'rejected') rejected.set(result.id, result.reason);
        else this.#acked.set(result.id, result.seq);
      }
      if (rejected.size > 0) {
        this.#discard(
          batch.flatMap((action) => {
            const reason = rejected.get(action.id);
            return reason === undefined ? [] : [{ kind: 'rejected', action, reason } as const];
          }),
        );
        this.#outbox = this.#outbox.filter((action) => !rejected.has(action.id));
        this.#stale = true;
      }
      // oxlint-disable-next-line no-await-in-loop -- later batches are rebased on what this pull brings.
      await this.#pull();
    }
    if (!sent) await this.#pull();
  }

  /** Pulls every action after the confirmed seq and rebases on them, or reloads a snapshot if replay fails. */
  async #pull(): Promise<void> {
    if (!this.#confirmed) throw new Error('Pulled before loading a snapshot');
    let { state, seq } = this.#confirmed;
    const pulled: Action[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- each page starts after the previous page's last seq.
      const page = ActionPageSchema.safeParse(await this.#transport.pullActions(seq));
      if (!page.success) return this.#reload();
      try {
        for (const logged of page.data.actions) {
          ({ state } = apply(state, logged.action));
          ({ seq } = logged);
          pulled.push(logged.action);
        }
      } catch {
        return this.#reload();
      }
      if (!page.data.hasMore || page.data.actions.length === 0) break;
    }
    this.#rebase({ state, seq }, pulled);
  }

  async #reload(): Promise<void> {
    const snapshot = SnapshotSchema.parse(await this.#transport.snapshot(SNAPSHOT_FROM, SNAPSHOT_TO));
    this.#stale = true;
    this.#rebase({ state: stateFromSnapshot(snapshot), seq: snapshot.seq }, []);
  }

  /**
   * Makes `confirmed` the server state and drops the outbox actions it includes: those `pulled` and those
   * acknowledged at or before its seq. When the pulled actions are exactly the outbox's first actions,
   * the optimistic state is unchanged and keeps its rows' identity.
   */
  #rebase(confirmed: Confirmed, pulled: readonly Action[]): void {
    const pulledIds = new Set(pulled.map((action) => action.id));
    const included = (action: Action) =>
      pulledIds.has(action.id) || (this.#acked.get(action.id) ?? Infinity) <= confirmed.seq;
    const remaining = this.#outbox.filter((action) => !included(action));
    for (const action of this.#outbox) if (included(action)) this.#acked.delete(action.id);
    const unchanged =
      !this.#stale &&
      this.#view.state !== null &&
      pulled.every((action, i) => this.#outbox[i]?.id === action.id) &&
      remaining.length === this.#outbox.length - pulled.length;
    this.#confirmed = confirmed;
    this.#outbox = remaining;
    if (unchanged) {
      this.#update({ pending: remaining.length });
      return;
    }

    let { state } = confirmed;
    const conflicts: SyncProblem[] = [];
    for (const action of remaining) {
      try {
        ({ state } = apply(state, action));
      } catch (error) {
        if (!(error instanceof ApplyError)) throw error;
        conflicts.push({ kind: 'conflict', action, reason: error.message });
      }
    }
    if (conflicts.length > 0) {
      const dropped = new Set(conflicts.map(({ action }) => action.id));
      this.#outbox = remaining.filter((action) => !dropped.has(action.id));
      this.#discard(conflicts);
    }
    this.#stale = false;
    this.#update({ state, pending: this.#outbox.length });
  }

  #discard(problems: readonly SyncProblem[]): void {
    this.#update({ problems: [...this.#view.problems, ...problems] });
  }

  #update(changes: Partial<SyncView>): void {
    const previous = this.#view;
    const view = { ...previous, ...changes };
    if (
      view.state === previous.state &&
      view.status === previous.status &&
      view.pending === previous.pending &&
      view.error === previous.error &&
      view.problems === previous.problems
    ) {
      return;
    }
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
