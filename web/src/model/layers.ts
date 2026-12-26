// Layer actions: add from the insert panel (click or drag & drop), move, resize, edit, bake;
// paint layers: lift part of the drawing into a layer, draw on it, merge it back.

import { copyChanges } from '../editor/tools';
import { MAX_FRAME_BYTES } from '../import/limits';
import { parseFormat, usesSeconds } from '../layers/clock';
import { ICONS } from '../layers/catalog';
import { smoothFrames } from '../layers/motion';
import { celInto, celRect, compositeCel, flipCel, liftPixels, trimCel, type Box } from '../layers/paint';
import { composite, stickerBitmap, stickerPosition, widgetsFor } from '../layers/raster';
import { getPreset } from './presets';
import { store, toast } from './store';
import type { Cel, ClockLayer, Frame, Layer, MotionDir, PaintLayer, Pixels, Project, StickerLayer } from './types';
import { t } from '../i18n';

export type InsertItem =
  | { type: 'emoji'; char: string }
  | { type: 'icon'; name: string }
  | { type: 'text' }
  | { type: 'clock'; format: string };

export const INSERT_MIME = 'application/x-display-editor-insert';

const newId = () => Math.random().toString(36).slice(2, 10);

export function layersOf(p: Project): Layer[] {
  return p.layers ?? [];
}

export function selectedLayer(): Layer | null {
  const id = store.state.selectedLayer;
  return (id && layersOf(store.state.project).find((l) => l.id === id)) || null;
}

// The paint layer that drawing tools work on (null = the background drawing).
export function paintTarget(p: Project, selected: string | null): PaintLayer | null {
  const l = selected ? layersOf(p).find((x) => x.id === selected) : undefined;
  return l?.kind === 'paint' ? l : null;
}

export function withCel(f: Frame, id: string, cel: Cel | null): Frame {
  const cels = { ...f.cels };
  if (cel) cels[id] = cel;
  else delete cels[id];
  return { ...f, cels: Object.keys(cels).length ? cels : undefined };
}

// Screen area of the canvas (clocks are drawn only there).
export function canvasScreenRect(p: Project) {
  return { x: p.offsetX, y: p.offsetY, w: p.width * p.scale, h: p.height * p.scale };
}

function union(a: Box | null, b: Box): Box {
  if (!a) return b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// Layer bounds in canvas pixels (clocks converted from screen pixels). Paint layers use their pixels
// on the given frame, or on all frames when that frame has none.
export function layerBounds(p: Project, l: Layer, frameIndex = store.state.frameIndex): Box {
  if (l.kind === 'paint') {
    const cel = p.frames[frameIndex]?.cels?.[l.id];
    if (cel) return celRect(l, cel);
    let box: Box | null = null;
    for (const f of p.frames) if (f.cels?.[l.id]) box = union(box, celRect(l, f.cels[l.id]));
    return box ?? { x: l.x, y: l.y, w: 4 * l.scale, h: 4 * l.scale };
  }
  if (l.kind === 'sticker') {
    const b = stickerBitmap(l), f = p.frames[frameIndex];
    const at = b && f ? stickerPosition(p, l, b, f) : l;
    return { x: at.x, y: at.y, w: b?.w ?? l.size, h: b?.h ?? l.size };
  }
  const w = widgetsFor(p);
  const i = w?.layers.findIndex((c) => c.id === l.id) ?? -1;
  const box = i >= 0 ? w!.boxes[i] : { x: l.x, y: l.y, w: l.size * 3, h: l.size };
  return { x: (box.x - p.offsetX) / p.scale, y: (box.y - p.offsetY) / p.scale, w: box.w / p.scale, h: box.h / p.scale };
}

function defaultClockSize(p: Project, format: string): number {
  const s = getPreset(p.presetId);
  const time = parseFormat(format).some((x) => x.kind === 'number' && (x.field === 'hour' || x.field === 'hour12'));
  const big = Math.min(s.height * 0.4, s.width * (usesSeconds(format) ? 0.14 : 0.2));
  return Math.max(8, Math.round(time ? big : big * 0.55));
}

function makeLayer(p: Project, item: InsertItem): Layer {
  const mono = getPreset(p.presetId).color === 'mono';
  if (item.type === 'clock') {
    return {
      kind: 'clock', id: newId(), x: p.offsetX, y: p.offsetY, size: defaultClockSize(p, item.format),
      color: '#ffffff', font: 'sans', bold: true, align: 'center', format: item.format,
    };
  }
  const size = Math.max(8, Math.round(Math.min(p.width, p.height) * (item.type === 'text' ? 0.22 : 0.35)));
  return {
    kind: 'sticker', id: newId(), x: 0, y: 0, size,
    color: mono ? '#ffffff' : item.type === 'icon' ? '#ffcc00' : '#ffffff',
    outline: false, crisp: p.scale >= 3 || mono,
    source: item.type === 'emoji' ? { type: 'emoji', char: item.char }
      : item.type === 'icon' ? { type: 'icon', name: item.name }
      : { type: 'text', text: t('Hello'), font: 'sans', bold: true },
  };
}

// Centres the layer on (cx, cy) in canvas pixels, keeping it on the canvas where possible.
function centreAt(p: Project, l: Layer, cx: number, cy: number): Layer {
  const probe = { ...p, layers: [...layersOf(p), l] };
  const b = layerBounds(probe, l);
  let x = cx - b.w / 2, y = cy - b.h / 2;
  x = Math.max(0, Math.min(p.width - b.w, x));
  y = Math.max(0, Math.min(p.height - b.h, y));
  if (l.kind === 'sticker') return { ...l, x: Math.round(x), y: Math.round(y) };
  return { ...l, x: Math.round(p.offsetX + x * p.scale), y: Math.round(p.offsetY + y * p.scale) };
}

export function addLayer(item: InsertItem, at?: { x: number; y: number }) {
  const p = store.state.project;
  if (item.type === 'clock' && layersOf(p).filter((l) => l.kind === 'clock').length >= 8) {
    toast(t('Up to {n} clocks/dates per animation', { n: 8 }), true);
    return;
  }
  const layer = centreAt(p, makeLayer(p, item), at?.x ?? p.width / 2, at?.y ?? p.height / 2);
  store.commit({ ...p, layers: [...layersOf(p), layer] });
  store.set({ selectedLayer: layer.id, tool: 'select', sideTab: 'insert', playing: false });
}

export function updateLayer(id: string, patch: Partial<StickerLayer> | Partial<ClockLayer> | Partial<PaintLayer>, live = false) {
  const p = store.state.project;
  const layers = layersOf(p).map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l));
  const next = { ...p, layers };
  if (live) store.setLive(next);
  else store.commit(next);
}

// Frames without the paint layer's cels.
function dropCels(p: Project, id: string): Frame[] {
  return p.frames.map((f) => (f.cels?.[id] ? withCel(f, id, null) : f));
}

export function removeLayer(id: string) {
  const p = store.state.project;
  store.commit({ ...p, frames: dropCels(p, id), layers: layersOf(p).filter((l) => l.id !== id) });
  if (store.state.selectedLayer === id) store.set({ selectedLayer: null });
}

export function duplicateLayer(id: string) {
  const p = store.state.project;
  const l = layersOf(p).find((x) => x.id === id);
  if (!l) return;
  const step = l.kind === 'clock' ? 4 * p.scale : 4;
  const copy = { ...l, id: newId(), x: l.x + step, y: l.y + step } as Layer;
  if (copy.kind === 'paint') copy.name = `${copy.name} 2`;
  const frames = l.kind !== 'paint' ? p.frames
    : p.frames.map((f) => (f.cels?.[l.id] ? withCel(f, copy.id, f.cels[l.id]) : f));
  const layers = layersOf(p).slice();
  layers.splice(layers.indexOf(l) + 1, 0, copy);
  store.commit({ ...p, frames, layers });
  store.set({ selectedLayer: copy.id });
}

export function moveLayerOrder(id: string, toFront: boolean) {
  const p = store.state.project;
  const l = layersOf(p).find((x) => x.id === id);
  if (!l) return;
  const rest = layersOf(p).filter((x) => x.id !== id);
  store.commit({ ...p, layers: toFront ? [...rest, l] : [l, ...rest] });
}

// Paints a sticker or paint layer into the background drawing for good (this frame or all). A
// sticker is then removed; a paint layer loses this frame's pixels, or goes when merged everywhere.
export function bakeLayer(id: string, allFrames: boolean) {
  const { project: p, frameIndex } = store.state;
  const l = layersOf(p).find((x) => x.id === id);
  if (!l || l.kind === 'clock') return;
  const b = l.kind === 'sticker' ? stickerBitmap(l) : null;
  if (l.kind === 'sticker' && !b) return;
  const frames = p.frames.map((f, i) => {
    if (!allFrames && i !== frameIndex) return f;
    if (l.kind === 'paint') {
      const cel = f.cels?.[l.id];
      if (!cel) return f;
      const data = f.data.slice();
      compositeCel(data, p.width, p.height, l, cel);
      return withCel({ ...f, data }, l.id, null);
    }
    const data = f.data.slice(), at = stickerPosition(p, l, b!, f);
    composite(data, p.width, p.height, b!, at.x, at.y);
    return { ...f, data };
  });
  const keep = l.kind === 'paint' && !allFrames;
  store.commit({ ...p, frames, layers: keep ? layersOf(p) : layersOf(p).filter((x) => x.id !== id) });
  if (!keep) store.set({ selectedLayer: null });
  toast(allFrames ? t('Stamped onto every frame') : t('Stamped onto this frame'));
}

function nextLayerName(p: Project): string {
  const n = layersOf(p).filter((l) => l.kind === 'paint').length + 1;
  return t('Layer {n}', { n });
}

// The layers with one more on top (below the clocks, which the board always draws last).
function withLayerOnTop(p: Project, layer: PaintLayer): Layer[] {
  const layers = layersOf(p).slice();
  const firstClock = layers.findIndex((l) => l.kind === 'clock');
  layers.splice(firstClock < 0 ? layers.length : firstClock, 0, layer);
  return layers;
}

// A new, empty paint layer above the others, selected for drawing.
export function addPaintLayer() {
  const p = store.state.project;
  const layer: PaintLayer = { kind: 'paint', id: newId(), name: nextLayerName(p), x: 0, y: 0, scale: 1 };
  store.commit({ ...p, layers: withLayerOnTop(p, layer) });
  const tool = store.state.tool === 'select' ? 'pencil' : store.state.tool;
  store.set({ selectedLayer: layer.id, sideTab: 'layers', playing: false, tool });
}

// Puts a picture (w × h canvas pixels) in the middle of `p` as a layer shown on every frame.
export function addPictureLayer(p: Project, name: string, data: Pixels, w: number, h: number, at?: { x: number; y: number }): boolean {
  const cel = trimCel(data, w, h, 0, 0);
  if (!cel) return false;
  const x = Math.round((at?.x ?? p.width / 2) - w / 2), y = Math.round((at?.y ?? p.height / 2) - h / 2);
  const layer: PaintLayer = { kind: 'paint', id: newId(), name, x, y, scale: 1, everyFrame: true };
  store.commit({ ...p, frames: p.frames.map((f) => withCel(f, layer.id, cel)), layers: withLayerOnTop(p, layer) }, Math.min(store.state.frameIndex, p.frames.length - 1));
  store.set({ selectedLayer: layer.id, sideTab: 'layers', playing: false, tool: 'select', startDismissed: true });
  return true;
}

// Moves the background drawing inside `rect` (canvas pixels; null = everything) into a new paint
// layer, on this frame or every frame. Returns false when there was nothing to take.
export function liftToLayer(rect: Box | null, allFrames: boolean): boolean {
  const { project: p, frameIndex } = store.state;
  const area = rect ?? { x: 0, y: 0, w: p.width, h: p.height };
  const lifted = p.frames.map((f, i) => (allFrames || i === frameIndex ? liftPixels(f.data, p.width, p.height, area) : null));
  let box: Box | null = null;
  for (const r of lifted) if (r?.cel) box = union(box, r.cel);
  if (!box) {
    toast(t('Nothing drawn there to lift'), true);
    return false;
  }
  const o = box;
  const layer: PaintLayer = { kind: 'paint', id: newId(), name: nextLayerName(p), x: o.x, y: o.y, scale: 1 };
  const frames = p.frames.map((f, i) => {
    const r = lifted[i];
    if (!r?.cel) return f;
    return withCel({ ...f, data: r.rest }, layer.id, { ...r.cel, x: r.cel.x - o.x, y: r.cel.y - o.y });
  });
  // Just above the background, so it stays under the stickers it was under before.
  store.commit({ ...p, frames, layers: [layer, ...layersOf(p)] });
  store.set({ selectedLayer: layer.id, tool: 'select', sideTab: 'layers', playing: false });
  toast(t('Turned into a layer: drag to move, drag the corner to resize'));
  return true;
}

// Turns a sticker (emoji / icon / text) into a paint layer with the same pixels on every frame, in
// the same place in the list, so it can be drawn on. Returns the new layer.
export function rasterizeSticker(id: string): PaintLayer | null {
  const p = store.state.project;
  const l = layersOf(p).find((x): x is StickerLayer => x.id === id && x.kind === 'sticker');
  const b = l && stickerBitmap(l);
  if (!l || !b) return null;
  const cel = trimCel(new Uint8ClampedArray(b.data), b.w, b.h, 0, 0);
  const src = l.source;
  const name = src.type === 'emoji' ? src.char
    : src.type === 'text' ? src.text || t('Text')
    : t(ICONS.find((i) => i.id === src.name)?.label ?? 'Icon');
  const x = Math.round(l.x), y = Math.round(l.y);
  const layer: PaintLayer = { kind: 'paint', id: newId(), name, x, y, scale: 1, ...(l.hidden && { hidden: true }), ...(!l.motion && { everyFrame: true }) };
  // One shared cel; a moving sticker keeps its path as a different cel position on each frame.
  const frames = !cel ? p.frames : p.frames.map((f) => {
    if (!l.motion) return withCel(f, layer.id, cel);
    const pos = stickerPosition(p, l, b, f);
    return withCel(f, layer.id, { ...cel, x: cel.x + pos.x - x, y: cel.y + pos.y - y });
  });
  store.commit({ ...p, frames, layers: layersOf(p).map((x) => (x.id === id ? layer : x)) });
  store.set({ selectedLayer: layer.id });
  return layer;
}

export function setCel(frameIndex: number, id: string, cel: Cel | null, live = false) {
  const p = store.state.project;
  const frames = p.frames.slice();
  frames[frameIndex] = withCel(frames[frameIndex], id, cel);
  if (live) store.setLive({ ...p, frames });
  else store.commit({ ...p, frames }, frameIndex);
}

// Work area of a stroke on a paint layer, in layer pixels.
export interface StrokeArea { ox: number; oy: number; w: number; h: number }

// The frames after a stroke on a paint layer that turned `base` into `work` (both covering `area`):
// on this frame, or repeated on every frame. Frames sharing a cel go on sharing it.
export function strokeOnLayer(frames: Frame[], frameIndex: number, id: string, area: StrokeArea, base: Pixels, work: Pixels, all: boolean): Frame[] {
  const { ox, oy, w, h } = area;
  const made = new Map<Cel | undefined, Cel | null>([[frames[frameIndex].cels?.[id], trimCel(work, w, h, ox, oy)]]);
  return frames.map((f, i) => {
    if (!all && i !== frameIndex) return f;
    const old = f.cels?.[id];
    if (!made.has(old)) {
      // This frame's own pixels (none yet = empty) may reach outside the stroke's area.
      const own = old ?? { x: ox, y: oy, w, h };
      const x0 = Math.min(ox, own.x), y0 = Math.min(oy, own.y);
      const W = Math.max(ox + w, own.x + own.w) - x0, H = Math.max(oy + h, own.y + own.h) - y0;
      const grow = (data: Pixels) => celInto({ x: ox, y: oy, w, h, data }, x0, y0, W, H);
      made.set(old, trimCel(copyChanges(grow(base), grow(work), celInto(old, x0, y0, W, H)), W, H, x0, y0));
    }
    return withCel(f, id, made.get(old)!);
  });
}

// Makes a sticker cross the screen (null = stand still). Movement needs enough frames: a still
// picture or an animation with long holds is cut into short frames first.
export function setMotion(id: string, dir: MotionDir | null) {
  const { project: p, frameIndex } = store.state;
  const l = layersOf(p).find((x): x is StickerLayer => x.id === id && x.kind === 'sticker');
  const b = l && stickerBitmap(l);
  if (!l || !b) return;
  if (!dir) { updateLayer(id, { motion: undefined }); return; }
  const sideways = dir === 'left' || dir === 'right';
  const size = sideways ? p.width : p.height, travel = size + (sideways ? b.w : b.h);
  const minMs = Math.max(2000, Math.min(12000, (travel / size) * 2000)); // about half a screen per second
  const max = Math.min(300, Math.floor(MAX_FRAME_BYTES / (p.width * p.height * 4)));
  const frames = smoothFrames(p.frames, minMs, 50, max);
  const layers = layersOf(p).map((x) => (x.id === id ? { ...l, motion: { dir, loops: l.motion?.loops ?? 1 } } : x));
  store.commit({ ...p, frames, layers }, Math.max(0, frames.findIndex((f) => f.id === p.frames[frameIndex].id)));
  if (frames !== p.frames) {
    // A single picture is now many equal frames: keep editing it as one.
    if (p.frames.length === 1) store.set({ drawAll: true });
    toast(t('Made {n} frames so it can move smoothly', { n: frames.length }));
  }
}

// Sets a paint layer's scale, keeping the top-left corner of its pixels on this frame in place.
export function scaleLayer(id: string, scale: number, live = false, from?: { layer: PaintLayer; bounds: Box }) {
  const p = store.state.project;
  const l = from?.layer ?? layersOf(p).find((x): x is PaintLayer => x.id === id && x.kind === 'paint');
  if (!l) return;
  const b = from?.bounds ?? layerBounds(p, l);
  scale = Math.max(0.25, Math.min(16, scale));
  // The box's corner sits at layer pixel (b.x - l.x) / l.scale.
  const x = Math.round(b.x - ((b.x - l.x) / l.scale) * scale), y = Math.round(b.y - ((b.y - l.y) / l.scale) * scale);
  updateLayer(id, { scale, x, y }, live);
}

// Flips the paint layer's pixels around their own centre, on this frame (every frame for a still picture).
export function flipLayer(id: string, horizontal: boolean) {
  const { project: p, frameIndex } = store.state;
  const cel = p.frames[frameIndex].cels?.[id];
  if (!cel) return;
  if (!paintTarget(p, id)?.everyFrame) { setCel(frameIndex, id, flipCel(cel, horizontal)); return; }
  const made = new Map<Cel, Cel>();
  const frames = p.frames.map((f) => {
    const old = f.cels?.[id];
    if (!old) return f;
    if (!made.has(old)) made.set(old, flipCel(old, horizontal));
    return withCel(f, id, made.get(old)!);
  });
  store.commit({ ...p, frames });
}

export function nudgeLayer(id: string, dx: number, dy: number) {
  const p = store.state.project;
  const l = layersOf(p).find((x) => x.id === id);
  if (!l) return;
  const k = l.kind === 'clock' ? p.scale : 1;
  updateLayer(id, { x: l.x + dx * k, y: l.y + dy * k });
}
