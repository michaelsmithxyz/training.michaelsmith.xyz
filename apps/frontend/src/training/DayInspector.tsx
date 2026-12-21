import {
  formatDistance,
  formatDuration,
  isoWeekOf,
  milesToMeters,
  parseDistance,
  parseDuration,
  SPORTS,
  type ActionArgs,
  type ActionBody,
  type Sport,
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
  // The session whose actual-result form is open before it has an actual result.
  const [ranDifferently, setRanDifferently] = useState<string | null>(null);
  const showActual = selected !== null && (selected.actual !== null || ranDifferently === selected.session.id);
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
  const addSession = () => {
    const id = newSessionId();
    send([
      {
        name: 'createSession',
        version: 1,
        args: { id, date, position: day.nextPosition, planned: { typeId: choices.blankId } },
      },
    ]);
    onSelect(date, id);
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
            showActual={showActual}
            onHideActual={() => setRanDifferently(null)}
          />
        ) : (
          <div {...stylex.props(styles.row)}>
            <TypeField
              typeId={null}
              sport="run"
              choices={choices}
              onChange={(typeId) => editEmptyDay('Workout', { field: 'typeId', value: typeId })}
              onSportChange={(sport) => {
                refocus.current = phone ? null : 'Workout';
                send([
                  {
                    name: 'createSession',
                    version: 1,
                    args: { id: newSessionId(), date, position: day.nextPosition, sport },
                  },
                ]);
              }}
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

        {selected && (
          <div {...stylex.props(styles.footer)}>
            <button type="button" {...stylex.props(styles.link, styles.addSession)} onClick={addSession}>
              <Icon>{icons.add}</Icon>
              Add another session
            </button>
            <button
              type="button"
              aria-label="More session actions"
              title="More session actions"
              {...stylex.props(controls.iconButton, styles.more)}
              onClick={(e) => setMenuAnchor(anchorTo(e.currentTarget))}
            >
              <Icon>{icons.more}</Icon>
            </button>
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
      {menuAnchor && selected && (
        <SessionMenu
          state={state}
          day={day}
          view={selected}
          anchor={menuAnchor}
          send={send}
          onRanDifferently={
            selected.session.sport === 'run' && !showActual ? () => setRanDifferently(selected.session.id) : undefined
          }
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
  /** Shows the actual result's fields, which a run always shows once it has an actual result. */
  showActual: boolean;
  onHideActual: () => void;
}

/** The selected session's fields. The plan comes first; the actual result opens on request. */
function SessionForm({ view, choices, send, showActual, onHideActual }: SessionFormProps) {
  const { session, planned, actual } = view;
  const isRun = session.sport === 'run';
  const patch = (kind: 'planned' | 'actual', fields: ActionArgs<'patchDetail'>['fields']) =>
    send([{ name: 'patchDetail', version: 1, args: { sessionId: session.id, kind, fields } }]);
  const plannedMeters = planned?.distanceM ?? null;
  const actualMeters = actual?.distanceM ?? null;
  const plannedMiles = plannedMeters === null ? null : roundMiles(plannedMeters);
  const actualMiles = actualMeters === null ? null : roundMiles(actualMeters);
  const actualSeconds = actual?.durationS ?? null;

  const typeField = (
    <TypeField
      typeId={planned?.typeId ?? null}
      sport={session.sport}
      choices={choices}
      onChange={(typeId) =>
        send([
          ...(isRun ? [] : [{ name: 'patchSession', version: 1, args: { id: session.id, sport: 'run' } } as const]),
          { name: 'patchDetail', version: 1, args: { sessionId: session.id, kind: 'planned', fields: { typeId } } },
        ])
      }
      onSportChange={(sport) => send([{ name: 'patchSession', version: 1, args: { id: session.id, sport } }])}
    />
  );

  return (
    <>
      {isRun ? (
        <div {...stylex.props(styles.row)}>
          {typeField}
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
        typeField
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

      {session.skipped && (
        <div {...stylex.props(styles.skipped)}>
          <span {...stylex.props(styles.strong)}>Skipped</span>
          <button
            type="button"
            {...stylex.props(styles.link)}
            onClick={() => send([{ name: 'patchSession', version: 1, args: { id: session.id, skipped: false } }])}
          >
            Undo
          </button>
        </div>
      )}

      {isRun && showActual && (
        <div {...stylex.props(styles.actual)}>
          <div {...stylex.props(styles.actualHeader)}>
            <span {...stylex.props(styles.strong)}>Ran differently</span>
            <button
              type="button"
              {...stylex.props(styles.link)}
              onClick={() => {
                onHideActual();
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
    </>
  );
}

interface TypeFieldProps {
  typeId: string | null;
  sport: Sport;
  choices: TypeChoices;
  /** Called with a run type; the caller makes the session a run if it isn't one. */
  onChange: (typeId: string | null) => void;
  onSportChange: (sport: OtherSport) => void;
}

type OtherSport = Exclude<Sport, 'run'>;

/** The session's workout: a run type, or another sport. */
function TypeField(props: TypeFieldProps) {
  if (useIsPhone()) {
    return <TypeChips {...props} />;
  }
  return (
    <div {...stylex.props(controls.field, styles.grow)}>
      <span aria-hidden="true">Workout</span>
      <TypePicker {...props} swatch xstyle={TYPE_BUTTON} aria-label="Workout" />
    </div>
  );
}

/**
 * The workout types as two rows of colored buttons that scroll sideways, which a phone shows in place of a
 * dropdown. Opens scrolled to the selected type.
 */
function TypeChips({ typeId, sport, choices, onChange, onSportChange }: TypeFieldProps) {
  const selected = sport === 'run' ? (isVisibleType(choices, typeId) ? typeId : null) : sport;
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = scroller.current;
    const chip = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (container && chip) {
      container.scrollLeft = chip.offsetLeft - (container.clientWidth - chip.offsetWidth) / 2;
    }
  }, []);
  const blankName = (choices.blankId === null ? undefined : choices.byId.get(choices.blankId)?.name) ?? 'None';
  const chips: { id: string | null; name: string; color: string | null; sport?: OtherSport }[] = [
    { id: null, name: blankName, color: null },
    ...choices.options.map((type) => ({ id: type.id, name: type.name, color: typeColor(type) })),
    ...OTHER_SPORTS.map((other) => ({ id: other, name: SPORT_NAMES[other], color: null, sport: other })),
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
              chip.sport && styles.sportChip,
              chip.color !== null && dynamic.chip(chip.color),
              chip.id === selected && styles.selectedChip,
            )}
            onClick={() => {
              if (chip.id === selected) {
                return;
              }
              if (chip.sport) {
                onSportChange(chip.sport);
              } else {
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

const OTHER_SPORTS = SPORTS.filter((sport): sport is OtherSport => sport !== 'run');

const styles = stylex.create({
  header: { position: 'sticky', top: 0, zIndex: 1, backgroundColor: '#fff' },
  heading: { flexGrow: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: '0.5rem' },
  done: {
    minHeight: '2.75rem',
    padding: '0 0.6rem',
    borderWidth: 0,
    font: 'inherit',
    fontSize: '15px',
    fontWeight: 600,
    color: '#0b57d0',
    backgroundColor: 'transparent',
    WebkitTapHighlightColor: 'transparent',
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
    // Lets the chips scroll to the sheet's edges rather than stopping at its padding, and leaves room for
    // the selected chip's outer border, which the scroll box would otherwise clip.
    margin: '-1px -1rem',
    padding: '1px 1rem',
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
  sportChip: { borderStyle: 'dashed', borderColor: '#9aa0a6', backgroundColor: '#fff' },
  selectedChip: { borderColor: '#1a73e8', borderStyle: 'solid', boxShadow: '0 0 0 1px #1a73e8' },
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
  footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.9rem' },
  skipped: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    padding: '0.3rem 0.75rem',
    borderRadius: '6px',
    color: '#5f6368',
    backgroundColor: '#f1f3f4',
  },
  link: {
    padding: '0.4rem 0',
    borderWidth: 0,
    font: 'inherit',
    fontSize: '13px',
    color: { default: '#0b57d0', ':hover': '#0842a0' },
    backgroundColor: 'transparent',
    cursor: 'pointer',
  },
  // The link and the More button match the icon button's height and center their glyphs, so the two line
  // up; the negative margins line the glyphs up with the fields' edges above.
  addSession: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.3rem',
    minHeight: { default: '2rem', '@media (pointer: coarse)': '2.75rem' },
    marginLeft: '-0.2rem',
    padding: 0,
    lineHeight: 1,
  },
  more: { marginRight: { default: '-0.7rem', '@media (pointer: coarse)': '-1.05rem' } },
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
