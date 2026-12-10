import dgram from 'node:dgram';
import { forEachSource } from './prepare';

// macOS asks once per app before it may reach devices on the local network
// (Apple TN3179). Until the user answers, connections fail. A deck that shows
// a live demo from another computer would hit that question in the middle of
// a talk, so OSP asks when the deck opens instead.

const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
// Host names in a URL or a string: "//demo.local:8080", 'stage.local',
// "http://demo.local?view=live", "//demo.local." (fully qualified).
const LOCAL_NAME = /(?:\/\/|['"`])((?:[a-z0-9-]+\.)+local)\.?(?=[:/?#'"`\s)]|$)/gim;

export function isLanIPv4(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// Private and link-local IPv4 addresses and .local names in deck source.
export function lanHosts(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(IPV4)) {
    const parts = m.slice(1, 5).map(Number) as [number, number, number, number];
    if (isLanIPv4(...parts)) out.add(parts.join('.'));
  }
  for (const m of source.matchAll(LOCAL_NAME)) if (m[1]) out.add(m[1].toLowerCase());
  return [...out];
}

export function deckLanHosts(root: string): string[] {
  const out = new Set<string>();
  forEachSource(root, (text) => {
    for (const h of lanHosts(text)) out.add(h);
  });
  return [...out].sort();
}

// Connecting a UDP socket sends nothing but makes macOS show its local network
// question now. Multicast addresses always count as local network, so this
// works even when the deck's own hosts are not reachable from here yet.
export function askForLocalNetwork(): Promise<void> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const done = () => {
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve();
    };
    sock.on('error', done);
    try {
      sock.connect(5353, '224.0.0.251', done);
    } catch {
      done();
    }
  });
}
