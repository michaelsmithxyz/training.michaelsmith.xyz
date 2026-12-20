import {
  formatDistance,
  isoWeeksInYear,
  mondayOf,
  type ActionBody,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';

import { AnchoredPopover, anchorTo, useDraft, type Anchor } from './controls.tsx';
import {
  DAY_INDEXES,
  SPORT_NAMES,
  addDays,
  isVisibleType,
  typeColor,
  weekRange,
  type DayView,
  type TypeChoices,
  type WeekView,
} from './view.ts';

const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const ROW_STEPS: Partial<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1 };

// The list renders a window of weeks around the current one and grows it by CHUNK weeks whenever the
// user scrolls within EDGE pixels of either end.
const WEEKS_BEFORE = 8;
const WEEKS_AFTER = 12;
const CHUNK = 12;
const EDGE = 1200;

/** The id of a day's row in the week list, for scrolling to it. */
export function weekListDayId(date: string): string {
  return `week-list-${date}`;
}

/** The rendered weeks: `count` weeks starting with the one whose Monday is `first`. */
interface Range {
  readonly first: string;
  readonly count: number;
}

interface WeekListProps {
  state: TrainingState;
  choices: TypeChoices;
  /** Today as YYYY-MM-DD. */
  today: string;
  /** The ISO years the list can scroll through, in order. */
  years: readonly number[];
  /** A day to open on, or scroll to and center, and focus; each new object scrolls again. */
  reveal: { readonly date: string } | null;
  /** The focused day, which the list tints and keeps in view. */
  focusDate: string;
  send: (bodies: readonly ActionBody[]) => void;
  /** Called when a day's row takes focus. Must keep its identity across renders, as must `onOpenDay`. */
  onFocusDay: (date: string) => void;
  /** Must keep its identity across renders, so unchanged weeks skip re-rendering. */
  onOpenDay: (date: string) => void;
}

/**
 * The weeks of `years` as one scrolling list with a row per day, opened on the week of `reveal` or else the
 * current week. It's the phone layout's main view and the desktop's side panel. Only the weeks near those scrolled into view are rendered. Days before today are
 * faded, and tapping a day calls `onOpenDay`. Up and Down move focus to the previous or next day. Tapping a
 * week's note, or Add week note, edits it in a sheet.
 */
export function WeekList({
  state,
  choices,
  today,
  years,
  reveal,
  focusDate,
  send,
  onFocusDay,
  onOpenDay,
}: WeekListProps) {
  const firstYear = years.at(0) ?? Number(today.slice(0, 4));
  const lastYear = years.at(-1) ?? firstYear;
  const bounds = useMemo(
    () => ({
      first: isoDate(mondayOf({ year: firstYear, week: 1 })),
      last: isoDate(mondayOf({ year: lastYear, week: isoWeeksInYear(lastYear) })),
    }),
    [firstYear, lastYear],
  );
  const [openingWeek] = useState(() => mondayOfDate(reveal?.date ?? today));
  const [range, setRange] = useState<Range>(() =>
    clampRange({ first: addWeeks(openingWeek, -WEEKS_BEFORE), count: WEEKS_BEFORE + 1 + WEEKS_AFTER }, bounds),
  );
  const [revealed, setRevealed] = useState(reveal);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal) {
      setRange(including(range, mondayOfDate(reveal.date), bounds));
    }
  }

  // Derived from the previous render's weeks so that unchanged weeks keep their objects.
  let [derived, setDerived] = useState(() => ({
    state,
    range,
    weeks: weekRange(state, range.first, range.count, new Map()),
  }));
  if (derived.state !== state || derived.range !== range) {
    const previous = new Map(derived.weeks.map((week) => [week.key, week]));
    derived = { state, range, weeks: weekRange(state, range.first, range.count, previous) };
    setDerived(derived);
  }

  useLayoutEffect(() => {
    document.getElementById(weekId(openingWeek))?.scrollIntoView({ block: 'start' });
  }, [openingWeek]);
  useLayoutEffect(() => {
    if (reveal) {
      const row = document.getElementById(weekListDayId(reveal.date));
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    }
  }, [reveal]);

  // Keeps the focused day in view when focus moves to it from elsewhere, such as the grid.
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (listRef.current?.contains(document.activeElement) !== true) {
      document.getElementById(weekListDayId(focusDate))?.scrollIntoView({ block: 'nearest' });
    }
  }, [focusDate]);

  // A day whose row should take focus once the range has grown to render it.
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      document.getElementById(weekListDayId(pendingFocus.current))?.focus();
      pendingFocus.current = null;
    }
  });
  const moveFocus = useCallback(
    (date: string) => {
      const row = document.getElementById(weekListDayId(date));
      if (row) {
        row.focus();
      } else if (date >= bounds.first && date <= addDays(bounds.last, 6)) {
        pendingFocus.current = date;
        setRange((current) => including(current, mondayOfDate(date), bounds));
      }
    },
    [bounds],
  );

  const [editing, setEditing] = useState<{ monday: string; anchor: Anchor } | null>(null);
  const editNote = useCallback((monday: string, anchor: Anchor) => setEditing({ monday, anchor }), []);
  const editingWeek = editing && derived.weeks.find((week) => week.monday === editing.monday);

  const currentYear = Number(today.slice(0, 4));
  return (
    <div
      ref={listRef}
      {...stylex.props(styles.list)}
      onScroll={(e) => {
        const element = e.currentTarget;
        if (element.scrollTop < EDGE && range.first > bounds.first) {
          // Rendering the added weeks synchronously lets the scroll position move down by their height
          // before the next frame, so the weeks in view stay put.
          const fromBottom = element.scrollHeight - element.scrollTop;
          flushSync(() =>
            setRange(clampRange({ first: addWeeks(range.first, -CHUNK), count: range.count + CHUNK }, bounds)),
          );
          element.scrollTop = element.scrollHeight - fromBottom;
        } else if (
          element.scrollHeight - element.scrollTop - element.clientHeight < EDGE &&
          addWeeks(range.first, range.count - 1) < bounds.last
        ) {
          flushSync(() => setRange(clampRange({ first: range.first, count: range.count + CHUNK }, bounds)));
        }
      }}
    >
      {derived.weeks.map((week) => (
        <WeekSection
          key={week.key}
          week={week}
          choices={choices}
          today={today}
          showYear={Number(week.monday.slice(0, 4)) !== currentYear}
          focusDate={week.days.some((day) => day.date === focusDate) ? focusDate : null}
          onFocusDay={onFocusDay}
          onMoveFocus={moveFocus}
          onOpenDay={onOpenDay}
          onEditNote={editNote}
        />
      ))}
      {editing && editingWeek && (
        <WeekNoteSheet week={editingWeek} anchor={editing.anchor} send={send} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

interface WeekNoteSheetProps {
  week: WeekView;
  anchor: Anchor;
  send: (bodies: readonly ActionBody[]) => void;
  onClose: () => void;
}

/** Edits a week's note, committing it when the field loses focus or the sheet closes. */
function WeekNoteSheet({ week, anchor, send, onClose }: WeekNoteSheetProps) {
  const draft = useDraft(week.notes, (body) =>
    send([{ name: 'setNote', version: 1, args: { scope: 'week', date: week.monday, body } }]),
  );
  const title = `Week ${week.number} note`;
  return (
    <AnchoredPopover anchor={anchor} width={320} label={title} kind="dialog" onClose={onClose}>
      <div {...stylex.props(styles.noteSheet)}>
        <div {...stylex.props(styles.noteHeader)}>
          <span {...stylex.props(styles.noteTitle)}>{title}</span>
          <button
            type="button"
            {...stylex.props(styles.done)}
            onClick={() => {
              // iOS doesn't move focus to a tapped button, so the field is blurred here to commit the draft.
              const focused = document.activeElement;
              if (focused instanceof HTMLElement) {
                focused.blur();
              }
              onClose();
            }}
          >
            Done
          </button>
        </div>
        <textarea
          aria-label={title}
          data-initial-focus=""
          {...stylex.props(styles.noteField)}
          {...draft}
          // The sheet focuses the field when it opens; the caret starts after the note so typing adds to it.
          onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        />
      </div>
    </AnchoredPopover>
  );
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addWeeks(monday: string, weeks: number): string {
  return isoDate(new Date(Date.parse(`${monday}T00:00:00Z`) + weeks * WEEK_MS));
}

function mondayOfDate(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return isoDate(new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS));
}

function weeksBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / WEEK_MS);
}

/** `range` trimmed to the weeks from `bounds.first` through `bounds.last`. */
function clampRange(range: Range, bounds: { first: string; last: string }): Range {
  const first = range.first < bounds.first ? bounds.first : range.first;
  const last = addWeeks(range.first, range.count - 1);
  const count = weeksBetween(first, last > bounds.last ? bounds.last : last) + 1;
  return { first, count: Math.max(count, 1) };
}

/** `range` grown to reach the week of `monday` with a few weeks to spare, or `range` itself if it already does. */
function including(range: Range, monday: string, bounds: { first: string; last: string }): Range {
  const last = addWeeks(range.first, range.count - 1);
  if (monday >= range.first && monday <= last) {
    return range;
  }
  const first = monday < range.first ? addWeeks(monday, -WEEKS_BEFORE) : range.first;
  const end = monday > last ? addWeeks(monday, WEEKS_AFTER) : last;
  return clampRange({ first, count: weeksBetween(first, end) + 1 }, bounds);
}

function weekId(monday: string): string {
  return `week-list-week-${monday}`;
}

interface WeekSectionProps {
  week: WeekView;
  choices: TypeChoices;
  today: string;
  showYear: boolean;
  /** The focused day, if it's in this week. */
  focusDate: string | null;
  onFocusDay: (date: string) => void;
  onMoveFocus: (date: string) => void;
  onOpenDay: (date: string) => void;
  onEditNote: (monday: string, anchor: Anchor) => void;
}

const WeekSection = memo(function WeekSection({
  week,
  choices,
  today,
  showYear,
  focusDate,
  onFocusDay,
  onMoveFocus,
  onOpenDay,
  onEditNote,
}: WeekSectionProps) {
  const range = `${shortDate(week.days[0].date)} – ${shortDate(week.days[6].date, week.days[0].date)}`;
  return (
    <section id={weekId(week.monday)} aria-label={`Week ${week.number}`} {...stylex.props(styles.week)}>
      <h2 {...stylex.props(styles.weekHeader)}>
        <span {...stylex.props(styles.weekTitle)}>Week {week.number}</span>
        <span {...stylex.props(styles.range)}>
          {range}
          {showYear && `, ${week.monday.slice(0, 4)}`}
        </span>
        <span {...stylex.props(styles.total)}>
          <span {...stylex.props(styles.sigma)}>Σ</span>
          {formatDistance(week.totalMiles)}
        </span>
      </h2>
      {DAY_INDEXES.map((index) => (
        <DayRow
          key={index}
          day={week.days[index]}
          weekday={WEEKDAYS[index]}
          choices={choices}
          today={today}
          focused={week.days[index].date === focusDate}
          onFocus={() => onFocusDay(week.days[index].date)}
          onKeyDown={(e) => {
            const step = e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ? 0 : (ROW_STEPS[e.key] ?? 0);
            if (step !== 0) {
              e.preventDefault();
              onMoveFocus(addDays(week.days[index].date, step));
            }
          }}
          onOpen={() => onOpenDay(week.days[index].date)}
        />
      ))}
      <button
        type="button"
        aria-haspopup="dialog"
        {...stylex.props(week.notes === '' ? styles.addNote : styles.weekNote)}
        onClick={(e) => onEditNote(week.monday, anchorTo(e.currentTarget))}
      >
        {week.notes === '' ? 'Add week note' : week.notes}
      </button>
    </section>
  );
});

interface DayRowProps {
  day: DayView;
  weekday: string;
  choices: TypeChoices;
  today: string;
  focused: boolean;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onOpen: () => void;
}

/** One day: its workout type, description, and distance, marked as the grid marks notes, skips, and deviations. */
function DayRow({ day, weekday, choices, today, focused, onFocus, onKeyDown, onOpen }: DayRowProps) {
  const type = isVisibleType(choices, day.typeId) ? choices.byId.get(day.typeId) : undefined;
  const sportName = day.sport !== null && day.sport !== 'run' ? SPORT_NAMES[day.sport] : null;
  const others = day.sessions.length - 1;
  return (
    <button
      type="button"
      id={weekListDayId(day.date)}
      {...stylex.props(
        styles.day,
        day.date < today && styles.past,
        day.date === today && styles.today,
        day.skipped && styles.skipped,
        focused && styles.focused,
      )}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onClick={onOpen}
    >
      <span {...stylex.props(styles.date)}>
        <span {...stylex.props(styles.weekday)}>{weekday}</span>
        <span {...stylex.props(styles.dayOfMonth)}>{Number(day.date.slice(8))}</span>
      </span>
      <span {...stylex.props(styles.middle)}>
        {(type !== undefined || sportName !== null || others > 0) && (
          <span {...stylex.props(styles.tags)}>
            {type !== undefined && day.sport === 'run' && (
              <span {...stylex.props(styles.chip, dynamic.chip(typeColor(type)), day.skipped && styles.struck)}>
                {type.name}
              </span>
            )}
            {sportName !== null && (
              <span {...stylex.props(styles.chip, day.skipped && styles.struck)}>{sportName}</span>
            )}
            {others > 0 && <span {...stylex.props(styles.badge)}>+{others}</span>}
          </span>
        )}
        {day.description !== '' && <span {...stylex.props(styles.description)}>{day.description}</span>}
      </span>
      {day.miles !== null && (
        <span
          {...stylex.props(
            styles.miles,
            day.deviations.length > 0 && styles.deviation,
            day.allRunsSkipped && styles.skippedMiles,
          )}
        >
          {day.runCount > 1 && <span {...stylex.props(styles.sigma)}>Σ</span>}
          {formatDistance(day.miles)}
        </span>
      )}
      {day.hasNotes && <span aria-hidden="true" {...stylex.props(styles.corner)} />}
    </button>
  );
}

/** Formats a YYYY-MM-DD date as "Dec 14", or as just the day of the month when `sameMonthAs` shares its month. */
function shortDate(date: string, sameMonthAs?: string): string {
  const day = Number(date.slice(8));
  return sameMonthAs?.slice(0, 7) === date.slice(0, 7) ? String(day) : `${MONTHS[Number(date.slice(5, 7)) - 1]} ${day}`;
}

const styles = stylex.create({
  list: {
    flexGrow: 1,
    alignSelf: 'stretch',
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'flex',
    flexDirection: 'column',
    gap: '1.1rem',
    padding: '0.75rem 0.75rem 1.5rem',
    backgroundColor: '#f8f9fa',
  },
  week: {
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    scrollMarginTop: '0.75rem',
  },
  weekHeader: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '0.5rem',
    margin: 0,
    padding: '0 0.25rem 0.25rem',
    fontSize: '13px',
    fontWeight: 400,
  },
  weekTitle: { fontSize: '20px', fontWeight: 700 },
  range: { flexGrow: 1, color: '#5f6368' },
  total: { fontSize: '17px', fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
  sigma: { marginRight: '0.2rem', fontSize: '12px', fontWeight: 400, color: '#9aa0a6' },
  day: {
    position: 'relative',
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    gap: '0.625rem',
    minHeight: '3.5rem',
    padding: '0.5rem 0.75rem 0.5rem 0.625rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#e1e3e1',
    borderRadius: '10px',
    font: 'inherit',
    textAlign: 'left',
    color: 'inherit',
    backgroundColor: '#fff',
    cursor: 'pointer',
    WebkitTapHighlightColor: 'transparent',
  },
  past: { opacity: 0.7 },
  today: { borderColor: '#1a73e8', boxShadow: 'inset 0 0 0 1px #1a73e8' },
  // The grid's tint for the focused day, over the row's white background.
  focused: { backgroundColor: '#e8f0fe' },
  skipped: { opacity: 0.45 },
  date: { flexShrink: 0, width: '2.4rem', display: 'flex', flexDirection: 'column', alignItems: 'center' },
  weekday: { fontSize: '11px', color: '#5f6368' },
  dayOfMonth: { fontSize: '18px', fontWeight: 600 },
  middle: { flexGrow: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.2rem' },
  tags: { display: 'flex', alignItems: 'center', gap: '0.375rem' },
  chip: {
    padding: '1px 7px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 600,
    letterSpacing: '0.02em',
    textTransform: 'uppercase',
    backgroundColor: '#f1f3f4',
  },
  struck: { textDecorationLine: 'line-through' },
  badge: {
    padding: '0 4px',
    borderRadius: '3px',
    fontSize: '11px',
    color: '#3c4043',
    backgroundColor: 'rgba(0, 0, 0, 0.09)',
  },
  description: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '13px',
    color: '#3c4043',
  },
  miles: { flexShrink: 0, fontSize: '17px', fontVariantNumeric: 'tabular-nums' },
  deviation: { color: '#b06000' },
  skippedMiles: { color: '#9aa0a6', textDecorationLine: 'line-through' },
  corner: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    borderLeftWidth: '8px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    borderTopWidth: '8px',
    borderTopStyle: 'solid',
    borderTopColor: '#202124',
  },
  weekNote: {
    margin: '0.125rem 0 0',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    padding: '0.625rem 0.75rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#e1e3e1',
    borderRadius: '10px',
    fontSize: '13px',
    whiteSpace: 'pre-wrap',
    color: '#3c4043',
    backgroundColor: '#fff',
  },
  addNote: {
    alignSelf: 'flex-start',
    minHeight: '2.75rem',
    padding: '0 0.25rem',
    borderWidth: 0,
    font: 'inherit',
    fontSize: '13px',
    color: '#5f6368',
    backgroundColor: 'transparent',
    cursor: 'pointer',
  },
  noteSheet: { display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.25rem 1rem 0.5rem' },
  noteHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  noteTitle: { fontWeight: 600 },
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
  noteField: {
    boxSizing: 'border-box',
    width: '100%',
    height: '8rem',
    padding: '0.5rem 0.625rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '8px',
    // Below 16px, iOS zooms the page in when a field takes focus.
    font: 'inherit',
    fontSize: '16px',
    lineHeight: 1.4,
    resize: 'none',
    outline: { default: null, ':focus': '2px solid #1a73e8' },
    outlineOffset: { default: null, ':focus': '-1px' },
  },
});

const dynamic = stylex.create({
  chip: (color: string) => ({ backgroundColor: color }),
});
