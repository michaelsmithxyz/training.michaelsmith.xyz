import * as stylex from '@stylexjs/stylex';
import { useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from 'react';

import { AnchoredPopover, anchorTo, styles as controls, type Anchor } from './controls.tsx';
import { isVisibleType, typeColor, type TypeChoices } from './view.ts';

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
}

interface OpenList {
  anchor: Anchor;
  width: number;
  /** The option that takes focus when the list opens. */
  focusId: string;
}

const BLANK = '';
const MIN_WIDTH = 190;

/**
 * A workout type picker that shows each type in its color. Like a native select, the arrow keys or
 * a click open the list and typing a letter jumps to the next type starting with it; choosing a type
 * or pressing Escape returns focus to the button.
 */
/** Other props go to the button. */
export function TypePicker({ typeId, choices, onChange, xstyle, swatch = false, ...buttonProps }: TypePickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [list, setList] = useState<OpenList | null>(null);
  const visible = isVisibleType(choices, typeId) ? typeId : null;
  const current = visible === null ? undefined : choices.byId.get(visible);
  // An archived type stays listed while the day still uses it.
  const options = current && !choices.options.includes(current) ? [...choices.options, current] : choices.options;
  const selectedId = visible ?? BLANK;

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
    if (id !== selectedId) {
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
        {swatch && <Swatch color={current ? typeColor(current) : null} />}
        <span {...stylex.props(styles.name)}>{current?.name ?? (swatch ? '—' : '')}</span>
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
            {options.map((type) => (
              <Option
                key={type.id}
                id={type.id}
                name={type.name}
                color={typeColor(type)}
                list={list}
                selectedId={selectedId}
                onChoose={choose}
              />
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
      // oxlint-disable-next-line jsx-a11y/no-autofocus
      autoFocus={id === list.focusId}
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
