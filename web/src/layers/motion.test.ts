import { describe, expect, it } from 'vitest';
import { newFrame } from '../model/project';
import type { StickerLayer } from '../model/types';
import { framePhase, motionPosition, smoothFrames } from './motion';

const sticker = (o: Partial<StickerLayer> = {}): StickerLayer => ({
  kind: 'sticker', id: 's', x: 10, y: 5, size: 8, color: '#ffffff', outline: false, crisp: true,
  source: { type: 'emoji', char: '★' }, ...o,
});
const frames = (...delays: number[]) => delays.map((d) => newFrame(2, 2, d));

describe('moving stickers', () => {
  it('uses the time a frame starts, not its number', () => {
    const f = frames(100, 300, 600);
    expect(f.map((x) => framePhase(f, x))).toEqual([0, 0.1, 0.4]);
  });

  it('starts where it was placed and comes back there after each loop', () => {
    for (const dir of ['left', 'right', 'up', 'down'] as const)
      for (const loops of [1, 3]) {
        const l = sticker({ motion: { dir, loops } });
        const start = motionPosition(l, 20, 8, 60, 40, 0), end = motionPosition(l, 20, 8, 60, 40, 1);
        expect([start.x, start.y]).toEqual([10, 5]);
        expect(end.x).toBeCloseTo(10);
        expect(end.y).toBeCloseTo(5);
      }
  });

  it('goes the right way, leaves completely and never strays further', () => {
    const l = sticker({ motion: { dir: 'left', loops: 1 } });
    expect(motionPosition(l, 20, 8, 60, 40, 0.1).x).toBeCloseTo(2);
    expect(motionPosition(l, 20, 8, 60, 40, 0.375).x).toBeCloseTo(-20); // just out on the left
    for (let t = 0; t < 1; t += 0.01) {
      const { x } = motionPosition(l, 20, 8, 60, 40, t);
      expect(x).toBeGreaterThanOrEqual(-20);
      expect(x).toBeLessThanOrEqual(60);
    }
  });
});

describe('smoothFrames', () => {
  const total = (f: { delay: number }[]) => f.reduce((s, x) => s + x.delay, 0);

  it('cuts long holds and repeats short animations, keeping the timing', () => {
    const one = smoothFrames(frames(1000), 4000, 50, 300);
    expect(one).toHaveLength(80);
    expect(total(one)).toBe(4000);
    expect(new Set(one.map((f) => f.id)).size).toBe(80); // every frame has its own id
    const held = smoothFrames(frames(50, 850, 100), 500, 50, 300);
    expect(held).toHaveLength(20);
    expect(total(held)).toBe(1000);
  });

  it('leaves fine animations alone and respects the frame limit', () => {
    const fine = frames(...Array(60).fill(50));
    expect(smoothFrames(fine, 2000, 50, 300)).toBe(fine);
    expect(smoothFrames(frames(1000), 12000, 50, 100).length).toBeLessThanOrEqual(100);
    const many = frames(...Array(120).fill(20));
    expect(smoothFrames(many, 12000, 50, 100)).toBe(many);
  });
});
