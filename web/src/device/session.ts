import { encodeProject } from '../codec/encode';
import { freezeMotion } from '../layers/raster';
import { store, toast } from '../model/store';
import { retarget } from '../model/project';
import { getPreset, sameDisplay } from '../model/presets';
import type { Project } from '../model/types';
import { device, deviceConnectionKey, isServedByBoard, presetForDevice, setUsbLink, usbConnected, type DeviceInfo } from './api';
import { SerialLink } from './serial';
import { t } from '../i18n';

let usb: SerialLink | null = null;
let connecting: Promise<DeviceInfo> | null = null;

export function connectUsb(reuseGranted = false): Promise<DeviceInfo> {
  if (usbConnected()) return refreshDevice();
  if (connecting) return connecting;
  const connect = async () => {
    const link = await SerialLink.connect(reuseGranted);
    usb = link;
    setUsbLink(link);
    link.onClose = () => {
      if (usb !== link) return;
      usb = null;
      setUsbLink(null);
      generation++;
      liveAbort?.abort();
      store.set({ deviceInfo: null, deviceTransport: null, live: false });
      toast(t('The USB cable was disconnected. Connect again to continue.'), true);
    };
    try {
      const info = await refreshDevice();
      matchDisplay(info);
      return info;
    } catch (error) {
      link.onClose = null;
      if (usb === link) { usb = null; setUsbLink(null); }
      await link.close();
      throw error;
    }
  };
  connecting = connect().finally(() => { connecting = null; });
  return connecting;
}

export async function disconnectUsb() {
  const link = usb;
  if (store.state.live || liveTask) await setLive(false);
  if (usb === link) { usb = null; setUsbLink(null); }
  if (link) { link.onClose = null; await link.close(); }
  store.set({ deviceInfo: null, deviceTransport: null });
}

export async function refreshDevice(): Promise<DeviceInfo> {
  const host = store.state.deviceHost;
  const connection = deviceConnectionKey(host);
  const current = () => connection === deviceConnectionKey(store.state.deviceHost);
  try {
    const info = await device.info(host);
    if (!current()) throw new Error(t('The board connection changed'));
    store.set({ deviceInfo: info, deviceTransport: usbConnected() ? 'usb' : 'wifi' });
    syncClock(host, connection, info);
    return info;
  } catch (e) {
    if (current()) {
      generation++;
      liveAbort?.abort();
      store.set({ deviceInfo: null, deviceTransport: usbConnected() ? 'usb' : null, live: false });
    }
    throw e;
  }
}

// The board has no battery-backed clock: give it ours whenever it is unset or drifting.
let clockSynced = { connection: '', at: 0 };
function syncClock(host: string, connection: string, info: DeviceInfo) {
  if (info.time === undefined) return; // firmware without clock support
  const drift = Math.abs(info.time - Date.now() / 1000);
  const recent = clockSynced.connection === connection && Date.now() - clockSynced.at < 60000;
  if (drift < 3 || recent) return;
  clockSynced = { connection, at: Date.now() };
  device.setTime(host).catch(() => { clockSynced.at = 0; });
}

// When the editor is opened from the board, connect automatically and match its display.
export async function autoConnect() {
  if (!isServedByBoard() && !store.state.deviceHost && !import.meta.env.VITE_DEVICE_PROXY) return;
  try {
    const info = await refreshDevice();
    matchDisplay(info);
  } catch {
    /* board not reachable: stay offline */
  }
}

function isBlank(p: Project) {
  return p.frames.length === 1 && !p.frames[0].cels && !p.frames[0].data.some((v, i) => i % 4 === 3 && v !== 0);
}

function matchDisplay(info: DeviceInfo) {
  const presetId = presetForDevice(info);
  const p = store.state.project;
  if (!presetId || presetId === p.presetId) return;
  // A drawing keeps its own rotation; only a different panel is worth mentioning.
  if (sameDisplay(presetId, p.presetId) && !isBlank(p)) return;
  if (isBlank(p)) store.load(retarget(p, presetId));
  else toast(t('The board has the {display}. Switch to it in "Display preview".', { display: getPreset(presetId).name }));
}

// Live preview: sends the current frame as a single-frame .dpa. Only one request is in flight;
// edits made meanwhile are coalesced into the next send.
let liveTask: Promise<void> | null = null;
let liveAbort: AbortController | null = null;
let pending = false;
let generation = 0;

export async function sendLiveFrame() {
  if (!store.state.live) return;
  if (liveTask) {
    pending = true;
    return liveTask;
  }
  const g = generation;
  const controller = new AbortController();
  liveAbort = controller;
  const task = (async () => {
    try {
      do {
        pending = false;
        const { project: p, frameIndex, deviceHost } = store.state;
        const { bytes } = await encodeProject({ ...freezeMotion(p, p.frames[frameIndex]), frames: [p.frames[frameIndex]], loop: 0 }, undefined, controller.signal);
        if (!store.state.live || generation !== g) break;
        await device.live(deviceHost, bytes);
      } while (pending && store.state.live && generation === g);
    } catch (e) {
      if (generation === g && store.state.live) {
        store.set({ live: false });
        toast((e as Error).message, true);
      }
    }
  })();
  liveTask = task;
  try { await task; }
  finally {
    if (liveTask === task) liveTask = null;
    if (liveAbort === controller) liveAbort = null;
    if (pending && store.state.live) queueMicrotask(sendLiveFrame);
  }
}

export async function setLive(on: boolean) {
  const g = ++generation;
  liveAbort?.abort();
  store.set({ live: on });
  if (on) {
    await sendLiveFrame();
  } else {
    pending = false;
    await liveTask;
    if (g === generation && !store.state.live) await device.liveEnd(store.state.deviceHost).catch(() => {});
  }
}
