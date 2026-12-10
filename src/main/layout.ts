export type Rect = { x: number; y: number; width: number; height: number };
export type DisplayInfo = { id: number; internal: boolean; bounds: Rect; workArea: Rect };

export type ShowLayout =
  | { kind: 'dual'; audience: DisplayInfo; presenter: DisplayInfo }
  | { kind: 'single'; display: DisplayInfo };

// Keynote's rule: slides on the external display, presenter view on the
// laptop. With no built-in panel (clamshell) the presenter goes where the
// deck window is. Two displays always get two different roles.
export function computeLayout(
  displays: DisplayInfo[],
  opts: { deckDisplayId: number | null; primaryId: number | null; swapped: boolean },
): ShowLayout | null {
  if (displays.length === 0) return null;
  if (displays.length === 1) return { kind: 'single', display: displays[0] as DisplayInfo };
  const byId = (id: number | null) => displays.find((d) => d.id === id);
  const presenter =
    displays.find((d) => d.internal) ?? byId(opts.deckDisplayId) ?? byId(opts.primaryId) ?? (displays[0] as DisplayInfo);
  const others = displays.filter((d) => d.id !== presenter.id);
  // The largest other display is most likely the projector.
  const audience = others.reduce((a, b) => (b.bounds.width * b.bounds.height > a.bounds.width * a.bounds.height ? b : a));
  return opts.swapped ? { kind: 'dual', audience: presenter, presenter: audience } : { kind: 'dual', audience, presenter };
}
