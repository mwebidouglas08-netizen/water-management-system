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

// Animated number that counts up when scrolled into view.
export function CountUp({ to, suffix = '', duration = 1400 }) {
  const ref = useRef(null);
  const [val, setVal] = useState(0);
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (done.current || !entries.some((e) => e.isIntersecting)) return;
        done.current = true;
        const t0 = performance.now();
        const tick = (t) => {
          // Clamp BOTH ends. requestAnimationFrame passes the timestamp of the
          // frame's start, which can be earlier than the performance.now() taken
          // just above - especially on the first frame after a cold load. An
          // unclamped negative p made (1-p)^3 exceed 1, so `eased` went negative
          // and the counter rendered e.g. -256% before counting up to 38%. The
          // ratio of the wrong numbers was always exactly the ratio of the real
          // ones, which is how this was tracked down.
          const elapsed = Math.max(0, t - t0);
          const p = Math.min(1, elapsed / duration);
          const eased = 1 - Math.pow(1 - p, 3);
          setVal(Math.round(to * eased));
          if (p < 1) requestAnimationFrame(tick);
          else setVal(to); // land exactly on the target, never 37 for 38
        };
        requestAnimationFrame(tick);
        io.disconnect();
      },
      { threshold: 0.4 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [to, duration]);

  return <span ref={ref}>{val}{suffix}</span>;
}
