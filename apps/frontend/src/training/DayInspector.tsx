import {
  formatDistance,
  formatDuration,
  isoWeekOf,
  milesToMeters,
  parseDistance,
  parseDuration,
  type ActionArgs,
  type ActionBody,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  Icon,
  IconButton,
  TextField,
  anchorTo,
  focusables,
  icons,
  styles as controls,
  useIsPhone,
  type Anchor,
} from './controls.tsx';
import { SessionMenu } from './SessionMenu.tsx';
import { TypePicker } from './TypePicker.tsx';
import {
  SPORT_NAMES,
  dayEditActions,
  dayViewOn,
  isVisibleType,
  longDate,
  roundMiles,
  sessionLabel,
  typeColor,
  type DayEdit,
  type SessionView,
  type TypeChoices,
} from './view.ts';

interface DayInspectorProps {
  state: TrainingState;
  date: string;
  /** The session to show; the day's first session when null or not on this day. */
  sessionId: string | null;
  choices: TypeChoices;
  send: (bodies: readonly ActionBody[]) => void;
  newSessionId: () => string;
  onSelect: (date: string, sessionId: string | null) => void;
  /** Returns to the list of weeks; without it the header has no back button. */
  onBack?: (() => void) | undefined;
  onClose: () => void;
}

/**
 * Shows and edits everything about one day: the selected session's plan, notes, skipped flag, and
 * actual result, plus the day note. Days with several sessions get a tab per session.
 */
export function DayInspector({
  state,
  date,
  sessionId,
  choices,
  send,
  newSessionId,
  onSelect,
  onBack,
  onClose,
}: DayInspectorProps) {
  const day = useMemo(() => dayViewOn(state, date), [state, date]);
  const selected = day.sessions.find(({ session }) => session.id === sessionId) ?? day.sessions[0] ?? null;
  const [menuAnchor, setMenuAnchor] = useState<Anchor | null>(null);
  const runMiles = day.allRunsSkipped ? 0 : (day.miles ?? 0);
  const phone = useIsPhone();
  // An edit in an empty day's form creates a session, whose form replaces it along with the focused field. The
  // field of the same name in the new form takes focus instead.
  const body = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const name = refocus.current;
    refocus.current = null;
    if (name !== null && body.current && document.activeElement === document.body) {
      fieldNamed(body.current, name)?.focus();
    }
  });
  const editEmptyDay = (name: string, edit: DayEdit) => {
    refocus.current = phone ? null : name;
    send(dayEditActions(day, edit, choices, newSessionId));
  };

  return (
    <>
      <div {...stylex.props(controls.panelHeader, styles.header)}>
        {onBack && (
          <IconButton label="Back to weeks" onClick={onBack}>
            <Icon>{icons.back}</Icon>
          </IconButton>
        )}
        <div {...stylex.props(styles.heading)}>
          <h2 {...stylex.props(controls.panelTitle)}>{longDate(date)}</h2>
          <div {...stylex.props(styles.subtitle)}>
            Week {isoWeekOf(new Date(`${date}T00:00:00Z`)).week}
            {day.sessions.length > 1 && ` · ${formatDistance(runMiles)}`}
          </div>
        </div>
        {phone ? (
          <button type="button" {...stylex.props(styles.done)} onClick={onClose}>
            Done
          </button>
        ) : (
          <IconButton label="Close inspector" onClick={onClose}>
            <Icon>{icons.close}</Icon>
          </IconButton>
        )}
      </div>
      <div ref={body} data-panel-body="" {...stylex.props(styles.body)}>
        {day.sessions.length > 1 && (
          <div role="tablist" aria-label="Sessions" {...stylex.props(styles.tabs)}>
            {day.sessions.map((view) => (
              <button
                key={view.session.id}
                type="button"
                role="tab"
                aria-selected={view === selected}
                {...stylex.props(styles.tab, view === selected && styles.selectedTab)}
                onClick={() => onSelect(date, view.session.id)}
              >
                {sessionLabel(choices, view)}
              </button>
            ))}
          </div>
        )}

        {selected ? (
          <SessionForm
            key={selected.session.id}
            view={selected}
            choices={choices}
            send={send}
            onOpenMenu={setMenuAnchor}
          />
        ) : (
          <div {...stylex.props(styles.row)}>
            <TypeField
              typeId={null}
              choices={choices}
              onChange={(typeId) => editEmptyDay('Workout', { field: 'typeId', value: typeId })}
            />
            <TextField
              label="Miles"
              inputMode="decimal"
              align="end"
              value=""
              onCommit={(text) => {
                const miles = parseDistance(text);
                if (miles !== undefined) {
                  editEmptyDay('Miles', { field: 'miles', value: miles });
                }
              }}
            />
          </div>
        )}

        <div {...stylex.props(styles.dayNote)}>
          <TextField
            label="Day note"
            placeholder="Travel, weather…"
            value={day.dayNote}
            onCommit={(text) => send([{ name: 'setNote', version: 1, args: { scope: 'day', date, body: text } }])}
          />
        </div>
      </div>
      {menuAnchor && (
        <SessionMenu
          state={state}
          day={day}
          view={selected}
          anchor={menuAnchor}
          choices={choices}
          send={send}
          newSessionId={newSessionId}
          onOpenInspector={onSelect}
          onClose={() => setMenuAnchor(null)}
        />
      )}
    </>
  );
}

/** The control in `container` labeled `name`, by its `aria-label` or the text that starts its `<label>`. */
function fieldNamed(container: HTMLElement, name: string): HTMLElement | undefined {
  return focusables(container).find(
    (control) =>
      control.getAttribute('aria-label') === name ||
      (control instanceof HTMLInputElement && control.labels?.[0]?.firstChild?.textContent === name),
  );
}

interface SessionFormProps {
  view: SessionView;
  choices: TypeChoices;
  send: (bodies: readonly ActionBody[]) => void;
  onOpenMenu: (anchor: Anchor) => void;
}

/** The selected session's fields. The plan comes first; the actual result opens on request. */
function SessionForm({ view, choices, send, onOpenMenu }: SessionFormProps) {
  const { session, planned, actual } = view;
  const [showActual, setShowActual] = useState(false);
  const isRun = session.sport === 'run';
  const patch = (kind: 'planned' | 'actual', fields: ActionArgs<'patchDetail'>['fields']) =>
    send([{ name: 'patchDetail', version: 1, args: { sessionId: session.id, kind, fields } }]);
  const plannedMeters = planned?.distanceM ?? null;
  const actualMeters = actual?.distanceM ?? null;
  const plannedMiles = plannedMeters === null ? null : roundMiles(plannedMeters);
  const actualMiles = actualMeters === null ? null : roundMiles(actualMeters);
  const actualSeconds = actual?.durationS ?? null;

  return (
    <>
      {isRun ? (
        <div {...stylex.props(styles.row)}>
          <TypeField
            typeId={planned?.typeId ?? null}
            choices={choices}
            onChange={(typeId) => patch('planned', { typeId })}
          />
          <TextField
            label="Miles"
            inputMode="decimal"
            align="end"
            value={plannedMiles === null ? '' : String(plannedMiles)}
            onCommit={(text) => {
              const miles = parseDistance(text);
              if (miles !== undefined) {
                patch('planned', { distanceM: miles === null ? null : milesToMeters(miles) });
              }
            }}
          />
        </div>
      ) : (
        <div {...stylex.props(styles.sport)}>{SPORT_NAMES[session.sport]}</div>
      )}
      <TextField
        label="Description"
        placeholder="4×2400 threshold w/ 90″"
        value={planned?.description ?? ''}
        onCommit={(text) => patch('planned', { description: text === '' ? null : text })}
      />
      <TextField
        label="Notes and splits"
        multiline
        value={session.notes}
        onCommit={(text) => send([{ name: 'patchSession', version: 1, args: { id: session.id, notes: text } }])}
      />

      {isRun && (actual !== null || showActual) && (
        <div {...stylex.props(styles.actual)}>
          <div {...stylex.props(styles.actualHeader)}>
            <span {...stylex.props(styles.strong)}>Ran differently</span>
            <button
              type="button"
              {...stylex.props(styles.link)}
              onClick={() => {
                setShowActual(false);
                if (actual) {
                  send([{ name: 'deleteDetail', version: 1, args: { sessionId: session.id, kind: 'actual' } }]);
                }
              }}
            >
              Back to plan
            </button>
          </div>
          <div {...stylex.props(styles.row)}>
            <TextField
              label="Miles"
              inputMode="decimal"
              align="end"
              placeholder={plannedMiles === null ? '' : String(plannedMiles)}
              value={actualMiles === null ? '' : String(actualMiles)}
              onCommit={(text) => {
                const miles = parseDistance(text);
                if (miles !== undefined) {
                  patch('actual', { distanceM: miles === null ? null : milesToMeters(miles) });
                }
              }}
            />
            <TextField
              label="Time"
              placeholder="1:02:30"
              value={actualSeconds === null ? '' : formatDuration(actualSeconds)}
              onCommit={(text) => {
                const seconds = parseDuration(text);
                if (seconds !== undefined) {
                  patch('actual', { durationS: seconds });
                }
              }}
            />
          </div>
          {actualMiles !== null && actualMiles !== plannedMiles && (
            <div {...stylex.props(styles.deviation)}>
              Planned {plannedMiles === null ? 'no distance' : formatDistance(plannedMiles)} · ran{' '}
              {formatDistance(actualMiles)}
            </div>
          )}
        </div>
      )}

      <div {...stylex.props(styles.footer)}>
        <label {...stylex.props(styles.checkbox)}>
          <input
            type="checkbox"
            checked={session.skipped}
            onChange={(e) =>
              send([{ name: 'patchSession', version: 1, args: { id: session.id, skipped: e.currentTarget.checked } }])
            }
          />
          Skipped
        </label>
        {isRun && actual === null && !showActual && (
          <button type="button" {...stylex.props(styles.link)} onClick={() => setShowActual(true)}>
            Ran differently…
          </button>
        )}
        <span {...stylex.props(styles.spacer)} />
        <button
          type="button"
          aria-label="More session actions"
          title="More session actions"
          {...stylex.props(controls.iconButton)}
          onClick={(e) => onOpenMenu(anchorTo(e.currentTarget))}
        >
          <Icon>{icons.more}</Icon>
        </button>
      </div>
    </>
  );
}

interface TypeFieldProps {
  typeId: string | null;
  choices: TypeChoices;
  onChange: (typeId: string | null) => void;
}

function TypeField({ typeId, choices, onChange }: TypeFieldProps) {
  if (useIsPhone()) {
    return <TypeChips typeId={typeId} choices={choices} onChange={onChange} />;
  }
  return (
    <div {...stylex.props(controls.field, styles.grow)}>
      <span aria-hidden="true">Workout</span>
      <TypePicker
        typeId={typeId}
        choices={choices}
        swatch
        xstyle={TYPE_BUTTON}
        aria-label="Workout"
        onChange={onChange}
      />
    </div>
  );
}

/**
 * The workout types as two rows of colored buttons that scroll sideways, which a phone shows in place of a
 * dropdown. Opens scrolled to the selected type.
 */
function TypeChips({ typeId, choices, onChange }: TypeFieldProps) {
  const selected = isVisibleType(choices, typeId) ? typeId : null;
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = scroller.current;
    const chip = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (container && chip) {
      container.scrollLeft = chip.offsetLeft - (container.clientWidth - chip.offsetWidth) / 2;
    }
  }, []);
  const blankName = (choices.blankId === null ? undefined : choices.byId.get(choices.blankId)?.name) ?? 'None';
  const chips = [
    { id: null, name: blankName, color: null },
    ...choices.options.map((type) => ({ id: type.id, name: type.name, color: typeColor(type) })),
  ];
  return (
    // A fieldset would bring its own legend layout into the chip row.
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
    <div role="group" aria-labelledby="day-inspector-workout" {...stylex.props(controls.field, styles.chipField)}>
      <span id="day-inspector-workout">Workout</span>
      <div ref={scroller} {...stylex.props(styles.chips)}>
        {chips.map((chip) => (
          <button
            key={chip.id ?? ''}
            type="button"
            aria-pressed={chip.id === selected}
            {...stylex.props(
              styles.chip,
              chip.color !== null && dynamic.chip(chip.color),
              chip.id === selected && styles.selectedChip,
            )}
            onClick={() => {
              if (chip.id !== selected) {
                onChange(chip.id ?? choices.blankId);
              }
            }}
          >
            {chip.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const styles = stylex.create({
  header: { position: 'sticky', top: 0, zIndex: 1, backgroundColor: '#fff' },
  heading: { flexGrow: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: '0.5rem' },
  done: {
    minHeight: '2.75rem',
    padding: '0 1rem',
    borderWidth: 0,
    borderRadius: '999px',
    font: 'inherit',
    fontWeight: 600,
    color: '#fff',
    backgroundColor: '#1a73e8',
  },
  chipField: { gridColumn: '1 / -1' },
  chips: {
    // Makes the chips' offsetLeft relative to this box.
    position: 'relative',
    display: 'grid',
    gridTemplateRows: 'repeat(2, auto)',
    gridAutoFlow: 'column',
    gridAutoColumns: 'max-content',
    gap: '0.4rem',
    overflowX: 'auto',
    scrollbarWidth: 'none',
    // Lets the chips scroll to the sheet's edges rather than stopping at its padding.
    marginInline: '-1rem',
    paddingInline: '1rem',
    scrollPaddingInline: '1rem',
  },
  chip: {
    minHeight: '2.5rem',
    padding: '0 0.7rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'rgba(0, 0, 0, 0.12)',
    borderRadius: '6px',
    font: 'inherit',
    fontSize: '13px',
    fontWeight: 600,
    color: '#1f1f1f',
    backgroundColor: '#f1f3f4',
  },
  selectedChip: { outline: '2px solid #1f1f1f', outlineOffset: '-1px' },
  subtitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '12px', color: '#5f6368' },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    padding: '0.9rem 1rem 1.2rem',
  },
  tabs: { display: 'flex', flexWrap: 'wrap', gap: '0.4rem' },
  tab: {
    minHeight: { default: '1.9rem', '@media (pointer: coarse)': '2.5rem' },
    padding: '0 0.7rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '999px',
    font: 'inherit',
    fontSize: '13px',
    fontVariantCaps: 'all-small-caps',
    color: 'inherit',
    backgroundColor: '#fff',
    cursor: 'pointer',
  },
  selectedTab: { borderColor: '#1a73e8', color: '#0b57d0', backgroundColor: '#e8f0fe' },
  row: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: '0.5rem' },
  grow: { minWidth: 0 },
  typeButton: { display: 'flex', alignItems: 'center', gap: '0.45rem', textAlign: 'left', cursor: 'pointer' },
  sport: { fontVariantCaps: 'all-small-caps', fontSize: '16px', color: '#3c4043' },
  actual: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    paddingTop: '0.6rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: '#e1e3e1',
  },
  actualHeader: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' },
  strong: { fontWeight: 600 },
  deviation: { fontSize: '13px', color: '#b06000' },
  footer: { display: 'flex', alignItems: 'center', gap: '0.9rem' },
  checkbox: { display: 'flex', alignItems: 'center', gap: '0.4rem', minHeight: '2rem' },
  link: {
    padding: '0.4rem 0',
    borderWidth: 0,
    font: 'inherit',
    fontSize: '13px',
    color: { default: '#0b57d0', ':hover': '#0842a0' },
    backgroundColor: 'transparent',
    cursor: 'pointer',
  },
  spacer: { flexGrow: 1 },
  dayNote: {
    paddingTop: '0.75rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: '#e1e3e1',
  },
});

const dynamic = stylex.create({
  chip: (color: string) => ({ backgroundColor: color }),
});

const TYPE_BUTTON = [controls.control, styles.typeButton];
