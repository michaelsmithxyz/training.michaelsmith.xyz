import * as z from 'zod/mini';

import { ActionSchema, ApplyError, apply, parseAction, type Action } from './actions.ts';
import type { TrainingState } from './state.ts';
import {
  ActionPageSchema,
  ActionResultsSchema,
  SnapshotSchema,
  TransportError,
  snapshotFromState,
  stateFromSnapshot,
} from './sync.ts';

/**
 * The API requests the sync engine makes. Each method resolves with the response's parsed JSON body
 * (the engine validates it) and rejects when the request fails or the response is not a success,
 * preferably with a `TransportError` so the engine can tell being offline from other failures.
 */
export interface SyncTransport {
  /** `GET /snapshot?from=&to=` */
  snapshot(from: string, to: string): Promise<unknown>;
  /** `GET /actions?since=`, one page. */
  pullActions(since: number): Promise<unknown>;
  /** `POST /actions` with `{ actions }`. */
  postActions(actions: readonly Action[]): Promise<unknown>;
}

// Bump when the stored records change shape; the engine then ignores the stored confirmed state and
// loads a fresh snapshot.
const STORE_FORMAT = 1 as const;

const StoredConfirmedSchema = z.strictObject({ format: z.literal(STORE_FORMAT), snapshot: SnapshotSchema });
const StoredOutboxSchema = z.strictObject({ format: z.literal(STORE_FORMAT), actions: z.array(ActionSchema) });

/**
 * What the engine stores: the server state it last confirmed, and the edits not yet confirmed. Every
 * save includes the outbox; it includes `confirmed` only when that changed.
 */
export interface SyncRecords {
  readonly confirmed?: z.output<typeof StoredConfirmedSchema>;
  readonly outbox: z.output<typeof StoredOutboxSchema>;
}

/**
 * Durable storage for the engine's records, so pending edits survive a reload. `save` must write its
 * records atomically and take effect in call order. `load` resolves with the last saved confirmed state
 * and every outbox this engine should send: those saved by engines that are no longer running, such as
 * an earlier page load or a closed tab. The records are unvalidated; the engine validates them.
 */
export interface SyncStore {
  load(): Promise<{ readonly confirmed?: unknown; readonly outboxes: readonly unknown[] }>;
  save(records: SyncRecords): Promise<void>;
}

/**
 * An edit the engine discarded. `rejected`: the server refused the action, either when applying it or
 * as an invalid request. `conflict`: the action no
 * longer applies to the state it would follow, such as a patch to a session another device deleted.
 * `invalid`: the action failed validation when dispatched.
 */
export interface SyncProblem {
  readonly kind: 'rejected' | 'conflict' | 'invalid';
  readonly action: Action;
  readonly reason: string;
}

/**
 * `loading` until the first state is restored or loaded, `syncing` while sending or pulling, and
 * `synced` otherwise. After a failed attempt: `offline` when the server was unreachable,
 * `unauthorized` when the sign-in expired, and `failed` for anything else (`error` says why). Pending
 * edits stay queued through failures, and a started engine retries with backoff.
 */
export type SyncStatus = 'loading' | 'syncing' | 'synced' | 'offline' | 'unauthorized' | 'failed';

export interface SyncView {
  /** The server's state with pending edits applied, or null before the first state is restored or loaded. */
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
const MAX_RETRY_DELAY_MS = 60_000;

interface Confirmed {
  readonly state: TrainingState;
  /** The last logged action `state` includes. */
  readonly seq: number;
}

/**
 * Keeps a copy of the server's training state and applies local edits to it optimistically. Edits
 * queue in an outbox that `sync` sends in order, one request at a time; after each send it pulls the
 * server's newer actions and replays the still-pending edits on top. If a pulled action can't be
 * parsed or replayed, the engine reloads a snapshot instead. With a store, the first sync starts from
 * the stored state and outbox, and the engine saves both as they change. Subscribe to observe `getView`.
 */
export class SyncEngine {
  readonly #transport: SyncTransport;
  readonly #store: SyncStore | null;
  /** False until the stored records are loaded; saving earlier would overwrite them. */
  #restored: boolean;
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
  #started = false;
  #failures = 0;
  /** Set after the server refused a batch as invalid: posts then send one action at a time. */
  #isolating = false;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(transport: SyncTransport, store?: SyncStore) {
    this.#transport = transport;
    this.#store = store ?? null;
    this.#restored = !store;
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
          if (!(error instanceof ApplyError)) {
            throw error;
          }
          this.#discard([{ kind: 'conflict', action, reason: error.message }]);
          return;
        }
      }
      accepted.push(parsed.data);
    }
    if (accepted.length === 0) {
      return;
    }
    this.#outbox.push(...accepted);
    // The edit is lost if the page closes before this write commits and before the sync below sends it.
    this.#persist(false);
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
      if (this.#again) {
        void this.sync();
      }
    });
    return this.#running;
  };

  /**
   * Syncs now and then every `intervalMs`, so edits from other devices appear, and retries failed syncs
   * with exponential backoff. Returns a function that stops it.
   */
  start(intervalMs = 30_000): () => void {
    this.#started = true;
    void this.sync();
    const timer = setInterval(() => void this.sync(), intervalMs);
    return () => {
      this.#started = false;
      clearInterval(timer);
      clearTimeout(this.#retryTimer);
    };
  }

  readonly clearProblems = (): void => {
    if (this.#view.problems.length > 0) {
      this.#update({ problems: [] });
    }
  };

  async #run(): Promise<void> {
    clearTimeout(this.#retryTimer);
    try {
      this.#update({ status: this.#confirmed ? 'syncing' : 'loading' });
      while (this.#again) {
        this.#again = false;
        // oxlint-disable-next-line no-await-in-loop -- each pass must finish before the next starts.
        await this.#syncOnce();
      }
      this.#failures = 0;
      this.#update({ status: 'synced', error: null });
    } catch (error) {
      this.#again = false;
      this.#failures += 1;
      const status =
        error instanceof TransportError && (error.kind === 'offline' || error.kind === 'unauthorized')
          ? error.kind
          : 'failed';
      this.#update({ status, error: error instanceof Error ? error.message : String(error) });
      if (this.#started) {
        const delay = Math.min(1000 * 2 ** (this.#failures - 1), MAX_RETRY_DELAY_MS);
        this.#retryTimer = setTimeout(() => void this.sync(), delay);
      }
    }
  }

  async #syncOnce(): Promise<void> {
    if (!this.#restored) {
      await this.#restore();
    }
    if (!this.#confirmed) {
      // Sending before loading the snapshot means the snapshot's seq covers every acknowledged edit, so
      // the rebase drops restored edits the server had already applied instead of replaying them twice.
      // oxlint-disable-next-line no-await-in-loop -- the outbox is sent in order, one request at a time.
      while (await this.#post()) {}
      return this.#reload();
    }
    let sent = false;
    // oxlint-disable-next-line no-await-in-loop -- the outbox is sent in order, one request at a time.
    while (await this.#post()) {
      sent = true;
      // oxlint-disable-next-line no-await-in-loop -- later batches are rebased on what this pull brings.
      await this.#pull();
    }
    if (!sent) {
      await this.#pull();
    }
  }

  /**
   * Posts the next batch of unacknowledged outbox actions; resolves false when there was none. When the
   * server refuses a whole batch as invalid, later posts send one action at a time until the refused
   * action is found and discarded, so one bad action can't hold back the edits around it.
   */
  async #post(): Promise<boolean> {
    const batch = this.#outbox
      .filter((action) => !this.#acked.has(action.id))
      .slice(0, this.#isolating ? 1 : MAX_BATCH);
    const [first] = batch;
    if (first === undefined) {
      this.#isolating = false;
      return false;
    }
    let response: unknown;
    try {
      response = await this.#transport.postActions(batch);
    } catch (error) {
      if (!(error instanceof TransportError && error.kind === 'invalid')) {
        throw error;
      }
      if (batch.length > 1) {
        this.#isolating = true;
      } else {
        this.#isolating = false;
        this.#dropRejected(new Map([[first.id, error.message]]));
      }
      return true;
    }
    const { results } = ActionResultsSchema.parse(response);
    if (results.length === 0) {
      throw new Error('The server handled none of the posted actions');
    }
    const rejected = new Map<string, string>();
    for (const result of results) {
      if (result.status === 'rejected') {
        rejected.set(result.id, result.reason);
      } else {
        this.#acked.set(result.id, result.seq);
      }
    }
    if (rejected.size > 0) {
      this.#dropRejected(rejected);
    }
    return true;
  }

  /** Discards the outbox actions the server refused, reporting each with the server's reason. */
  #dropRejected(reasons: ReadonlyMap<string, string>): void {
    this.#discard(
      this.#outbox.flatMap((action) => {
        const reason = reasons.get(action.id);
        return reason === undefined ? [] : [{ kind: 'rejected', action, reason } as const];
      }),
    );
    this.#outbox = this.#outbox.filter((action) => !reasons.has(action.id));
    this.#persist(false);
    this.#stale = true;
  }

  /**
   * Loads the stored records. The valid stored outboxes go ahead of edits dispatched while loading, the
   * oldest outbox first, each action once. A valid stored confirmed state becomes the confirmed state, so
   * the optimistic state shows before any request; otherwise the sync loads a snapshot.
   */
  async #restore(): Promise<void> {
    if (!this.#store) {
      throw new Error('Restored without a store');
    }
    const records = await this.#store.load().catch((error: unknown) => {
      console.error('Could not load the stored sync state', error);
      return { confirmed: undefined, outboxes: [] };
    });
    this.#restored = true;
    const stored = records.outboxes
      .flatMap((outbox) => {
        const parsed = StoredOutboxSchema.safeParse(outbox);
        return parsed.success && parsed.data.actions.length > 0 ? [parsed.data.actions] : [];
      })
      .toSorted((a, b) => Date.parse(a[0]?.createdAt ?? '') - Date.parse(b[0]?.createdAt ?? ''))
      .flat();
    const seen = new Set<string>();
    this.#outbox = [...stored, ...this.#outbox].filter((action) => {
      if (seen.has(action.id)) {
        return false;
      }
      seen.add(action.id);
      return true;
    });
    const confirmed = StoredConfirmedSchema.safeParse(records.confirmed);
    if (!confirmed.success) {
      this.#persist(false);
      this.#update({ pending: this.#outbox.length });
      return;
    }
    const { snapshot } = confirmed.data;
    // Rebasing on the confirmed state the engine already holds saves only the outbox, not the state just loaded.
    this.#confirmed = { state: stateFromSnapshot(snapshot), seq: snapshot.seq };
    this.#stale = true;
    this.#rebase(this.#confirmed, []);
    this.#update({ status: 'syncing' });
  }

  /** Pulls every action after the confirmed seq and rebases on them, or reloads a snapshot if replay fails. */
  async #pull(): Promise<void> {
    if (!this.#confirmed) {
      throw new Error('Pulled before loading a snapshot');
    }
    let { state, seq } = this.#confirmed;
    const pulled: Action[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- each page starts after the previous page's last seq.
      const page = ActionPageSchema.safeParse(await this.#transport.pullActions(seq));
      if (!page.success) {
        return this.#reload();
      }
      try {
        for (const logged of page.data.actions) {
          ({ state } = apply(state, logged.action));
          ({ seq } = logged);
          pulled.push(logged.action);
        }
      } catch {
        return this.#reload();
      }
      if (!page.data.hasMore || page.data.actions.length === 0) {
        break;
      }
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
    for (const action of this.#outbox) {
      if (included(action)) {
        this.#acked.delete(action.id);
      }
    }
    const confirmedChanged = confirmed.state !== this.#confirmed?.state;
    const unchanged =
      !this.#stale &&
      this.#view.state !== null &&
      pulled.every((action, i) => this.#outbox[i]?.id === action.id) &&
      remaining.length === this.#outbox.length - pulled.length;
    this.#confirmed = confirmed;
    this.#outbox = remaining;
    if (unchanged) {
      // Here the outbox changed exactly when the confirmed state did, by the pulled actions.
      if (confirmedChanged) {
        this.#persist(true);
      }
      this.#update({ pending: remaining.length });
      return;
    }

    let { state } = confirmed;
    const conflicts: SyncProblem[] = [];
    for (const action of remaining) {
      try {
        ({ state } = apply(state, action));
      } catch (error) {
        if (!(error instanceof ApplyError)) {
          throw error;
        }
        conflicts.push({ kind: 'conflict', action, reason: error.message });
      }
    }
    if (conflicts.length > 0) {
      const dropped = new Set(conflicts.map(({ action }) => action.id));
      this.#outbox = remaining.filter((action) => !dropped.has(action.id));
      this.#discard(conflicts);
    }
    this.#persist(confirmedChanged);
    this.#stale = false;
    this.#update({ state, pending: this.#outbox.length });
  }

  /** Saves the outbox, and the confirmed state too when `confirmedChanged`, if the engine has a store. */
  #persist(confirmedChanged: boolean): void {
    if (!this.#store || !this.#restored) {
      return;
    }
    const outbox = { format: STORE_FORMAT, actions: [...this.#outbox] };
    const records: SyncRecords =
      confirmedChanged && this.#confirmed
        ? {
            confirmed: {
              format: STORE_FORMAT,
              snapshot: snapshotFromState(this.#confirmed.state, this.#confirmed.seq),
            },
            outbox,
          }
        : { outbox };
    // A failed write leaves the previous records; the engine keeps working from memory.
    this.#store.save(records).catch((error: unknown) => console.error('Could not save the sync state', error));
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
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
