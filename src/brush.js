import { clamp, rgba } from './utils.js';

const preset = (label, shape = 'round', flow = 0.85, hardness = 0.7, extra = {}) => ({ label, shape, flow, hardness, spacing: 0.12, pressureSize: 0.55, pressureFlow: 0, jitter: 0, grain: false, angle: 0, aspect: 1, scatter: 0, ...extra });
export const BRUSHES = {
  round: preset('Круглая'),
  ink: preset('Тушь', 'round', 1, 0.97, { spacing: 0.05, pressureSize: 0.85 }),
  pencil: preset('Карандаш', 'round', 0.45, 0.82, { spacing: 0.07, pressureFlow: 0.45, jitter: 0.16, grain: true }),
  marker: preset('Маркер', 'flat', 0.3, 0.97, { spacing: 0.07, aspect: 0.45, angle: -25 }),
  air: preset('Аэрограф', 'round', 0.055, 0.02, { spacing: 0.04, pressureFlow: 0.5 }),
  chalk: preset('Мел', 'round', 0.55, 0.85, { grain: true, jitter: 0.35 }),
  pastel: preset('Пастель', 'flat', 0.4, 0.65, { grain: true, jitter: 0.2, aspect: 0.65 }),
  charcoal: preset('Уголь', 'flat', 0.3, 0.45, { grain: true, jitter: 0.4 }),
  watercolor: preset('Акварель', 'round', 0.08, 0.15, { spacing: 0.18, jitter: 0.08 }),
  oil: preset('Масло', 'bristle', 0.85, 0.9, { spacing: 0.08, aspect: 0.65 }),
  flat: preset('Плоская', 'flat', 0.9, 1, { aspect: 0.35, spacing: 0.08 }),
  calligraphy: preset('Каллиграфия', 'flat', 1, 1, { aspect: 0.16, angle: -45, spacing: 0.04 }),
  fan: preset('Веер', 'bristle', 0.45, 0.8, { aspect: 0.3, angle: 30 }),
  spray: preset('Спрей', 'spray', 0.4, 1, { spacing: 0.2 }),
  stipple: preset('Точки', 'round', 1, 1, { spacing: 0.7, scatter: 1.4 }),
  square: preset('Квадраты', 'flat', 0.85, 1, { spacing: 0.9 }),
  star: preset('Звёзды', 'star', 0.9, 1, { spacing: 1.3, scatter: 0.2 }),
  leaf: preset('Листья', 'leaf', 0.8, 1, { spacing: 0.8, scatter: 0.5, angle: -35 }),
};
const cache = new Map();
function tipFor(width, o) {
  const w = Math.max(2, Math.round(width));
  const rgb = o.erase ? [255, 255, 255] : o.rgb;
  const key = JSON.stringify([w, o.hardness, rgb, o.shape, o.aspect, o.angle, o.grain]);
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = w + 6;
  const ctx = c.getContext('2d'), mid = c.width / 2, r = w / 2;
  ctx.translate(mid, mid);
  ctx.rotate((o.angle || 0) * Math.PI / 180);
  ctx.scale(1, o.aspect || 1);
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  gradient.addColorStop(0, rgba(rgb, 1));
  gradient.addColorStop(clamp(o.hardness, 0.001, 0.98), rgba(rgb, 1));
  gradient.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = gradient;
  if (o.shape === 'flat') {
    ctx.fillStyle = rgba(rgb, 1);
    ctx.fillRect(-r, -r, w, w);
  } else if (o.shape === 'star') {
    ctx.fillStyle = rgba(rgb, 1);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = i * Math.PI / 5 - Math.PI / 2, rad = i % 2 ? r * 0.4 : r;
      ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    ctx.closePath(); ctx.fill();
  } else if (o.shape === 'leaf') {
    ctx.fillStyle = rgba(rgb, 1);
    ctx.beginPath(); ctx.moveTo(-r, 0);
    ctx.quadraticCurveTo(0, -r, r, 0);
    ctx.quadraticCurveTo(0, r, -r, 0); ctx.fill();
  } else if (o.shape === 'bristle' || o.shape === 'spray') {
    ctx.fillStyle = rgba(rgb, 1);
    for (let i = 0; i < 65; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * r;
      ctx.globalAlpha = 0.3 + Math.random() * 0.7;
      ctx.beginPath(); ctx.arc(Math.cos(a) * d, Math.sin(a) * d, Math.max(0.5, w * 0.025), 0, Math.PI * 2); ctx.fill();
    }
  } else {
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  }
  if (o.grain) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 0.65;
    for (let i = 0; i < w * 3; i++) ctx.fillRect(Math.random() * c.width, Math.random() * c.height, 1, 1);
  }
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  cache.set(key, c);
  return c;
}
export class Stroke {
  constructor(ctx, options) {
    this.ctx = ctx; this.o = options; this.prev = null; this.carry = 0;
    this.bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    ctx.globalCompositeOperation = options.erase ? 'destination-out' : 'source-over';
  }
  widthFor(p) { const k = this.o.pressureSize ?? 0.5; return this.o.size * (1 - k + k * clamp(p, 0, 1)); }
  begin(x, y, p = 1) { this.prev = { x, y, p }; this.stamp(x, y, p); }
  move(x, y, p = 1) {
    if (!this.prev) return;
    const a = this.prev, dx = x - a.x, dy = y - a.y, dist = Math.hypot(dx, dy);
    if (dist < 0.001) return;
    const step = Math.max(0.75, this.widthFor((a.p + p) / 2) * this.o.spacing);
    let at = this.carry;
    while (at <= dist) {
      const t = at / dist;
      this.stamp(a.x + dx * t, a.y + dy * t, a.p + (p - a.p) * t); at += step;
    }
    this.carry = at - dist; this.prev = { x, y, p };
  }
  stamp(x, y, p) {
    this.stampOne(x, y, p);
    if (this.o.mirrorAt != null) this.stampOne(2 * this.o.mirrorAt - x, y, p);
  }
  stampOne(x, y, p) {
    const width = this.widthFor(p), spread = (this.o.jitter || 0) + (this.o.scatter || 0);
    x += (Math.random() - 0.5) * width * spread;
    y += (Math.random() - 0.5) * width * spread;
    const tip = tipFor(width, this.o);
    let alpha = this.o.flow * (1 - (this.o.pressureFlow || 0) + (this.o.pressureFlow || 0) * p);
    if (this.o.grain) alpha *= 0.6 + Math.random() * 0.4;
    this.ctx.globalAlpha = clamp(alpha, 0, 1);
    this.ctx.drawImage(tip, x - tip.width / 2, y - tip.height / 2);
    const r = tip.width / 2 + 2, b = this.bounds;
    b.x0 = Math.min(b.x0, x - r); b.y0 = Math.min(b.y0, y - r);
    b.x1 = Math.max(b.x1, x + r); b.y1 = Math.max(b.y1, y + r);
  }
  end() {
    this.ctx.globalAlpha = 1; this.ctx.globalCompositeOperation = 'source-over';
    return isFinite(this.bounds.x0) ? this.bounds : null;
  }
}
