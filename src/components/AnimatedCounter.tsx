import { useEffect, useRef, useState } from 'react';

interface AnimatedCounterProps {
  value: number;
  reduceMotion?: boolean;
  className?: string;
}

export function AnimatedCounter({ value, reduceMotion = false, className = '' }: AnimatedCounterProps) {
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    if (reduceMotion) {
      setDisplay(value);
      prevRef.current = value;
      return;
    }

    const startVal = prevRef.current;
    const diff = value - startVal;
    if (diff === 0) return;

    const duration = 360;
    const startTime = performance.now();
    let frameId = 0;

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(startVal + diff * eased));
      if (t < 1) {
        frameId = requestAnimationFrame(step);
      } else {
        prevRef.current = value;
      }
    };

    frameId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameId);
  }, [value, reduceMotion]);

  return <span className={`font-mono tabular-nums ${className}`}>{display.toLocaleString('en-US')}</span>;
}
