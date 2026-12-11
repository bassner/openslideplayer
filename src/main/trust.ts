import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listPresentations, readPackageJson } from './detect';
import { deckLanHosts } from './lan';
import { planInstall } from './prepare';

function prettyId(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function metaField(workspace: string, id: string, field: string): string | null {
  for (const file of ['index.tsx', 'index.jsx']) {
    try {
      const src = readFileSync(path.join(workspace, 'slides', id, file), 'utf8');
      const re = new RegExp(`export\\s+const\\s+meta[^=]*=\\s*\\{[\\s\\S]*?\\b${field}\\s*:\\s*(['"\`])([^'"\`\\n]+)\\1`);
      const m = re.exec(src);
      if (m?.[2]) return m[2];
    } catch {}
  }
  return null;
}

// The title a presentation gives itself (`export const meta = { title }`), else its folder name.
export function presentationTitle(workspace: string, id: string): string {
  return metaField(workspace, id, 'title') ?? prettyId(id);
}

function author(workspace: string): string | null {
  const raw = (readPackageJson(workspace) as { author?: unknown } | null)?.author;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object' && typeof (raw as { name?: unknown }).name === 'string') return (raw as { name: string }).name;
  return null;
}

function created(workspace: string, ids: string[]): string | null {
  const dates = ids
    .map((id) => metaField(workspace, id, 'createdAt'))
    .map((d) => (d ? new Date(d) : null))
    .filter((d): d is Date => d !== null && !Number.isNaN(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
  return dates[0] ? dates[0].toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
}

// The text of the "Do you trust this slide deck?" question: what a deck can
// do, then what OSP knows about this one before any of its code runs.
export function trustDetail(workspace: string, source: string, bundledCore: string): string {
  const ids = listPresentations(workspace);
  const titles = ids.map((id) => presentationTitle(workspace, id));
  const plan = planInstall(workspace, bundledCore);
  const lan = deckLanHosts(workspace);
  const packages = [...plan.missing, ...(plan.needsOwnCore ? [`@open-slide/core ${plan.wantedCore}`] : [])];
  const lines = [
    `${titles.length > 1 ? 'Titles' : 'Title'}: ${titles.join(', ') || 'none'}`,
    `File: ${path.basename(source)}`,
    `Author (as the deck says): ${author(workspace) ?? 'not stated'}`,
    `Created: ${created(workspace, ids) ?? 'not stated'}`,
    `Extra packages the slides import: ${packages.length ? `${packages.join(', ')} (installed from npm with everything the deck's package.json lists)` : 'none'}`,
  ];
  if (lan.length) lines.push(`Your network: connects to ${lan.join(', ')}`);
  return [
    'OpenSlide decks are slides written as code. Part of that code runs on this Mac with your rights: it can read and change your files, start programs and use the internet. Open a deck only if you know and trust who made it.',
    lines.join('\n'),
    'OpenSlidePlayer asks once for each zip file or folder.',
  ].join('\n\n');
}
