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

export function unsupportedMessage(wanted: string, bundled: string): string {
  return `This deck needs open-slide ${wanted}. This version of OpenSlidePlayer supports open-slide ${SUPPORTED_MIN} to ${bundled}. To present it here, the deck must be updated to one of these versions.`;
}

export function newerMessage(version: string, bundled: string): string {
  return `This deck uses open-slide ${version}, which is newer than this version of OpenSlidePlayer supports (${SUPPORTED_MIN} to ${bundled}). Some things may not work. Check for an OpenSlidePlayer update.`;
}
