import * as stylex from '@stylexjs/stylex';
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

/**
 * Keeps typed text local until the field loses focus or Enter is pressed, then commits it if it changed, so an
 * edit becomes one action rather than one per keystroke. On a touch screen Enter also leaves the field, closing
 * the keyboard. Escape reverts an uncommitted edit, and otherwise is left to whatever contains the field. In a
 * multi-line field, Shift+Enter or Option+Enter inserts a line break, as Enter alone does on a touch screen,
 * whose keyboard has no modifiers.
 */
export function useDraft(value: string, onCommit: (text: string) => void, initialDraft: string | null = null) {
  const [draft, setDraft] = useState<string | null>(initialDraft);
  return {
    value: draft ?? value,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.currentTarget.value),
    onBlur: () => {
      if (draft !== null && draft !== value) {
        onCommit(draft);
      }
      setDraft(null);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const edited = draft !== null && draft !== value;
      if (e.key === 'Escape') {
        if (edited) {
          e.preventDefault();
          setDraft(null);
        }
        return;
      }
      if (e.key !== 'Enter' || e.nativeEvent.isComposing) {
        return;
      }
      const touch = window.matchMedia('(pointer: coarse)').matches;
      if (e.shiftKey || e.altKey || (e.currentTarget instanceof HTMLTextAreaElement && touch)) {
        return;
      }
      e.preventDefault();
      if (touch) {
        e.currentTarget.blur();
        return;
      }
      if (edited) {
        onCommit(draft);
      }
      setDraft(null);
    },
  };
}

interface TextFieldProps {
  label: string;
  value: string;
  /** Receives the text when it changes; a caller that can't parse it ignores it and the field reverts. */
  onCommit: (text: string) => void;
  multiline?: boolean;
  placeholder?: string;
  inputMode?: 'decimal' | 'numeric';
  align?: 'end';
  italic?: boolean;
  /** Labels the field for assistive technology only. */
  hideLabel?: boolean;
  /** Text that replaces the value as an uncommitted edit when the field first shows, with the caret after it. */
  initialDraft?: string | undefined;
}

/** A labeled text input or textarea that commits on blur, and on Enter for single-line fields. */
export function TextField({
  label,
  value,
  onCommit,
  multiline = false,
  placeholder,
  inputMode,
  align,
  italic = false,
  hideLabel = false,
  initialDraft,
}: TextFieldProps) {
  const draft = {
    ...useDraft(value, onCommit, initialDraft),
    ...(initialDraft !== undefined && {
      onFocus: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length),
    }),
  };
  const control = multiline ? (
    <textarea
      {...stylex.props(styles.control, styles.textarea)}
      {...draft}
      placeholder={placeholder}
      {...(hideLabel ? { 'aria-label': label } : {})}
    />
  ) : (
    <input
      {...stylex.props(styles.control, align === 'end' && styles.alignEnd, italic && styles.italic)}
      {...draft}
      placeholder={placeholder}
      inputMode={inputMode}
      {...(hideLabel ? { 'aria-label': label } : {})}
    />
  );
  return hideLabel ? (
    control
  ) : (
    <label {...stylex.props(styles.field)}>
      {label}
      {control}
    </label>
  );
}

interface IconButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
  children: ReactNode;
}

export function IconButton({ label, onClick, disabled = false, expanded, children }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      disabled={disabled}
      {...stylex.props(styles.iconButton)}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Inline stroke icons, sized by the surrounding text. */
export const icons = {
  close: <path d="M6 6l12 12M18 6L6 18" />,
  add: <path d="M12 5v14M5 12h14" />,
  up: <path d="M6 15l6-6 6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  back: <path d="M15 6l-6 6 6 6" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  archive: <path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4" />,
  restore: <path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3.5} />,
  inspector: <path d="M4 4h16v16H4zM14 4v16" />,
  search: <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />,
  settings: (
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" />
  ),
} as const;

export function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const PHONE_QUERY = '(max-width: 700px)';

function subscribePhone(onChange: () => void) {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Whether the window is phone-sized, where the app shows its phone layout and popovers open as bottom sheets. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE_QUERY).matches);
}

/**
 * Keeps `--keyboard-inset` (the height the on-screen keyboard covers) and `--viewport-height` on the root
 * element in step with the visual viewport, so sheets fixed to the bottom of the window can sit above the
 * keyboard. When the keyboard opens, scrolls the focused field inside a sheet into view.
 */
export function trackVisualViewport() {
  const viewport = window.visualViewport;
  if (!viewport) {
    return;
  }
  const root = document.documentElement;
  let lastInset = -1;
  let lastHeight = -1;
  // Changing a variable on the root restyles the whole page, so each one is written only when it changes.
  const update = () => {
    // iOS covers the page with its keyboard without resizing the layout viewport that fixed elements are
    // positioned in, so the inset is how far the visible area's bottom sits above the layout viewport's.
    const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
    const height = Math.round(viewport.height);
    if (height !== lastHeight) {
      lastHeight = height;
      root.style.setProperty('--viewport-height', `${height}px`);
    }
    if (inset === lastInset) {
      return;
    }
    const opened = inset > lastInset;
    lastInset = inset;
    root.style.setProperty('--keyboard-inset', `${inset}px`);
    const focused = document.activeElement;
    if (opened && inset > 0 && focused instanceof HTMLElement && focused.closest('[data-sheet]')) {
      focused.scrollIntoView({ block: 'nearest' });
    }
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  update();
}

/** The span of page, in document coordinates, that a popover opens next to. */
export interface Anchor {
  readonly left: number;
  /** The popover opens above this edge when there is no room below `bottom`. */
  readonly top: number;
  readonly bottom: number;
}

/** The area of `element`, in document coordinates. */
export function anchorTo(element: Element): Anchor {
  const rect = element.getBoundingClientRect();
  return { left: rect.left + window.scrollX, top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY };
}

/** A point on the page, such as where a pointer was pressed. */
export function anchorAt(pageX: number, pageY: number): Anchor {
  return { left: pageX, top: pageY, bottom: pageY };
}

const GAP = 2;
const FOCUSABLE = 'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)';

/** The controls in `container` that Tab moves between, in document order. */
export function focusables(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.tabIndex >= 0);
}
const MARGIN = 8;

interface AnchoredPopoverProps {
  anchor: Anchor;
  width: number;
  label: string;
  /** In a menu or listbox, the arrow keys move between its `MenuButton`s or options. */
  kind: 'dialog' | 'menu' | 'listbox';
  /** The control that opened the popover, which can close it again without a press there dismissing it. */
  owner?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Shows its children in a popover below `anchor`, or above it when there is no room below, kept inside
 * the viewport; on a phone, in a sheet along the bottom of the window above the keyboard. When it opens, it focuses the child marked `data-initial-focus`, else its first
 * control; in a dialog, Tab cycles through its controls. Escape and a press outside it call `onClose`,
 * after blurring the focused field inside it so a pending draft commits. When it closes with focus inside it,
 * focus returns to the control that had it when it opened.
 */
export function AnchoredPopover({ anchor, width, label, kind, owner, onClose, children }: AnchoredPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const phone = useIsPhone();
  // The control that had focus when the popover opened, before the popover moves focus inside it.
  const [opener] = useState(() => document.activeElement);
  const dismiss = useEffectEvent(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && ref.current?.contains(focused) === true) {
      focused.blur();
    }
    onClose();
  });

  useLayoutEffect(() => {
    const popover = ref.current;
    if (!popover) {
      return;
    }
    popover.showPopover();
    if (phone) {
      return;
    }
    popover.style.width = `${width}px`;
    const viewTop = window.scrollY + MARGIN;
    const viewBottom = window.scrollY + window.innerHeight - MARGIN;
    const height = popover.offsetHeight;
    let top = anchor.bottom + GAP;
    if (top + height > viewBottom) {
      const above = anchor.top - GAP - height;
      top = above >= viewTop ? above : Math.max(viewTop, viewBottom - height);
    }
    const left = Math.max(
      window.scrollX + MARGIN,
      Math.min(anchor.left, window.scrollX + window.innerWidth - width - MARGIN),
    );
    popover.style.top = `${top}px`;
    popover.style.left = `${left}px`;
  }, [anchor, width, phone]);

  // A control can't take focus while its popover is hidden, so focus moves in only once it shows.
  useLayoutEffect(() => {
    const popover = ref.current;
    if (!popover) {
      return;
    }
    const initial = popover.querySelector<HTMLElement>('[data-initial-focus]') ?? focusables(popover).at(0);
    initial?.focus({ preventScroll: true });
    // Once the popover is gone, which drops focus inside it to the body, focus returns to the opener.
    return () => {
      queueMicrotask(() => {
        const focused = document.activeElement;
        if (!popover.isConnected && opener instanceof HTMLElement && (focused === null || focused === document.body)) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  }, [opener]);

  // A manual popover, because an auto popover's light dismiss closes a menu that a right-click opened
  // as soon as the button comes back up.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const inside = (element: HTMLElement | null | undefined) =>
        e.target instanceof Node && element?.contains(e.target) === true;
      if (!inside(ref.current) && !inside(owner?.current)) {
        dismiss();
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      // A field inside that reverts an edit on Escape keeps the popover open.
      if (e.key === 'Escape' && !e.defaultPrevented) {
        // Keeps the Escape from also closing the side panel the popover may sit in.
        e.preventDefault();
        dismiss();
      }
    };
    // On a phone the popover is a dimmed overlay around the sheet, so a press outside the sheet lands on
    // the popover itself. It closes on the click rather than the press, so that the click can't land on
    // whatever the closed sheet uncovers.
    const popover = ref.current;
    const onClick = (e: MouseEvent) => {
      if (phone && e.target === popover) {
        dismiss();
      }
    };
    popover?.addEventListener('click', onClick);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      popover?.removeEventListener('click', onClick);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [owner, phone]);

  return (
    // The role is always menu, listbox, or dialog, all interactive, but comes from a prop the rule can't follow.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={ref}
      popover="manual"
      role={kind}
      aria-label={label}
      data-sheet={phone ? '' : undefined}
      {...stylex.props(styles.popover, phone && styles.overlay)}
      onKeyDown={(e) => {
        if (kind === 'dialog' && e.key === 'Tab') {
          const controls = focusables(e.currentTarget);
          const edge = e.shiftKey ? controls.at(0) : controls.at(-1);
          if (document.activeElement === edge) {
            e.preventDefault();
            (e.shiftKey ? controls.at(-1) : controls.at(0))?.focus();
          }
          return;
        }
        if (kind === 'dialog' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) {
          return;
        }
        e.preventDefault();
        const buttons = [
          ...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled), [role="option"]'),
        ];
        const index = buttons.findIndex((button) => button === document.activeElement);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        buttons.at((index + step) % buttons.length)?.focus();
      }}
    >
      {phone ? <div {...stylex.props(styles.sheet)}>{children}</div> : children}
    </div>
  );
}

export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  /** Draws a separator above the item. */
  readonly separated?: boolean;
}

/** One item of a menu popover. */
export function MenuButton({ item }: { item: MenuItem }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={item.disabled}
      {...stylex.props(
        styles.menuItem,
        item.danger === true && styles.danger,
        item.separated === true && styles.separated,
      )}
      onClick={item.onSelect}
    >
      {item.label}
    </button>
  );
}

const COARSE = '@media (pointer: coarse)';
const NARROW = '@media (max-width: 700px)';

export const styles = stylex.create({
  // A side panel's title row, as tall as the calendar's toolbar beside it so their bottom borders line up.
  // On a phone the panel is a bottom sheet, and the row grows to fit its Done button.
  panelHeader: {
    boxSizing: 'border-box',
    height: { default: '2.25rem', [NARROW]: 'auto' },
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    padding: { default: '0 0.25rem 0 1rem', [NARROW]: '0.35rem 0.4rem 0.35rem 1rem' },
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: '#e1e3e1',
  },
  panelTitle: { margin: 0, fontSize: '14px', fontWeight: 600, lineHeight: 1.25, whiteSpace: 'nowrap' },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
    color: '#5f6368',
    fontSize: '13px',
  },
  control: {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    height: { default: '2rem', [COARSE]: '2.5rem' },
    padding: '0 0.5rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '4px',
    // Below 16px, iOS zooms the page in when a field takes focus.
    font: 'inherit',
    fontSize: { default: '14px', [COARSE]: '16px' },
    color: '#1f1f1f',
    backgroundColor: '#fff',
    outline: { default: null, ':focus': '2px solid #1a73e8' },
    outlineOffset: { default: null, ':focus': '-1px' },
  },
  textarea: {
    height: '4rem',
    padding: '0.4rem 0.5rem',
    resize: 'vertical',
    lineHeight: 1.4,
  },
  alignEnd: { textAlign: 'right' },
  italic: { fontStyle: 'italic' },
  iconButton: {
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
    width: { default: '2rem', [COARSE]: '2.75rem' },
    height: { default: '2rem', [COARSE]: '2.75rem' },
    padding: 0,
    borderWidth: 0,
    borderRadius: '4px',
    color: '#5f6368',
    backgroundColor: { default: 'transparent', ':hover': '#f1f3f4' },
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.3 },
  },
  popover: {
    position: 'absolute',
    inset: 'auto',
    margin: 0,
    boxSizing: 'border-box',
    padding: '0.4rem 0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#dadce0',
    borderRadius: '8px',
    font: '13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#1f1f1f',
    backgroundColor: '#fff',
    boxShadow: '0 6px 24px rgba(0, 0, 0, 0.18)',
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
    width: '100%',
    maxWidth: 'none',
    height: '100%',
    maxHeight: 'none',
    padding: 0,
    paddingBottom: 'var(--keyboard-inset, 0px)',
    borderWidth: 0,
    borderRadius: 0,
    fontSize: '16px',
    backgroundColor: 'rgba(0, 0, 0, 0.32)',
    boxShadow: 'none',
  },
  sheet: {
    maxHeight: 'calc(var(--viewport-height, 100dvh) - 3rem)',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    padding: '0.4rem 0 max(0.6rem, env(safe-area-inset-bottom))',
    borderRadius: '14px 14px 0 0',
    backgroundColor: '#fff',
    boxShadow: '0 -6px 24px rgba(0, 0, 0, 0.18)',
  },
  menuItem: {
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    minHeight: { default: '2rem', [COARSE]: '2.75rem' },
    padding: '0 0.75rem',
    borderWidth: 0,
    font: 'inherit',
    textAlign: 'left',
    color: { default: 'inherit', ':disabled': '#bdc1c6' },
    backgroundColor: {
      default: 'transparent',
      ':hover': '#e8f0fe',
      ':focus-visible': '#e8f0fe',
      ':disabled': 'transparent',
    },
    outline: 'none',
    cursor: { default: 'pointer', ':disabled': 'default' },
  },
  danger: { color: '#c5221f' },
  separated: { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: '#e1e3e1' },
});
