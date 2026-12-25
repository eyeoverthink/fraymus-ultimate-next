// The Fraymus look, the part that needs code: the hour, shop fronts, receipts and sounds. Plain JavaScript, no build step.
//   import * as Fraymus from './fraymus.js'
// The trades, their colors and the little round signs are the city's own, from public/gfx/shop-front.js in fraymus-open-world.

// ---- the hour ---- the city's own daylight (sim/climate.js). season: 0 spring, 1 summer, 2 autumn, 3 winter
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
export const hourNow = (d = new Date()) => d.getHours() + d.getMinutes() / 60
export function daylight(hour = hourNow(), season = 1) { const len = 12 + 2.6 * Math.sin(season * Math.PI / 2), rise = 13 - len / 2, set = 13 + len / 2; return smooth(rise - 0.7, rise + 0.9, hour) * (1 - smooth(set - 0.9, set + 0.7, hour)) }
/** Day or night on the whole page. light(): follow the clock. light('day') or light('night'): stay there. Gives a function that stops it. */
export function light(want = 'clock', root = document.documentElement) { const set = () => { root.dataset.light = want === 'clock' ? (daylight() > 0.5 ? 'day' : 'night') : want }; set(); const t = want === 'clock' ? setInterval(set, 60000) : 0; return () => clearInterval(t) }

// ---- shop fronts ---- wood, name board, letters, awning stripes, wall inside, lower wall
export const TRADES = {
  grocer: ["#2f5d43", "#24482f", "#fbeecb", "#3c7a4f", "#f8efda", "#f1e6cc", "#3f7a55"],
  bakery: ["#b9643a", "#8e4526", "#ffeccb", "#d98a4a", "#faf0dc", "#f8e3c0", "#c98352"],
  cafe: ["#23525c", "#183b43", "#ffe7b8", "#2f7f86", "#f6ead2", "#e9dcc4", "#2f6b70"],
  noodles: ["#9c2a22", "#7a1c18", "#ffd98a", "#c2352c", "#f4c25a", "#f0d2a4", "#8a2c22"],
  clothes: ["#2a2a38", "#20202c", "#f8ead4", "#f0e2cc", "#e07a5a", "#f5ece0", "#e3c4ae"],
  gadgets: ["#e9ecec", "#12303a", "#8ff0e2", null, null, "#e8eef0", "#2f7f96"],
  books: ["#2b3a63", "#1f2a4a", "#f6d998", "#2f4478", "#f2e6cc", "#e9d8b4", "#5a3b2a"],
  records: ["#4a2a55", "#341c3d", "#ffc46e", null, null, "#d9b48f", "#5c3466"],
  toys: ["#e2a22c", "#c2452f", "#fff4d4", "#e4573d", "#f6c84a", "#faecc8", "#3f8fa0"],
  hardware: ["#c25e28", "#33383f", "#ffc55a", "#d97a34", "#f4ead6", "#e4dccb", "#5a646b"],
  bikes: ["#2d6a78", "#f0b83a", "#23303a", null, null, "#e2e4de", "#2d6a78"],
  florist: ["#6d8f63", "#4e6d49", "#fff4e2", "#e9a0b0", "#fbf3e6", "#f4efe0", "#8fae7f"],
  chemist: ["#2c7f78", "#f5f2e8", "#1f6a62", "#4aa79a", "#faf6ec", "#f3f4ee", "#7fc2b4"],
  barber: ["#9a3330", "#28344e", "#ffeccb", "#c2453d", "#f8f0e0", "#efe0c4", "#2f4a6e"],
  laundry: ["#5fa7b8", "#f6f2e6", "#2f7486", "#7fc3d0", "#faf6ec", "#eef3f0", "#9fd0d8"],
  gym: ["#33363f", "#f0b22e", "#22252e", null, null, "#d9d6cf", "#3a3f4a"],
  arcade: ["#35235c", "#1c1238", "#ff8ad0", null, null, "#43306e", "#271a49"],
  gallery: ["#f0ede6", "#f4f1ea", "#2a2a33", null, null, "#f8f6f1", "#e9e5dc"],
  atelier: ["#7a5a86", "#523a5e", "#ffe2b0", "#a884b4", "#f7ecd9", "#efdcc0", "#b27a5a"]
}
const bright = (h) => [1, 3, 5].reduce((s, i, n) => s + parseInt(h.slice(i, i + 2), 16) * [0.3, 0.59, 0.11][n], 0)
/** The colors of a trade as a style string for .f-shop. */
export const shop = (kind) => { const [wood, back, name, a, b, wall, base] = TRADES[kind] ?? TRADES.atelier; return `--in:${bright(wall) > 130 ? '#2a2340' : '#fff1d6'};--glow:${bright(wall) > 130 ? '#fff6df' : wall};--wood:${wood};--back:${back};--name:${name};--a:${a ?? wood};--b:${b ?? back};--wall:${wall};--base:${base}` }
const PI = Math.PI, { sin, cos } = Math
/** The same as an object, for React's style. */
export const shopStyle = (kind) => Object.fromEntries(shop(kind).split(';').map((p) => p.split(/:(.*)/s).slice(0, 2)))
const line = (x, ...p) => { x.beginPath(); p.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo'](a, b)); x.stroke() }, dot = (x, a, b, r) => { x.beginPath(); x.arc(a, b, r, 0, 7); x.fill() }, ring = (x, a, b, r) => { x.beginPath(); x.arc(a, b, r, 0, 7); x.stroke() }
const ICONS = {
  grocer: (x) => { dot(x, 108, 140, 40); dot(x, 148, 140, 40); line(x, [128, 108], [138, 74]); x.beginPath(); x.ellipse(160, 82, 24, 11, -0.4, 0, 7); x.fill() }, bakery: (x) => { x.beginPath(); x.ellipse(128, 134, 70, 42, 0, 0, 7); x.fill(); x.strokeStyle = '#a8542f'; for (const a of [-32, 0, 32]) line(x, [118 + a, 154], [138 + a, 114]) },
  cafe: (x) => { x.fillRect(80, 112, 80, 58); dot(x, 120, 168, 34); ring(x, 166, 138, 20); for (const a of [100, 124, 148]) line(x, [a, 92], [a + 6, 78], [a, 64]) }, noodles: (x) => { x.beginPath(); x.arc(128, 126, 62, 0, PI); x.fill(); x.fillRect(96, 184, 64, 12); line(x, [100, 112], [186, 58]); line(x, [120, 112], [196, 72]) },
  clothes: (x) => { line(x, [128, 88], [128, 74], [142, 62]); line(x, [128, 92], [64, 146], [192, 146], [128, 92]) }, gadgets: (x) => { x.strokeRect(92, 64, 72, 126); dot(x, 128, 172, 8); line(x, [110, 130], [122, 104], [134, 140], [146, 116]) }, books: (x) => { line(x, [128, 90], [128, 178], [66, 164], [66, 78], [128, 90], [190, 78], [190, 164], [128, 178]) },
  records: (x) => { dot(x, 128, 128, 72); x.fillStyle = x.strokeStyle = '#4a2a55'; dot(x, 128, 128, 26); x.lineWidth = 4; ring(x, 128, 128, 46); ring(x, 128, 128, 58); x.fillStyle = '#fff3d6'; dot(x, 128, 128, 7) }, toys: (x) => { x.beginPath(); x.moveTo(128, 60); x.lineTo(180, 120); x.lineTo(128, 180); x.lineTo(76, 120); x.fill(); line(x, [128, 180], [144, 196], [124, 206]) },
  bikes: (x) => { ring(x, 84, 148, 32); ring(x, 172, 148, 32); line(x, [84, 148], [112, 100], [152, 100], [172, 148]); line(x, [112, 100], [132, 148], [152, 100]) }, hardware: (x) => { x.save(); x.translate(128, 128); x.rotate(0.7); x.fillRect(-10, -40, 20, 112); x.fillRect(-46, -66, 92, 32); x.restore() }, florist: (x) => { for (let k = 0; k < 6; k++) dot(x, 128 + cos(k * PI / 3) * 34, 104 + sin(k * PI / 3) * 34, 19); line(x, [128, 140], [128, 200]); x.fillStyle = '#e9a0b0'; dot(x, 128, 104, 17) },
  chemist: (x) => { x.beginPath(); x.arc(122, 126, 52, 0, PI); x.fill(); x.fillRect(92, 180, 60, 12); line(x, [118, 112], [178, 58]) }, barber: (x) => { ring(x, 92, 168, 20); ring(x, 164, 168, 20); line(x, [102, 150], [160, 66]); line(x, [154, 150], [96, 66]) }, laundry: (x) => { x.strokeRect(74, 66, 108, 124); ring(x, 128, 138, 36); dot(x, 92, 84, 6) }, gym: (x) => { line(x, [70, 128], [186, 128]); x.lineWidth = 24; line(x, [84, 98], [84, 158]); line(x, [172, 98], [172, 158]) },
  arcade: (x) => { x.fillRect(76, 158, 104, 30); line(x, [128, 156], [128, 100]); dot(x, 128, 88, 26) }, gallery: (x) => { x.strokeRect(68, 76, 120, 104); line(x, [84, 164], [116, 116], [136, 144], [152, 122], [174, 164]); dot(x, 156, 100, 8) }, atelier: (x) => { x.beginPath(); x.moveTo(108, 70); x.lineTo(148, 70); x.lineTo(142, 92); x.quadraticCurveTo(186, 130, 150, 190); x.lineTo(106, 190); x.quadraticCurveTo(70, 130, 114, 92); x.fill() },
}
const made = new Map()
/** The round sign over the pavement, as a picture address for an <img>. */
export function sign(kind) {
  if (made.has(kind)) return made.get(kind); const c = document.createElement('canvas'); c.width = c.height = 256; const x = globalThis.CanvasRenderingContext2D && c.getContext('2d'); if (!x) return ''; const wood = (TRADES[kind] ?? TRADES.atelier)[0]
  x.fillStyle = wood === '#e9ecec' || wood === '#f0ede6' ? '#2f5f6e' : wood; x.beginPath(); x.arc(128, 128, 124, 0, 7); x.fill(); x.strokeStyle = '#fff3d6'; x.lineWidth = 8; x.beginPath(); x.arc(128, 128, 112, 0, 7); x.stroke(); x.fillStyle = x.strokeStyle = '#fff3d6'; x.lineWidth = 12; x.lineCap = x.lineJoin = 'round'; (ICONS[kind] ?? ICONS.atelier)(x)
  const u = c.toDataURL(); made.set(kind, u); return u
}

// ---- receipts ---- text always goes in as text
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
/** receipt({ title: 'Receipt 12', amount: -6, lines: [['Hot soup'], ['Tilda', '09:40']] }) gives an element. It prints itself in, line by line. */
export function receipt({ title, amount, lines = [], print = true }) { const s = el('div', `f-slip${amount < 0 ? ' out' : ''}${print ? ' print' : ''}`), b = el('b'); b.append(el('span', '', title ?? (amount < 0 ? 'Paid' : 'Received')), el('span', '', amount ? `${amount > 0 ? '+' : ''}${amount}` : '')); s.append(b, el('hr')); for (const l of lines) { const p = el('p'); for (const q of [l].flat()) p.append(el('span', '', q)); s.append(p) } return s }

// ---- sounds ---- made in the browser by the city's own instruments (sound/). Browsers allow sound only after a press.
export const CUES = { press: 'ui_ok', back: 'ui_back', arrives: 'notify', wrong: 'notify_bad', receipt: 'cash', money: 'coin', bought: 'buy', door: 'door_shop', phone: 'phone_ring' }
let ctx = null; const kept = new Map()
/** play('receipt') from inside a click. Set window.quiet = true to keep a page silent. */
export async function play(cue, volume = 0.5) { if (globalThis.quiet || typeof AudioContext === 'undefined') return; const name = CUES[cue] ?? cue; ctx ??= new AudioContext(); if (ctx.state === 'suspended') await ctx.resume(); if (!kept.has(name)) { const { renderEffect, EFFECTS } = await import('./sound/effects.js'), x = renderEffect(ctx.sampleRate, name, 0), b = ctx.createBuffer(1, x.length, ctx.sampleRate); b.copyToChannel(x, 0); kept.set(name, [b, 10 ** ((EFFECTS[name].level + 24) / 20)]) } const [b, g] = kept.get(name), s = ctx.createBufferSource(), v = ctx.createGain(); s.buffer = b; v.gain.value = Math.min(1, volume * g * 0.6); s.connect(v).connect(ctx.destination); s.start(); return s }
