import {
  formatDistance,
  formatUsDate,
  isoWeekOf,
  parseDistance,
  uuidv7,
  type Action,
  type ActionBody,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type KeyboardEvent } from 'react';

import {
  DAY_INDEXES,
  dayEditActions,
  isVisibleType,
  typeChoices,
  yearsWithData,
  yearWeeks,
  type DayEdit,
  type DayView,
  type TypeChoices,
  type WeekView,
} from './view.ts';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

interface TrainingCalendarProps {
  state: TrainingState;
  /**
   * Receives the actions for each edit, in order. Must be stable across renders (such as a
   * `useReducer` dispatch) so unchanged weeks skip re-rendering.
   */
  dispatch: Dispatch<readonly Action[]>;
}

/**
 * Editable weekly training calendar laid out like the training-log spreadsheet: a tab per ISO
 * year, then one three-row block per ISO week of the selected year with a notes column. Each day
 * shows its first session. Fills the available width and opens on the current ISO year.
 */
export function TrainingCalendar({ state, dispatch }: TrainingCalendarProps) {
  const [currentYear] = useState(() => {
    const now = new Date();
    return isoWeekOf(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))).year;
  });
  const [year, setYear] = useState(currentYear);
  const years = useMemo(() => tabYears(yearsWithData(state), currentYear), [state, currentYear]);
  const choices = useMemo(() => typeChoices(state.workoutTypes), [state.workoutTypes]);

  // Derived from the previous render's weeks so that unchanged weeks keep their objects.
  let [derived, setDerived] = useState(() => ({ state, year, weeks: yearWeeks(state, year, []) }));
  if (derived.state !== state || derived.year !== year) {
    derived = { state, year, weeks: yearWeeks(state, year, derived.weeks) };
    setDerived(derived);
  }

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.tabs)} role="tablist" aria-label="Year">
        {years.map((tabYear) => (
          <button
            key={tabYear}
            type="button"
            role="tab"
            id={`training-year-tab-${tabYear}`}
            aria-selected={tabYear === year}
            aria-controls="training-year-panel"
            {...stylex.props(styles.tab, tabYear === year && styles.selectedTab)}
            onClick={() => setYear(tabYear)}
          >
            {tabYear}
          </button>
        ))}
      </div>
      <div
        {...stylex.props(styles.panel)}
        role="tabpanel"
        id="training-year-panel"
        aria-labelledby={`training-year-tab-${year}`}
      >
        <div {...stylex.props(styles.calendarHeader)}>
          <div {...stylex.props(styles.headerCell)} />
          {DAY_NAMES.map((name) => (
            <div key={name} {...stylex.props(styles.headerCell)}>
              {name}
            </div>
          ))}
          <div {...stylex.props(styles.headerCell)}>Notes</div>
        </div>
        {derived.weeks.map((week) => (
          <WeekBlock key={week.key} week={week} choices={choices} dispatch={dispatch} />
        ))}
      </div>
    </div>
  );
}

/** Every year from the earliest with data through the year after the latest, always including `currentYear`. */
function tabYears(dataYears: readonly number[], currentYear: number): number[] {
  const first = Math.min(currentYear, ...dataYears);
  const last = Math.max(currentYear, ...dataYears);
  return Array.from({ length: last - first + 2 }, (_, i) => first + i);
}

/** Gives each action an id and the time of the edit. */
function stamp(bodies: readonly ActionBody[]): Action[] {
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  return bodies.map((body) => ({ ...body, id: uuidv7(now), createdAt }));
}

interface WeekBlockProps {
  week: WeekView;
  choices: TypeChoices;
  dispatch: Dispatch<readonly Action[]>;
}

const WeekBlock = memo(function WeekBlock({ week, choices, dispatch }: WeekBlockProps) {
  const label = `Week ${week.number}`;
  const editDay = (day: DayView, edit: DayEdit) => {
    const bodies = dayEditActions(day, edit, choices, uuidv7);
    if (bodies.length > 0) {
      dispatch(stamp(bodies));
    }
  };
  const weekNotes = useDraft(week.notes, false, (body) =>
    dispatch(stamp([{ name: 'setNote', version: 1, args: { scope: 'week', date: week.monday, body } }])),
  );

  return (
    // A fieldset would bring its own legend and min-content sizing into the week's grid layout.
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
    <div {...stylex.props(styles.week)} role="group" aria-label={`${label} (${week.key})`}>
      <div {...stylex.props(styles.cell, styles.label, styles.upperRow)}>{label}</div>
      {DAY_INDEXES.map((index) => {
        const day = week.days[index];
        const typeId = isVisibleType(choices, day.typeId) ? day.typeId : null;
        const type = typeId === null ? undefined : choices.byId.get(typeId);
        const color = type?.color ?? null;
        return (
          <select
            key={index}
            aria-label={`${label} ${DAY_NAMES[index]} workout`}
            {...stylex.props(
              styles.cell,
              styles.workout,
              styles.upperRow,
              typeId !== null && WORKOUT_STYLES.get(typeId),
              color !== null && dynamicStyles.background(color),
            )}
            value={typeId ?? ''}
            onChange={(e) => editDay(day, { field: 'typeId', value: e.currentTarget.value || choices.blankId })}
          >
            <option value="" aria-label="No workout" />
            {choices.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
            {type && !choices.options.includes(type) && <option value={type.id}>{type.name}</option>}
          </select>
        );
      })}
      <textarea aria-label={`${label} notes`} {...stylex.props(styles.cell, styles.weekNotes)} {...weekNotes} />

      <div {...stylex.props(styles.cell, styles.label, styles.total, styles.upperRow)}>
        Σ {formatDistance(week.totalMiles)}
      </div>
      {DAY_INDEXES.map((index) => (
        <DistanceInput
          key={index}
          label={`${label} ${DAY_NAMES[index]} distance`}
          miles={week.days[index].miles}
          onCommit={(miles) => editDay(week.days[index], { field: 'miles', value: miles })}
        />
      ))}

      <div {...stylex.props(styles.cell, styles.label)}>{formatUsDate(new Date(`${week.monday}T00:00:00Z`))}</div>
      {DAY_INDEXES.map((index) => (
        <DescriptionInput
          key={index}
          label={`${label} ${DAY_NAMES[index]} note`}
          text={week.days[index].description}
          onCommit={(text) => editDay(week.days[index], { field: 'description', value: text })}
        />
      ))}
    </div>
  );
});

interface DescriptionInputProps {
  label: string;
  text: string;
  onCommit: (text: string) => void;
}

function DescriptionInput({ label, text, onCommit }: DescriptionInputProps) {
  return (
    <input aria-label={label} {...stylex.props(styles.cell, styles.dayNote)} {...useDraft(text, true, onCommit)} />
  );
}

/**
 * Keeps typed text local until the field loses focus, then commits it if it changed, so an edit
 * becomes one action rather than one per keystroke. Escape reverts; Enter also commits when
 * `commitOnEnter` is set.
 */
function useDraft(value: string, commitOnEnter: boolean, onCommit: (text: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return {
    value: draft ?? value,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.currentTarget.value),
    onBlur: () => {
      if (!cancelled.current && draft !== null && draft !== value) {
        onCommit(draft);
      }
      cancelled.current = false;
      setDraft(null);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        cancelled.current = true;
      }
      if (e.key === 'Escape' || (commitOnEnter && e.key === 'Enter')) {
        e.currentTarget.blur();
      }
    },
  };
}

interface DistanceInputProps {
  label: string;
  miles: number | null;
  onCommit: (miles: number | null) => void;
}

/**
 * Shows a distance as "6mi" and switches to the bare number while focused. Commits on blur or
 * Enter; Escape and unparseable text revert to the stored value.
 */
function DistanceInput({ label, miles, onCommit }: DistanceInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  return (
    <input
      aria-label={label}
      {...stylex.props(styles.cell, styles.distance, styles.upperRow)}
      inputMode="decimal"
      value={draft ?? (miles === null ? '' : formatDistance(miles))}
      onFocus={() => setDraft(miles === null ? '' : String(miles))}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={() => {
        const parsed = cancelled.current ? undefined : parseDistance(draft ?? '');
        cancelled.current = false;
        setDraft(null);
        if (parsed !== undefined && parsed !== miles) {
          onCommit(parsed);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          cancelled.current = true;
        }
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.currentTarget.blur();
        }
      }}
    />
  );
}

const ROW_HEIGHT = '1.75rem';
const HEADER_HEIGHT = '2.25rem';
const GRID_COLOR = '#e1e3e1';
const WEEK_LINE_COLOR = '#b4b7b5';
const FOCUS_RING = '2px solid #1a73e8';

const LABEL_COLUMN = '8rem';
const DAY_MIN = '6.5rem';
const NOTES_FR = 2.2;

// Shared by the header and every week. The weeks' content-visibility containment disables subgrid,
// so each row needs its own template; fixed track minimums keep the columns aligned across rows.
const COLUMNS = `${LABEL_COLUMN} repeat(7, minmax(${DAY_MIN}, 1fr)) minmax(14rem, ${NOTES_FR}fr)`;

// The width COLUMNS gives each day column, in terms of the root's container width. The notes
// column's minimum never binds before the day columns' minimum does.
const DAY_WIDTH = `max(${DAY_MIN}, (100cqi - ${LABEL_COLUMN}) / ${7 + NOTES_FR})`;

const styles = stylex.create({
  root: {
    containerType: 'inline-size',
    font: '14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#1f1f1f',
    backgroundColor: '#fff',
  },
  panel: {
    // Below the columns' minimum widths the page itself scrolls horizontally, which keeps the
    // sticky header attached to the viewport.
    minWidth: 'min-content',
  },
  tabs: {
    display: 'flex',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: WEEK_LINE_COLOR,
    backgroundColor: '#f8f9fa',
  },
  tab: {
    padding: '0.45rem 1.25rem',
    borderWidth: 0,
    borderRightWidth: '1px',
    borderStyle: 'solid',
    borderColor: GRID_COLOR,
    font: 'inherit',
    fontSize: '1.05em',
    color: 'inherit',
    backgroundColor: { default: 'transparent', ':hover': '#eef0f2' },
    cursor: 'pointer',
    outline: { default: null, ':focus-visible': FOCUS_RING },
    outlineOffset: { default: null, ':focus-visible': '-2px' },
  },
  selectedTab: {
    color: '#0b57d0',
    fontWeight: 600,
    backgroundColor: '#e1e9f7',
  },
  calendarHeader: {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'grid',
    gridTemplateColumns: COLUMNS,
    height: HEADER_HEIGHT,
    backgroundColor: '#fff',
    borderBottomWidth: '3px',
    borderBottomStyle: 'solid',
    borderBottomColor: '#c4c7c5',
  },
  headerCell: {
    display: 'grid',
    placeItems: 'center',
    fontSize: '1.1em',
    borderRightWidth: { default: '1px', ':last-child': 0 },
    borderRightStyle: 'solid',
    borderRightColor: GRID_COLOR,
  },
  week: {
    display: 'grid',
    gridTemplateColumns: COLUMNS,
    gridTemplateRows: `repeat(3, minmax(${ROW_HEIGHT}, auto))`,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: WEEK_LINE_COLOR,
    // Lets the browser skip layout and paint for weeks scrolled out of view.
    contentVisibility: 'auto',
    containIntrinsicSize: `auto calc(3 * ${ROW_HEIGHT})`,
  },
  // Every cell is a grid item; the first two rows of a week draw their own bottom gridline and the
  // week's border closes the third.
  cell: {
    minWidth: 0,
    margin: 0,
    padding: '0 0.4rem',
    borderWidth: 0,
    borderRightWidth: '1px',
    borderStyle: 'solid',
    borderColor: GRID_COLOR,
    borderRadius: 0,
    font: 'inherit',
    color: 'inherit',
    backgroundColor: 'transparent',
    outline: { default: null, ':focus': FOCUS_RING },
    outlineOffset: { default: null, ':focus': '-2px' },
  },
  upperRow: { borderBottomWidth: '1px' },
  label: { display: 'flex', alignItems: 'center', fontSize: '1.05em' },
  total: { fontWeight: 700, fontSize: '1.3em' },
  workout: {
    appearance: 'none',
    textAlign: 'center',
    textAlignLast: 'center',
    fontVariantCaps: 'all-small-caps',
    cursor: 'pointer',
  },
  distance: { textAlign: 'right', fontSize: '1.3em' },
  dayNote: { fontStyle: 'italic', fontSize: '0.9em' },
  weekNotes: {
    gridColumn: 9,
    gridRow: '1 / span 3',
    borderRightWidth: 0,
    padding: '0.3rem 0.4rem',
    resize: 'none',
    lineHeight: 1.45,
    // Grows the textarea, and with it the week's rows, to fit long notes where supported.
    fieldSizing: 'content',
  },
});

// Each font size scales the workout name to fit its cell: the cell's content box is the day width
// minus its horizontal padding and right border, divided by the name's width in ems. Those widths
// are measured in small caps in system-ui at 9px, plus about 4% for other fonts; small text needs
// the small-size measurement because macOS sets it with wider letter spacing.
const fitName = (nameWidth: number) => `min(1.2em, (${DAY_WIDTH} - 0.8rem - 1px) / ${nameWidth})`;

// The sheet's colors for the seeded workout types, keyed by type id. A type's own color overrides these.
const workoutStyles = stylex.create({
  threshold: { backgroundColor: '#b7e1a1', fontSize: fitName(5.6) },
  long: { backgroundColor: '#9fcbf6', fontSize: fitName(2.6) },
  speed: { backgroundColor: '#ef9f86', fontSize: fitName(2.95) },
  specific: { backgroundColor: '#f7d58e', fontSize: fitName(4.1) },
  'specific-speed': { backgroundColor: '#f2c9b8', fontSize: fitName(7.4) },
  'supportive-speed': { backgroundColor: '#f0c3d2', fontSize: fitName(9.05) },
  'specific-endurance': { backgroundColor: '#a9e0c9', fontSize: fitName(10.15) },
  'supportive-endurance': { backgroundColor: '#c3d9f3', fontSize: fitName(11.8) },
  base: { backgroundColor: '#d3cdf2', fontSize: fitName(2.4) },
  race: { backgroundColor: '#ef9fcb', fontSize: fitName(2.4) },
});

const WORKOUT_STYLES = new Map(Object.entries(workoutStyles));

const dynamicStyles = stylex.create({
  background: (color: string) => ({ backgroundColor: color }),
});
