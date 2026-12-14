import { Step, Steps, type Page, type SlideMeta } from '@open-slide/core';
import photo from './assets/photo.svg';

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

const One: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 140, margin: 0 }}>Static one</h1>
  </div>
);

const Two: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 120, margin: 0 }}>Static two</h1>
    <Steps>
      <Step>
        <p style={{ fontSize: 64 }}>Step text</p>
      </Step>
    </Steps>
  </div>
);

const Three: Page = () => (
  <div style={frame}>
    <h1 style={{ fontSize: 120, margin: 0 }}>Static three</h1>
    <img data-testid="photo" src={photo} alt="" width={640} height={360} />
  </div>
);

export const meta: SlideMeta = { title: 'Static talk' };
export const notes = ['Static note one', 'Static note two', 'Static note three'];
export default [One, Two, Three] satisfies Page[];
