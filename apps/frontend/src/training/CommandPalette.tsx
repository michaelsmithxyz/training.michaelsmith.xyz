import { isoWeekOf } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useLayoutEffect, useRef, useState } from 'react';

import { Icon, icons } from './controls.tsx';
import { jumpTargets } from './jump.ts';
import { longDate } from './view.ts';

export interface PaletteCommand {
  readonly group: string;
  readonly label: string;
  readonly run: () => void;
}

interface CommandPaletteProps {
  /** Today as YYYY-MM-DD, which date queries are relative to. */
  today: string;
  commands: readonly PaletteCommand[];
  onJump: (date: string) => void;
  onClose: () => void;
}

interface Result {
  readonly group: string;
  readonly label: string;
  readonly hint: string;
  readonly run: () => void;
}

/**
 * A modal search box that goes to days ("today", "thu", "12/3", "week 52") and runs `commands`,
 * filtered by the query. Arrow keys pick a result and Enter runs it.
 */
export function CommandPalette({ today, commands, onJump, onClose }: CommandPaletteProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  const q = query.trim().toLowerCase();
  const jumps =
    q === ''
      ? [
          { label: 'Today', date: today },
          { label: 'This week', date: today },
        ]
      : jumpTargets(query, today);
  const results: Result[] = [
    ...jumps.map(({ label, date }) => ({
      group: 'Go to',
      label,
      hint: `${longDate(date)} · Week ${isoWeekOf(new Date(`${date}T00:00:00Z`)).week}`,
      run: () => onJump(date),
    })),
    ...commands
      .filter((command) => q === '' || `${command.group} ${command.label}`.toLowerCase().includes(q))
      .map(({ group, label, run }) => ({ group, label, hint: '', run })),
  ];
  const current = Math.min(active, results.length - 1);
  const run = (result: Result | undefined) => {
    if (result) {
      dialog.current?.close();
      result.run();
    }
  };

  return (
    // Escape closes the dialog from the keyboard; the click handler closes it on a click on its
    // backdrop, which lands on the dialog element itself.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
    <dialog
      ref={dialog}
      aria-label="Command palette"
      {...stylex.props(styles.dialog)}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          e.currentTarget.close();
        }
      }}
    >
      <div {...stylex.props(styles.search)}>
        <Icon>{icons.search}</Icon>
        <input
          autoFocus
          aria-label="Go to a day or run a command"
          placeholder="Today, thu, 12/3, week 52, add session…"
          {...stylex.props(styles.input)}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setActive((current + step + results.length) % results.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(results[current]);
            }
          }}
        />
      </div>
      <div {...stylex.props(styles.results)}>
        {results.length === 0 && <div {...stylex.props(styles.empty)}>No matches</div>}
        {results.map((result, i) => (
          <div key={`${result.group}/${result.label}`}>
            {result.group !== results[i - 1]?.group && <div {...stylex.props(styles.group)}>{result.group}</div>}
            <button
              type="button"
              {...stylex.props(styles.result, i === current && styles.activeResult)}
              onPointerMove={() => setActive(i)}
              onClick={() => run(result)}
            >
              <span>{result.label}</span>
              <span {...stylex.props(styles.hint)}>{result.hint}</span>
            </button>
          </div>
        ))}
      </div>
    </dialog>
  );
}

const styles = stylex.create({
  dialog: {
    boxSizing: 'border-box',
    width: 'min(560px, calc(100vw - 24px))',
    marginTop: '10vh',
    padding: 0,
    borderWidth: 0,
    borderRadius: '8px',
    font: '14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#1f1f1f',
    boxShadow: '0 12px 40px rgba(0, 0, 0, 0.28)',
    '::backdrop': { backgroundColor: 'rgba(32, 33, 36, 0.28)' },
  },
  search: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.6rem',
    padding: '0 1rem',
    color: '#5f6368',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: '#e1e3e1',
  },
  input: {
    flexGrow: 1,
    height: '3rem',
    borderWidth: 0,
    outline: 'none',
    font: 'inherit',
    // Below 16px, iOS zooms the page in when a field takes focus.
    fontSize: '16px',
    color: '#1f1f1f',
  },
  results: { maxHeight: '22rem', overflowY: 'auto', padding: '0.4rem 0' },
  group: { padding: '0.5rem 1rem 0.25rem', fontSize: '12px', color: '#80868b' },
  result: {
    boxSizing: 'border-box',
    width: '100%',
    borderWidth: 0,
    font: 'inherit',
    textAlign: 'left',
    color: 'inherit',
    backgroundColor: { default: 'transparent', ':focus-visible': '#e8f0fe' },
    outline: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '1rem',
    minHeight: { default: '2.25rem', '@media (pointer: coarse)': '2.75rem' },
    padding: '0 1rem',
    cursor: 'pointer',
  },
  activeResult: { backgroundColor: '#e8f0fe' },
  hint: { fontSize: '12px', color: '#80868b' },
  empty: { padding: '0.75rem 1rem', color: '#80868b' },
});
