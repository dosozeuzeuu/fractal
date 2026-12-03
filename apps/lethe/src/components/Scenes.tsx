import { useEffect, useRef } from 'react';

/**
 * Lethe's animated scenes, drawn on canvas in the site's own imagery: a moon over the river in the
 * hero, a stage that acts out each step of the crossing, a stream where public trails go into the
 * river and come out as sealed notes, and the ferryman for the last call to action.
 * Every scene pauses off-screen and draws one still frame when the visitor prefers reduced motion.
 */

const AQ = '154,216,207';
const BN = '230,224,210';
const OB = '184,146,90';
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const eOut = (k: number) => 1 - Math.pow(1 - k, 3);
const eInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
function rng(seed: number) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const MONO = "'IBM Plex Mono', ui-monospace, monospace";
const SERIF = "'Cormorant Garamond Variable', 'Cormorant Garamond', Georgia, serif";

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void;

/** Runs a draw function on a canvas: sized to its box, paused when off-screen, still when motion is reduced. */
function useScene(draw: React.MutableRefObject<Draw>) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, raf = 0, visible = false;
    const t0 = performance.now();
    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduce) paint(2.6);
    };
    const paint = (t: number) => { ctx.clearRect(0, 0, w, h); draw.current(ctx, w, h, t); };
    const loop = (now: number) => { paint((now - t0) / 1000); if (visible) raf = requestAnimationFrame(loop); };
    const ro = new ResizeObserver(size); ro.observe(canvas); size();
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible && !reduce) raf = requestAnimationFrame(loop);
      else if (visible) paint(2.6);
    }, { rootMargin: '120px' });
    io.observe(canvas);
    return () => { ro.disconnect(); io.disconnect(); cancelAnimationFrame(raf); };
  }, [draw]);
  return ref;
}

// ---- shared drawing ---------------------------------------------------------------------------

function meanderRing(cx: number, cy: number, r: number, u: number, n: number, rot: number) {
  const p = new Path2D();
  const pts: [number, number][] = [[0, 0], [0, 3], [0.75, 3], [0.75, 1], [0.25, 1], [0.25, 2], [0.5, 2], [0.5, 0], [1, 0]];
  for (let k = 0; k < n; k++) {
    const a0 = rot + (k / n) * Math.PI * 2, a1 = rot + ((k + 1) / n) * Math.PI * 2;
    pts.forEach(([f, hgt], j) => {
      const a = a0 + (a1 - a0) * f, rr = r - hgt * u;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (k === 0 && j === 0) p.moveTo(x, y); else p.lineTo(x, y);
    });
  }
  p.closePath();
  return p;
}

/** A sealed note: a small tablet with a key border and an aqua seal. */
function tablet(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, a = 1, glow = 0, hot = false) {
  if (a <= 0.01) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.globalAlpha = a;
  if (glow) { ctx.shadowColor = `rgba(${AQ},0.9)`; ctx.shadowBlur = glow; }
  ctx.fillStyle = hot ? 'rgba(18,40,40,0.95)' : 'rgba(12,20,22,0.95)';
  ctx.strokeStyle = hot ? `rgba(${AQ},0.95)` : `rgba(${BN},0.7)`; ctx.lineWidth = 1.4 / s;
  ctx.beginPath(); ctx.roundRect(-22, -14, 44, 28, 3); ctx.fill(); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = `rgba(${BN},0.28)`; ctx.lineWidth = 1 / s;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) { const x0 = -17 + i * 8; ctx.moveTo(x0, -6); ctx.lineTo(x0, -10); ctx.lineTo(x0 + 6, -10); ctx.lineTo(x0 + 6, -7); ctx.lineTo(x0 + 3, -7); }
  ctx.stroke();
  ctx.fillStyle = `rgba(${AQ},0.9)`; ctx.beginPath(); ctx.arc(12, 5, 4.2, 0, 7); ctx.fill();
  ctx.restore();
}

function riverBand(ctx: CanvasRenderingContext2D, w: number, top: number, bottom: number, t: number, seed = 5, density = 1) {
  const r = rng(seed), n = Math.round(((w * (bottom - top)) / 900) * density);
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  g.addColorStop(0, `rgba(${AQ},0.06)`); g.addColorStop(1, `rgba(${AQ},0)`);
  ctx.fillStyle = g; ctx.fillRect(0, top, w, bottom - top);
  for (let i = 0; i < n; i++) {
    const d = r(), y = top + Math.pow(d, 0.8) * (bottom - top);
    const sp = 14 + d * 34, x = ((r() * w + t * sp) % (w + 30)) - 15;
    ctx.fillStyle = `rgba(${AQ},${((0.06 + r() * 0.28) * (0.4 + d)).toFixed(3)})`;
    ctx.fillRect(x, y + Math.sin(x * 0.02 + t + i) * 1.5, 2 + r() * 4 + d * 3, 1.2);
  }
  ctx.strokeStyle = `rgba(${AQ},0.35)`; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, top); ctx.lineTo(w, top); ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = `rgba(${BN},0.6)`, size = 11, align: CanvasTextAlign = 'center', a = 1) {
  if (a <= 0.01) return;
  ctx.save(); ctx.globalAlpha = a; ctx.font = `${size}px ${MONO}`; ctx.fillStyle = color; ctx.textAlign = align;
  ctx.letterSpacing = '0.08em'; ctx.fillText(text, x, y); ctx.restore();
}

function ripple(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, r = 60) {
  for (let i = 0; i < 3; i++) {
    const kk = clamp(k * 1.3 - i * 0.18); if (kk <= 0 || kk >= 1) continue;
    ctx.strokeStyle = `rgba(${AQ},${(1 - kk) * 0.6})`; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(x, y, r * eOut(kk), r * 0.22 * eOut(kk), 0, 0, 7); ctx.stroke();
  }
}

// ---- the hero moon -------------------------------------------------------------------------

/** A dark moon ringed with a slowly turning Greek key, a halo, and river dust swirling across its face. */
export function Moon() {
  const draw = useRef<Draw>(() => {});
  draw.current = (ctx, w, h, t) => {
    const wide = w > 900;
    const cx = wide ? w * 0.77 : w * 0.5, cy = wide ? h * 0.42 : h * 0.3, R = Math.min(wide ? w * 0.17 : w * 0.38, h * 0.28);
    ctx.globalAlpha = wide ? 1 : 0.3;
    const halo = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 2.4);
    halo.addColorStop(0, `rgba(${AQ},0.16)`); halo.addColorStop(1, `rgba(${AQ},0)`);
    ctx.fillStyle = halo; ctx.fillRect(0, 0, w, h);
    // dust behind the moon: a tilted ring of particles
    const r = rng(42), N = 260;
    const ring = (front: boolean) => {
      for (let i = 0; i < N; i++) {
        const a = r() * Math.PI * 2 + t * (0.05 + r() * 0.08), rad = R * (1.15 + r() * 0.75);
        const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad * 0.22 + (r() - 0.5) * 6;
        const isFront = Math.sin(a) > 0;
        const al = (0.3 + r() * 0.7) * (1 - (rad / R - 1.15) / 0.75);
        if (isFront !== front) continue;
        ctx.fillStyle = `rgba(${AQ},${al.toFixed(3)})`;
        ctx.fillRect(x, y, 1.6, 1.6);
      }
    };
    ring(false);
    const body = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.1, cx, cy, R);
    body.addColorStop(0, '#132a29'); body.addColorStop(0.75, '#081314'); body.addColorStop(1, '#050b0c');
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
    ctx.save(); ctx.shadowColor = `rgba(${AQ},0.8)`; ctx.shadowBlur = 26;
    ctx.strokeStyle = `rgba(${AQ},${0.75 + Math.sin(t * 0.8) * 0.1})`; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke(); ctx.restore();
    ctx.strokeStyle = `rgba(${BN},0.18)`; ctx.lineWidth = 1.1;
    ctx.stroke(meanderRing(cx, cy, R * 0.9, R * 0.022, 56, t * 0.03));
    ctx.strokeStyle = `rgba(${BN},0.08)`; ctx.setLineDash([2, 9]);
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.12, -t * 0.02, -t * 0.02 + Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    ring(true);
    ctx.globalAlpha = 1;
  };
  const ref = useScene(draw);
  return <canvas ref={ref} className="l-moon" aria-hidden="true" />;
}

// ---- the crossing stage --------------------------------------------------------------------

/** Acts out the active step of the crossing. Scenes are drawn in a 600×440 frame scaled to fit. */
export function CrossingStage({ step }: { step: number }) {
  const state = useRef({ step, prev: step, at: -10 });
  const clock = useRef(0);
  if (state.current.step !== step) state.current = { step, prev: state.current.step, at: clock.current };
  const draw = useRef<Draw>(() => {});
  draw.current = (ctx, w, h, t) => {
    clock.current = t;
    const s = Math.min(w / 600, h / 440), ox = (w - 600 * s) / 2, oy = (h - 440 * s) / 2;
    const k = eInOut(seg(t, state.current.at, state.current.at + 0.7));
    ctx.save(); ctx.translate(ox, oy); ctx.scale(s, s);
    if (k < 1) SCENES[state.current.prev](ctx, t, 1 - k);
    SCENES[state.current.step](ctx, t, k);
    ctx.restore();
  };
  const ref = useScene(draw);
  return <canvas ref={ref} className="l-stage" aria-hidden="true" />;
}

type Scene = (ctx: CanvasRenderingContext2D, t: number, a: number) => void;

const shield: Scene = (ctx, t, a) => {
  ctx.save(); ctx.globalAlpha = a;
  riverBand(ctx, 600, 300, 440, t, 11);
  const c = (t % 3.6) / 3.6;
  // wallet
  ctx.strokeStyle = `rgba(${BN},0.7)`; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.roundRect(70, 120, 92, 62, 6); ctx.stroke();
  ctx.beginPath(); ctx.roundRect(132, 140, 30, 22, 4); ctx.stroke();
  label(ctx, 'YOUR WALLET', 116, 104);
  // dashed path to the river
  ctx.setLineDash([4, 6]); ctx.lineDashOffset = -t * 20; ctx.strokeStyle = `rgba(${AQ},0.4)`;
  ctx.beginPath(); ctx.moveTo(170, 150); ctx.quadraticCurveTo(250, 140, 290, 300); ctx.stroke(); ctx.setLineDash([]);
  label(ctx, 'NO FEE', 262, 196, `rgba(${AQ},0.75)`);
  // the coin
  const ck = seg(c, 0.08, 0.42);
  if (ck > 0 && ck < 1) {
    const u = eInOut(ck), x = lerp(lerp(170, 250, u), lerp(250, 290, u), u), y = lerp(lerp(150, 140, u), lerp(140, 300, u), u);
    ctx.save(); ctx.fillStyle = `rgba(${OB},1)`; ctx.shadowColor = `rgba(${OB},0.8)`; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.ellipse(x, y, Math.abs(Math.cos(t * 7)) * 9 + 1.5, 10, 0, 0, 7); ctx.fill(); ctx.restore();
  }
  ripple(ctx, 290, 302, seg(c, 0.42, 0.85), 70);
  // the note rises
  const rk = eOut(seg(c, 0.5, 0.75)), fade = 1 - seg(c, 0.92, 1);
  tablet(ctx, 430, lerp(330, 236, rk), 1.6, rk * fade, 24 * rk, true);
  label(ctx, 'SEALED NOTE', 430, 290, `rgba(${AQ},0.85)`, 11, 'center', rk * fade);
  ctx.save(); ctx.strokeStyle = `rgba(${AQ},${0.5 * rk * fade})`; ctx.setLineDash([2, 4]);
  ctx.beginPath(); ctx.ellipse(430, 300, 70, 14, 0, 0, 7); ctx.stroke(); ctx.restore();
  ctx.restore();
};

const wander: Scene = (ctx, t, a) => {
  ctx.save(); ctx.globalAlpha = a;
  const cx = 300, cy = 210;
  // whirlpool
  const r = rng(7);
  for (let i = 0; i < 700; i++) {
    const base = r() * Math.PI * 2, rad = 40 + Math.pow(r(), 0.7) * 210;
    const ang = base + t * (0.9 * (60 / rad));
    const x = cx + Math.cos(ang) * rad, y = cy + Math.sin(ang) * rad * 0.42;
    ctx.fillStyle = `rgba(${AQ},${((0.2 + r() * 0.6) * (1 - rad / 260)).toFixed(3)})`;
    ctx.fillRect(x, y, 1.8, 1.8);
  }
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, 80);
  core.addColorStop(0, 'rgba(0,0,0,0.95)'); core.addColorStop(0.6, 'rgba(5,12,13,0.8)'); core.addColorStop(1, 'rgba(5,12,13,0)');
  ctx.fillStyle = core; ctx.beginPath(); ctx.ellipse(cx, cy, 80, 34, 0, 0, 7); ctx.fill();
  ctx.save(); ctx.shadowColor = `rgba(${AQ},0.9)`; ctx.shadowBlur = 14; ctx.strokeStyle = `rgba(${AQ},0.75)`; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.ellipse(cx, cy, 44, 17, 0, 0, 7); ctx.stroke(); ctx.restore();
  // notes circling
  const notes = Array.from({ length: 13 }, (_, i) => ({ rad: 110 + (i % 4) * 36, sp: 0.32 - (i % 4) * 0.05, ph: i * 2.1 }));
  const order = notes.map((n, i) => ({ ...n, i, ang: n.ph + t * n.sp })).sort((p, q) => Math.sin(p.ang) - Math.sin(q.ang));
  for (const n of order) {
    const x = cx + Math.cos(n.ang) * n.rad, y = cy + Math.sin(n.ang) * n.rad * 0.42;
    const depth = 0.75 + Math.sin(n.ang) * 0.25;
    const hot = n.i === 5;
    tablet(ctx, x, y - 10, 1.2 * depth, 0.45 + depth * 0.55, hot ? 22 : 0, hot);
  }
  label(ctx, 'SENDER  ·  HIDDEN', 120, 400, `rgba(${BN},0.45)`);
  label(ctx, 'RECEIVER  ·  HIDDEN', 480, 400, `rgba(${BN},0.45)`);
  label(ctx, 'AMOUNT  ·  HIDDEN', 300, 424, `rgba(${AQ},0.6)`);
  ctx.restore();
};

const prove: Scene = (ctx, t, a) => {
  ctx.save(); ctx.globalAlpha = a;
  const c = (t % 4.4) / 4.4;
  const gx = 60, gy = 110, cols = 16, rows = 12, cell = 12;
  ctx.strokeStyle = `rgba(${BN},0.35)`; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.roundRect(gx - 14, gy - 34, cols * cell + 26, rows * cell + 46, 6); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(gx - 14, gy - 12); ctx.lineTo(gx + cols * cell + 12, gy - 12); ctx.stroke();
  for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(gx - 2 + i * 10, gy - 23, 2.6, 0, 7); ctx.stroke(); }
  label(ctx, 'YOUR BROWSER', gx + cols * cell / 2, gy - 44);
  const col = eInOut(seg(c, 0.52, 0.62));
  const r = rng(3);
  const ccx = gx + (cols * cell) / 2, ccy = gy + (rows * cell) / 2;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const on = seg(c, 0.04 + r() * 0.42, 0.08 + r() * 0.42 + 0.02);
    const bx = gx + x * cell, by = gy + y * cell;
    if (on <= 0 || col >= 1) continue;
    ctx.fillStyle = `rgba(${AQ},${(0.25 + r() * 0.5) * on})`;
    ctx.fillRect(lerp(bx, ccx, col), lerp(by, ccy, col), 9 * (1 - col * 0.8), 9 * (1 - col * 0.8));
  }
  label(ctx, `${Math.round(91187 * eOut(seg(c, 0.04, 0.5))).toLocaleString('en-US')} GATES`, ccx, gy + rows * cell + 34, `rgba(${BN},0.7)`);
  // temple
  const tx = 470, ty = 300;
  ctx.save(); ctx.translate(tx, ty);
  const glow = Math.sin(Math.PI * seg(c, 0.8, 1));
  if (glow > 0) { ctx.shadowColor = `rgba(${AQ},0.9)`; ctx.shadowBlur = 30 * glow; }
  ctx.strokeStyle = `rgba(${BN},0.85)`; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(-70, 0); ctx.lineTo(70, 0); ctx.moveTo(-64, -8); ctx.lineTo(64, -8);
  for (let i = 0; i < 5; i++) { const x = -50 + i * 25; ctx.moveTo(x, -8); ctx.lineTo(x, -80); }
  ctx.moveTo(-66, -80); ctx.lineTo(66, -80); ctx.moveTo(-70, -88); ctx.lineTo(0, -118); ctx.lineTo(70, -88); ctx.closePath();
  ctx.stroke(); ctx.restore();
  label(ctx, 'THE VAULT', tx, ty + 24, `rgba(${OB},0.9)`);
  // proof flight
  const fk = seg(c, 0.62, 0.8);
  if (fk > 0 && fk < 1) {
    const u = eInOut(fk), p0 = [ccx, ccy], p1 = [360, 40], p2 = [tx, ty - 60];
    const x = lerp(lerp(p0[0], p1[0], u), lerp(p1[0], p2[0], u), u), y = lerp(lerp(p0[1], p1[1], u), lerp(p1[1], p2[1], u), u);
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4 + u * 4); ctx.fillStyle = `rgba(${AQ},1)`; ctx.shadowColor = `rgba(${AQ},1)`; ctx.shadowBlur = 20;
    ctx.fillRect(-7, -7, 14, 14); ctx.restore();
  }
  const ck = eOut(seg(c, 0.82, 0.9));
  if (ck > 0) {
    ctx.save(); ctx.strokeStyle = `rgba(${AQ},${1 - seg(c, 0.96, 1)})`; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.shadowColor = `rgba(${AQ},1)`; ctx.shadowBlur = 14;
    ctx.beginPath(); ctx.moveTo(tx - 16, ty - 158); ctx.lineTo(tx - 4, ty - 146);
    if (ck > 0.4) ctx.lineTo(lerp(tx - 4, tx + 20, (ck - 0.4) / 0.6), lerp(ty - 146, ty - 172, (ck - 0.4) / 0.6));
    ctx.stroke(); ctx.restore();
  }
  ctx.restore();
};

const emerge: Scene = (ctx, t, a) => {
  ctx.save(); ctx.globalAlpha = a;
  riverBand(ctx, 600, 300, 440, t, 21);
  const c = (t % 4) / 4;
  // the far bank and a fresh address
  ctx.strokeStyle = `rgba(${BN},0.3)`; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(400, 300); ctx.lineTo(430, 190); ctx.lineTo(600, 190); ctx.stroke();
  const ak = eOut(seg(c, 0.55, 0.7)), fade = 1 - seg(c, 0.92, 1);
  ctx.save(); ctx.globalAlpha = a * ak * fade;
  ctx.strokeStyle = `rgba(${AQ},0.8)`; ctx.fillStyle = 'rgba(12,20,22,0.9)';
  ctx.beginPath(); ctx.roundRect(440, 130, 140, 34, 4); ctx.fill(); ctx.stroke(); ctx.restore();
  label(ctx, '0x9f2c…11e4', 510, 152, `rgba(${BN},0.9)`, 12, 'center', ak * fade);
  label(ctx, 'FRESH ADDRESS', 510, 118, `rgba(${BN},0.5)`, 10, 'center', ak * fade);
  // the note surfaces and crosses
  const sk = eOut(seg(c, 0.05, 0.3)), mk = eInOut(seg(c, 0.3, 0.6));
  const x = lerp(170, 500, mk), y = lerp(lerp(330, 250, sk), 110 + 70, mk) - Math.sin(Math.PI * mk) * 60;
  tablet(ctx, x, y, 1.3, sk * (1 - seg(c, 0.6, 0.66)), 18, true);
  ripple(ctx, 170, 302, seg(c, 0.05, 0.45), 60);
  // the coin pays out
  const pk = seg(c, 0.62, 0.9);
  if (pk > 0 && pk < 1) {
    ctx.save(); ctx.fillStyle = `rgba(${OB},${1 - pk})`; ctx.shadowColor = `rgba(${OB},0.8)`; ctx.shadowBlur = 14;
    ctx.beginPath(); ctx.arc(510, 147 - eOut(pk) * 40, 9, 0, 7); ctx.fill(); ctx.restore();
  }
  label(ctx, '1% EXIT FEE', 300, 230, `rgba(${AQ},0.7)`);
  label(ctx, 'NOTHING LINKS IT BACK', 170, 410, `rgba(${BN},0.45)`);
  ctx.restore();
};

const SCENES: Scene[] = [shield, wander, prove, emerge];

// ---- what the chain sees -------------------------------------------------------------------

/** Public trails drift into the river's eddy and come out the other side as sealed notes with a proof. */
export function ForgetStream() {
  const draw = useRef<Draw>(() => {});
  draw.current = (ctx, w, h, t) => {
    const cy = h * 0.52, cx = w * 0.5;
    const tags = ['0x43de…0a0b  120 HYPE', '0x9f2c…11e4  48 HYPE', '0x1b7a…c3d0  1,250 HYPE', '0x6e05…9f21  12 HYPE', '0x88aa…0e4c  300 HYPE'];
    label(ctx, 'PUBLIC ON ELYSIUM', 0, 18, `rgba(${BN},0.5)`, 11, 'left');
    label(ctx, 'THROUGH LETHE', w, 18, `rgba(${AQ},0.75)`, 11, 'right');
    // eddy
    const r = rng(9);
    for (let i = 0; i < 260; i++) {
      const rad = 8 + Math.pow(r(), 0.6) * 90, ang = r() * 7 + t * (40 / rad);
      ctx.fillStyle = `rgba(${AQ},${(0.1 + r() * 0.4) * (1 - rad / 100)})`;
      ctx.fillRect(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad * 0.5, 1.6, 1.6);
    }
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, 34);
    core.addColorStop(0, 'rgba(0,0,0,1)'); core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = core; ctx.beginPath(); ctx.arc(cx, cy, 34, 0, 7); ctx.fill();
    ctx.strokeStyle = `rgba(${AQ},0.5)`; ctx.beginPath(); ctx.ellipse(cx, cy, 22, 11, 0, 0, 7); ctx.stroke();
    const period = 7.5, n = 5;
    for (let i = 0; i < n; i++) {
      const p = ((t / period + i / n) % 1);
      if (p < 0.5) {
        const u = p / 0.5, x = lerp(-60, cx - 30, u), y = cy + Math.sin(i * 1.7) * 22 * (1 - u);
        const fade = 1 - seg(u, 0.75, 1);
        ctx.save(); ctx.globalAlpha = fade; ctx.font = `11px ${MONO}`;
        const txt = tags[i % tags.length], tw = ctx.measureText(txt).width + 18;
        ctx.filter = u > 0.75 ? `blur(${((u - 0.75) * 16).toFixed(1)}px)` : 'none';
        ctx.fillStyle = 'rgba(12,20,22,0.9)'; ctx.strokeStyle = `rgba(${BN},0.35)`;
        const s = 1 - seg(u, 0.75, 1) * 0.6;
        ctx.translate(x, y); ctx.scale(s, s);
        ctx.beginPath(); ctx.roundRect(-tw, -12, tw, 24, 3); ctx.fill(); ctx.stroke();
        ctx.fillStyle = `rgba(${BN},0.85)`; ctx.fillText(txt, -tw + 9, 4); ctx.restore();
      } else {
        const u = (p - 0.5) / 0.5, x = lerp(cx + 30, w + 60, u), y = cy - Math.sin(i * 2.3) * 22 * u;
        const ap = eOut(seg(u, 0, 0.2));
        tablet(ctx, x + 22, y, 0.9, ap, 10, false);
        label(ctx, 'proof ✓', x + 22, y + 30, `rgba(${AQ},0.85)`, 10, 'center', ap);
      }
    }
  };
  const ref = useScene(draw);
  return <canvas ref={ref} className="l-stream" aria-hidden="true" />;
}

// ---- the ferryman ----------------------------------------------------------------------------

/** Charon poles a sealed note across the river, over and over. */
export function Ferry() {
  const draw = useRef<Draw>(() => {});
  draw.current = (ctx, w, h, t) => {
    const top = h - Math.min(150, h * 0.3);
    riverBand(ctx, w, top, h, t, 31, 1.2);
    const c = (t % 16) / 16, bx = lerp(-160, w + 160, c), by = top + 26 + Math.sin(t * 2) * 3;
    for (let j = 1; j < 8; j++) {
      ctx.strokeStyle = `rgba(${AQ},${0.35 * (1 - j / 8)})`; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(bx - 120 - j * 34, by + 8 + (j % 2) * 7); ctx.lineTo(bx - 98 - j * 34, by + 8 + (j % 2) * 7); ctx.stroke();
    }
    ctx.save(); ctx.translate(bx, by);
    ctx.strokeStyle = `rgba(${BN},0.85)`; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const pa = Math.sin(t * 2.2) * 0.1;
    ctx.beginPath(); ctx.moveTo(-28 + pa * 40, -150); ctx.lineTo(-120 - pa * 50, 50); ctx.stroke();
    ctx.fillStyle = 'rgba(8,13,15,0.96)';
    ctx.beginPath(); ctx.moveTo(-66, -14); ctx.quadraticCurveTo(-72, -46, -78, -76); ctx.lineTo(-48, -76); ctx.quadraticCurveTo(-54, -46, -46, -14); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-63, -76); ctx.lineTo(-63, -112); ctx.moveTo(-63, -100); ctx.lineTo(-48, -94); ctx.lineTo(-48, -124); ctx.moveTo(-63, -100); ctx.lineTo(-76, -86); ctx.lineTo(-74, -70); ctx.stroke();
    ctx.beginPath(); ctx.arc(-62, -126, 11, 0, 7); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-79, -112); ctx.quadraticCurveTo(-80, -150, -60, -146); ctx.quadraticCurveTo(-44, -142, -46, -122); ctx.stroke();
    ctx.restore();
    tablet(ctx, bx + 40, by - 34, 1.1, 1, 22, true);
    ctx.save(); ctx.translate(bx, by);
    ctx.fillStyle = 'rgba(8,13,15,0.98)'; ctx.strokeStyle = `rgba(${BN},0.85)`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-110, -6); ctx.quadraticCurveTo(-30, 30, 108, -2); ctx.lineTo(120, -18); ctx.quadraticCurveTo(0, 4, -122, -18); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
    label(ctx, 'SENDER: RELAYER', bx + 40, by - 64, `rgba(${AQ},0.8)`, 10);
  };
  const ref = useScene(draw);
  return <canvas ref={ref} className="l-ferry" aria-hidden="true" />;
}
