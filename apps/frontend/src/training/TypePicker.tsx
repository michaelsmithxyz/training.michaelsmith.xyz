import { SPORTS, type Sport } from '@michaelsmithxyz/training-model';
import * as stylex from '@stylexjs/stylex';
import { useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from 'react';

import { AnchoredPopover, anchorTo, styles as controls, type Anchor } from './controls.tsx';
import { SPORT_NAMES, isVisibleType, typeColor, type TypeChoices } from './view.ts';

type TriggerProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'onClick' | 'onChange' | 'className' | 'style'
>;

interface TypePickerProps extends TriggerProps {
  typeId: string | null;
  choices: TypeChoices;
  /** Called with the chosen type's id; the blank choice gives `choices.blankId` (EASY). */
  onChange: (typeId: string | null) => void;
  /** Styles the button that shows the current type and opens the list. */
  xstyle?: stylex.StyleXStyles;
  /** Shows the current type's color beside its name in the button. */
  swatch?: boolean;
  /** The session's sport. A sport other than run shows in place of the type. */
  sport?: Sport;
  /** Lists the other sports after the run types, and is called with the one chosen. */
  onSportChange?: (sport: Exclude<Sport, 'run'>) => void;
}

interface Entry {
  id: string;
  name: string;
  color: string | null;
}

interface OpenList {
  anchor: Anchor;
  width: number;
  /** The option that takes focus when the list opens. */
  focusId: string;
}

const BLANK = '';
const MIN_WIDTH = 190;
const SPORT_PREFIX = 'sport:';
const OTHER_SPORTS = SPORTS.filter((sport): sport is Exclude<Sport, 'run'> => sport !== 'run');

/**
 * A workout type picker that shows each type in its color. Like a native select, the arrow keys or
 * a click open the list and typing a letter jumps to the next type starting with it; choosing a type
 * or pressing Escape returns focus to the button.
 */
/** Other props go to the button. */
export function TypePicker({
  typeId,
  choices,
  onChange,
  xstyle,
  swatch = false,
  sport = 'run',
  onSportChange,
  ...buttonProps
}: TypePickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [list, setList] = useState<OpenList | null>(null);
  const visible = isVisibleType(choices, typeId) ? typeId : null;
  const current = visible === null ? undefined : choices.byId.get(visible);
  // An archived type stays listed while the day still uses it.
  const types = current && !choices.options.includes(current) ? [...choices.options, current] : choices.options;
  const typeEntries = types.map((type): Entry => ({ id: type.id, name: type.name, color: typeColor(type) }));
  const sportEntries = onSportChange
    ? OTHER_SPORTS.map((other): Entry => ({ id: SPORT_PREFIX + other, name: SPORT_NAMES[other], color: null }))
    : [];
  const options = [...typeEntries, ...sportEntries];
  const selectedId = sport === 'run' ? (visible ?? BLANK) : SPORT_PREFIX + sport;
  const shown: Entry | undefined =
    sport === 'run'
      ? current && { id: current.id, name: current.name, color: typeColor(current) }
      : { id: selectedId, name: SPORT_NAMES[sport], color: null };

  const open = (focusId: string) => {
    const button = trigger.current;
    if (button) {
      setList({ anchor: anchorTo(button), width: Math.max(button.offsetWidth, MIN_WIDTH), focusId });
    }
  };
  const close = () => {
    setList(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (id: string) => {
    close();
    const other = OTHER_SPORTS.find((name) => SPORT_PREFIX + name === id);
    if (id === selectedId) {
      return;
    }
    if (other) {
      onSportChange?.(other);
    } else {
      onChange(id === BLANK ? choices.blankId : id);
    }
  };
  // The id of the next type after `fromId` whose name starts with the typed key.
  const match = (e: KeyboardEvent, fromId: string) => {
    if (e.key.length !== 1 || e.key === ' ' || e.metaKey || e.ctrlKey || e.altKey) {
      return null;
    }
    const start = options.findIndex((type) => type.id === fromId) + 1;
    const key = e.key.toLowerCase();
    return (
      [...options.slice(start), ...options.slice(0, start)].find((type) => type.name.toLowerCase().startsWith(key))
        ?.id ?? null
    );
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={list !== null}
        {...buttonProps}
        {...stylex.props(xstyle)}
        onClick={() => (list ? close() : open(selectedId))}
        onKeyDown={(e) => {
          buttonProps.onKeyDown?.(e);
          if (e.defaultPrevented || list) {
            return;
          }
          const id = e.key === 'ArrowDown' || e.key === 'ArrowUp' ? selectedId : match(e, selectedId);
          if (id !== null) {
            e.preventDefault();
            open(id);
          }
        }}
      >
        {swatch && <Swatch color={shown?.color ?? null} />}
        <span {...stylex.props(styles.name)}>{shown?.name ?? (swatch ? '—' : '')}</span>
      </button>
      {list && (
        <AnchoredPopover
          anchor={list.anchor}
          width={list.width}
          label="Workout type"
          kind="listbox"
          owner={trigger}
          onClose={close}
        >
          {/* Tabbing out of the list closes it, as focus leaving a native select's list does. */}
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
          <div
            {...stylex.props(styles.list)}
            onBlur={(e) => {
              if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) {
                setList(null);
              }
            }}
            onKeyDown={(e) => {
              const focused = document.activeElement;
              const fromId = focused instanceof HTMLElement ? (focused.dataset.typeId ?? BLANK) : BLANK;
              const id = match(e, fromId);
              if (id !== null) {
                e.preventDefault();
                e.currentTarget.querySelector<HTMLElement>(`[data-type-id="${CSS.escape(id)}"]`)?.focus();
              }
            }}
          >
            <Option id={BLANK} name="No workout" color={null} list={list} selectedId={selectedId} onChoose={choose} />
            {typeEntries.map((entry) => (
              <Option key={entry.id} {...entry} list={list} selectedId={selectedId} onChoose={choose} />
            ))}
            {sportEntries.length > 0 && <hr {...stylex.props(styles.separator)} />}
            {sportEntries.map((entry) => (
              <Option key={entry.id} {...entry} list={list} selectedId={selectedId} onChoose={choose} />
            ))}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

interface OptionProps {
  id: string;
  name: string;
  color: string | null;
  list: OpenList;
  selectedId: string;
  onChoose: (id: string) => void;
}

function Option({ id, name, color, list, selectedId, onChoose }: OptionProps) {
  return (
    <button
      type="button"
      // An <option> can only hold text, and each option here also shows its type's color.
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="option"
      aria-selected={id === selectedId}
      data-type-id={id}
      // The list moves focus to the current type when it opens, as a native select does.
      data-initial-focus={id === list.focusId ? '' : undefined}
      {...stylex.props(controls.menuItem, styles.option, id === selectedId && styles.selected)}
      onClick={() => onChoose(id)}
    >
      <Swatch color={color} />
      <span {...stylex.props(id === BLANK ? styles.blank : styles.name)}>{name}</span>
    </button>
  );
}

function Swatch({ color }: { color: string | null }) {
  return <span aria-hidden="true" {...stylex.props(styles.swatch, color !== null && dynamic.swatch(color))} />;
}

const styles = stylex.create({
  list: { maxHeight: 'min(60vh, 26rem)', overflowY: 'auto' },
  option: { gap: '0.6rem', fontSize: '14px' },
  selected: { fontWeight: 600 },
  name: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontVariantCaps: 'all-small-caps',
  },
  blank: { color: '#5f6368' },
  separator: { height: '1px', margin: '0.3rem 0', borderWidth: 0, backgroundColor: '#e1e3e1' },
  swatch: {
    flexShrink: 0,
    boxSizing: 'border-box',
    width: '0.95rem',
    height: '0.95rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'rgba(0, 0, 0, 0.18)',
    borderRadius: '3px',
  },
});

const dynamic = stylex.create({
  swatch: (color: string) => ({ backgroundColor: color }),
});
