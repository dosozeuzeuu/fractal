import { Fragment, useEffect, type RefObject } from 'react';
import Lenis from 'lenis';

/**
 * Lethe's motion: things surface from the mist (blur to focus) as they come into view, a slow
 * inertial scroll, the hero dissolving into the river as you leave it, and a current that flows down
 * the left margin with the reader. Off entirely when the visitor prefers reduced motion.
 */
export function useLandingMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const targets = el.querySelectorAll<HTMLElement>('[data-reveal], .mist');
    if (reduce || !('IntersectionObserver' in window)) {
      targets.forEach((t) => t.classList.add('is-in'));
      return;
    }

    // The hero's words surface on load, not on scroll.
    const heroMist = el.querySelectorAll<HTMLElement>('.l-hero .mist');
    const first = requestAnimationFrame(() => requestAnimationFrame(() => heroMist.forEach((m) => m.classList.add('is-in'))));
    let fired = false;
    const io = new IntersectionObserver(
      (entries) => {
        fired = true;
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: '0px 0px -12% 0px', threshold: 0.08 },
    );
    targets.forEach((t) => io.observe(t));
    // If the observer never reports (an unusual browser or embed), show everything rather than hide it.
    const safety = window.setTimeout(() => { if (!fired) targets.forEach((t) => t.classList.add('is-in')); }, 6000);

    const lenis = new Lenis({ duration: 1.25, easing: (t) => 1 - Math.pow(1 - t, 4), anchors: { offset: -84 } });
    const main = el.querySelector<HTMLElement>('main');
    const hero = el.querySelector<HTMLElement>('.l-hero');
    let raf = 0;
    const update = () => {
      const vh = window.innerHeight;
      if (hero) {
        const h = hero.offsetHeight || vh;
        el.style.setProperty('--hero', Math.min(1, Math.max(0, window.scrollY / (h * 0.85))).toFixed(4));
      }
      if (main && hero) {
        const start = hero.offsetHeight;
        const span = Math.max(1, main.offsetHeight - start - vh * 0.4);
        el.style.setProperty('--flow', Math.min(1, Math.max(0, (window.scrollY + vh * 0.5 - start) / span)).toFixed(4));
      }
    };
    lenis.on('scroll', update);
    const loop = (t: number) => {
      lenis.raf(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    update();
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(first);
      window.clearTimeout(safety);
      window.removeEventListener('resize', update);
      io.disconnect();
      lenis.destroy();
    };
  }, [root]);
}

/** Text whose words surface one by one, out of focus first. `lines` become separate lines. */
export function Mist({ lines, delay = 0 }: { lines: string[]; delay?: number }) {
  let i = 0;
  return (
    <span className="mist" style={{ ['--d' as string]: `${delay}ms` }}>
      {lines.map((line, li) => (
        <Fragment key={li}>
          {li > 0 && <br />}
          {line.split(' ').map((w, wi) => (
            <Fragment key={wi}>
              {wi > 0 && ' '}
              <span className="mw" style={{ ['--i' as string]: i++ }}>{w}</span>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}
