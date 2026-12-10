export type KeyInput = {
  type: string;
  key: string;
  alt: boolean;
  control: boolean;
  meta: boolean;
  shift: boolean;
  isAutoRepeat: boolean;
};

export type ShowAction =
  | 'next'
  | 'prev'
  | 'first'
  | 'last'
  | 'black'
  | 'white'
  | 'swap'
  | 'toggle-presenter'
  | 'escape'
  | 'forward'
  | 'swallow'
  | 'pass';

export type WindowRole = 'audience' | 'presenter' | 'deck';

// Presentation clickers (Logitech, Kensington, generic USB/Bluetooth remotes)
// are keyboards. They send what PowerPoint and Keynote understand:
//   next: PageDown, →, ↓, Space, Return      back: PageUp, ←, ↑, Backspace
//   black: B or .      white: W or ,          start: F5 / Shift+F5      stop: Esc
const NEXT = new Set(['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter', 'MediaTrackNext']);
const PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'MediaTrackPrevious']);

const EDITOR_KEYS = new Set(['c', 'e', 'i']);
// Letters with a show meaning in some window (X swap, P presenter, B/W black and white).
const SHOW_LETTERS = new Set(['x', 'p', 'b', 'w']);

export function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

// Which keys OSP handles itself, per window, while a show runs. The audience
// window runs open-slide's Player, which already handles arrows, Space,
// PageUp/PageDown, Home/End, B/W, Esc and typed page numbers, so OSP only adds
// what spans windows and the clicker keys the Player does not know. The
// presenter page handles arrows, Space, PageUp/PageDown and B/W itself.
// `digitPending`: a page number is being typed in the Player, so Return and
// Backspace belong to that.
export function showAction(role: WindowRole, input: KeyInput, digitPending = false): ShowAction {
  if (input.meta || input.control || input.alt) return 'pass';
  const key = normalizeKey(input.key);
  // Decks can have keys of their own, like V for a backup video. They listen in
  // the audience window, so plain letter keys pressed in the presenter or deck
  // window are sent there (except the ones that drive the show or open-slide's editor).
  const deckKey = /^[a-z]$/.test(key) && !SHOW_LETTERS.has(key) && !EDITOR_KEYS.has(key);
  if (input.type !== 'keyDown') return 'pass';
  const toggle = (a: ShowAction): ShowAction => (input.isAutoRepeat ? 'swallow' : a);

  // A clicker's start/stop button sends F5 and Esc in turn; the show is already on.
  if (key === 'F5') return 'swallow';
  if (key === 'x') return toggle('swap');
  if (key === 'p') return toggle('toggle-presenter');
  if (key === '.') return toggle('black');
  if (key === ',') return toggle('white');
  // open-slide's editor listens even in present mode: I opens its panel, C
  // comment mode, E edit mode, and then the slides stop reacting to keys.
  // (Its V only switches back to preview, so decks may use V.)
  if (EDITOR_KEYS.has(key)) return 'swallow';

  if (role === 'audience') {
    if (key === 'Enter') return digitPending ? 'pass' : 'next';
    if (key === 'Backspace') return digitPending ? 'pass' : 'prev';
    if (key === 'MediaTrackNext') return 'next';
    if (key === 'MediaTrackPrevious') return 'prev';
    // The Player uses Esc to close its overlays and blackout first, and leaves
    // present mode on the last one; OSP ends the show when it sees that.
    return 'pass';
  }

  if (key === 'Escape') return toggle('escape');
  if (key === 'Home') return 'first';
  if (key === 'End') return 'last';
  if (role === 'presenter') {
    if (key === 'Enter' || key === 'MediaTrackNext') return 'next';
    if (key === 'Backspace' || key === 'MediaTrackPrevious') return 'prev';
    if (deckKey) return toggle('forward');
    return 'pass';
  }

  // Deck window: it is not presenting, so every key either drives the show
  // or is dropped (no editor, comment or agent panel during a talk).
  if (NEXT.has(key)) return 'next';
  if (PREV.has(key)) return 'prev';
  if (key === 'b') return toggle('black');
  if (key === 'w') return toggle('white');
  if (deckKey) return toggle('forward');
  return 'swallow';
}

// Keys that start a show from the deck window (no show running). F5 starts
// at the first page like PowerPoint, Shift+F5 at the current one. ⌥⌘P is the
// menu item and starts at the current page like Keynote.
export function startAction(input: KeyInput): 'from-first' | 'from-current' | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return null;
  if (input.meta || input.control || input.alt) return null;
  if (input.key !== 'F5') return null;
  return input.shift ? 'from-current' : 'from-first';
}
