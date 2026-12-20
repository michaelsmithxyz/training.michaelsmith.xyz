import { SPORTS, type ActionBody, type TrainingState } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';

import { AnchoredPopover, MenuButton, styles as controls, type Anchor, type MenuItem } from './controls.tsx';
import { SPORT_NAMES, dayViewOn, type DayView, type SessionView, type TypeChoices } from './view.ts';

interface SessionMenuProps {
  state: TrainingState;
  day: DayView;
  /** The session the menu acts on; null on a day without sessions. */
  view: SessionView | null;
  anchor: Anchor;
  /**
   * `cell` is the grid's right-click menu, acting on the day's first session; `inspector` is the
   * inspector's More menu, acting on the selected session.
   */
  variant: 'cell' | 'inspector';
  choices: TypeChoices;
  send: (bodies: readonly ActionBody[]) => void;
  newSessionId: () => string;
  onOpenInspector: (date: string, sessionId: string | null) => void;
  onClose: () => void;
}

const WIDTH = 230;

/** The actions on a session that the grid's cells don't offer, in a popover menu. */
export function SessionMenu(props: SessionMenuProps) {
  const { day, view, anchor, variant, choices, send, onOpenInspector, onClose } = props;
  const [moving, setMoving] = useState(false);
  const label = `${variant === 'cell' ? 'Day' : 'Session'} actions`;

  if (moving && view) {
    return (
      <AnchoredPopover anchor={anchor} width={WIDTH} label="Move session" kind="dialog" onClose={onClose}>
        <MoveForm {...props} view={view} />
      </AnchoredPopover>
    );
  }

  const session = view?.session;
  const act = (bodies: readonly ActionBody[]) => () => {
    send(bodies);
    onClose();
  };
  const addSession = () => {
    const id = props.newSessionId();
    send([
      {
        name: 'createSession',
        version: 1,
        args: { id, date: day.date, position: day.nextPosition, planned: { typeId: choices.blankId } },
      },
    ]);
    onOpenInspector(day.date, id);
    onClose();
  };
  const skip: MenuItem = {
    label: session?.skipped === true ? 'Mark not skipped' : 'Mark skipped',
    disabled: !session,
    onSelect: act(
      session ? [{ name: 'patchSession', version: 1, args: { id: session.id, skipped: !session.skipped } }] : [],
    ),
  };
  const backToPlan: MenuItem = {
    label: 'Back to plan',
    disabled: !view?.actual,
    onSelect: act(
      session ? [{ name: 'deleteDetail', version: 1, args: { sessionId: session.id, kind: 'actual' } }] : [],
    ),
  };
  const move: MenuItem = { label: 'Move to another day…', disabled: !session, onSelect: () => setMoving(true) };
  const remove: MenuItem = {
    label: 'Delete session',
    disabled: !session,
    danger: true,
    separated: true,
    onSelect: act(session ? [{ name: 'deleteSession', version: 1, args: { id: session.id } }] : []),
  };

  const items: MenuItem[] =
    variant === 'cell'
      ? [
          {
            label: 'Open in inspector',
            onSelect: () => {
              onOpenInspector(day.date, null);
              onClose();
            },
          },
          { label: 'Add session', onSelect: addSession },
          skip,
          backToPlan,
          move,
          remove,
        ]
      : [
          { label: 'Add another session', onSelect: addSession },
          ...SPORTS.filter((sport) => session !== undefined && sport !== session.sport).map((sport): MenuItem => ({
            label: `Change to ${SPORT_NAMES[sport].toLowerCase()}`,
            onSelect: act(session ? [{ name: 'patchSession', version: 1, args: { id: session.id, sport } }] : []),
          })),
          ...(session !== undefined && day.sessions[0]?.session !== session
            ? [
                {
                  label: 'Show first in the grid',
                  onSelect: act([
                    { name: 'moveSession', version: 1, args: { id: session.id, target: { firstOn: day.date } } },
                  ]),
                },
              ]
            : []),
          move,
          remove,
        ];

  return (
    <AnchoredPopover anchor={anchor} width={WIDTH} label={label} kind="menu" onClose={onClose}>
      {items.map((item, i) => (
        <MenuButton key={item.label} item={item} first={i === 0} />
      ))}
    </AnchoredPopover>
  );
}

/** Picks a day and moves the session to the end of it. */
function MoveForm({ state, day, view, send, onOpenInspector, onClose }: SessionMenuProps & { view: SessionView }) {
  const [date, setDate] = useState(day.date);
  return (
    <form
      {...stylex.props(styles.form)}
      onSubmit={(e) => {
        e.preventDefault();
        if (date === '' || date === day.date) {
          onClose();
          return;
        }
        const last = dayViewOn(state, date).sessions.at(-1)?.session.id;
        send([
          {
            name: 'moveSession',
            version: 1,
            args: { id: view.session.id, target: last === undefined ? { firstOn: date } : { after: last } },
          },
        ]);
        onOpenInspector(date, view.session.id);
        onClose();
      }}
    >
      <label {...stylex.props(controls.field)}>
        Move to
        <input
          type="date"
          required
          // The form replaces the menu that had focus.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          value={date}
          {...stylex.props(controls.control)}
          onChange={(e) => setDate(e.currentTarget.value)}
        />
      </label>
      <button type="submit" {...stylex.props(styles.submit)}>
        Move
      </button>
    </form>
  );
}

const styles = stylex.create({
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.6rem',
    padding: '0.4rem 0.75rem 0.6rem',
  },
  submit: {
    alignSelf: 'flex-end',
    minHeight: { default: '2rem', '@media (pointer: coarse)': '2.75rem' },
    padding: '0 1rem',
    borderWidth: 0,
    borderRadius: '4px',
    font: 'inherit',
    color: '#fff',
    backgroundColor: { default: '#0b57d0', ':hover': '#0842a0' },
    cursor: 'pointer',
  },
});
