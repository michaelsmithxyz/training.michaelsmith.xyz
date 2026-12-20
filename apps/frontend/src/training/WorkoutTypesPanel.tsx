import type { ActionBody, TrainingState, WorkoutType } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useMemo } from 'react';

import { Icon, IconButton, TextField, icons } from './controls.tsx';
import { sortedTypes, typeColor } from './view.ts';

interface WorkoutTypesPanelProps {
  state: TrainingState;
  /** The color a type without its own color shows in the grid. */
  send: (bodies: readonly ActionBody[]) => void;
  newTypeId: () => string;
  onClose: () => void;
}

/**
 * Lists the workout types in picker order for renaming, recoloring, hiding, reordering, archiving,
 * and deleting. Types still used by a session can't be deleted, only archived.
 */
export function WorkoutTypesPanel({ state, send, newTypeId, onClose }: WorkoutTypesPanelProps) {
  const types = useMemo(() => sortedTypes(state.workoutTypes), [state.workoutTypes]);
  const uses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { typeId } of state.details.values()) {
      if (typeId !== null) {
        counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
      }
    }
    return counts;
  }, [state.details]);
  const active = types.filter((type) => type.archivedAt === null);
  const archived = types.filter((type) => type.archivedAt !== null);
  const upsert = (id: string, fields: Omit<Partial<WorkoutType>, 'id'>) =>
    send([{ name: 'upsertWorkoutType', version: 1, args: { id, ...fields } }]);

  /** Swaps a type with its neighbor, renumbering every active type so equal sort orders can't stall the move. */
  const move = (index: number, step: -1 | 1) => {
    const order = active.map((type) => type.id);
    const [moved] = order.splice(index, 1);
    if (moved === undefined) {
      return;
    }
    order.splice(index + step, 0, moved);
    send(
      order.flatMap((id, sortOrder) =>
        state.workoutTypes.get(id)?.sortOrder === sortOrder
          ? []
          : [{ name: 'upsertWorkoutType', version: 1, args: { id, sortOrder } } as const],
      ),
    );
  };

  const row = (type: WorkoutType, index: number | null) => {
    const used = uses.get(type.id) ?? 0;
    const color = typeColor(type);
    return (
      <li key={type.id} {...stylex.props(styles.row, type.archivedAt !== null && styles.archived)}>
        <input
          type="color"
          aria-label={`${type.name} color`}
          {...stylex.props(styles.color)}
          // Uncontrolled and keyed by color, so a drag across the picker sends one action when it closes.
          key={color}
          defaultValue={color}
          ref={(input) => {
            const commit = () => {
              if (input && input.value !== color) {
                upsert(type.id, { color: input.value });
              }
            };
            input?.addEventListener('change', commit);
            return () => input?.removeEventListener('change', commit);
          }}
        />
        <div {...stylex.props(styles.name)}>
          <TextField
            label="Workout type name"
            hideLabel
            value={type.name}
            onCommit={(text) => {
              const name = text.trim();
              const taken = types.some((other) => other.id !== type.id && other.name === name);
              if (name !== '' && !taken) {
                upsert(type.id, { name });
              }
            }}
          />
        </div>
        <input
          type="checkbox"
          aria-label={`Show ${type.name} as a blank cell`}
          title="Show as a blank cell"
          checked={type.hidden}
          onChange={(e) => upsert(type.id, { hidden: e.currentTarget.checked })}
        />
        {index !== null && (
          <>
            <IconButton label={`Move ${type.name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
              <Icon>{icons.up}</Icon>
            </IconButton>
            <IconButton
              label={`Move ${type.name} down`}
              disabled={index === active.length - 1}
              onClick={() => move(index, 1)}
            >
              <Icon>{icons.down}</Icon>
            </IconButton>
          </>
        )}
        <IconButton
          label={type.archivedAt === null ? `Archive ${type.name}` : `Restore ${type.name}`}
          onClick={() => upsert(type.id, { archivedAt: type.archivedAt === null ? new Date().toISOString() : null })}
        >
          <Icon>{type.archivedAt === null ? icons.archive : icons.restore}</Icon>
        </IconButton>
        <IconButton
          label={used > 0 ? `${type.name} is used by ${used} sessions; archive it instead` : `Delete ${type.name}`}
          disabled={used > 0}
          onClick={() => send([{ name: 'deleteWorkoutType', version: 1, args: { id: type.id } }])}
        >
          <Icon>{icons.trash}</Icon>
        </IconButton>
      </li>
    );
  };

  return (
    <>
      <div {...stylex.props(styles.header)}>
        <h2 {...stylex.props(styles.title)}>Workout types</h2>
        <IconButton label="Close workout types" onClick={onClose}>
          <Icon>{icons.close}</Icon>
        </IconButton>
      </div>
      <div {...stylex.props(styles.body)}>
        <p {...stylex.props(styles.hint)}>
          The picker lists types in this order. Checked types show as a blank cell, like EASY.
        </p>
        <ul {...stylex.props(styles.list)}>{active.map((type, i) => row(type, i))}</ul>
        <button
          type="button"
          {...stylex.props(styles.add)}
          onClick={() => {
            let name = 'NEW TYPE';
            for (let n = 2; types.some((type) => type.name === name); n += 1) {
              name = `NEW TYPE ${n}`;
            }
            const sortOrder = Math.max(-1, ...types.map((type) => type.sortOrder)) + 1;
            upsert(newTypeId(), { name, sortOrder });
          }}
        >
          Add workout type
        </button>
        {archived.length > 0 && (
          <>
            <h3 {...stylex.props(styles.subheading)}>Archived</h3>
            <ul {...stylex.props(styles.list)}>{archived.map((type) => row(type, null))}</ul>
          </>
        )}
      </div>
    </>
  );
}

const styles = stylex.create({
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '0.6rem 0.5rem 0.6rem 1rem',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: '#e1e3e1',
  },
  title: { margin: 0, fontSize: '16px', fontWeight: 600 },
  body: { display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.9rem 1rem 1.2rem' },
  hint: { margin: 0, fontSize: '13px', color: '#5f6368' },
  list: { display: 'flex', flexDirection: 'column', gap: '0.35rem', margin: 0, padding: 0, listStyle: 'none' },
  row: { display: 'flex', alignItems: 'center', gap: '0.25rem' },
  archived: { opacity: 0.55 },
  color: {
    flexShrink: 0,
    width: '2rem',
    height: '2rem',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '4px',
    backgroundColor: 'transparent',
  },
  name: { flexGrow: 1, minWidth: 0, fontVariantCaps: 'all-small-caps' },
  add: {
    alignSelf: 'flex-start',
    minHeight: { default: '2rem', '@media (pointer: coarse)': '2.75rem' },
    marginTop: '0.25rem',
    padding: '0 0.75rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '4px',
    font: 'inherit',
    fontSize: '13px',
    backgroundColor: { default: '#fff', ':hover': '#f8f9fa' },
    cursor: 'pointer',
  },
  subheading: { margin: '0.75rem 0 0', fontSize: '13px', fontWeight: 600, color: '#5f6368' },
});
