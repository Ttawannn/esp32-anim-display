// PNG / JPG / WebP pictures: placed on the canvas as a layer to move, resize and draw on. From a
// file, dropped on the canvas or pasted.

import { addPictureLayer, layersOf } from '../model/layers';
import { getPreset } from '../model/presets';
import { newFrame } from '../model/project';
import { store, toast } from '../model/store';
import type { Project } from '../model/types';
import { pickFile } from '../ui/common';
import { t } from '../i18n';
import { DEFAULT_PLACEMENT, placeImage } from './resample';

const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/bmp';

// Size of a w × h picture on the canvas: as it is when it fits (pixel art stays exact), otherwise
// shrunk to fit whole.
export function pictureSize(w: number, h: number, cw: number, ch: number): { w: number; h: number } {
  const k = Math.min(1, cw / w, ch / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

function isEmpty(p: Project): boolean {
  return p.frames.length === 1 && !p.frames[0].cels && !layersOf(p).length &&
    !p.frames[0].data.some((v, i) => i % 4 === 3 && v !== 0);
}

// An empty project gets the screen's full resolution, so photos are as sharp as the panel allows.
function sharpest(p: Project): Project {
  const { width, height } = getPreset(p.presetId);
  return { ...p, width, height, scale: 1, offsetX: 0, offsetY: 0, frames: [newFrame(width, height, 1000)] };
}

export async function importImage(file: File | Blob, at?: { x: number; y: number }): Promise<boolean> {
  if (file.type === 'image/gif' || file.type.startsWith('video/')) {
    toast(t('Use Create → Import GIF or Import video for moving pictures'), true);
    return false;
  }
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    toast(t("Couldn't open this picture. Try a PNG or JPG file."), true);
    return false;
  }
  try {
    const current = store.state.project, fresh = isEmpty(current);
    const p = fresh ? sharpest(current) : current;
    const { w, h } = pictureSize(bmp.width, bmp.height, p.width, p.height);
    const shrunk = w < bmp.width || h < bmp.height;
    const data = placeImage(bmp, bmp.width, bmp.height, w, h, { ...DEFAULT_PLACEMENT, fit: 'stretch', smooth: shrunk });
    const name = ('name' in file && file.name.replace(/\.[^.]+$/, '')) || t('Picture');
    if (!addPictureLayer(p, name, data, w, h, fresh ? undefined : at)) {
      toast(t('This picture is completely transparent'), true);
      return false;
    }
    toast(shrunk && p.scale > 1
      ? t('Picture added at {w}×{h}. For a sharper one, start a new full-resolution project.', { w, h })
      : t('Picture added: drag to move, drag the corner to resize'));
    return true;
  } finally {
    bmp.close();
  }
}

export async function openImageFile() {
  const file = await pickFile(IMAGE_TYPES);
  if (file) await importImage(file);
}
