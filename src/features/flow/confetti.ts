/**
 * Flow-Modus: Konfetti auf einem eigenen Canvas über der App.
 * Die Farben stammen aus der App-Palette (Ahorn, Grün, Flamme, Creme), nicht aus einem Regenbogen.
 */

const COLORS = ['#e3c796', '#82b36c', '#f0a04b', '#f4ead6', '#d9893a'];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vr: number;
  color: string;
  life: number;
  max: number;
  round: boolean;
}

let canvas: HTMLCanvasElement | null = null;
let g: CanvasRenderingContext2D | null = null;
let parts: Particle[] = [];
let raf = 0;
let dpr = 1;

export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function ensureCanvas(): boolean {
  if (typeof document === 'undefined') return false;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'flow-confetti';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    g = canvas.getContext('2d');
  }
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  return !!g;
}

function spawn(x: number, y: number, angle: number, spread: number, speed: number, n: number) {
  for (let i = 0; i < n; i++) {
    const a = angle + (Math.random() - 0.5) * spread;
    const v = speed * (0.45 + Math.random() * 0.75);
    const size = 5 + Math.random() * 6;
    parts.push({
      x,
      y,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      w: size,
      h: size * (0.5 + Math.random() * 0.6),
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.4,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      life: 0,
      max: 70 + Math.random() * 50,
      round: Math.random() < 0.25,
    });
  }
  if (parts.length > 400) parts = parts.slice(-400);
}

function frame() {
  if (!canvas || !g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  const h = window.innerHeight;
  parts = parts.filter((p) => p.life < p.max && p.y < h + 40);
  for (const p of parts) {
    p.life++;
    p.vx *= 0.985;
    p.vy = p.vy * 0.985 + 0.28;
    p.x += p.vx;
    p.y += p.vy;
    p.rot += p.vr;
    g.save();
    g.globalAlpha = Math.min(1, (p.max - p.life) / 20);
    g.translate(p.x, p.y);
    g.rotate(p.rot);
    g.fillStyle = p.color;
    if (p.round) {
      g.beginPath();
      g.arc(0, 0, p.w / 2, 0, Math.PI * 2);
      g.fill();
    } else g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
    g.restore();
  }
  if (parts.length) raf = requestAnimationFrame(frame);
  else {
    raf = 0;
    canvas.remove();
    canvas = null;
    g = null;
  }
}

function run() {
  if (!raf) raf = requestAnimationFrame(frame);
}

/** Fontäne aus einem Punkt (Viewport-Pixel). `power` 1 = klein, 2 = groß, 3 = riesig. */
export function burst(x: number, y: number, power = 1) {
  if (reducedMotion() || !ensureCanvas()) return;
  spawn(x, y, -Math.PI / 2, Math.PI * 0.9, 7 + power * 3, 24 + power * 22);
  run();
}

/** Konfetti fällt über die ganze Breite von oben (Levelaufstieg, Tagesziel). */
export function shower(count = 90) {
  if (reducedMotion() || !ensureCanvas()) return;
  const w = window.innerWidth;
  for (let i = 0; i < count; i++) {
    spawn(Math.random() * w, -10 - Math.random() * 60, Math.PI / 2, 0.8, 2 + Math.random() * 3, 1);
  }
  run();
}
