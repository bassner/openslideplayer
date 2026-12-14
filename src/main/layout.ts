export type Rect = { x: number; y: number; width: number; height: number };
export type DisplayInfo = { id: number; label?: string; internal: boolean; bounds: Rect; workArea: Rect };

export type ShowLayout =
  | { kind: 'dual'; audience: DisplayInfo; presenter: DisplayInfo }
  | { kind: 'single'; display: DisplayInfo };

// A display the user picked, remembered by id and name. `unique` is false when
// another connected display had the same name then: the name alone cannot find it.
export type DisplayRef = { id: number; label: string; unique?: boolean };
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
  // Side by side: counted from the left. Stacked: counted from the top.
  const stacked = twins.every((x) => x.bounds.x === twins[0]?.bounds.x);
  const n = twins
    .sort((a, b) => (stacked ? a.bounds.y - b.bounds.y : a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y))
    .indexOf(d);
  return `${text} · ${ORDINALS[n] ?? `${n + 1}th`} from ${stacked ? 'top' : 'left'}`;
}

// The same display again: same id and name, or else the only display with
// that name. macOS gives a display a new id when it is plugged in again, and
// can give an old id to another display.
export function findDisplay(ref: DisplayRef, displays: DisplayInfo[]): DisplayInfo | undefined {
  const byId = displays.find((d) => d.id === ref.id);
  if (byId && (!ref.label || !byId.label || byId.label === ref.label)) return byId;
  const named = ref.label && ref.unique !== false ? displays.filter((d) => d.label === ref.label) : [];
  return named.length === 1 ? named[0] : undefined;
}

export function displayRef(d: DisplayInfo, displays: DisplayInfo[]): DisplayRef {
  const label = d.label ?? '';
  return { id: d.id, label, unique: displays.filter((x) => (x.label ?? '') === label).length === 1 };
}

export type LayoutBasis = { deckDisplayId: number | null; primaryId: number | null };

// What to save when the user puts the slides and the presenter view on these
// two displays. A saved display that is not connected keeps the other role
// (the one not picked) when the rule then puts that role where it is now, so
// it is used again once it is back. Otherwise the current pair is saved.
export function choiceFor(
  slides: DisplayInfo,
  presenter: DisplayInfo,
  picked: 'slides' | 'presenter',
  saved: DisplayChoice | null,
  displays: DisplayInfo[],
  basis: LayoutBasis,
): DisplayChoice {
  const now = { slides: displayRef(slides, displays), presenter: displayRef(presenter, displays) };
  const other = picked === 'slides' ? 'presenter' : 'slides';
  if (!saved) return now;
  // The other role stays on its saved display: keep that reference as saved.
  const savedOther = findDisplay(saved[other], displays);
  if (savedOther) return savedOther.id === now[other].id ? { ...now, [other]: saved[other] } : now;
  const kept = { ...now, [other]: saved[other] };
  const result = computeLayout(displays, { ...basis, swapped: false, choice: kept });
  const same = result?.kind === 'dual' && result.audience.id === slides.id && result.presenter.id === presenter.id;
  return same ? kept : now;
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

// A window of this aspect ratio in the middle of a work area, at most `share`
// of its width and height (Play in Window).
export function centeredWindow(work: Rect, ratio: number, share: number): Rect {
  let width = Math.round(work.width * share);
  let height = Math.round(width / ratio);
  if (height > work.height * share) {
    height = Math.round(work.height * share);
    width = Math.round(height * ratio);
  }
  return {
    x: work.x + Math.round((work.width - width) / 2),
    y: work.y + Math.round((work.height - height) / 2),
    width,
    height,
  };
}
