type HandleInfo = { handle: string; origin?: string };
type OpaqueTarget = object;
interface CaptureDevices extends MediaDevices {
  setCaptureHandleConfig?(config: {handle: string; exposeOrigin: boolean; permittedOrigins: string[]}): void;
}
interface CaptureTrack extends MediaStreamTrack {
  getCaptureHandle?(): HandleInfo | null;
  restrictTo?(target: OpaqueTarget): Promise<void>;
  cropTo?(target: OpaqueTarget): Promise<void>;
}
type TargetFactory = {fromElement(el: HTMLElement): Promise<OpaqueTarget>};
type TargetWindow = Window & {RestrictionTarget?: TargetFactory; CropTarget?: TargetFactory};
type ScopedDisplayOptions = DisplayMediaStreamOptions & {
  preferCurrentTab?: boolean;
  selfBrowserSurface?: 'include';
  surfaceSwitching?: 'exclude';
  monitorTypeSurfaces?: 'exclude';
  systemAudio?: 'exclude';
};

export const scopedBrowserRequired = 'Faqat vositani uzatish uchun yangilangan Chrome yoki Edge ishlating. Boshqa brauzerda vositani alohida varaqda ochib, «Ekran» orqali o‘sha varaqni tanlang.';
export const scopedWrongTab = 'Jonli dars ochilgan «Shu varaq»ni tanlang. Boshqa varaq, oyna yoki butun ekran uzatilmadi.';
export const scopedCannotCrop = 'Faqat vosita sahnasini ajratib bo‘lmadi. Hech narsa uzatilmadi.';

export function isMatchingCapture(handle: HandleInfo | null | undefined, expected: HandleInfo): boolean {
  return Boolean(handle && handle.handle === expected.handle && handle.origin === expected.origin);
}

export function scopedCaptureSupported(w = window as TargetWindow, d = navigator.mediaDevices as CaptureDevices | undefined): boolean {
  return Boolean(w.isSecureContext && typeof d?.getDisplayMedia === 'function' && d.setCaptureHandleConfig &&
    typeof w.crypto?.randomUUID === 'function' && (w.RestrictionTarget?.fromElement || w.CropTarget?.fromElement));
}

/** Called directly from a user click; no RPC or awaited task before the consent prompt. */
export async function captureTeachingRegion(element: HTMLElement, stillCurrent: () => boolean): Promise<MediaStream> {
  const w = window as TargetWindow;
  const d = navigator.mediaDevices as CaptureDevices;
  if (!scopedCaptureSupported(w,d)) throw new Error(scopedBrowserRequired);
  const expected = {handle: w.crypto.randomUUID(), origin: w.location.origin};
  d.setCaptureHandleConfig!({handle: expected.handle, exposeOrigin: true, permittedOrigins: [expected.origin]});
  const restricted = w.RestrictionTarget?.fromElement(element).catch(() => null);
  const cropped = w.CropTarget?.fromElement(element).catch(() => null);
  const opts: ScopedDisplayOptions = {
    video: { frameRate: { ideal: 16, max: 24 } },
    audio: false, preferCurrentTab: true, selfBrowserSurface: 'include',
    systemAudio: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude'
  };
  const stream = await d.getDisplayMedia(opts);
  try {
    const track = stream.getVideoTracks()[0] as CaptureTrack | undefined;
    if (!track || !stillCurrent() || !element.isConnected) throw new Error(scopedCannotCrop);
    if (track.getSettings().displaySurface !== 'browser' || !isMatchingCapture(track.getCaptureHandle?.(), expected)) {
      throw new Error(scopedWrongTab);
    }
    // Do not allow a tab navigation/source switch to send a frame from somewhere else.
    track.addEventListener('capturehandlechange', () => {
      if (!isMatchingCapture(track.getCaptureHandle?.(), expected)) {
        track.stop();
        track.dispatchEvent(new Event('ended'));
      }
    });
    let clipped = false;
    if (restricted && track.restrictTo) {
      const target = await restricted;
      if (target) {
        try { await track.restrictTo(target); clipped = true; } catch {}
      }
    }
    if (!clipped && cropped && track.cropTo) {
      const target = await cropped;
      if (target) {
        try { await track.cropTo(target); clipped = true; } catch {}
      }
    }
    if (!clipped || !stillCurrent() || track.readyState !== 'live' || !isMatchingCapture(track.getCaptureHandle?.(), expected)) {
      throw new Error(scopedCannotCrop);
    }
    // Never pass any browser audio on the teaching presentation track.
    for (const audio of stream.getAudioTracks()) { audio.stop(); stream.removeTrack(audio); }
    return stream;
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}
