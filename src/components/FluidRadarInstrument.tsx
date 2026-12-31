import { memo, useMemo } from 'react';
import {
  RADAR_CATEGORY_META,
  type RadarBlip,
} from '../lib/radar';
import { formatCountdownClock } from '../lib/time';

interface FluidRadarInstrumentProps {
  blips: RadarBlip[];
  ringLabels: [string, string, string, string];
  speed: 'slow' | 'normal' | 'fast';
  paused: boolean;
  reduceMotion: boolean;
  zoom?: number;
  selectedId: string | null;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  compact?: boolean;
  testId?: string;
}

const RING_RADII = [32, 54, 74, 92]; // SVG radius out of 100
const TICKS = Array.from({ length: 36 }, (_, i) => i * 10);
const SPOKES = [0, 45, 90, 135, 180, 225, 270, 315];

function polarToSvg(angleDeg: number, radius: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: 100 + Math.cos(rad) * radius,
    y: 100 + Math.sin(rad) * radius,
  };
}

function describeArc(angleStartDeg: number, angleEndDeg: number, radius: number): string {
  const start = polarToSvg(angleStartDeg, radius);
  const end = polarToSvg(angleEndDeg, radius);
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export const FluidRadarInstrument = memo(function FluidRadarInstrument({
  blips,
  ringLabels,
  speed,
  paused,
  reduceMotion,
  zoom = 1,
  selectedId,
  hoveredId,
  onSelect,
  onHover,
  compact = false,
  testId,
}: FluidRadarInstrumentProps) {
  const overdueCount = useMemo(
    () => blips.filter((b) => b.category === 'overdue').length,
    [blips],
  );
  const hasCritical = overdueCount > 0;
  const sweepDuration = speed === 'slow' ? '12s' : speed === 'fast' ? '4.2s' : '7.2s';
  const activeHighlightId = hoveredId ?? selectedId;

  const sizeClass = compact
    ? 'max-w-[330px] sm:max-w-[380px] xl:max-w-[400px]'
    : 'max-w-[330px] sm:max-w-[420px] xl:max-w-[450px]';

  return (
    <div
      data-testid={testId ?? 'fluid-radar-instrument'}
      className={`relative mx-auto flex aspect-square w-full items-center justify-center ${sizeClass}`}
    >
      {/* Ambient Outer Atmospheric Halo (No boxy borders) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-6 rounded-full opacity-80 transition-opacity duration-500 sm:-inset-8"
        style={{
          background: hasCritical
            ? 'radial-gradient(circle, rgba(223,37,49,0.22) 0%, rgba(60,196,180,0.09) 46%, transparent 72%)'
            : 'radial-gradient(circle, rgba(60,196,180,0.18) 0%, rgba(126,232,208,0.06) 46%, transparent 72%)',
        }}
      />

      {/* Sculpted Outer Glass Bezel */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -inset-2 rounded-full border backdrop-blur-2xl sm:-inset-3 ${
          hasCritical
            ? 'border-[#DF2531]/22 bg-[radial-gradient(circle_at_35%_20%,rgba(255,255,255,0.12),rgba(17,20,27,0.34)_60%,rgba(223,37,49,0.08)_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_36px_96px_-32px_rgba(0,0,0,0.86)]'
            : 'border-white/14 bg-[radial-gradient(circle_at_35%_20%,rgba(255,255,255,0.12),rgba(17,20,27,0.32)_62%,rgba(60,196,180,0.07)_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_36px_96px_-32px_rgba(0,0,0,0.82)]'
        }`}
      />

      {/* Zoomable Holographic Radar Dial */}
      <div
        className="relative h-full w-full overflow-hidden rounded-full border border-white/16 transition-transform duration-300 ease-out"
        style={{
          transform: `scale(${zoom})`,
          background: hasCritical
            ? 'radial-gradient(circle at 50% 50%, rgba(223,37,49,0.14) 0%, rgba(22,27,36,0.92) 34%, rgba(8,9,13,0.98) 100%)'
            : 'radial-gradient(circle at 50% 50%, rgba(60,196,180,0.12) 0%, rgba(16,22,30,0.92) 38%, rgba(8,9,13,0.98) 100%)',
          boxShadow:
            'inset 0 0 72px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 0 0 1px rgba(255, 255, 255, 0.06)',
        }}
      >
        {/* Top Glass Reflection Arc */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[12%] top-0 h-[36%] rounded-full opacity-35"
          style={{
            background:
              'radial-gradient(ellipse at 50% 0%, rgba(255,255,255,0.26) 0%, rgba(255,255,255,0.03) 56%, transparent 78%)',
          }}
        />

        {/* Precision SVG Grid, Rings, Trails & Arcs */}
        <svg
          viewBox="0 0 200 200"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          <defs>
            {blips.map((blip) => {
              const meta = RADAR_CATEGORY_META[blip.category];
              const isActive = activeHighlightId === blip.id;
              return (
                <linearGradient
                  key={`grad-${blip.id}`}
                  id={`trail-${blip.id}`}
                  x1="100"
                  y1="100"
                  x2={polarToSvg(blip.angleDeg, blip.ringFraction * 92).x}
                  y2={polarToSvg(blip.angleDeg, blip.ringFraction * 92).y}
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor={meta.hex} stopOpacity="0" />
                  <stop offset="68%" stopColor={meta.hex} stopOpacity={isActive ? '0.32' : '0.09'} />
                  <stop offset="100%" stopColor={meta.hex} stopOpacity={isActive ? '0.85' : '0.38'} />
                </linearGradient>
              );
            })}
          </defs>

          {/* Subtle Azimuth Degree Ticks */}
          {TICKS.map((deg) => {
            const major = deg % 90 === 0;
            const mid = deg % 30 === 0;
            const inner = major ? 91.5 : mid ? 93.8 : 95.8;
            const p1 = polarToSvg(deg, inner);
            const p2 = polarToSvg(deg, 98.5);
            return (
              <line
                key={deg}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={major ? 'rgba(126,232,208,0.42)' : 'rgba(255,255,255,0.14)'}
                strokeWidth={major ? '0.7' : '0.4'}
              />
            );
          })}

          {/* Subtle Radial Spokes */}
          {SPOKES.map((deg) => {
            const p1 = polarToSvg(deg, 21);
            const p2 = polarToSvg(deg, 92);
            const cardinal = deg % 90 === 0;
            return (
              <line
                key={`spoke-${deg}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={cardinal ? 'rgba(126,232,208,0.14)' : 'rgba(255,255,255,0.055)'}
                strokeWidth={cardinal ? '0.45' : '0.32'}
                strokeDasharray={cardinal ? undefined : '1.5 2.5'}
              />
            );
          })}

          {/* Concentric Distance Rings */}
          {RING_RADII.map((r, i) => (
            <circle
              key={`ring-${r}`}
              cx="100"
              cy="100"
              r={r}
              fill="none"
              stroke={
                i === 0
                  ? hasCritical
                    ? 'rgba(223,37,49,0.48)'
                    : 'rgba(223,37,49,0.24)'
                  : i === 3
                    ? 'rgba(126,232,208,0.22)'
                    : 'rgba(126,232,208,0.12)'
              }
              strokeWidth={i === 0 ? '0.6' : '0.42'}
              strokeDasharray={i === 2 ? '2 2.4' : undefined}
            />
          ))}

          {/* Dynamic Soft Event Trails & Orbital Wake Arcs */}
          {blips.map((blip) => {
            const radius = blip.ringFraction * 92;
            const target = polarToSvg(blip.angleDeg, radius);
            const meta = RADAR_CATEGORY_META[blip.category];
            const isActive = activeHighlightId === blip.id;
            const wakeStart = blip.angleDeg - (isActive ? 26 : 16);
            return (
              <g key={`trail-g-${blip.id}`}>
                <line
                  x1="100"
                  y1="100"
                  x2={target.x}
                  y2={target.y}
                  stroke={`url(#trail-${blip.id})`}
                  strokeWidth={isActive ? '0.75' : '0.4'}
                />
                <path
                  d={describeArc(wakeStart, blip.angleDeg, radius)}
                  fill="none"
                  stroke={meta.hex}
                  strokeOpacity={isActive ? '0.82' : blip.isCritical ? '0.44' : '0.26'}
                  strokeWidth={isActive ? '1.15' : '0.65'}
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </svg>

        {/* Smooth Rotating Holographic Sweep Sector + Illuminated Leading Edge */}
        {!reduceMotion && (
          <div
            aria-hidden="true"
            className={`radar-sweep pointer-events-none absolute inset-0 rounded-full ${
              paused ? 'radar-sweep-paused' : ''
            }`}
            style={{ '--radar-speed': sweepDuration } as React.CSSProperties}
          >
            {/* Soft Translucent Conic Fade Sector */}
            <div
              className="absolute inset-0 rounded-full"
              style={{
                background: hasCritical
                  ? 'conic-gradient(from -66deg, transparent 0deg, rgba(60,196,180,0.03) 22deg, rgba(126,232,208,0.11) 50deg, rgba(223,37,49,0.16) 64deg, transparent 66.2deg)'
                  : 'conic-gradient(from -66deg, transparent 0deg, rgba(60,196,180,0.03) 22deg, rgba(60,196,180,0.1) 48deg, rgba(126,232,208,0.22) 64deg, transparent 66.2deg)',
              }}
            />
            {/* Delicate Illuminated Leading Edge */}
            <div
              className="absolute bottom-1/2 left-1/2 h-[48%] w-[1.5px] -translate-x-1/2 origin-bottom rounded-full"
              style={{
                background: hasCritical
                  ? 'linear-gradient(to top, rgba(223,37,49,0.12) 0%, rgba(223,37,49,0.75) 65%, rgba(255,220,224,0.95) 100%)'
                  : 'linear-gradient(to top, rgba(126,232,208,0.12) 0%, rgba(126,232,208,0.78) 70%, rgba(227,251,176,0.95) 100%)',
                boxShadow: hasCritical
                  ? '0 0 12px rgba(223,37,49,0.65)'
                  : '0 0 12px rgba(126,232,208,0.65)',
              }}
            />
          </div>
        )}

        {/* Clear Ring Range Labels */}
        {RING_RADII.map((r, i) => (
          <span
            key={`lbl-${r}`}
            dir="ltr"
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#090c12]/88 px-1.5 py-px font-mono text-[9px] font-semibold tracking-wide text-white/68 backdrop-blur-sm tabular-nums"
            style={{ top: `${50 - r / 2}%` }}
          >
            {ringLabels[i]}
          </span>
        ))}

        {/* Interactive Event Markers */}
        {blips.map((blip) => {
          const pos = polarToSvg(blip.angleDeg, blip.ringFraction * 92);
          const leftPct = pos.x / 2;
          const topPct = pos.y / 2;
          const meta = RADAR_CATEGORY_META[blip.category];
          const isSelected = blip.id === selectedId;
          const isHovered = blip.id === hoveredId;
          const isActive = isSelected || isHovered;
          const tooltipBelow = topPct < 24;

          return (
            <button
              key={blip.id}
              type="button"
              onMouseEnter={() => onHover(blip.id)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(blip.id)}
              onBlur={() => onHover(null)}
              onClick={() => onSelect(blip.id)}
              aria-label={`#${blip.booking.bookingNumber} — ${meta.label} — ${blip.booking.customerName}`}
              aria-pressed={isSelected}
              style={{ left: `${leftPct}%`, top: `${topPct}%` }}
              className={`group absolute z-20 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full transition-transform duration-200 focus:outline-none ${
                isActive ? 'z-30 scale-115' : 'hover:z-30 hover:scale-115'
              }`}
            >
              {/* Soft Ping ONLY on genuinely critical / overdue events */}
              {blip.isCritical && !reduceMotion && !paused && (
                <span
                  aria-hidden="true"
                  className="radar-critical-ring pointer-events-none absolute h-3.5 w-3.5 rounded-full border"
                  style={{ borderColor: meta.hex }}
                />
              )}

              {/* Outer Selection Ring */}
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute rounded-full transition-all duration-200 ${
                  isSelected
                    ? 'h-6 w-6 border border-white/85 bg-white/10'
                    : isHovered
                      ? 'h-5 w-5 border border-white/45'
                      : 'h-4 w-4 border border-transparent'
                }`}
              />

              {/* Marker Core Dot */}
              <span
                className="relative block rounded-full transition-transform duration-200"
                style={{
                  width: compact ? '10px' : blip.isCritical ? '12px' : '10px',
                  height: compact ? '10px' : blip.isCritical ? '12px' : '10px',
                  backgroundColor: meta.hex,
                  boxShadow: isActive
                    ? `0 0 18px ${meta.glowRgba}, 0 0 0 2px rgba(255,255,255,0.45)`
                    : `0 0 12px ${meta.glowRgba}`,
                }}
              />

              {/* Contextual Floating Hover Preview */}
              {isHovered && (
                <span
                  dir="rtl"
                  className={`pointer-events-none absolute left-1/2 z-40 w-max max-w-[200px] -translate-x-1/2 rounded-2xl border border-white/20 bg-[#0d1119]/92 px-3 py-1.5 text-right shadow-2xl backdrop-blur-xl ${
                    tooltipBelow ? 'top-full mt-2' : 'bottom-full mb-2'
                  }`}
                >
                  <span className="flex items-center justify-between gap-2 text-[10px]">
                    <span dir="ltr" className="font-mono font-bold text-white">
                      #{blip.booking.bookingNumber}
                    </span>
                    <span
                      dir="ltr"
                      className="font-mono font-bold tabular-nums"
                      style={{ color: meta.hex }}
                    >
                      {formatCountdownClock(blip.deltaMs)}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] font-medium text-white/80">
                    {blip.booking.customerName} · {meta.shortLabel}
                  </span>
                </span>
              )}
            </button>
          );
        })}

        {/* Floating Central Glass Operational Core */}
        <div
          className={`pointer-events-none absolute left-1/2 top-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border backdrop-blur-2xl transition-all duration-300 ${
            compact ? 'h-[60px] w-[60px]' : 'h-[68px] w-[68px] sm:h-[78px] sm:w-[78px]'
          } ${
            hasCritical
              ? 'border-[#DF2531]/55 bg-[radial-gradient(circle_at_35%_25%,rgba(255,255,255,0.14),rgba(13,15,22,0.92)_72%)] shadow-[0_0_40px_rgba(223,37,49,0.42),inset_0_1px_0_rgba(255,255,255,0.28)]'
              : 'border-[#7EE8D0]/42 bg-[radial-gradient(circle_at_35%_25%,rgba(255,255,255,0.14),rgba(11,15,22,0.92)_72%)] shadow-[0_0_32px_rgba(60,196,180,0.26),inset_0_1px_0_rgba(255,255,255,0.24)]'
          }`}
        >
          <span
            data-testid="radar-active-count"
            className={`font-mono font-extrabold leading-none text-white tabular-nums ${
              compact ? 'text-lg' : 'text-2xl'
            }`}
          >
            {blips.length}
          </span>
          <span
            className={`mt-1 font-mono font-bold tracking-[0.16em] ${
              compact ? 'text-[8px]' : 'text-[9px]'
            } ${hasCritical ? 'text-[#fda4af]' : 'text-[#7EE8D0]'}`}
          >
            ACTIVE
          </span>
          {!compact && (
            <span className="mt-0.5 text-[8.5px] font-medium text-white/55">
              {paused ? 'متوقف' : hasCritical ? `${overdueCount} حرج` : 'مراقبة نشطة'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
});
