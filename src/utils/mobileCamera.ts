/**
 * Universal Mobile Camera Utilities
 * Fixes Android / Samsung Galaxy (e.g. A15 multi-lens Camera2) & iOS WebRTC focus issues:
 * - Graceful multi-step getUserMedia fallback ladder (never hard-fails on resolution constraints)
 * - Smart rear-lens ranking (prefers primary AF back lens, avoids fixed-focus ultrawide lenses)
 * - Per-property safe applyConstraints (so one unsupported key never cancels focusMode)
 * - Tap-to-focus with pointsOfInterest + single-shot -> continuous AF pulse
 * - Hardware Zoom & Manual Focus Distance control helpers
 */

export interface ExtendedMediaTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  focusMode?: string[];
  focusDistance?: { min: number; max: number; step?: number };
  zoom?: { min: number; max: number; step?: number };
  exposureMode?: string[];
  whiteBalanceMode?: string[];
  pointsOfInterest?: boolean;
}

export interface ExtendedMediaTrackSettings extends MediaTrackSettings {
  focusMode?: string;
  focusDistance?: number;
  zoom?: number;
  torch?: boolean;
}

export interface CameraControlCapabilities {
  focusModes: string[];
  supportsContinuousFocus: boolean;
  supportsSingleShotFocus: boolean;
  supportsManualFocus: boolean;
  focusDistance: { min: number; max: number; step: number } | null;
  zoom: { min: number; max: number; step: number } | null;
  torch: boolean;
  currentZoom: number;
  currentFocusMode: string;
  currentFocusDistance: number | null;
}

/**
 * Safely apply one constraint key at a time via `advanced: [{ [key]: value }]`.
 * Android Chrome frequently rejects an entire `applyConstraints` call if even ONE
 * property in a multi-key object isn't supported by that specific Camera2 HAL.
 */
export async function applySafeTrackConstraint(
  track: MediaStreamTrack | null | undefined,
  constraint: Record<string, unknown>
): Promise<boolean> {
  if (!track || track.readyState !== 'live' || typeof track.applyConstraints !== 'function') {
    return false;
  }
  try {
    await track.applyConstraints({
      advanced: [constraint as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    try {
      await track.applyConstraints(constraint as MediaTrackConstraints);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Open a camera stream using a progressive fallback ladder so every phone, tablet,
 * and desktop USB webcam succeeds even if high-res, facingMode, or OS default #0 fails.
 */
export async function openMobileFriendlyCameraStream(deviceId?: string): Promise<MediaStream> {
  const isMobileDevice =
    typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

  const attempts: MediaStreamConstraints[] = deviceId
    ? [
        {
          video: {
            deviceId: { exact: deviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        },
        {
          video: {
            deviceId: { exact: deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        },
        {
          video: { deviceId: { exact: deviceId } },
          audio: false,
        },
        {
          video: { deviceId: { ideal: deviceId } },
          audio: false,
        },
      ]
    : isMobileDevice
      ? [
          {
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          },
          {
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          },
          {
            video: { facingMode: 'environment' },
            audio: false,
          },
          {
            video: true,
            audio: false,
          },
        ]
      : [
          // Desktop / USB webcams: avoid facingMode='environment' which some Windows UVC drivers reject
          {
            video: {
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          },
          {
            video: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          },
          {
            video: true,
            audio: false,
          },
        ];

  let lastErr: unknown = null;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      // Don't retry if user explicitly denied permission
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        throw err;
      }
    }
  }

  // Fallback for Windows/macOS desktop where OS default device #0 is an unavailable virtual/IR/busy camera:
  // enumerate all videoinput devices and try each physical webcam directly!
  if (!deviceId && navigator.mediaDevices?.enumerateDevices) {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const cams = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
      // Prefer real USB/integrated cameras ahead of virtual/IR sensors
      const sorted = [...cams].sort((a, b) => {
        const score = (lbl: string) => {
          const low = (lbl || '').toLowerCase();
          if (/\b(virtual|obs|snap|manycam|ir\b|infrared|depth)\b/.test(low)) return -10;
          if (/\b(usb|logitech|brio|c920|c922|elgato|razer|webcam|hd pro|camera)\b/.test(low)) return 10;
          return 0;
        };
        return score(b.label) - score(a.label);
      });
      for (const cam of sorted) {
        for (const c of [
          { video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
          { video: { deviceId: { exact: cam.deviceId } }, audio: false },
        ] as MediaStreamConstraints[]) {
          try {
            return await navigator.mediaDevices.getUserMedia(c);
          } catch (err) {
            lastErr = err;
            if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
              throw err;
            }
          }
        }
      }
    } catch (enumErr) {
      if (enumErr instanceof DOMException && (enumErr.name === 'NotAllowedError' || enumErr.name === 'SecurityError')) {
        throw enumErr;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Could not open any camera stream.');
}

/**
 * Score rear camera labels on multi-lens Android & iOS phones (e.g. Samsung Galaxy A15:
 * camera2 0 facing back [50MP Main AF], camera2 2 facing back [5MP Fixed-Focus Ultrawide],
 * camera2 3 facing back [2MP Macro]).
 * Prefers the primary autofocus back lens and avoids fixed-focus ultrawide lenses!
 */
export function isRearCameraLabel(label: string): boolean {
  const low = (label || '').toLowerCase();
  if (/\b(front|user|selfie|facetime|facing front)\b/.test(low)) return false;
  return /\b(back|rear|environment|facing back|world)\b/.test(low);
}

export function isFrontCameraLabel(label: string): boolean {
  const low = (label || '').toLowerCase();
  return /\b(front|user|selfie|facetime|facing front)\b/.test(low);
}

export function isLikelyUltraWideLabel(label: string): boolean {
  const low = (label || '').toLowerCase();
  return /ultra[\s-]?wide|0\.5x|0\.6x|\bwide[\s-]?angle\b/.test(low);
}

export function scoreRearCameraDevice(device: MediaDeviceInfo, index: number): number {
  const low = (device.label || '').toLowerCase();
  let score = 0;

  if (isFrontCameraLabel(low)) return -100;
  if (isRearCameraLabel(low)) score += 60;

  // Strongly prefer the primary main back camera ("camera2 0, facing back" on Samsung/Android, "Back Camera" on iOS)
  if (/camera2\s*0\b/.test(low)) score += 40;
  if (/\bmain\b|\bprimary\b|\bstandard\b/.test(low)) score += 25;
  if (/triple|dual/.test(low) && !/ultra/.test(low)) score += 18;

  // Penalize fixed-focus ultrawide and depth/ToF sensors
  if (isLikelyUltraWideLabel(low)) score -= 45;
  if (/\bdepth\b|\btof\b|\binfrared\b|\bir\b/.test(low)) score -= 80;
  if (/\bmacro\b/.test(low)) score -= 5; // macro is usable as an alternate lens, just not default over main AF
  if (/\btelephoto\b/.test(low)) score -= 10;

  // Slight tiebreaker favoring earlier device index (usually sensor 0 = main back camera)
  score -= index * 0.5;
  return score;
}

export function getShortCameraLensLabel(device: MediaDeviceInfo, index: number): string {
  const raw = (device.label || '').trim();
  const low = raw.toLowerCase();
  if (!raw) return `Lens ${index + 1}`;
  if (isFrontCameraLabel(low)) return 'Front';
  if (isLikelyUltraWideLabel(low)) return 'Ultra-Wide';
  if (/\bmacro\b/.test(low)) return 'Macro';
  if (/\btelephoto\b/.test(low)) return 'Telephoto';
  if (/camera2\s*0\b/.test(low) || /\bmain\b/.test(low)) return 'Back Main';
  const cam2Match = low.match(/camera2\s*(\d+)/);
  if (cam2Match && isRearCameraLabel(low)) {
    return `Back #${cam2Match[1]}`;
  }
  if (isRearCameraLabel(low)) return `Back ${index + 1}`;
  return raw.length > 18 ? `${raw.slice(0, 17)}…` : raw;
}

/**
 * Inspect a live MediaStreamTrack and extract normalized focus, zoom, and torch capabilities.
 */
export function readCameraCapabilities(
  track: MediaStreamTrack | null | undefined
): CameraControlCapabilities {
  const empty: CameraControlCapabilities = {
    focusModes: [],
    supportsContinuousFocus: false,
    supportsSingleShotFocus: false,
    supportsManualFocus: false,
    focusDistance: null,
    zoom: null,
    torch: false,
    currentZoom: 1,
    currentFocusMode: 'continuous',
    currentFocusDistance: null,
  };
  if (!track) return empty;

  const caps = (track.getCapabilities?.() || {}) as ExtendedMediaTrackCapabilities;
  const settings = (track.getSettings?.() || {}) as ExtendedMediaTrackSettings;
  const focusModes = Array.isArray(caps.focusMode) ? caps.focusMode : [];

  const zoomCap =
    caps.zoom &&
    typeof caps.zoom.min === 'number' &&
    typeof caps.zoom.max === 'number' &&
    caps.zoom.max > caps.zoom.min
      ? {
          min: caps.zoom.min,
          // Support both mobile zoom (1..10) and UVC USB webcam zoom (e.g. Logitech 100..500)
          max: Math.min(caps.zoom.max, Math.max(caps.zoom.min * 5, caps.zoom.min + 1)),
          step:
            caps.zoom.step && caps.zoom.step > 0
              ? caps.zoom.step
              : caps.zoom.min >= 10
                ? Math.max(1, Math.round((caps.zoom.max - caps.zoom.min) / 40))
                : 0.1,
        }
      : null;

  const focusDistCap =
    caps.focusDistance &&
    typeof caps.focusDistance.min === 'number' &&
    typeof caps.focusDistance.max === 'number' &&
    caps.focusDistance.max > caps.focusDistance.min
      ? {
          min: caps.focusDistance.min,
          max: caps.focusDistance.max,
          step:
            caps.focusDistance.step && caps.focusDistance.step > 0
              ? caps.focusDistance.step
              : (caps.focusDistance.max - caps.focusDistance.min) / 40,
        }
      : null;

  return {
    focusModes,
    supportsContinuousFocus: focusModes.includes('continuous'),
    supportsSingleShotFocus: focusModes.includes('single-shot'),
    supportsManualFocus: focusModes.includes('manual') && Boolean(focusDistCap),
    focusDistance: focusDistCap,
    zoom: zoomCap,
    torch: Boolean(caps.torch),
    currentZoom: typeof settings.zoom === 'number' && Number.isFinite(settings.zoom) ? settings.zoom : zoomCap?.min ?? 1,
    currentFocusMode: settings.focusMode || (focusModes.includes('continuous') ? 'continuous' : focusModes[0] || 'auto'),
    currentFocusDistance:
      typeof settings.focusDistance === 'number' && Number.isFinite(settings.focusDistance)
        ? settings.focusDistance
        : focusDistCap
          ? focusDistCap.min + (focusDistCap.max - focusDistCap.min) * 0.25
          : null,
  };
}

/**
 * Wake up continuous autofocus + exposure + white balance on Android/Samsung/iOS cameras.
 * Sends each constraint individually so unsupported properties never block focusMode!
 * On phones that support single-shot + continuous, fires a quick AF pulse to lock onto close cards.
 */
export async function wakeCameraAutofocus(track: MediaStreamTrack | null | undefined): Promise<void> {
  if (!track || track.readyState !== 'live') return;
  const caps = (track.getCapabilities?.() || {}) as ExtendedMediaTrackCapabilities;
  const focusModes = Array.isArray(caps.focusMode) ? caps.focusMode : [];

  if (caps.exposureMode?.includes('continuous')) {
    await applySafeTrackConstraint(track, { exposureMode: 'continuous' });
  }
  if (caps.whiteBalanceMode?.includes('continuous')) {
    await applySafeTrackConstraint(track, { whiteBalanceMode: 'continuous' });
  }

  if (focusModes.includes('single-shot') && focusModes.includes('continuous')) {
    await applySafeTrackConstraint(track, { focusMode: 'single-shot' });
    await new Promise((r) => window.setTimeout(r, 260));
    if (track.readyState === 'live') {
      await applySafeTrackConstraint(track, { focusMode: 'continuous' });
    }
  } else if (focusModes.includes('continuous')) {
    await applySafeTrackConstraint(track, { focusMode: 'continuous' });
  } else if (focusModes.includes('single-shot')) {
    await applySafeTrackConstraint(track, { focusMode: 'single-shot' });
  }
}

/**
 * Trigger an active tap-to-focus at normalized coordinates (0..1, 0..1) on the video frame.
 * Works across Android Chrome (Samsung Camera2, Pixel, OnePlus) and iOS Safari.
 */
export async function triggerCameraTapFocus(
  track: MediaStreamTrack | null | undefined,
  normX: number,
  normY: number
): Promise<boolean> {
  if (!track || track.readyState !== 'live') return false;
  const caps = (track.getCapabilities?.() || {}) as ExtendedMediaTrackCapabilities;
  const focusModes = Array.isArray(caps.focusMode) ? caps.focusMode : [];
  const x = Math.max(0.05, Math.min(0.95, normX));
  const y = Math.max(0.05, Math.min(0.95, normY));

  let triggered = false;

  // 1. Apply pointsOfInterest when supported by the browser/HAL
  if (caps.pointsOfInterest) {
    const ok = await applySafeTrackConstraint(track, { pointsOfInterest: [{ x, y }] });
    if (ok) triggered = true;
  }

  // 2. Pulse single-shot AF (locks sharply on the tapped card), then restore continuous AF
  if (focusModes.includes('single-shot')) {
    const ok = await applySafeTrackConstraint(track, { focusMode: 'single-shot' });
    if (ok) triggered = true;
    if (focusModes.includes('continuous')) {
      window.setTimeout(() => {
        if (track.readyState === 'live') {
          void applySafeTrackConstraint(track, { focusMode: 'continuous' });
        }
      }, 650);
    }
  } else if (focusModes.includes('continuous')) {
    // Some Android phones only expose 'continuous' — briefly nudging manual->continuous forces a fresh AF hunt!
    if (focusModes.includes('manual') && caps.focusDistance) {
      await applySafeTrackConstraint(track, { focusMode: 'manual' });
      await new Promise((r) => window.setTimeout(r, 90));
    }
    const ok = await applySafeTrackConstraint(track, { focusMode: 'continuous' });
    if (ok) triggered = true;
  }

  return triggered;
}
