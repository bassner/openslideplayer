import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { coreSupport, rangeCanBeSupported, runsOnBundled, SUPPORTED_MIN } from '../src/main/support';

const bundled = (JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> }).dependencies[
  '@open-slide/core'
] as string;

describe('supported open-slide versions', () => {
  it('the shipped version and the minimum are supported and share a major version', () => {
    expect(coreSupport(bundled, bundled)).toBe('supported');
    expect(coreSupport(SUPPORTED_MIN, bundled)).toBe('supported');
  });

  it('sorts versions a deck brings', () => {
    expect(coreSupport('2.0.0', '2.6.0')).toBe('supported');
    expect(coreSupport('2.5.0', '2.6.0')).toBe('supported');
    expect(coreSupport('2.7.0', '2.6.0')).toBe('newer');
    expect(coreSupport('2.7.0-beta.1', '2.6.0')).toBe('newer');
    expect(coreSupport('2.0.0-beta.3', '2.6.0')).toBe('unsupported');
    expect(coreSupport('1.19.1', '2.6.0')).toBe('unsupported');
    expect(coreSupport('3.0.0', '2.6.0')).toBe('unsupported');
    expect(coreSupport('unknown', '2.6.0')).toBe('unsupported');
  });

  it('refuses a range before the install only when no allowed version can be supported', () => {
    expect(rangeCanBeSupported('2.5.0', '2.6.0')).toBe(true);
    expect(rangeCanBeSupported('^2.7.0', '2.6.0')).toBe(true);
    expect(rangeCanBeSupported('>=1.0.0', '2.6.0')).toBe(true);
    expect(rangeCanBeSupported('1.19.1', '2.6.0')).toBe(false);
    expect(rangeCanBeSupported('^1.0.0', '2.6.0')).toBe(false);
    expect(rangeCanBeSupported('^3.0.0', '2.6.0')).toBe(false);
  });

  it('runs decks made only for open-slide 1 with the shipped open-slide 2', () => {
    expect(runsOnBundled('^1.17.1', '2.6.0')).toBe(true);
    expect(runsOnBundled('1.19.1', '2.6.0')).toBe(true);
    expect(runsOnBundled('~1.0.0', '2.6.0')).toBe(true);
    // Can be served in range: no reason to replace it.
    expect(runsOnBundled('>=1.0.0', '2.6.0')).toBe(false);
    expect(runsOnBundled('^1.0.0 || ^2.0.0', '2.6.0')).toBe(false);
    expect(runsOnBundled('^1.0.0 || ^3.0.0', '2.6.0')).toBe(false);
    // Older than 1 or another major: still not opened.
    expect(runsOnBundled('^0.0.16', '2.6.0')).toBe(false);
    expect(runsOnBundled('^3.0.0', '2.6.0')).toBe(false);
    expect(runsOnBundled('workspace:*', '2.6.0')).toBe(false);
    // Tied to the v1 to v2 guide: not for a later shipped major.
    expect(runsOnBundled('^2.0.0', '3.0.0')).toBe(false);
    expect(runsOnBundled('^1.0.0', '3.0.0')).toBe(false);
  });
});
