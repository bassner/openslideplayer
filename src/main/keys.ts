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
  | 'black'
  | 'white'
  | 'swap'
  | 'toggle-presenter'
  | 'forward'
  | 'swallow'
  | 'pass';

export type WindowRole = 'audience' | 'presenter' | 'deck';

// Presentation clickers (Logitech, Kensington, generic USB/Bluetooth remotes)
// are keyboards. They send what PowerPoint and Keynote understand:
//   next: PageDown, →, ↓, Space, Return      back: PageUp, ←, ↑, Backspace
//   black: B or .      white: W or ,          start: F5 / Shift+F5      stop: Esc

const EDITOR_KEYS = new Set(['c', 'e', 'i']);

export function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

// Which keys OSP handles itself while a show runs. A key must do the same in
// every window, and the person presenting cannot see which window has focus.
// So the presenter view and the deck window send every key on to the
// audience window, where it runs exactly as if pressed there: open-slide's
// Player handles arrows, Space, PageUp/PageDown, Home/End, B/W, Esc, O/L/H
// and typed page numbers, the deck its own keys (like V for a backup video),
// and OSP adds below what spans windows and the clicker keys the Player does
// not know. `digitPending`: a page number is being typed in the Player, so
// Return and Backspace belong to that.
export function showAction(role: WindowRole, input: KeyInput, digitPending = false): ShowAction {
  if (input.meta || input.control || input.alt) return 'pass';
  if (input.type !== 'keyDown') return role === 'audience' ? 'pass' : 'swallow';
  const key = normalizeKey(input.key);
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

  if (role !== 'audience') return 'forward';
  if (key === 'Enter') return digitPending ? 'pass' : 'next';
  if (key === 'Backspace') return digitPending ? 'pass' : 'prev';
  if (key === 'MediaTrackNext') return 'next';
  if (key === 'MediaTrackPrevious') return 'prev';
  // The Player uses Esc to close its overlays and blackout first, and leaves
  // present mode on the last one; OSP ends the show when it sees that.
  return 'pass';
}

// The key name `webContents.sendInputEvent` needs for a DOM `KeyboardEvent.key`
// (Electron uses accelerator names: `Return`, not `Enter`).
const KEY_CODES: Record<string, string> = {
  ArrowRight: 'Right',
  ArrowLeft: 'Left',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ' ': 'Space',
  Enter: 'Return',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPreviousTrack',
};

export function inputKeyCode(key: string): string {
  return KEY_CODES[key] ?? key;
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
