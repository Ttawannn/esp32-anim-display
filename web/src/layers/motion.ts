// Moving stickers (scrolling text, drifting emoji): a sticker with `motion` crosses the canvas a
// whole number of times per animation loop, so it always loops seamlessly. Where it is on a frame
// depends only on when that frame starts. Pure code: runs in the encode worker and in tests.

import { cloneFrame } from '../model/project';
import type { Frame, Project, StickerLayer } from '../model/types';

const phases = new WeakMap<Frame[], Map<number, number>>();

// When a frame starts, as a share (0..1) of the whole loop.
export function framePhase(frames: Frame[], f: Frame): number {
  let map = phases.get(frames);
  if (!map) {
    map = new Map();
    const total = frames.reduce((s, x) => s + x.delay, 0) || 1;
    let at = 0;
    for (const x of frames) { map.set(x.id, at / total); at += x.delay; }
    phases.set(frames, map);
  }
  return map.get(f.id) ?? 0;
}

const wrap = (v: number, span: number) => ((v % span) + span) % span;

// Where a sticker of size bw × bh is drawn at `phase`. It leaves on one side and enters on the
// other; phase 0 is the place it was put on the canvas.
export function motionPosition(l: StickerLayer, bw: number, bh: number, w: number, h: number, phase: number): { x: number; y: number } {
  const m = l.motion;
  if (!m) return { x: l.x, y: l.y };
  const turns = phase * m.loops * (m.dir === 'left' || m.dir === 'up' ? -1 : 1);
  if (m.dir === 'left' || m.dir === 'right') return { x: wrap(l.x + bw + turns * (w + bw), w + bw) - bw, y: l.y };
  return { x: l.x, y: wrap(l.y + bh + turns * (h + bh), h + bh) - bh };
}

export const hasMotion = (p: Project) => !!p.layers?.some((l) => l.kind === 'sticker' && l.motion && !l.hidden);

// The part of the frame timing that moves stickers ('' without any): one frame's phase, or all of it.
export function motionKey(p: Project, f?: Frame): string {
  if (!hasMotion(p)) return '';
  return f ? `@${framePhase(p.frames, f)}` : `@${p.frames.map((x) => `${x.id}:${x.delay}`).join()}`;
}

// Frames fine enough to show movement: long holds are cut into `step` ms pieces and the animation
// repeats until it lasts `minMs`, within `max` frames. Returns the same array when nothing changes.
export function smoothFrames(frames: Frame[], minMs: number, step: number, max: number): Frame[] {
  const total = frames.reduce((s, f) => s + f.delay, 0);
  let repeats = Math.max(1, Math.ceil(minMs / Math.max(1, total)));
  const pieces = (ms: number) => frames.map((f) => Math.max(1, Math.round(f.delay / ms)));
  const count = (list: number[]) => list.reduce((s, n) => s + n, 0);
  while (repeats > 1 && frames.length * repeats > max) repeats--;
  let ms = step;
  while (count(pieces(ms)) * repeats > max && count(pieces(ms)) > frames.length) ms *= 1.15;
  const cut = pieces(ms);
  if (repeats === 1 && count(cut) === frames.length) return frames;
  const out: Frame[] = [];
  for (let r = 0; r < repeats; r++)
    frames.forEach((f, i) => {
      for (let k = 0; k < cut[i]; k++) {
        const delay = Math.round((f.delay * (k + 1)) / cut[i]) - Math.round((f.delay * k) / cut[i]);
        out.push({ ...(r || k ? cloneFrame(f) : f), delay });
      }
    });
  return out;
}
