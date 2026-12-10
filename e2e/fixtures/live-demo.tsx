// A deck with a live demo: a slide embeds a stage page
// from another server (here a stand-in the test starts on 127.0.0.1:47391),
// V swaps in a recorded backup video, and a trailer plays with sound by
// itself. Results go to window.__live for the end-to-end test.
import { type Page, type SlideMeta, useIsActivePage } from '@open-slide/core';
import { useEffect, useRef, useState } from 'react';
import clip from './assets/clip.mp4';

declare global {
  interface Window {
    __live?: Record<string, string>;
  }
}
const report = (name: string, value: string) => {
  window.__live = { ...(window.__live ?? {}), [name]: value };
};

const STAGE = 'http://127.0.0.1:47391';
const fill = { position: 'absolute', inset: 0, width: '100%', height: '100%' } as const;
const frame = { width: 1920, height: 1080, position: 'relative', background: '#0a3865', color: '#fff', fontSize: 64 } as const;

const Live: Page = () => {
  const live = useIsActivePage();
  const [backup, setBackup] = useState(false);
  const [ready, setReady] = useState(false);
  const stage = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!live) return;
    fetch(`${STAGE}/reset`).catch(() => {});
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey) setBackup((b) => !b);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.data === 'stage-ready') {
        setReady(true);
        // Like a live demo page that grabs the keyboard: OSP must take it back.
        stage.current?.focus();
        report('stage', document.activeElement === stage.current ? 'ready, focused' : 'ready');
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('message', onMessage);
    };
  }, [live]);
  useEffect(() => {
    if (live) report('backup', backup ? 'on' : 'off');
  }, [live, backup]);
  return (
    <div style={frame}>
      {live && backup && (
        <video src={clip} autoPlay loop playsInline style={fill} onTimeUpdate={(e) => e.currentTarget.currentTime > 0.3 && report('backup', 'playing')} />
      )}
      {/* /stage redirects to /stage.html, like many dev servers do. */}
      {live && !backup && <iframe ref={stage} title="Live stage" src={`${STAGE}/stage`} style={{ ...fill, border: 0, opacity: ready ? 1 : 0 }} />}
      {live && !backup && !ready && <div style={{ ...fill, display: 'grid', placeItems: 'center' }}>Connecting…</div>}
    </div>
  );
};

const Trailer: Page = () => {
  const live = useIsActivePage();
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (!live) {
      v.pause();
      v.currentTime = 0;
      return;
    }
    v.muted = false;
    v.play().then(
      () => report('trailer', v.muted ? 'muted' : 'sound'),
      () => report('trailer', 'blocked'),
    );
  }, [live]);
  return (
    <div style={{ ...frame, background: '#000' }}>
      <video ref={ref} src={clip} preload="auto" playsInline style={fill} />
    </div>
  );
};

export const meta: SlideMeta = { title: 'Live demo' };
export const notes = ['Live stage, V for the backup video', 'Trailer'];
export default [Live, Trailer] satisfies Page[];
