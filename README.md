# Training log

A training calendar modeled on my Google Sheets training log. It runs as a Cloudflare Worker that
serves both the app and its API behind Cloudflare Access.

## Layout

This is a pnpm workspace with three apps and one shared package.

| Path             | What it is                                                                                                |
| :--------------- | :-------------------------------------------------------------------------------------------------------- |
| `packages/model` | The domain model shared by every app: state, actions, dates and distances, and the sync engine.           |
| `apps/frontend`  | The React app, styled with StyleX and built with Vite. It also holds the Worker's `cloudflare.config.ts`. |
| `apps/api`       | The Worker's `/api/*` handler and the `TrainingLog` Durable Object that stores each athlete's log.        |
| `apps/import`    | A CLI that parses CSV exports of the spreadsheet's year tabs and posts them as one import.                |

## Development

`mise.toml` defines the `dev` and `deploy` tasks. Install dependencies and start the dev server:

```sh
pnpm install
mise run dev
```

The dev server runs the frontend and the API Worker together. Locally, `DEV_ATHLETE_ID` skips Access,
so requests act as the athlete `me`.

These commands run from the repository root:

```sh
mise run typecheck
mise run test
mise run lint
mise run format
mise run deploy
```

To load the spreadsheet, export each year tab as CSV into one folder, then run
`node apps/import/src/cli.ts <folder>` to review what it parsed. Add `--post --api <url>` to send it.

## Architecture

### The model

The training log is a `TrainingState`: sessions, each session's planned and actual details, day and
week notes, and workout types. All changes go through versioned actions (`createSession`,
`patchDetail`, `setNote`, and so on). `apply(state, action)` is a pure function that returns the new
state along with the action's inverse, and the client and server both use it, so they compute the same
result from the same actions.

### Server

The Worker authenticates each `/api/*` request with the Cloudflare Access JWT, maps the signed-in email
to an athlete ID, and forwards the request to that athlete's `TrainingLog` Durable Object. The Durable
Object stores the current state in SQLite tables, plus an append-only `action_log` in which each applied
action gets a sequence number. Its main endpoints are:

- `GET /api/snapshot?from=&to=` returns the state for a date range and the log's latest sequence number.
- `POST /api/actions` applies a batch of actions in order and reports, for each one, whether it was
  applied or rejected.
- `GET /api/actions?since=` returns the log's actions after a sequence number, one page at a time.

`/mcp` serves an MCP server over Streamable HTTP for Claude and other MCP clients. Its `get_log`
tool returns a date range of the log grouped by day, with workout type names, miles, and formatted
durations. `create_session`, `update_session`, `delete_session`, and `set_note` take the same units
and apply the same actions as the app, so their edits sync to open tabs and can be undone there.
MCP clients authenticate through Cloudflare Access's managed OAuth, so the Worker checks the same
Access JWT as it does for `/api/*`.

Requests to any other path skip the Worker and receive the frontend's static assets, with `index.html`
returned for paths that aren't files.

### Sync

The frontend never waits on the network to show an edit. The `SyncEngine` in `packages/model` keeps the
last state the server confirmed, and an outbox of edits that haven't been confirmed yet. When you edit,
it applies the actions to an optimistic copy of the state right away, queues them, and starts a sync.

A sync posts the outbox, then pulls any actions other devices logged since the last sequence number. It
applies those to the confirmed state and replays the still-pending edits on top. If the server rejects a
pending edit, or it no longer applies, the engine drops it and reports why. If a pulled action can't be
replayed, the engine loads a fresh snapshot instead.

The confirmed state and each tab's outbox persist in IndexedDB, so the app opens offline and edits
survive a reload. It syncs again when the page regains focus or comes back online, and retries failures
with backoff.

### Frontend

`TrainingCalendar` renders the spreadsheet grid for one ISO year, with a side panel that shows a day in
the `DayInspector` or edits the workout types. ⌘K opens a palette for jumping to a day or running a
command. Each week's view is derived from the state and memoized, so an edit re-renders only the weeks it
changes.

At 700px wide or less, the app switches to a phone layout. `WeekList` becomes the default view. It
renders a window of weeks around the one in view and extends the window as you scroll. The grid becomes
read-only, so tapping a cell opens the day instead of an inline field. The side panel and every popover
open as bottom sheets, which track the on-screen keyboard through the visual viewport so they stay above
it.
