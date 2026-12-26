// Turns editor frames (RGBA) into what the panel will show: color adjustments, the optional ASCII
// art effect, RGB565 or 1-bit conversion and optional color reduction. Results are cached per frame buffer.

import { asciiTo565, asciiToMono } from '../ascii/ascii';
import { adjustTo565, adjustToLuma, adjustToRgba } from '../color/adjust';
import { toMono } from '../color/mono';
import { quantize, type Quantized } from '../color/quantize';
import { bakeKey, bakeLayers } from '../layers/raster';
import { getPreset } from '../model/presets';
import { hexToRgb } from '../model/project';
import type { Frame, Project } from '../model/types';

export type OutFrame = { kind: 'rgb565'; px: Uint16Array } | { kind: 'mono'; bits: Uint8Array };

export function isMono(p: Project): boolean {
  return getPreset(p.presetId).color === 'mono';
}

function processKey(p: Project, f?: Frame): string {
  const a = p.adjust;
  const base = isMono(p)
    ? `m|${a.brightness}|${a.contrast}|${a.invert}|${a.threshold}|${a.dither}|${p.background}|${p.width}`
    : `c|${a.brightness}|${a.contrast}|${a.saturation}|${a.hue}|${a.invert}|${p.background}`;
  return base + '|' + bakeKey(p, f) + (p.ascii ? '|' + JSON.stringify(p.ascii) : '');
}

const frameCache = new WeakMap<Uint8ClampedArray, { key: string; cels: Frame['cels']; out: OutFrame }>();

// Adjusted frame without color reduction.
export function processFrame(p: Project, f: Frame): OutFrame {
  const key = processKey(p, f);
  const hit = frameCache.get(f.data);
  if (hit && hit.key === key && hit.cels === f.cels) return hit.out;
  const bg = hexToRgb(p.background);
  const data = bakeLayers(p, f); // paint layers and stickers on top of the drawing
  const { width: w, height: h, adjust: a, ascii } = p;
  let out: OutFrame;
  if (isMono(p)) {
    const gray = adjustToLuma(data, a, bg);
    out = { kind: 'mono', bits: ascii ? asciiToMono(gray, w, h, ascii) : toMono(gray, w, h, a.threshold, a.dither) };
  } else {
    out = { kind: 'rgb565', px: ascii ? asciiTo565(adjustToRgba(data, a, bg), w, h, ascii, bg) : adjustTo565(data, a, bg) };
  }
  frameCache.set(f.data, { key, cels: f.cels, out });
  return out;
}

// Color reduction across the whole animation (shared palette), cached until frames or settings change.
let quantCache: { key: string; frames: Frame[]; q: Quantized } | null = null;

export function projectQuantization(p: Project, maxColors: number): Quantized {
  const key = processKey(p) + '|' + maxColors;
  if (
    quantCache &&
    quantCache.key === key &&
    quantCache.frames.length === p.frames.length &&
    quantCache.frames.every((f, i) => f.data === p.frames[i].data && f.cels === p.frames[i].cels)
  ) {
    return quantCache.q;
  }
  const px = p.frames.map((f) => (processFrame(p, f) as { px: Uint16Array }).px);
  const q = quantize(px, maxColors);
  quantCache = { key, frames: p.frames.slice(), q };
  return q;
}

// Frame as the panel will show it, including the "colors" limit.
export function outputFrame(p: Project, f: Frame): OutFrame {
  const out = processFrame(p, f);
  if (out.kind === 'mono' || p.adjust.colors === 0) return out;
  const q = projectQuantization(p, p.adjust.colors);
  const px = new Uint16Array(out.px.length);
  for (let i = 0; i < px.length; i++) px[i] = q.palette[q.map[out.px[i]]];
  return { kind: 'rgb565', px };
}
