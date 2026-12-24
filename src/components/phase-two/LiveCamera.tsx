import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons';
import { findCards, type FoundCard, type Quad, type Rgba } from '../../lib/scan/image-core';
import { AutoShutter, type LiveState } from '../../lib/scan/live';

interface LiveCameraProps {
  /** Photos taken so far in this scan. */
  count: number;
  onPhoto: (photo: File) => void;
  onClose: () => void;
  /** The live camera cannot be used here: open the phone's own camera instead. */
  onUnavailable: (reason: string) => void;
}

const HINTS: Record<LiveState, string> = {
  search: 'Put one card in view · कार्ड दिखाएं',
  closer: 'Come closer · पास लाएं',
  hold: 'Hold still · स्थिर रखें',
  shoot: 'Saved ✓',
  taken: 'Saved ✓ Show the next side or card',
};

const LOOK_AT = 240;

/** Looks at the camera picture several times a second and takes the photo by itself. */
export default function LiveCamera({ count, onPhoto, onClose, onUnavailable }: LiveCameraProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<LiveState>('search');
  const [outline, setOutline] = useState<{ quad: Quad; width: number; height: number } | null>(null);
  const [auto, setAuto] = useState(true);
  const [ready, setReady] = useState(false);
  const [flash, setFlash] = useState(false);
  const [torch, setTorch] = useState<boolean | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const autoRef = useRef(true);
  const shutterRef = useRef(new AutoShutter());
  const seenRef = useRef<{ frame: Rgba; card?: FoundCard } | null>(null);
  const busyRef = useRef(false);
  const callbacks = useRef({ onPhoto, onUnavailable });
  callbacks.current = { onPhoto, onUnavailable };
  autoRef.current = auto;

  const shoot = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || busyRef.current) return;
    busyRef.current = true;
    setFlash(true);
    window.setTimeout(() => setFlash(false), 160);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d')?.drawImage(video, 0, 0);
      let photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.93));
      // Some phones give a small video picture; a real photo is sharper then.
      const track = streamRef.current?.getVideoTracks()[0];
      const Capture = (window as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> } }).ImageCapture;
      if (Math.max(video.videoWidth, video.videoHeight) < 1900 && Capture && track) {
        const still = await Promise.race([
          new Capture(track).takePhoto().catch(() => null),
          new Promise<null>(resolve => { window.setTimeout(() => resolve(null), 2500); }),
        ]);
        if (still && still.size > 0) photo = still;
      }
      if (photo) {
        const time = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
        callbacks.current.onPhoto(new File([photo], `Camera ${time}.jpg`, { type: photo.type || 'image/jpeg' }));
        navigator.vibrate?.(40);
      }
    } finally {
      busyRef.current = false;
    }
  };

  useEffect(() => {
    let live = true;
    let timer = 0;
    const small = document.createElement('canvas');

    const look = () => {
      if (!live) return;
      const video = videoRef.current;
      const began = performance.now();
      if (video && video.videoWidth && !busyRef.current && !document.hidden) {
        const k = LOOK_AT / Math.max(video.videoWidth, video.videoHeight);
        small.width = Math.round(video.videoWidth * k); small.height = Math.round(video.videoHeight * k);
        const ctx = small.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, small.width, small.height);
          const frame = ctx.getImageData(0, 0, small.width, small.height);
          const [card] = findCards(frame, 1);
          seenRef.current = { frame, card };
          setOutline(card ? { quad: card.quad, width: small.width, height: small.height } : null);
          if (autoRef.current) {
            const next = shutterRef.current.next(frame, card, began);
            setState(next);
            if (next === 'shoot') void shoot();
          } else setState('search');
        }
      }
      // Leave the phone time to read earlier photos and to draw the picture.
      timer = window.setTimeout(look, Math.max(140, (performance.now() - began) * 2));
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        callbacks.current.onUnavailable('Live camera is not available in this browser.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
        });
        if (!live) { stream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);
        const abilities = stream.getVideoTracks()[0]?.getCapabilities?.() as { torch?: boolean } | undefined;
        if (abilities?.torch) setTorch(false);
        setReady(true);
        look();
      } catch (err) {
        if (!live) return;
        const denied = (err as { name?: string })?.name === 'NotAllowedError';
        callbacks.current.onUnavailable(denied ? 'Camera permission is off for this site. Allow it in the browser settings.' : 'The live camera could not start.');
      }
    };
    void start();

    return () => {
      live = false;
      window.clearTimeout(timer);
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const toggleTorch = () => {
    const track = streamRef.current?.getVideoTracks()[0];
    const on = !torch;
    void track?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).then(() => setTorch(on)).catch(() => setTorch(null));
  };

  const pressShutter = () => {
    if (seenRef.current) shutterRef.current.pressed(seenRef.current.frame, seenRef.current.card);
    void shoot();
  };

  const good = state === 'hold' || state === 'shoot' || state === 'taken';
  const round = 'flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white';

  return createPortal(
    <div role="dialog" aria-label="Live camera" className="fixed inset-0 z-[7000] flex flex-col bg-black">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 h-full w-full object-contain" />
        {outline && (
          <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${outline.width} ${outline.height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            <polygon
              points={outline.quad.map(p => `${p.x},${p.y}`).join(' ')}
              fill={good ? 'rgba(34,197,94,0.18)' : 'rgba(255,255,255,0.08)'}
              stroke={good ? '#22c55e' : '#ffffff'}
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {flash && <div className="absolute inset-0 bg-white/80" />}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <button type="button" onClick={onClose} className={round} aria-label="Close camera"><Icon name="close" size={22} /></button>
          {torch !== null && (
            <button type="button" onClick={toggleTorch} aria-pressed={torch} className={`rounded-full px-4 py-3 text-sm font-bold ${torch ? 'bg-amber-300 text-black' : 'bg-black/55 text-white'}`}>Light</button>
          )}
        </div>
        <p role="status" className="absolute inset-x-0 bottom-4 mx-auto w-fit max-w-[90%] rounded-full bg-black/65 px-4 py-2 text-center text-base font-bold text-white">
          {!ready ? 'Starting camera…' : auto ? HINTS[state] : 'Press the button to take a photo'}
        </p>
      </div>
      <div className="grid grid-cols-3 items-center bg-black px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <button type="button" onClick={() => setAuto(a => !a)} aria-pressed={auto} className={`justify-self-start rounded-full px-4 py-3 text-sm font-bold ${auto ? 'bg-emerald-500 text-white' : 'bg-white/15 text-white'}`}>
          Auto {auto ? 'on' : 'off'}
        </button>
        <button type="button" onClick={pressShutter} disabled={!ready} aria-label="Take photo" className="h-[72px] w-[72px] justify-self-center rounded-full border-4 border-white bg-white/90 shadow-[inset_0_0_0_3px_#000] active:scale-95 disabled:opacity-40" />
        <button type="button" onClick={onClose} className="justify-self-end rounded-full bg-white px-5 py-3 text-sm font-black text-black">
          Done{count > 0 ? ` · ${count}` : ''}
        </button>
      </div>
    </div>,
    document.body,
  );
}
