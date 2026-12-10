import { Step, Steps, type Page, type SlideMeta } from '@open-slide/core';
import { useState } from 'react';

const frame = {
  width: 1920,
  height: 1080,
  display: 'flex',
  flexDirection: 'column' as const,
  justifyContent: 'center',
  padding: 160,
  fontFamily: 'system-ui, sans-serif',
  background: '#0f172a',
  color: '#f8fafc',
};

const Title: Page = () => (
  <div style={frame}>
    <style>{'@keyframes osp-spin { to { transform: rotate(360deg); } }'}</style>
    <div
      data-testid="spinner"
      style={{ width: 160, height: 160, borderRadius: 32, background: '#f97316', animation: 'osp-spin 2s linear infinite' }}
    />
    <h1 style={{ fontSize: 140, margin: '60px 0 0' }}>Animated title</h1>
  </div>
);

function Counter() {
  const [n, setN] = useState(0);
  return (
    <button
      type="button"
      data-testid="counter"
      onClick={() => setN((v) => v + 1)}
      style={{ fontSize: 64, padding: '24px 48px', borderRadius: 24, border: 0, background: '#38bdf8' }}
    >
      Clicked {n} times
    </button>
  );
}

const Interactive: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 110 }}>Interactive</h1>
    <Counter />
  </div>
);

const Stepped: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 110 }}>Steps</h1>
    <Steps>
      <Step>
        <p style={{ fontSize: 64 }}>First point</p>
      </Step>
      <Step>
        <p style={{ fontSize: 64 }}>Second point</p>
      </Step>
    </Steps>
  </div>
);

const End: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 140 }}>The end</h1>
  </div>
);

export const meta: SlideMeta = { title: 'Notes and motion' };

export const notes: (string | undefined)[] = [
  'NOTE-ONE: welcome everyone, the square is spinning.',
  'NOTE-TWO: click the button to show it is live.',
  'NOTE-THREE: two steps reveal one by one.',
  'NOTE-FOUR: thank you.',
];

export default [Title, Interactive, Stepped, End] satisfies Page[];
