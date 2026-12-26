import { describe, expect, it } from 'vitest';
import { copyChanges } from '../editor/tools';
import { pictureSize } from '../import/image';
import { MAX_FRAME_BYTES } from '../import/limits';
import { defaultEyeOptions } from '../templates/eyeProject';
import { EYE_ANIMS, eyeFrameCount, fitEyeFps } from '../templates/eyes';
import { strokeOnLayer } from './layers';
import { PRESETS } from './presets';
import { newFrame } from './project';
import type { Cel, Frame, Pixels } from './types';

const RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], CLEAR = [0, 0, 0, 0];
const buffer = (w: number, h: number, dots: [number, number, number[]][] = []): Pixels => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (const [x, y, c] of dots) d.set(c, (y * w + x) * 4);
  return d;
};
const at = (c: Cel, x: number, y: number) => {
  const cx = x - c.x, cy = y - c.y;
  return cx < 0 || cy < 0 || cx >= c.w || cy >= c.h ? CLEAR : [...c.data.subarray((cy * c.w + cx) * 4, (cy * c.w + cx) * 4 + 4)];
};
const frame = (cel?: Cel): Frame => ({ ...newFrame(4, 4), ...(cel && { cels: { a: cel } }) });

describe('drawing on every frame', () => {
  it('copies only the pixels a stroke changed, erasing included', () => {
    const before = buffer(3, 1, [[0, 0, RED], [1, 0, RED]]), after = buffer(3, 1, [[0, 0, RED], [2, 0, BLUE]]);
    const other = buffer(3, 1, [[0, 0, BLUE], [1, 0, BLUE]]);
    expect([...copyChanges(before, after, other)]).toEqual([...BLUE, ...CLEAR, ...BLUE]);
  });

  it('repeats a stroke on each frame, keeping what is different there', () => {
    const shared: Cel = { x: 0, y: 0, w: 1, h: 1, data: buffer(1, 1, [[0, 0, RED]]) };
    const far: Cel = { x: 6, y: 5, w: 1, h: 1, data: buffer(1, 1, [[0, 0, RED]]) }; // outside the stroke area
    const list = [frame(shared), frame(shared), frame(far), frame()];
    const area = { ox: 0, oy: 0, w: 4, h: 4 };
    const base = buffer(4, 4, [[0, 0, RED]]), work = buffer(4, 4, [[0, 0, RED], [2, 2, BLUE]]);
    const all = strokeOnLayer(list, 0, 'a', area, base, work, true).map((f) => f.cels!.a);
    expect(all[1]).toBe(all[0]); // still shared
    for (const c of all) expect(at(c, 2, 2)).toEqual(BLUE);
    expect(at(all[2], 6, 5)).toEqual(RED);
    expect(at(all[2], 0, 0)).toEqual(CLEAR); // unchanged pixels are not copied over
    const one = strokeOnLayer(list, 0, 'a', area, base, work, false);
    expect(one.slice(1)).toEqual(list.slice(1));
  });
});

describe('pictures', () => {
  it('keeps small ones pixel for pixel and shrinks big ones to fit', () => {
    expect(pictureSize(16, 16, 60, 60)).toEqual({ w: 16, h: 16 });
    expect(pictureSize(4000, 3000, 240, 240)).toEqual({ w: 240, h: 180 });
    expect(pictureSize(5000, 1, 128, 64)).toEqual({ w: 128, h: 1 });
  });
});

describe('eye templates', () => {
  // Every mood back to back once needed 108 MB on 240×240 and could not be sent to the board.
  it('fit the encoder limit on every display', () => {
    const moods = EYE_ANIMS.filter((a) => a.id !== 'look-around');
    for (const p of PRESETS) {
      const o = defaultEyeOptions(p.color === 'mono', p.round);
      const fps = fitEyeFps(p.width, p.height, moods, o);
      const frames = moods.reduce((s, a) => s + eyeFrameCount(a, fps), 0);
      expect(frames * p.width * p.height * 4, p.id).toBeLessThanOrEqual(MAX_FRAME_BYTES);
      expect(fps, p.id).toBeGreaterThanOrEqual(10);
    }
  });
});
