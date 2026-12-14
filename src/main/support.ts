import semver from 'semver';

// The open-slide versions this OSP version supports: from SUPPORTED_MIN up to
// the version OSP ships (package.json), all in that version's major. A deck
// that brings its own open-slide in this range runs normally. A newer one of
// the same major runs with a warning. Anything else is not opened.
// Change SUPPORTED_MIN only together with a test of that version (README).
export const SUPPORTED_MIN = '2.0.0';

export type CoreSupport = 'supported' | 'newer' | 'unsupported';

export function coreSupport(version: string, bundled: string): CoreSupport {
  const v = semver.valid(version);
  if (!v || semver.major(v) !== semver.major(bundled) || semver.lt(v, SUPPORTED_MIN)) return 'unsupported';
  return semver.gt(v, bundled) ? 'newer' : 'supported';
}

// Before an install: false when no version the deck allows can be supported.
export function rangeCanBeSupported(range: string, bundled: string): boolean {
  const major = semver.major(bundled);
  return semver.intersects(range, `>=${SUPPORTED_MIN} <${major + 1}.0.0-0`, { includePrerelease: true });
}

// open-slide's guide (open-slide.dev/docs/migrate-to-v2) says slides made for
// open-slide 1 need no changes in 2. So a deck that asks only for open-slide 1
// runs with the open-slide 2 OSP ships. Tied to that guide: revisit when the
// shipped version moves to another major.
const MADE_FOR_V1 = '>=1.0.0-0 <2.0.0-0';

export function runsOnBundled(range: string, bundled: string): boolean {
  return (
    semver.major(bundled) === 2 &&
    semver.validRange(range) !== null &&
    // Every version the deck allows is an open-slide 1 (not, say, `^1 || ^3`).
    semver.subset(range, MADE_FOR_V1, { includePrerelease: true })
  );
}

export function madeForV1Message(wanted: string, bundled: string): string {
  return `This deck was made for open-slide 1 (it asks for ${wanted}). OpenSlidePlayer shows it with open-slide ${bundled}. Slides made for open-slide 1 usually work unchanged. If a slide shows an error, the deck must be updated to open-slide 2.`;
}

export function unsupportedMessage(wanted: string, bundled: string): string {
  return `This deck needs open-slide ${wanted}. This version of OpenSlidePlayer supports open-slide ${SUPPORTED_MIN} to ${bundled}. To present it here, the deck must be updated to one of these versions.`;
}

export function newerMessage(version: string, bundled: string): string {
  return `This deck uses open-slide ${version}, which is newer than this version of OpenSlidePlayer supports (${SUPPORTED_MIN} to ${bundled}). Some things may not work. Check for an OpenSlidePlayer update.`;
}

export function buildUnsupportedMessage(version: string | null, bundled: string): string {
  return `This build was made with ${version ? `open-slide ${version}` : 'an open-slide version OpenSlidePlayer cannot read'}. This version of OpenSlidePlayer supports open-slide ${SUPPORTED_MIN} to ${bundled}. Build the deck again with one of these versions, or open the deck itself.`;
}
