// The deck page a window resumes on: a presentation and its page number,
// nothing else. A saved route can carry editor views from before OSP switched
// the editor off (for example ?view=assets), which would open a screen
// without slides.
export function resumeRoute(saved: string | null | undefined): string | null {
  const m = saved ? /^\/s\/([^/?#]+)(?:\?([^#]*))?$/.exec(saved) : null;
  if (!m) return null;
  const page = new URLSearchParams(m[2] ?? '').get('p');
  return `/s/${m[1]}${page && /^[1-9]\d*$/.test(page) ? `?p=${page}` : ''}`;
}
