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
  | 'swallow'
  | 'pass';

export type WindowRole = 'audience' | 'presenter' | 'deck';

const NEXT = new Set(['ArrowRight', 'ArrowDown', ' ', 'PageDown']);
const PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp']);

// Which keys OSP handles itself, per window, while a show runs. The audience
// window runs open-slide's Player, which already handles navigation, blackout,
// jump-to-page and overlays, so OSP only adds what spans windows there. The
// presenter page handles arrows, Space, PageUp/PageDown and B/W itself.
export function showAction(role: WindowRole, input: KeyInput): ShowAction {
  if (input.type !== 'keyDown') return 'pass';
  if (input.meta || input.control || input.alt) return 'pass';
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const toggle = (a: ShowAction): ShowAction => (input.isAutoRepeat ? 'swallow' : a);

  if (key === 'x') return toggle('swap');
  if (key === 'p') return toggle('toggle-presenter');
  // The Player uses Esc to close its overlays and blackout first, and leaves
  // present mode on the last one; OSP ends the show when it sees that.
  if (role === 'audience') return 'pass';
  if (key === 'Escape') return toggle('escape');

  if (key === 'Home') return 'first';
  if (key === 'End') return 'last';
  if (role === 'presenter') return 'pass';

  // Deck window: it is not presenting, so every key either drives the show
  // or is dropped (no editor, comment or agent panel during a talk).
  if (NEXT.has(key)) return 'next';
  if (PREV.has(key)) return 'prev';
  if (key === 'b' || key === '.') return toggle('black');
  if (key === 'w') return toggle('white');
  return 'swallow';
}
