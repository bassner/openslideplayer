import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { DisplayChoice, DisplayRef } from './layout';

// The displays the user picked for slides and presenter view. Kept across
// launches, so the same projector is picked again next time; displays that
// are not connected fall back to the automatic rule (layout.ts).
let current: DisplayChoice | null | undefined;
const file = () => path.join(app.getPath('userData'), 'displays.json');

const isRef = (v: unknown): v is DisplayRef =>
  typeof (v as DisplayRef)?.id === 'number' &&
  typeof (v as DisplayRef)?.label === 'string' &&
  ['boolean', 'undefined'].includes(typeof (v as DisplayRef).unique);

export function displayChoice(): DisplayChoice | null {
  if (current === undefined) {
    try {
      const v = JSON.parse(readFileSync(file(), 'utf8')) as DisplayChoice;
      current = isRef(v?.slides) && isRef(v?.presenter) ? v : null;
    } catch {
      current = null;
    }
  }
  return current;
}

export function setDisplayChoice(choice: DisplayChoice | null): void {
  if (choice) writeFileSync(file(), `${JSON.stringify(choice)}\n`);
  else rmSync(file(), { force: true });
  current = choice;
}
