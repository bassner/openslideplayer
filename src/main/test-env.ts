import { type BaseWindow, screen } from 'electron';

// Automated tests run OSP on two named virtual displays (BetterDisplay) so
// they never cover or focus the real screen of the person at the Mac.
export const TEST = process.env.OSP_TEST === '1';
const presenterLabel = process.env.OSP_TEST_PRESENTER_DISPLAY ?? '';
const audienceLabel = process.env.OSP_TEST_AUDIENCE_DISPLAY ?? '';

export type DisplayInfo = {
  id: number;
  label: string;
  internal: boolean;
  bounds: Electron.Rectangle;
  workArea: Electron.Rectangle;
};

export function showDisplays(): DisplayInfo[] {
  const list = screen.getAllDisplays().map((d) => ({
    id: d.id,
    label: d.label,
    internal: d.internal,
    bounds: d.bounds,
    workArea: d.workArea,
  }));
  if (!TEST || !presenterLabel || !audienceLabel) return list;
  // The presenter test display stands in for the built-in panel.
  return list
    .filter((d) => d.label === presenterLabel || d.label === audienceLabel)
    .map((d) => ({ ...d, internal: d.label === presenterLabel }));
}

export function homeWorkArea(): Electron.Rectangle {
  if (TEST && presenterLabel) {
    const d = screen.getAllDisplays().find((x) => x.label === presenterLabel);
    if (d) return d.workArea;
  }
  return screen.getPrimaryDisplay().workArea;
}

export function reveal(win: BaseWindow): void {
  if (TEST) win.showInactive();
  else win.show();
}

export function focus(win: BaseWindow): void {
  if (!TEST) win.focus();
}
