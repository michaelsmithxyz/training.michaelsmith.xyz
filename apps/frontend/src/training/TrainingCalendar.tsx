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
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';

import { CommandPalette, type PaletteCommand } from './CommandPalette.tsx';
import {
  Icon,
  IconButton,
  anchorAt,
  anchorTo,
  styles as controls,
  icons,
  useDraft,
  useIsPhone,
  type Anchor,
} from './controls.tsx';
import { DayInspector } from './DayInspector.tsx';
import { NotesPopover } from './NotesPopover.tsx';
import { SessionMenu } from './SessionMenu.tsx';
import { TypePicker } from './TypePicker.tsx';
import {
  DAY_INDEXES,
  SPORT_NAMES,
  dayEditActions,
  dayViewOn,
  isVisibleType,
  longDate,
  typeChoices,
  typeColor,
  weekSessionNotes,
  yearsWithData,
  yearWeeks,
  type DayEdit,
  type DayView,
  type TypeChoices,
  type WeekView,
} from './view.ts';
import { WeekList } from './WeekList.tsx';
import { WorkoutTypesPanel } from './WorkoutTypesPanel.tsx';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

interface TrainingCalendarProps {
  state: TrainingState;
  /**
   * Receives the actions for each edit, in order. Must be stable across renders (such as a
   * `useReducer` dispatch) so unchanged weeks skip re-rendering.
   */
  dispatch: Dispatch<readonly Action[]>;
}

/** The day the inspector, notes popover, and palette commands act on. */
interface Focus {
  readonly date: string;
  /** The session the inspector shows; the day's first session when null. */
  readonly sessionId: string | null;
}

/** What a day cell can open, passed to every week; each function keeps its identity across renders. */
interface CellHandlers {
  focusDay: (date: string) => void;
  openInspector: (date: string, sessionId: string | null) => void;
  openNotes: (date: string, anchor: Anchor) => void;
  openMenu: (date: string, anchor: Anchor) => void;
  /** Opens the day's first session in the inspector. */
  openDay: (date: string) => void;
}

/**
 * Editable weekly training calendar laid out like the training-log spreadsheet: a tab per ISO
 * year, then one three-row block per ISO week of the selected year with a notes column. Each day
 * shows its first session. A side panel shows a list of weeks, a day in full, or the workout types,
 * and ⌘K opens a palette to go to a day or run a command. Opens on the current week. On a phone it
 * opens on the list of weeks instead, with the grid a tab away, and the side panel opens as a bottom sheet.
 */
export function TrainingCalendar({ state, dispatch }: TrainingCalendarProps) {
  const [today] = useState(localToday);
  const currentYear = isoWeekOf(new Date(`${today}T00:00:00Z`)).year;
  const [year, setYear] = useState(currentYear);
  const years = useMemo(() => tabYears(yearsWithData(state), currentYear), [state, currentYear]);
  const choices = useMemo(() => typeChoices(state.workoutTypes), [state.workoutTypes]);
  const [focus, setFocus] = useState<Focus>({ date: today, sessionId: null });
  // On a desktop, 'list' is the week list in the side panel, from which a day opens as 'day'.
  const [panel, setPanel] = useState<'list' | 'day' | 'types' | null>(null);
  const [notes, setNotes] = useState<{ date: string; anchor: Anchor } | null>(null);
  const [menu, setMenu] = useState<{ date: string; anchor: Anchor } | null>(null);
  const [palette, setPalette] = useState(false);
  const phone = useIsPhone();
  const [phoneView, setPhoneView] = useState<'week' | 'calendar'>('week');
  const showList = phone && phoneView === 'week';
  // A day for the week list to scroll to and focus, set by jumping to a day while the list shows or by
  // going back to the list from that day.
  const [listReveal, setListReveal] = useState<{ date: string } | null>(null);
  // A day to scroll to and focus once a jump's year tab has rendered.
  const pendingScroll = useRef<string | null>(null);

  // Derived from the previous render's weeks so that unchanged weeks keep their objects.
  // While the phone's week list shows, the grid's weeks wait until the grid is shown again.
  let [derived, setDerived] = useState(() => ({
    state: showList ? null : state,
    year,
    weeks: showList ? [] : yearWeeks(state, year, []),
  }));
  if (!showList && (derived.state !== state || derived.year !== year)) {
    derived = { state, year, weeks: yearWeeks(state, year, derived.weeks) };
    setDerived(derived);
  }

  const send = useCallback(
    (bodies: readonly ActionBody[]) => {
      if (bodies.length > 0) {
        dispatch(stamp(bodies));
      }
    },
    [dispatch],
  );
  const cells = useMemo<CellHandlers>(
    () => ({
      focusDay: (date) => setFocus((current) => (current.date === date ? current : { date, sessionId: null })),
      openInspector: (date, sessionId) => {
        setFocus({ date, sessionId });
        setPanel('day');
      },
      openNotes: (date, anchor) => {
        setFocus((current) => (current.date === date ? current : { date, sessionId: null }));
        setNotes({ date, anchor });
      },
      openMenu: (date, anchor) => {
        setFocus((current) => (current.date === date ? current : { date, sessionId: null }));
        setMenu({ date, anchor });
      },
      openDay: (date) => {
        setFocus({ date, sessionId: null });
        setPanel('day');
      },
    }),
    [],
  );

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useLayoutEffect(() => {
    document.getElementById(dayCellId(today))?.scrollIntoView({ block: 'center' });
  }, [today]);

  useEffect(() => {
    if (pendingScroll.current === null) {
      return;
    }
    const cell = document.getElementById(dayCellId(pendingScroll.current));
    pendingScroll.current = null;
    cell?.scrollIntoView({ block: 'center' });
    cell?.focus({ preventScroll: true });
  });

  const jump = (date: string) => {
    if (showList) {
      setListReveal({ date });
      cells.openDay(date);
      return;
    }
    if (panel === 'list') {
      setListReveal({ date });
    }
    pendingScroll.current = date;
    setYear(isoWeekOf(new Date(`${date}T00:00:00Z`)).year);
    setFocus({ date, sessionId: null });
  };
  const highlightDate = panel === 'day' || notes || menu ? focus.date : null;
  const sidebarOpen = panel === 'day' || panel === 'list';
  const currentMonday = derived.weeks.find((week) => week.days.some((day) => day.date === today))?.monday ?? null;

  return (
    <div {...stylex.props(styles.root, phone && styles.phoneRoot)}>
      {!showList && (
        <div {...stylex.props(styles.toolbar)}>
          <div {...stylex.props(styles.tabs)} role="tablist" aria-label="Year">
            {years.map((tabYear) => (
              <button
                key={tabYear}
                type="button"
                role="tab"
                id={`training-year-tab-${tabYear}`}
                ref={tabYear === year ? revealTab : undefined}
                aria-selected={tabYear === year}
                aria-controls="training-year-panel"
                {...stylex.props(styles.tab, tabYear === year && styles.selectedTab)}
                onClick={() => setYear(tabYear)}
              >
                {tabYear}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label="Go to a day or run a command"
            title="Go to a day or run a command (⌘K)"
            {...stylex.props(styles.toolButton)}
            onClick={() => setPalette(true)}
          >
            <Icon>{icons.search}</Icon>
            <kbd {...stylex.props(styles.kbd)}>⌘K</kbd>
          </button>
          <button
            type="button"
            aria-label={phone ? 'Day inspector' : 'Weeks'}
            title={phone ? 'Day inspector (⌥↵)' : 'Weeks'}
            aria-pressed={sidebarOpen}
            {...stylex.props(styles.toolButton, sidebarOpen && styles.selectedTab)}
            onClick={() => {
              if (sidebarOpen) {
                setPanel(null);
              } else if (phone) {
                cells.openInspector(focus.date, focus.sessionId);
              } else {
                setListReveal(null);
                setPanel('list');
              }
            }}
          >
            <Icon>{icons.inspector}</Icon>
          </button>
          <button
            type="button"
            aria-label="Workout types"
            title="Workout types"
            aria-pressed={panel === 'types'}
            {...stylex.props(styles.toolButton, panel === 'types' && styles.selectedTab)}
            onClick={() => setPanel(panel === 'types' ? null : 'types')}
          >
            <Icon>{icons.settings}</Icon>
          </button>
        </div>
      )}
      <div {...stylex.props(styles.body, phone && styles.phoneBody)}>
        {showList ? (
          <WeekList
            state={state}
            choices={choices}
            today={today}
            years={years}
            reveal={listReveal}
            send={send}
            onOpenDay={cells.openDay}
          />
        ) : (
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
              <WeekBlock
                key={week.key}
                week={week}
                choices={choices}
                send={send}
                cells={cells}
                phone={phone}
                isCurrent={week.monday === currentMonday}
                highlightDate={
                  highlightDate !== null && week.days.some((day) => day.date === highlightDate) ? highlightDate : null
                }
              />
            ))}
          </div>
        )}
        {panel && !phone && <div {...stylex.props(styles.panelSpace)} />}
        {panel && phone && (
          // The sheet's backdrop; pressing it closes the sheet, as Done and Escape do.
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
          <div {...stylex.props(styles.backdrop)} onClick={() => setPanel(null)} />
        )}
        {panel && (
          <aside
            {...stylex.props(styles.aside, panel === 'list' && styles.listAside)}
            data-sheet={phone ? '' : undefined}
            aria-label={panel === 'list' ? 'Weeks' : panel === 'day' ? longDate(focus.date) : 'Workout types'}
          >
            {panel === 'list' ? (
              <>
                <div {...stylex.props(controls.panelHeader, styles.listHeader)}>
                  <IconButton label="Close weeks" onClick={() => setPanel(null)}>
                    <Icon>{icons.close}</Icon>
                  </IconButton>
                </div>
                <WeekList
                  state={state}
                  choices={choices}
                  today={today}
                  years={years}
                  reveal={listReveal}
                  send={send}
                  onOpenDay={cells.openDay}
                />
              </>
            ) : panel === 'day' ? (
              <DayInspector
                key={focus.date}
                state={state}
                date={focus.date}
                sessionId={focus.sessionId}
                choices={choices}
                send={send}
                newSessionId={uuidv7}
                onSelect={(date, sessionId) => setFocus({ date, sessionId })}
                onBack={
                  phone
                    ? undefined
                    : () => {
                        setListReveal({ date: focus.date });
                        setPanel('list');
                      }
                }
                onClose={() => setPanel(null)}
              />
            ) : (
              <WorkoutTypesPanel state={state} send={send} newTypeId={uuidv7} onClose={() => setPanel(null)} />
            )}
          </aside>
        )}
      </div>

      {phone && (
        <nav aria-label="Views" {...stylex.props(styles.tabBar)}>
          <button
            type="button"
            aria-pressed={phoneView === 'week'}
            {...stylex.props(styles.tabBarButton, phoneView === 'week' && styles.tabBarSelected)}
            onClick={() => {
              setPhoneView('week');
              setListReveal(null);
            }}
          >
            <TabIcon d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
            Week
          </button>
          <button
            type="button"
            aria-pressed={phoneView === 'calendar'}
            {...stylex.props(styles.tabBarButton, phoneView === 'calendar' && styles.tabBarSelected)}
            onClick={() => {
              setPhoneView('calendar');
              pendingScroll.current = today;
              setYear(currentYear);
            }}
          >
            <TabIcon d="M4 5h16v15H4zM4 10h16M9 5v15M14 5v15" />
            Calendar
          </button>
          <button type="button" {...stylex.props(styles.tabBarButton)} onClick={() => setPalette(true)}>
            <TabIcon d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
            Go to day
          </button>
        </nav>
      )}
      {notes && (
        <NotesPopover
          day={dayViewOn(state, notes.date)}
          anchor={notes.anchor}
          choices={choices}
          send={send}
          onClose={() => setNotes(null)}
        />
      )}
      {menu && (
        <SessionMenu
          state={state}
          day={dayViewOn(state, menu.date)}
          view={dayViewOn(state, menu.date).sessions[0] ?? null}
          anchor={menu.anchor}
          variant="cell"
          choices={choices}
          send={send}
          newSessionId={uuidv7}
          onOpenInspector={cells.openInspector}
          onClose={() => setMenu(null)}
        />
      )}
      {palette && (
        <CommandPalette
          today={today}
          commands={paletteCommands(dayViewOn(state, focus.date), choices, send, {
            openInspector: () => cells.openInspector(focus.date, null),
            openTypes: () => setPanel('types'),
          })}
          onJump={jump}
          onClose={() => setPalette(false)}
        />
      )}
    </div>
  );
}

function TabIcon({ d }: { d: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/** Scrolls the selected year tab into view, since the tabs scroll sideways when they don't fit on a phone. */
function revealTab(tab: HTMLButtonElement | null) {
  tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Today in the device's time zone, as YYYY-MM-DD. */
function localToday(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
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

function paletteCommands(
  day: DayView,
  choices: TypeChoices,
  send: (bodies: readonly ActionBody[]) => void,
  open: { openInspector: () => void; openTypes: () => void },
): PaletteCommand[] {
  const group = longDate(day.date);
  const first = day.sessions[0];
  return [
    { group, label: 'Open in inspector', run: open.openInspector },
    {
      group,
      label: 'Add session',
      run: () => {
        send([
          {
            name: 'createSession',
            version: 1,
            args: { id: uuidv7(), date: day.date, position: day.nextPosition, planned: { typeId: choices.blankId } },
          },
        ]);
        open.openInspector();
      },
    },
    ...(first
      ? [
          {
            group,
            label: first.session.skipped ? 'Mark not skipped' : 'Mark skipped',
            run: () =>
              send([
                { name: 'patchSession', version: 1, args: { id: first.session.id, skipped: !first.session.skipped } },
              ]),
          },
        ]
      : []),
    ...(first?.actual
      ? [
          {
            group,
            label: 'Back to plan',
            run: () =>
              send([{ name: 'deleteDetail', version: 1, args: { sessionId: first.session.id, kind: 'actual' } }]),
          },
        ]
      : []),
    { group: 'Settings', label: 'Workout types', run: open.openTypes },
  ];
}

function dayCellId(date: string): string {
  return `training-day-${date}`;
}

interface WeekBlockProps {
  week: WeekView;
  choices: TypeChoices;
  send: (bodies: readonly ActionBody[]) => void;
  cells: CellHandlers;
  /** On a phone, every cell opens the day in the inspector rather than editing in place or opening a popover. */
  phone: boolean;
  isCurrent: boolean;
  /** The day in this week to outline as the one the inspector or a popover shows. */
  highlightDate: string | null;
}

const WeekBlock = memo(function WeekBlock({
  week,
  choices,
  send,
  cells,
  phone,
  isCurrent,
  highlightDate,
}: WeekBlockProps) {
  const label = `Week ${week.number}`;
  const editDay = (day: DayView, edit: DayEdit) => send(dayEditActions(day, edit, choices, uuidv7));
  const weekNotes = useDraft(week.notes, (body) =>
    send([{ name: 'setNote', version: 1, args: { scope: 'week', date: week.monday, body } }]),
  );
  const press = useLongPress(cells.openMenu);
  const sessionNotes = weekSessionNotes(week, choices);
  // The grid column of the highlighted day, after the label column; 1 when no day here is highlighted.
  const highlightColumn = week.days.findIndex((day) => day.date === highlightDate) + 2;
  // Handlers every cell of a day shares: focus tracking, the day menu, and ⌥↵ for the inspector.
  const dayProps = (day: DayView) => ({
    onFocus: () => cells.focusDay(day.date),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      cells.openMenu(day.date, anchorAt(e.pageX, e.pageY));
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.altKey) {
        e.preventDefault();
        cells.openInspector(day.date, null);
      }
    },
    ...(phone ? {} : press(day.date)),
  });
  const openNotes = (date: string, anchor: Anchor) =>
    phone ? cells.openInspector(date, null) : cells.openNotes(date, anchor);

  return (
    <div
      {...stylex.props(styles.week)}
      // A fieldset would bring its own legend and min-content sizing into the week's grid layout.
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="group"
      aria-label={`${label} (${week.key})${isCurrent ? ', current week' : ''}`}
    >
      <div {...stylex.props(styles.cell, styles.label, styles.upperRow, isCurrent && styles.currentWeek)}>{label}</div>
      {DAY_INDEXES.map((index) => {
        const day = week.days[index];
        return (
          <TypeCell
            key={index}
            day={day}
            label={`${label} ${DAY_NAMES[index]} workout`}
            choices={choices}
            dayProps={dayProps(day)}
            editable={!phone}
            onEdit={(typeId) => editDay(day, { field: 'typeId', value: typeId })}
            onOpenInspector={() => cells.openInspector(day.date, null)}
          />
        );
      })}
      <div {...stylex.props(styles.cell, styles.notesCell)}>
        <textarea
          aria-label={`${label} notes`}
          {...stylex.props(styles.weekNote, week.notes === '' && styles.emptyWeekNote)}
          {...weekNotes}
        />
        {sessionNotes.map((note) => (
          <button
            key={note.sessionId}
            type="button"
            aria-haspopup="dialog"
            aria-label={`${note.label} notes: ${note.notes}`}
            {...stylex.props(styles.sessionNote)}
            onClick={(e) => openNotes(note.date, anchorTo(e.currentTarget))}
          >
            <span {...stylex.props(styles.sessionNoteLabel)}>{note.label}:</span> {note.notes}
          </button>
        ))}
      </div>

      <div {...stylex.props(styles.cell, styles.label, styles.total, styles.upperRow)}>
        Σ {formatDistance(week.totalMiles)}
      </div>
      {DAY_INDEXES.map((index) => {
        const day = week.days[index];
        return (
          <DistanceCell
            key={index}
            day={day}
            label={`${label} ${DAY_NAMES[index]} distance`}
            dayProps={dayProps(day)}
            editable={!phone}
            onCommit={(miles) => editDay(day, { field: 'miles', value: miles })}
            onOpenInspector={() => cells.openInspector(day.date, null)}
          />
        );
      })}

      <div {...stylex.props(styles.cell, styles.label)}>{formatUsDate(new Date(`${week.monday}T00:00:00Z`))}</div>
      {DAY_INDEXES.map((index) => {
        const day = week.days[index];
        return (
          <button
            key={index}
            type="button"
            aria-haspopup="dialog"
            aria-label={`${label} ${DAY_NAMES[index]} note: ${day.description === '' ? 'none' : day.description}${day.hasNotes ? '. Has notes' : ''}`}
            {...stylex.props(styles.cell, styles.dayNote, day.sessions.length === 0 && styles.muted)}
            {...dayProps(day)}
            onClick={(e) => openNotes(day.date, anchorTo(e.currentTarget))}
          >
            <span {...stylex.props(styles.ellipsis)}>{day.description}</span>
            {day.hasNotes && <span {...stylex.props(styles.corner)} />}
          </button>
        );
      })}
      {highlightColumn > 1 && (
        <div aria-hidden="true" {...stylex.props(styles.highlight, dynamicStyles.column(highlightColumn))} />
      )}
    </div>
  );
});

/**
 * Opens the day menu when a touch or pen rests on a cell, since iOS fires no `contextmenu` event for
 * a long press. Returns the pointer handlers for one day's cells.
 */
function useLongPress(openMenu: (date: string, anchor: Anchor) => void) {
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancel = () => {
    if (press.current) {
      clearTimeout(press.current.timer);
      press.current = null;
    }
  };
  return (date: string) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        return;
      }
      cancel();
      const anchor = anchorAt(e.pageX, e.pageY);
      press.current = { timer: window.setTimeout(() => openMenu(date, anchor), 500), x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: PointerEvent) => {
      if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 10) {
        cancel();
      }
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
  });
}

type DayProps = Partial<ReturnType<ReturnType<typeof useLongPress>>> & {
  onFocus: () => void;
  onContextMenu: (e: MouseEvent) => void;
  onKeyDown: (e: KeyboardEvent) => void;
};

interface TypeCellProps {
  day: DayView;
  label: string;
  choices: TypeChoices;
  dayProps: DayProps;
  /** Whether a run's type is picked in place; otherwise the cell opens the inspector. */
  editable: boolean;
  onEdit: (typeId: string | null) => void;
  onOpenInspector: () => void;
}

/**
 * The day's workout type: a picker for a run or an empty day, or the sport's name for another sport,
 * which opens the inspector. When not `editable`, every day shows its type's name and opens the
 * inspector. A badge counts the day's other sessions.
 */
function TypeCell({ day, label, choices, dayProps, editable, onEdit, onOpenInspector }: TypeCellProps) {
  const typeId = isVisibleType(choices, day.typeId) ? day.typeId : null;
  const type = typeId === null ? undefined : choices.byId.get(typeId);
  const others = day.sessions.length - 1;
  const status = [day.skipped ? ', skipped' : '', others > 0 ? `, ${others + 1} sessions` : ''].join('');
  const name = day.sport === null || day.sport === 'run' ? (type?.name ?? '') : SPORT_NAMES[day.sport];
  return (
    <div
      {...stylex.props(
        styles.cell,
        styles.upperRow,
        styles.typeCell,
        day.sport === 'run' && typeId !== null && WORKOUT_STYLES.get(typeId),
        day.sport === 'run' && type && dynamicStyles.background(typeColor(type)),
        day.sport !== null && day.sport !== 'run' && styles.otherSport,
        day.skipped && styles.skipped,
      )}
    >
      {editable && (day.sport === null || day.sport === 'run') ? (
        <TypePicker
          typeId={day.typeId}
          choices={choices}
          xstyle={TYPE_BUTTON}
          id={dayCellId(day.date)}
          aria-label={`${label}${status}`}
          {...dayProps}
          onChange={onEdit}
        />
      ) : (
        <button
          type="button"
          id={dayCellId(day.date)}
          aria-label={`${label}: ${name === '' ? 'none' : name}${status}`}
          {...stylex.props(styles.fill, styles.workout)}
          {...dayProps}
          onClick={onOpenInspector}
        >
          {name}
        </button>
      )}
      {others > 0 && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          {...stylex.props(styles.badge)}
          onClick={onOpenInspector}
        >
          +{others}
        </button>
      )}
    </div>
  );
}

interface DistanceCellProps {
  day: DayView;
  label: string;
  dayProps: DayProps;
  /** Whether a day that can take a distance in place does; otherwise the cell opens the inspector. */
  editable: boolean;
  onCommit: (miles: number | null) => void;
  onOpenInspector: () => void;
}

/**
 * The day's distance. When `editable`, a day with one run (or none) edits it in place; a day with several runs shows
 * their total behind a small Σ, and a day led by another sport opens the inspector instead.
 */
function DistanceCell({ day, label, dayProps, editable, onCommit, onOpenInspector }: DistanceCellProps) {
  const inPlace = editable && (day.sessions.length === 0 || (day.sport === 'run' && day.runCount === 1));
  const deviation = day.deviations
    .map(({ plannedMiles, actualMiles }) =>
      plannedMiles === null
        ? `Ran ${formatDistance(actualMiles)}`
        : `Planned ${formatDistance(plannedMiles)}, ran ${formatDistance(actualMiles)}`,
    )
    .join('; ');
  const status = [
    day.allRunsSkipped ? 'skipped' : '',
    day.runCount > 1 ? `total of ${day.runCount} runs` : '',
    deviation,
  ]
    .filter((part) => part !== '')
    .map((part) => `, ${part}`)
    .join('');
  return (
    <div
      title={deviation || undefined}
      {...stylex.props(styles.cell, styles.upperRow, styles.distanceCell, day.allRunsSkipped && styles.skippedDistance)}
    >
      {inPlace ? (
        <DistanceInput label={`${label}${status}`} miles={day.miles} dayProps={dayProps} onCommit={onCommit} />
      ) : (
        <button
          type="button"
          aria-label={`${label}: ${day.miles === null ? 'none' : formatDistance(day.miles)}${status}`}
          {...stylex.props(styles.fill, styles.distance)}
          {...dayProps}
          onClick={onOpenInspector}
        >
          {day.runCount > 1 && <span {...stylex.props(styles.sigma)}>Σ</span>}
          {day.miles === null ? '' : formatDistance(day.miles)}
        </button>
      )}
      {day.deviations.length > 0 && <span {...stylex.props(styles.corner, styles.deviationCorner)} />}
    </div>
  );
}

interface DistanceInputProps {
  label: string;
  miles: number | null;
  dayProps: DayProps;
  onCommit: (miles: number | null) => void;
}

/**
 * Shows a distance as "6mi" and switches to the bare number while focused. Commits on blur or
 * Enter; Escape and unparseable text revert to the stored value.
 */
function DistanceInput({ label, miles, dayProps, onCommit }: DistanceInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  return (
    <input
      aria-label={label}
      {...stylex.props(styles.fill, styles.distance)}
      inputMode="decimal"
      value={draft ?? (miles === null ? '' : formatDistance(miles))}
      {...dayProps}
      onFocus={() => {
        dayProps.onFocus();
        setDraft(miles === null ? '' : String(miles));
      }}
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
        dayProps.onKeyDown(e);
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
const TOOLBAR_HEIGHT = '2.25rem';
const GRID_COLOR = '#e1e3e1';
const WEEK_LINE_COLOR = '#b4b7b5';
const FOCUS_RING = '2px solid #1a73e8';

const LABEL_COLUMN = '8rem';
const PANEL_WIDTH = '22.5rem';
const NARROW = '@media (max-width: 700px)';
const DAY_MIN = '6.5rem';
const NOTES_FR = 2.2;

// Shared by the header and every week. The weeks' content-visibility containment disables subgrid,
// so each row needs its own template; fixed track minimums keep the columns aligned across rows.
const COLUMNS = `${LABEL_COLUMN} repeat(7, minmax(${DAY_MIN}, 1fr)) minmax(14rem, ${NOTES_FR}fr)`;

// The width COLUMNS gives each day column, in terms of the root's container width. The notes column's
// minimum never binds before the day columns' minimum does.
const DAY_WIDTH = `max(${DAY_MIN}, (100cqi - ${LABEL_COLUMN}) / ${7 + NOTES_FR})`;

const styles = stylex.create({
  root: {
    containerType: 'inline-size',
    font: '14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#1f1f1f',
    backgroundColor: '#fff',
  },
  // On a desktop the toolbar stays at the top of the window, with the column header pinned below it. On a
  // phone the grid scrolls in its own box below the toolbar.
  toolbar: {
    position: { default: 'sticky', [NARROW]: 'static' },
    top: 0,
    zIndex: 4,
    boxSizing: 'border-box',
    height: TOOLBAR_HEIGHT,
    display: 'flex',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: WEEK_LINE_COLOR,
    backgroundColor: '#f8f9fa',
  },
  tabs: { display: 'flex', flexGrow: 1, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' },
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
  toolButton: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    minWidth: '2.75rem',
    justifyContent: 'center',
    padding: '0 0.9rem',
    borderWidth: 0,
    borderLeftWidth: '1px',
    borderStyle: 'solid',
    borderColor: GRID_COLOR,
    font: 'inherit',
    color: '#5f6368',
    backgroundColor: { default: 'transparent', ':hover': '#eef0f2' },
    cursor: 'pointer',
    outline: { default: null, ':focus-visible': FOCUS_RING },
    outlineOffset: { default: null, ':focus-visible': '-2px' },
  },
  kbd: {
    display: { default: null, [NARROW]: 'none' },
    padding: '0 0.25rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '3px',
    font: 'inherit',
    fontSize: '11px',
    backgroundColor: '#fff',
  },
  selectedTab: {
    color: '#0b57d0',
    fontWeight: 600,
    backgroundColor: '#e1e9f7',
  },
  body: { display: 'flex' },
  // The grid keeps the window's width whether or not the side panel is open, as a spreadsheet's
  // columns do. Below the columns' minimum widths the page itself scrolls horizontally, which keeps
  // the sticky header attached to the viewport.
  panel: { flexShrink: 0, width: '100cqi', minWidth: 'min-content' },
  // Lets the page scroll the grid's right edge out from under the fixed side panel.
  panelSpace: { flexShrink: 0, width: PANEL_WIDTH, display: { default: null, [NARROW]: 'none' } },
  // Fixed to the viewport so that scrolling a grid wider than the window can't carry it out of view. On a
  // phone it's a sheet along the bottom that stays above the keyboard.
  aside: {
    position: 'fixed',
    top: { default: 0, [NARROW]: 'auto' },
    right: 0,
    bottom: { default: 0, [NARROW]: 'var(--keyboard-inset, 0px)' },
    left: { default: null, [NARROW]: 0 },
    zIndex: 5,
    boxSizing: 'border-box',
    width: { default: PANEL_WIDTH, [NARROW]: 'auto' },
    maxHeight: { default: null, [NARROW]: 'calc(var(--viewport-height, 100dvh) - 2.5rem)' },
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    paddingBottom: { default: null, [NARROW]: 'env(safe-area-inset-bottom)' },
    borderWidth: 0,
    borderStyle: 'solid',
    borderColor: '#c4c7c5',
    borderLeftWidth: { default: '1px', [NARROW]: 0 },
    borderRadius: { default: 0, [NARROW]: '14px 14px 0 0' },
    backgroundColor: '#fff',
    boxShadow: { default: null, [NARROW]: '0 -6px 24px rgba(0, 0, 0, 0.18)' },
  },
  // The week list scrolls itself, so it can grow its range of weeks as it scrolls.
  listAside: { display: 'flex', flexDirection: 'column', overflowY: 'hidden' },
  listHeader: { flexShrink: 0, justifyContent: 'flex-end' },
  backdrop: { position: 'fixed', inset: 0, zIndex: 5, backgroundColor: 'rgba(0, 0, 0, 0.32)' },
  // On a phone the content scrolls in its own box between the toolbar and the tab bar, so a grid wider
  // than the screen can't widen the page and carry the tab bar off screen.
  phoneRoot: { display: 'flex', flexDirection: 'column', height: '100dvh' },
  // Top-aligned so the grid is as tall as its rows, which keeps its sticky header pinned all the way down.
  phoneBody: { flexGrow: 1, alignItems: 'flex-start', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' },
  tabBar: {
    flexShrink: 0,
    display: 'flex',
    padding: '0.25rem 0.5rem env(safe-area-inset-bottom)',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: GRID_COLOR,
    backgroundColor: '#fff',
  },
  tabBarButton: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '2px',
    minHeight: '3rem',
    padding: '0.3rem',
    borderWidth: 0,
    font: 'inherit',
    fontSize: '11px',
    color: '#5f6368',
    backgroundColor: 'transparent',
    WebkitTapHighlightColor: 'transparent',
  },
  tabBarSelected: { color: '#1a73e8' },
  calendarHeader: {
    position: 'sticky',
    top: { default: TOOLBAR_HEIGHT, [NARROW]: 0 },
    zIndex: 3,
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
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: COLUMNS,
    gridTemplateRows: `repeat(3, ${ROW_HEIGHT})`,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: WEEK_LINE_COLOR,
    // Lets the browser skip layout and paint for weeks scrolled out of view. Its paint containment
    // would clip the notes that a hovered or focused week shows over the week below, so those lift it.
    contentVisibility: { default: 'auto', ':hover': 'visible', ':focus-within': 'visible' },
    // A hovered week sits below a focused one, so that hovering the week under notes being edited
    // doesn't cover them.
    zIndex: { default: null, ':hover': 1, ':focus-within': 2 },
    containIntrinsicSize: `auto calc(3 * ${ROW_HEIGHT})`,
  },
  // Every cell is a grid item; the first two rows of a week draw their own bottom gridline and the
  // week's border closes the third.
  cell: {
    position: 'relative',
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
    userSelect: 'none',
    // Keeps a cell's content, such as a long description, from widening its column.
    contain: 'inline-size',
  },
  upperRow: { borderBottomWidth: '1px' },
  label: { display: 'flex', alignItems: 'center', fontSize: '1.05em' },
  currentWeek: { color: '#c5221f' },
  total: { fontWeight: 700, fontSize: '1.3em' },
  // The type and distance cells hold a control that fills them, so the control draws the focus ring.
  typeCell: { padding: 0, outline: null },
  distanceCell: { padding: 0, outline: null },
  fill: {
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    margin: 0,
    padding: '0 0.4rem',
    borderWidth: 0,
    borderRadius: 0,
    font: 'inherit',
    color: 'inherit',
    backgroundColor: 'transparent',
    outline: { default: null, ':focus': FOCUS_RING },
    outlineOffset: { default: null, ':focus': '-2px' },
  },
  workout: {
    appearance: 'none',
    textAlign: 'center',
    textAlignLast: 'center',
    fontVariantCaps: 'all-small-caps',
    cursor: 'pointer',
  },
  otherSport: { color: '#5f6368', backgroundColor: '#f1f3f4', fontSize: '1.05em' },
  skipped: { opacity: 0.45, textDecorationLine: 'line-through' },
  distance: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    textAlign: 'right',
    fontSize: '1.3em',
    cursor: 'text',
  },
  skippedDistance: { color: '#9aa0a6', textDecorationLine: 'line-through' },
  sigma: { marginRight: '0.2rem', fontSize: '11px', color: '#9aa0a6' },
  badge: {
    position: 'absolute',
    top: '2px',
    left: '3px',
    padding: '0 3px',
    borderWidth: 0,
    borderRadius: '3px',
    font: '10px/13px system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#3c4043',
    backgroundColor: 'rgba(0, 0, 0, 0.09)',
    cursor: 'pointer',
  },
  // A corner triangle, like a spreadsheet's note marker.
  corner: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    borderLeftWidth: '7px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    borderTopWidth: '7px',
    borderTopStyle: 'solid',
    borderTopColor: '#202124',
    pointerEvents: 'none',
  },
  deviationCorner: { borderTopColor: '#e8710a' },
  // Tints the three cells of the day the inspector or a popover shows, leaving the focus ring as the
  // only outline. Being absolutely positioned, it takes its grid area without moving the auto-placed
  // cells.
  highlight: {
    position: 'absolute',
    inset: 0,
    gridRow: '1 / span 3',
    zIndex: 1,
    backgroundColor: 'rgba(26, 115, 232, 0.1)',
    pointerEvents: 'none',
  },
  dayNote: {
    display: 'flex',
    alignItems: 'center',
    fontStyle: 'italic',
    fontSize: '0.9em',
    textAlign: 'left',
    cursor: 'pointer',
  },
  muted: { color: '#5f6368' },
  ellipsis: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  // The week note, then each session's notes. Notes longer than the week's three rows fade out at the
  // bottom; while hovered or focused, the cell grows to fit them, covering the weeks below rather than
  // resizing the row.
  notesCell: {
    gridColumn: 9,
    gridRow: '1 / span 3',
    alignSelf: 'start',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    height: { default: '100%', ':hover': 'auto', ':focus-within': 'auto' },
    minHeight: '100%',
    borderRightWidth: 0,
    padding: '0.3rem 0.4rem',
    overflow: 'hidden',
    lineHeight: 1.45,
    maskImage: {
      default: 'linear-gradient(to bottom, #000 calc(100% - 0.9rem), transparent)',
      ':hover': 'none',
      ':focus-within': 'none',
    },
    backgroundColor: { default: 'transparent', ':hover': '#fff', ':focus-within': '#fff' },
    boxShadow: {
      default: null,
      ':hover': '0 4px 12px rgba(0, 0, 0, 0.18)',
      ':focus-within': '0 4px 12px rgba(0, 0, 0, 0.18)',
    },
  },
  weekNote: {
    boxSizing: 'border-box',
    width: '100%',
    // Where field-sizing isn't supported, the note keeps two lines and scrolls.
    minHeight: '1.45em',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    resize: 'none',
    overflow: 'hidden',
    font: 'inherit',
    // Below 16px, iOS zooms the page in when a field takes focus.
    fontSize: { default: null, '@media (pointer: coarse)': '16px' },
    lineHeight: 'inherit',
    color: 'inherit',
    backgroundColor: 'transparent',
    outline: 'none',
    fieldSizing: 'content',
    userSelect: 'text',
  },
  // Without a week note, the field moves below the session notes and fills the rest of the cell, so
  // a click in the empty space starts one.
  emptyWeekNote: { order: 1, flexGrow: 1 },
  sessionNote: {
    display: 'block',
    width: '100%',
    padding: 0,
    borderWidth: 0,
    font: 'inherit',
    textAlign: 'left',
    whiteSpace: 'pre-wrap',
    color: 'inherit',
    backgroundColor: { default: 'transparent', ':hover': '#f1f3f4' },
    cursor: 'pointer',
    outline: { default: null, ':focus-visible': FOCUS_RING },
    outlineOffset: { default: null, ':focus-visible': '-2px' },
  },
  sessionNoteLabel: { fontVariantCaps: 'all-small-caps', color: '#5f6368' },
});

// Each font size scales the workout name to fit its cell: the cell's content box is the day width
// minus its horizontal padding and right border, divided by the name's width in ems. Those widths
// are measured in small caps in system-ui at 9px, plus about 4% for other fonts; small text needs
// the small-size measurement because macOS sets it with wider letter spacing.
const fitName = (nameWidth: number) => `min(1.2em, (${DAY_WIDTH} - 0.8rem - 1px) / ${nameWidth})`;

// Sizes each seeded type's name to fit its cell, keyed by type id.
const workoutStyles = stylex.create({
  threshold: { fontSize: fitName(5.6) },
  long: { fontSize: fitName(2.6) },
  speed: { fontSize: fitName(2.95) },
  specific: { fontSize: fitName(4.1) },
  'specific-speed': { fontSize: fitName(7.4) },
  'supportive-speed': { fontSize: fitName(9.05) },
  'specific-endurance': { fontSize: fitName(10.15) },
  'supportive-endurance': { fontSize: fitName(11.8) },
  base: { fontSize: fitName(2.4) },
  race: { fontSize: fitName(2.4) },
});

const WORKOUT_STYLES = new Map(Object.entries(workoutStyles));

const TYPE_BUTTON = [styles.fill, styles.workout];

const dynamicStyles = stylex.create({
  background: (color: string) => ({ backgroundColor: color }),
  // An absolutely positioned grid item with no end line would stretch to the grid's far edge.
  column: (column: number) => ({ gridColumn: `${column} / span 1` }),
});
