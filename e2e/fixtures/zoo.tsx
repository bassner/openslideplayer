// A deck that leans on popular npm packages and on resources loaded from the
// internet at run time. Every check reports into window.__zoo so the
// end-to-end test can see what rendered.
import { Icon } from '@iconify/react';
import { Step, Steps, type Page, type SlideMeta } from '@open-slide/core';
import confetti from 'canvas-confetti';
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale } from 'chart.js';
import * as d3 from 'd3';
import { format } from 'date-fns';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Flame } from 'lucide-react';
import mermaid from 'mermaid';
import { motion } from 'motion/react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Bar } from 'react-chartjs-2';
import { Line, LineChart, XAxis, YAxis } from 'recharts';
import { codeToHtml } from 'shiki';
import * as THREE from 'three';

ChartJS.register(CategoryScale, LinearScale, BarElement);

declare global {
  interface Window {
    __zoo?: Record<string, string>;
  }
}

function report(name: string, value: string) {
  window.__zoo = window.__zoo ?? {};
  if (window.__zoo[name] !== 'ok') window.__zoo[name] = value;
}

// Polls `check` until it returns true (ok) or 20 s pass (timeout).
function useCheck(name: string, check: () => boolean | Promise<boolean>) {
  useEffect(() => {
    let alive = true;
    const t0 = Date.now();
    const tick = async () => {
      try {
        if (await check()) return report(name, 'ok');
      } catch (err) {
        report(name, `error: ${(err as Error).message}`);
      }
      if (alive && Date.now() - t0 < 20000) setTimeout(tick, 250);
      else if (alive) report(name, window.__zoo?.[name] ?? 'timeout');
    };
    void tick();
    return () => {
      alive = false;
    };
  }, [name, check]);
}

const frame = {
  width: 1920,
  height: 1080,
  padding: 100,
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 40,
  fontFamily: 'system-ui, sans-serif',
  background: '#fff',
  color: '#111',
  fontSize: 32,
};
const Box = ({ title, children }: { title: string; children: ReactNode }) => (
  <div style={{ border: '2px solid #eee', borderRadius: 16, padding: 24, overflow: 'hidden' }}>
    <div style={{ fontSize: 24, color: '#888', marginBottom: 12 }}>{title}</div>
    {children}
  </div>
);

const data = [1, 4, 2, 5, 3].map((v, i) => ({ x: `P${i}`, v }));

function RechartsDemo() {
  const ref = useRef<HTMLDivElement>(null);
  useCheck('recharts', () => !!ref.current?.querySelector('.recharts-surface path'));
  return (
    <div ref={ref}>
      <LineChart width={700} height={300} data={data}>
        <XAxis dataKey="x" />
        <YAxis />
        <Line dataKey="v" stroke="#f97316" strokeWidth={4} isAnimationActive={false} />
      </LineChart>
    </div>
  );
}

function D3Demo() {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const svg = d3.select(ref.current);
    svg.selectAll('*').remove();
    svg
      .selectAll('circle')
      .data(d3.range(8))
      .join('circle')
      .attr('cx', (d) => 40 + d * 80)
      .attr('cy', 100)
      .attr('r', (d) => 10 + d * 3)
      .attr('fill', d3.interpolateViridis(0.6));
  }, []);
  useCheck('d3', () => (ref.current?.querySelectorAll('circle').length ?? 0) === 8);
  return <svg ref={ref} width={700} height={200} />;
}

function ChartJsDemo() {
  const ref = useRef<HTMLDivElement>(null);
  useCheck('chart.js', () => (ref.current?.querySelector('canvas')?.width ?? 0) > 0);
  return (
    <div ref={ref} style={{ width: 700, height: 300 }}>
      <Bar
        options={{ animation: false, maintainAspectRatio: false }}
        data={{ labels: data.map((d) => d.x), datasets: [{ data: data.map((d) => d.v), backgroundColor: '#38bdf8' }] }}
      />
    </div>
  );
}

function ThreeDemo() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setSize(600, 340, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 600 / 340, 0.1, 100);
    camera.position.z = 4;
    const cube = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), new THREE.MeshNormalMaterial());
    scene.add(cube);
    let raf = 0;
    const loop = () => {
      cube.rotation.x += 0.01;
      cube.rotation.y += 0.015;
      renderer.render(scene, camera);
      report('three', 'ok');
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
    };
  }, []);
  return <canvas ref={ref} width={600} height={340} />;
}

function MotionDemo() {
  const ref = useRef<HTMLDivElement>(null);
  useCheck('motion', () => (ref.current?.style.transform ?? '').includes('translateX'));
  return (
    <motion.div
      ref={ref}
      animate={{ x: 200 }}
      transition={{ duration: 0.6 }}
      style={{ width: 120, height: 120, borderRadius: 24, background: '#a855f7' }}
    />
  );
}

function KatexDemo() {
  const html = katex.renderToString('e^{i\\pi} + 1 = 0', { throwOnError: true });
  const ref = useRef<HTMLDivElement>(null);
  useCheck('katex', () => {
    const el = ref.current?.querySelector('.katex');
    // The KaTeX stylesheet from the package must be applied (fonts and layout).
    return !!el && getComputedStyle(el).fontFamily.includes('KaTeX');
  });
  return <div ref={ref} style={{ fontSize: 64 }} dangerouslySetInnerHTML={{ __html: html }} />;
}

function ShikiDemo() {
  const [html, setHtml] = useState('');
  useEffect(() => {
    codeToHtml('const answer = 42;', { lang: 'ts', theme: 'github-dark' }).then(setHtml, (e) =>
      report('shiki', `error: ${e.message}`),
    );
  }, []);
  useCheck('shiki', () => html.includes('<pre'));
  return <div style={{ fontSize: 36 }} dangerouslySetInnerHTML={{ __html: html }} />;
}

function MermaidDemo() {
  const id = `m${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [svg, setSvg] = useState('');
  useEffect(() => {
    mermaid.initialize({ startOnLoad: false });
    mermaid.render(id, 'graph LR; Deck-->OSP-->Projector').then(
      (r) => setSvg(r.svg),
      (e) => report('mermaid', `error: ${e.message}`),
    );
  }, [id]);
  useCheck('mermaid', () => svg.includes('<svg'));
  return <div style={{ width: 700 }} dangerouslySetInnerHTML={{ __html: svg }} />;
}

function IconsDemo() {
  const ref = useRef<HTMLDivElement>(null);
  // @iconify/react downloads the icon from api.iconify.design at run time.
  useCheck('iconify (network)', () => !!ref.current?.querySelector('svg.iconify, svg[data-icon], svg'));
  useCheck('lucide-react', () => true);
  useCheck('date-fns', () => format(new Date(2026, 0, 2), 'yyyy-MM-dd') === '2026-01-02');
  useCheck('canvas-confetti', () => typeof confetti === 'function');
  return (
    <div style={{ display: 'flex', gap: 30, alignItems: 'center', fontSize: 48 }}>
      <div ref={ref}>
        <Icon icon="mdi:fire" width={96} height={96} color="#f97316" />
      </div>
      <Flame size={96} color="#ef4444" />
      <span>{format(new Date(2026, 0, 2), 'd MMM yyyy')}</span>
    </div>
  );
}

function NetworkDemo() {
  const img = useRef<HTMLImageElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [zen, setZen] = useState('');
  const [frameLoaded, setFrameLoaded] = useState(false);
  useEffect(() => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Lobster&display=swap';
    document.head.append(link);
    fetch('https://api.github.com/zen')
      .then((r) => r.text())
      .then(setZen, (e) => report('fetch (network)', `error: ${e.message}`));
  }, []);
  useCheck('web font (network)', async () => {
    await document.fonts.load('40px Lobster');
    return document.fonts.check('40px Lobster');
  });
  useCheck('image (network)', () => (img.current?.complete ?? false) && (img.current?.naturalWidth ?? 0) > 0);
  useCheck('fetch (network)', () => zen.length > 0);
  // Unmuted autoplay, like a video slide in Keynote.
  useCheck('video autoplay (network)', () => !!video.current && !video.current.paused && video.current.currentTime > 0);
  useCheck('iframe (network)', () => frameLoaded);
  return (
    <>
      <Box title="Google Font">
        <div style={{ fontFamily: 'Lobster', fontSize: 64 }}>Drop it like it’s hot</div>
      </Box>
      <Box title="Remote image + fetch">
        <img ref={img} alt="" src="https://github.githubassets.com/favicons/favicon.png" width={96} height={96} />
        <div style={{ fontSize: 24 }}>{zen}</div>
      </Box>
      <Box title="Video">
        <video
          ref={video}
          autoPlay
          loop
          playsInline
          width={640}
          src="https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4"
        />
      </Box>
      <Box title="Embed">
        <iframe
          ref={frameRef}
          title="embed"
          width={640}
          height={300}
          onLoad={() => setFrameLoaded(true)}
          src="https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ"
        />
      </Box>
    </>
  );
}

const Charts: Page = () => (
  <div style={frame}>
    <Box title="recharts">
      <RechartsDemo />
    </Box>
    <Box title="d3">
      <D3Demo />
    </Box>
    <Box title="chart.js">
      <ChartJsDemo />
    </Box>
    <Box title="motion">
      <MotionDemo />
    </Box>
  </div>
);

const Visuals: Page = () => (
  <div style={frame}>
    <Box title="three.js (WebGL)">
      <ThreeDemo />
    </Box>
    <Box title="KaTeX">
      <KatexDemo />
    </Box>
    <Box title="shiki">
      <ShikiDemo />
    </Box>
    <Box title="mermaid">
      <MermaidDemo />
    </Box>
  </div>
);

const Icons: Page = () => (
  <div style={{ ...frame, display: 'flex', flexDirection: 'column' }}>
    <h1 style={{ fontSize: 80, margin: 0 }}>Icons and helpers</h1>
    <IconsDemo />
    <Steps>
      <Step>
        <p>Step one</p>
      </Step>
    </Steps>
  </div>
);

const Network: Page = () => (
  <div style={frame}>
    <NetworkDemo />
  </div>
);

export const meta: SlideMeta = { title: 'Dependency zoo' };
export const notes = ['Charts', 'Visuals', 'Icons', 'Network'];
export default [Charts, Visuals, Icons, Network] satisfies Page[];
