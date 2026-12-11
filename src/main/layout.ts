export type Rect = { x: number; y: number; width: number; height: number };
export type DisplayInfo = { id: number; label?: string; internal: boolean; bounds: Rect; workArea: Rect };

export type ShowLayout =
  | { kind: 'dual'; audience: DisplayInfo; presenter: DisplayInfo }
  | { kind: 'single'; display: DisplayInfo };

// A display the user picked, remembered by id and name.
export type DisplayRef = { id: number; label: string };
export type DisplayChoice = { slides: DisplayRef; presenter: DisplayRef };

export function displayName(d: DisplayInfo): string {
  return d.label || (d.internal ? 'Built-in display' : 'Display');
}

const ORDINALS = ['1st', '2nd', '3rd'];

// Menu text for a display. Two displays of the same model get their place
// from the left, so the menu tells them apart.
export function displayMenuLabel(d: DisplayInfo, all: DisplayInfo[]): string {
  const text = `${displayName(d)} · ${d.bounds.width}×${d.bounds.height}`;
  const twins = all.filter((x) => `${displayName(x)} · ${x.bounds.width}×${x.bounds.height}` === text);
  if (twins.length < 2) return text;
  const n = twins.sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y).indexOf(d);
  return `${text} · ${ORDINALS[n] ?? `${n + 1}th`} from left`;
}

// The same display again: same id and name, or else the only display with
// that name. macOS gives a display a new id when it is plugged in again, and
// can give an old id to another display.
export function findDisplay(ref: DisplayRef, displays: DisplayInfo[]): DisplayInfo | undefined {
  const byId = displays.find((d) => d.id === ref.id);
  if (byId && (!ref.label || !byId.label || byId.label === ref.label)) return byId;
  const named = ref.label ? displays.filter((d) => d.label === ref.label) : [];
  return named.length === 1 ? named[0] : undefined;
}

// Keynote's rule: slides on the external display, presenter view on the
// laptop. With no built-in panel (clamshell) the presenter goes where the
// deck window is. Two displays always get two different roles. Displays the
// user picked (`choice`) win over this rule; a picked display that is not
// connected falls back to it.
export function computeLayout(
  displays: DisplayInfo[],
  opts: { deckDisplayId: number | null; primaryId: number | null; swapped: boolean; choice?: DisplayChoice | null },
): ShowLayout | null {
  if (displays.length === 0) return null;
  if (displays.length === 1) return { kind: 'single', display: displays[0] as DisplayInfo };
  const pickedSlides = opts.choice ? findDisplay(opts.choice.slides, displays) : undefined;
  const pickedPresenter = opts.choice ? findDisplay(opts.choice.presenter, displays) : undefined;
  const free = displays.filter((d) => d.id !== pickedSlides?.id);
  const byId = (id: number | null) => free.find((d) => d.id === id);
  const presenter =
    (pickedPresenter && pickedPresenter.id !== pickedSlides?.id ? pickedPresenter : undefined) ??
    free.find((d) => d.internal) ??
    byId(opts.deckDisplayId) ??
    byId(opts.primaryId) ??
    (free[0] as DisplayInfo);
  const others = displays.filter((d) => d.id !== presenter.id);
  // The largest other display is most likely the projector.
  const audience =
    pickedSlides ?? others.reduce((a, b) => (b.bounds.width * b.bounds.height > a.bounds.width * a.bounds.height ? b : a));
  return opts.swapped ? { kind: 'dual', audience: presenter, presenter: audience } : { kind: 'dual', audience, presenter };
}
