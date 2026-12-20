import type { ActionBody } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';

import { AnchoredPopover, TextField, type Anchor } from './controls.tsx';
import { longDate, sessionEditActions, sessionLabel, type DayView, type TypeChoices } from './view.ts';

interface NotesPopoverProps {
  day: DayView;
  anchor: Anchor;
  choices: TypeChoices;
  send: (bodies: readonly ActionBody[]) => void;
  onClose: () => void;
}

/** Edits everything written about a day: each session's description and notes, and the day note. */
export function NotesPopover({ day, anchor, choices, send, onClose }: NotesPopoverProps) {
  const title = `Notes · ${longDate(day.date)}`;
  const multiple = day.sessions.length > 1;
  return (
    <AnchoredPopover anchor={anchor} width={320} label={title} kind="dialog" onClose={onClose}>
      <div {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.title)}>{title}</div>
        {day.sessions.map((view, i) => (
          <section key={view.session.id} {...stylex.props(styles.session)} aria-label={sessionLabel(choices, view)}>
            {multiple && <div {...stylex.props(styles.sessionName)}>{sessionLabel(choices, view)}</div>}
            <TextField
              label="Description"
              placeholder="4×2400 threshold w/ 90″"
              italic
              initialFocus={i === 0}
              value={view.effective.description ?? ''}
              onCommit={(text) => send(sessionEditActions(view, { field: 'description', value: text }, choices))}
            />
            <TextField
              label="Notes and splits"
              multiline
              placeholder="4:21, 4:19, 4:22…"
              value={view.session.notes}
              onCommit={(text) =>
                send([{ name: 'patchSession', version: 1, args: { id: view.session.id, notes: text } }])
              }
            />
          </section>
        ))}
        <TextField
          label="Day note"
          placeholder="Travel, weather…"
          initialFocus={day.sessions.length === 0}
          value={day.dayNote}
          onCommit={(text) =>
            send([{ name: 'setNote', version: 1, args: { scope: 'day', date: day.date, body: text } }])
          }
        />
      </div>
    </AnchoredPopover>
  );
}

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.6rem',
    padding: '0.2rem 0.75rem 0.5rem',
  },
  title: { fontWeight: 600 },
  session: { display: 'flex', flexDirection: 'column', gap: '0.35rem' },
  sessionName: { fontVariantCaps: 'all-small-caps', fontSize: '14px', color: '#3c4043' },
});
