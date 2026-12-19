import {
  formatDistance,
  formatUsDate,
  isoWeekKey,
  isoWeekOf,
  isoWeeksInYear,
  mondayOf,
  parseDistance,
  type IsoWeekKey,
} from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo, useRef, useState, type Dispatch } from 'react';

import {
  DAY_INDEXES,
  EMPTY_WEEK,
  parseWorkoutType,
  weekTotal,
  WORKOUT_TYPES,
  type DayEntry,
  type DayIndex,
  type TrainingLog,
  type TrainingLogAction,
  type WeekEntry,
} from './model.ts';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

interface TrainingCalendarProps {
  log: TrainingLog;
  /** Must be stable across renders (such as a `useReducer` dispatch) so unchanged weeks skip re-rendering. */
  dispatch: Dispatch<TrainingLogAction>;
}

/**
 * Editable weekly training calendar laid out like the training-log spreadsheet: a tab per ISO
 * year, then one three-row block per ISO week of the selected year with a notes column. Fills the
 * available width and opens on the current ISO year.
 */
export function TrainingCalendar({ log, dispatch }: TrainingCalendarProps) {
  const [currentYear] = useState(() => {
    const now = new Date();
    return isoWeekOf(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))).year;
  });
  const [year, setYear] = useState(currentYear);
  const years = useMemo(() => tabYears(log, currentYear), [log, currentYear]);
  const weekCount = isoWeeksInYear(year);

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
        {Array.from({ length: weekCount }, (_, i) => {
          const week = { year, week: i + 1 };
          const key = isoWeekKey(week);
          return (
            <WeekBlock
              key={key}
              weekKey={key}
              number={week.week}
              monday={formatUsDate(mondayOf(week))}
              entry={log.weeks[key] ?? EMPTY_WEEK}
              dispatch={dispatch}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Every year from the earliest with data through the year after the latest, always including `currentYear`. */
function tabYears(log: TrainingLog, currentYear: number): number[] {
  let first = currentYear;
  let last = currentYear;
  for (const key of Object.keys(log.weeks)) {
    const year = Number(key.slice(0, key.indexOf('-W')));
    first = Math.min(first, year);
    last = Math.max(last, year);
  }
  return Array.from({ length: last - first + 2 }, (_, i) => first + i);
}

interface WeekBlockProps {
  weekKey: IsoWeekKey;
  number: number;
  monday: string;
  entry: WeekEntry;
  dispatch: Dispatch<TrainingLogAction>;
}

const WeekBlock = memo(function WeekBlock({ weekKey, number, monday, entry, dispatch }: WeekBlockProps) {
  const label = `Week ${number}`;
  const updateDay = (day: DayIndex, patch: Partial<DayEntry>) =>
    dispatch({ type: 'updateDay', week: weekKey, day, patch });

  return (
    // A fieldset would bring its own legend and min-content sizing into the week's grid layout.
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
    <div {...stylex.props(styles.week)} role="group" aria-label={`${label} (${weekKey})`}>
      <div {...stylex.props(styles.cell, styles.label, styles.upperRow)}>{label}</div>
      {DAY_INDEXES.map((day) => {
        const { workout } = entry.days[day];
        return (
          <select
            key={day}
            aria-label={`${label} ${DAY_NAMES[day]} workout`}
            {...stylex.props(styles.cell, styles.workout, styles.upperRow, workout && workoutStyles[workout])}
            value={workout ?? ''}
            onChange={(e) => updateDay(day, { workout: parseWorkoutType(e.currentTarget.value) })}
          >
            <option value="" aria-label="No workout" />
            {WORKOUT_TYPES.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        );
      })}
      <textarea
        aria-label={`${label} notes`}
        {...stylex.props(styles.cell, styles.weekNotes)}
        value={entry.notes}
        onChange={(e) => dispatch({ type: 'updateWeekNotes', week: weekKey, notes: e.currentTarget.value })}
      />

      <div {...stylex.props(styles.cell, styles.label, styles.total, styles.upperRow)}>
        Σ {formatDistance(weekTotal(entry))}
      </div>
      {DAY_INDEXES.map((day) => (
        <DistanceInput
          key={day}
          label={`${label} ${DAY_NAMES[day]} distance`}
          miles={entry.days[day].distance}
          onCommit={(distance) => updateDay(day, { distance })}
        />
      ))}

      <div {...stylex.props(styles.cell, styles.label)}>{monday}</div>
      {DAY_INDEXES.map((day) => (
        <input
          key={day}
          aria-label={`${label} ${DAY_NAMES[day]} note`}
          {...stylex.props(styles.cell, styles.dayNote)}
          value={entry.days[day].note}
          onChange={(e) => updateDay(day, { note: e.currentTarget.value })}
        />
      ))}
    </div>
  );
});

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
        if (parsed !== undefined && parsed !== miles) onCommit(parsed);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancelled.current = true;
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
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

const workoutStyles = stylex.create({
  THRESHOLD: { backgroundColor: '#b7e1a1', fontSize: fitName(5.6) },
  LONG: { backgroundColor: '#9fcbf6', fontSize: fitName(2.6) },
  SPEED: { backgroundColor: '#ef9f86', fontSize: fitName(2.95) },
  SPECIFIC: { backgroundColor: '#f7d58e', fontSize: fitName(4.1) },
  'SPECIFIC SPEED': { backgroundColor: '#f2c9b8', fontSize: fitName(7.4) },
  'SUPPORTIVE SPEED': { backgroundColor: '#f0c3d2', fontSize: fitName(9.05) },
  'SPECIFIC ENDURANCE': { backgroundColor: '#a9e0c9', fontSize: fitName(10.15) },
  'SUPPORTIVE ENDURANCE': { backgroundColor: '#c3d9f3', fontSize: fitName(11.8) },
  BASE: { backgroundColor: '#d3cdf2', fontSize: fitName(2.4) },
  RACE: { backgroundColor: '#ef9fcb', fontSize: fitName(2.4) },
  REST: { backgroundColor: 'transparent', fontSize: fitName(2.35) },
});
