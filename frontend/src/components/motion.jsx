import { useEffect, useRef, useState } from 'react';

// Wrap any block to fade/slide it in on scroll. Usage: <Reveal><div .../></Reveal>
export function Reveal({ children, delay = 0, className = '' }) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.12 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} className={`reveal${seen ? ' visible' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

// A statistic.
//
// This used to be a count-up animation, and it produced three separate wrong
// numbers on a live page before being replaced:
//
//   1. Unclamped requestAnimationFrame timestamps made it render -256% first.
//   2. Initialising at 0 meant any path that never animated (reduced motion,
//      crawlers, a capture before scroll) displayed a flatly incorrect 0%.
//   3. Starting at the true value and rewinding to 0 to animate meant the page
//      painted 38%, then visibly jumped backwards to 0% and counted up.
//
// A number in a sentence like "38% of treated water never reaches a tap" is a
// factual claim, not decoration. It must read correctly in every frame, for
// every client, including ones that never run JavaScript animation. The
// component keeps its old signature so callers do not change.
export function CountUp({ to, suffix = '' }) {
  return <span>{to}{suffix}</span>;
}
