import { memo, useEffect, useRef, useState } from 'react';

interface SpatialAmbientLayerProps {
  enabled?: boolean;
}

/**
 * TOP GUN Cinematic Fighter-Jet Background Layer:
 * 1. Full-screen fighter-jet still asset with slow GPU-friendly Ken Burns zoom & gentle drift.
 * 2. Subtle dark readability overlay (preserving the jet & red reflection clearly).
 * 3. Soft breathing dark-red ambient illumination around the aircraft.
 * 4. Edge vignette framing the aviation command center.
 * Uses on-demand RAF parallax (zero idle CPU cost), pauses when hidden, respects reduced-motion.
 */
export const SpatialAmbientLayer = memo(function SpatialAmbientLayer({
  enabled = true,
}: SpatialAmbientLayerProps) {
  const parallaxRef = useRef<HTMLDivElement | null>(null);
  const [pageHidden, setPageHidden] = useState(false);

  useEffect(() => {
    const onVisibility = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    const el = parallaxRef.current;
    if (!el || !enabled || pageHidden) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const coarsePointer =
      typeof window !== 'undefined' &&
      window.matchMedia('(pointer: coarse)').matches;

    if (prefersReduced || coarsePointer) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let rafId = 0;
    let running = false;

    const step = () => {
      const dx = targetX - currentX;
      const dy = targetY - currentY;
      currentX += dx * 0.06;
      currentY += dy * 0.06;

      el.style.transform = `translate3d(${(currentX * -12).toFixed(2)}px, ${(currentY * -8).toFixed(2)}px, 0) scale(1.03)`;

      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
        rafId = window.requestAnimationFrame(step);
      } else {
        running = false;
      }
    };

    const schedule = () => {
      if (!running) {
        running = true;
        rafId = window.requestAnimationFrame(step);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (window.innerWidth < 1024) return;
      targetX = (e.clientX / window.innerWidth - 0.5) * 2;
      targetY = (e.clientY / window.innerHeight - 0.5) * 2;
      schedule();
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, [enabled, pageHidden]);

  const pauseMotion = !enabled || pageHidden;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[#eef1f6] dark:bg-[#050507]"
    >
      {/* Layer 1: Supplied TOP GUN Fighter-Jet Image with Parallax + Slow Ken Burns */}
      <div
        ref={parallaxRef}
        className="absolute inset-0 will-change-transform"
        style={{ transform: 'scale(1.03)' }}
      >
        <img
          src="/assets/aistudio/image_92c877cb.png"
          alt=""
          decoding="async"
          className={`h-full w-full object-cover object-center opacity-[0.1] dark:opacity-[0.9] ${
            pauseMotion ? 'cinematic-jet-motion cinematic-paused' : 'cinematic-jet-motion'
          }`}
          style={{ filter: 'contrast(1.06) brightness(1.04)' }}
        />
      </div>

      {/* Layer 2: Subtle Dark Readability Overlay (dark mode only) */}
      <div
        className="absolute inset-0 hidden dark:block"
        style={{
          background:
            'linear-gradient(180deg, rgba(6, 7, 10, 0.58) 0%, rgba(5, 6, 9, 0.28) 44%, rgba(5, 6, 9, 0.48) 100%)',
        }}
      />
      <div className="absolute inset-0 bg-[#eef1f6]/78 dark:hidden" />

      {/* Layer 3: Soft Red Ambient Illumination */}
      <div
        className={`absolute inset-0 hidden dark:block ${
          pauseMotion ? 'cinematic-red-glow cinematic-paused' : 'cinematic-red-glow'
        }`}
        style={{
          background: `
            radial-gradient(ellipse 46% 36% at 50% 48%, rgba(223, 37, 49, 0.16) 0%, rgba(160, 16, 28, 0.06) 46%, transparent 74%),
            radial-gradient(ellipse 38% 24% at 50% 78%, rgba(223, 37, 49, 0.14) 0%, transparent 68%),
            radial-gradient(ellipse 48% 36% at 88% -4%, rgba(223, 37, 49, 0.12) 0%, transparent 62%)
          `,
        }}
      />

      {/* Layer 4: Edge Vignette */}
      <div
        className="absolute inset-0 hidden dark:block"
        style={{
          background:
            'radial-gradient(ellipse 84% 78% at 50% 50%, transparent 38%, rgba(3, 4, 6, 0.68) 78%, rgba(2, 2, 4, 0.92) 100%)',
        }}
      />

      {/* Subtle Aviation Precision Dot Grid */}
      <div
        className="absolute inset-0 hidden opacity-[0.09] dark:block"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.28) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
          maskImage: 'radial-gradient(ellipse 75% 65% at 50% 45%, black 15%, transparent 80%)',
          WebkitMaskImage: 'radial-gradient(ellipse 75% 65% at 50% 45%, black 15%, transparent 80%)',
        }}
      />
    </div>
  );
});
