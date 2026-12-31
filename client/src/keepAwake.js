import { useEffect, useRef } from 'react';

/** Keep the screen on: Wake Lock on HTTPS, a silent looping video on plain-HTTP LANs. */
export function useKeepAwake(enabled) {
  const lockRef = useRef(null);
  const videoRef = useRef(null);
  useEffect(() => {
    let cancelled = false;
    const release = () => {
      try { lockRef.current?.release(); } catch { /* ignore */ }
      lockRef.current = null;
      if (videoRef.current) { videoRef.current.pause(); videoRef.current.remove(); videoRef.current = null; }
    };
    if (!enabled) { release(); return undefined; }
    const acquire = async () => {
      if (window.isSecureContext && 'wakeLock' in navigator) {
        try {
          const lock = await navigator.wakeLock.request('screen');
          if (cancelled) lock.release(); else lockRef.current = lock;
          return;
        } catch { /* fall back */ }
      }
      if (cancelled) return;
      if (!videoRef.current) {
        const v = document.createElement('video');
        v.src = '/keepawake.mp4'; v.muted = true; v.loop = true; v.playsInline = true;
        v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
        Object.assign(v.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0.01', pointerEvents: 'none', bottom: '0', left: '0' });
        document.body.appendChild(v);
        videoRef.current = v;
      }
      videoRef.current?.play().catch(() => {});
    };
    acquire();
    const onVis = () => { if (document.visibilityState === 'visible') acquire(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVis); release(); };
  }, [enabled]);
}
