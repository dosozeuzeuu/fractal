import { useEffect, useRef } from 'react';

/**
 * The hero: a Greek meander (a wallet's public trail) runs in from the left and, where it meets the
 * river, comes apart into drops that the current carries away. Mist drifts over the water.
 * Static frame when the visitor prefers reduced motion.
 */
export function River() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, dpr = 1, raf = 0, t0 = performance.now();

    type Drop = { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number };
    let drops: Drop[] = [];
    let stream: { x: number; y: number; s: number; a: number; ph: number }[] = [];
    let path: { x: number; y: number }[] = [];

    const LETHE = '154,216,207';
    const BONE = '230,224,210';

    function layout() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // The river: a band across the lower-right of the hero.
      stream = Array.from({ length: Math.round((w * h) / 2600) }, () => ({
        x: Math.random() * w, y: riverY(Math.random()), s: 0.25 + Math.random() * 1.1, a: 0.15 + Math.random() * 0.55, ph: Math.random() * 6.28,
      }));
      // The meander: a Greek key repeated along a line, in grid units.
      const unit = Math.max(10, Math.min(22, w / 70));
      const y0 = h * 0.87;
      const key = [[0, 0], [0, -3], [3, -3], [3, -1], [1, -1], [1, -2], [2, -2]]; // one turn of the key
      path = [];
      let x = -unit * 2;
      while (x < w * 0.62) {
        for (const [dx, dy] of key) path.push({ x: x + dx * unit, y: y0 + dy * unit });
        path.push({ x: x + 2 * unit, y: y0 }); path.push({ x: x + 4 * unit, y: y0 });
        x += 4 * unit;
      }
    }
    const riverY = (r: number) => h * (0.76 + r * 0.23);

    function frame(now: number) {
      const t = (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);

      // Mist: three slow, soft clouds.
      for (let i = 0; i < 3; i++) {
        const cx = ((t * (8 + i * 5) + i * w * 0.4) % (w * 1.6)) - w * 0.3;
        const cy = h * (0.55 + 0.16 * i);
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.35);
        g.addColorStop(0, `rgba(${LETHE},0.06)`); g.addColorStop(1, `rgba(${LETHE},0)`);
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      }

      // The river current.
      for (const p of stream) {
        if (!reduce) { p.x += p.s * 0.9; if (p.x > w + 4) p.x = -4; }
        const y = p.y + Math.sin(p.x * 0.012 + p.ph + t * 0.6) * 5;
        ctx.fillStyle = `rgba(${LETHE},${p.a * 0.5})`;
        ctx.fillRect(p.x, y, 1.2 + p.s * 1.6, 1);
      }

      // The trail: drawn up to the water's edge, then it comes apart.
      const edge = w * (0.36 + 0.02 * Math.sin(t * 0.5));
      const reveal = reduce ? 1 : Math.min(1, t / 2.4);
      const stop = path.findIndex((p) => p.x > edge);
      const visible = (stop < 0 ? path.length : stop) * reveal;
      ctx.lineWidth = 1.6; ctx.lineJoin = 'miter'; ctx.lineCap = 'square';
      ctx.beginPath();
      for (let i = 0; i < visible && i < path.length; i++) {
        const p = path[i];
        i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y);
      }
      const grad = ctx.createLinearGradient(0, 0, edge, 0);
      grad.addColorStop(0, `rgba(${BONE},0.15)`); grad.addColorStop(0.8, `rgba(${BONE},0.7)`); grad.addColorStop(1, `rgba(${LETHE},0.9)`);
      ctx.strokeStyle = grad; ctx.stroke();

      // Where the trail meets the river, it sheds drops into the current.
      if (!reduce && reveal >= 1 && stop > 0) {
        const tip = path[stop - 1];
        for (let k = 0; k < 2; k++) drops.push({ x: tip.x + Math.random() * 10, y: tip.y + (Math.random() - 0.5) * 22, vx: 0.6 + Math.random() * 1.4, vy: (Math.random() - 0.3) * 0.5, life: 0, max: 140 + Math.random() * 160, r: 0.6 + Math.random() * 1.6 });
      }
      drops = drops.filter((d) => d.life < d.max);
      for (const d of drops) {
        d.life++; d.x += d.vx; d.y += d.vy + Math.sin(d.life * 0.05) * 0.2; d.vy *= 0.99;
        const a = (1 - d.life / d.max) * 0.85;
        ctx.fillStyle = `rgba(${LETHE},${a})`;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 6.283); ctx.fill();
      }
      if (reduce) {
        for (let k = 0; k < 120; k++) { const x = edge + Math.random() * w * 0.4, y = h * 0.87 + (Math.random() - 0.5) * 60; ctx.fillStyle = `rgba(${LETHE},${Math.random() * 0.5})`; ctx.fillRect(x, y, 1.5, 1.5); }
        return;
      }
      raf = requestAnimationFrame(frame);
    }

    layout();
    const onResize = () => { layout(); if (reduce) frame(performance.now()); };
    window.addEventListener('resize', onResize);
    raf = requestAnimationFrame(frame);
    const onVis = () => { if (document.hidden) cancelAnimationFrame(raf); else if (!reduce) { t0 = performance.now() - 3000; raf = requestAnimationFrame(frame); } };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); document.removeEventListener('visibilitychange', onVis); };
  }, []);

  return <canvas ref={ref} className="river" aria-hidden="true" />;
}
