// Plain number-crunching shared by the radio and the sound effects. No WebAudio here: every function fills Float32Arrays,
// so it runs the same in a page, a worker or Node.
export const TAU = Math.PI * 2
export const hz = (m) => 440 * 2 ** ((m - 69) / 12)
export const db = (d) => 10 ** (d / 20)
export const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v
export const mix = (a, b, t) => a + (b - a) * t
export function hash(s) { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 }
export function rng(seed) {
  let a = (typeof seed === 'number' ? seed : hash(seed)) >>> 0
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  r.range = (lo, hi) => lo + (hi - lo) * r()
  r.int = (n) => Math.floor(r() * n)
  r.pick = (list) => list[Math.floor(r() * list.length)]
  r.chance = (p) => r() < p
  r.bell = () => (r() + r() + r() - 1.5) / 1.5            // roughly normal, always within -1..1
  r.shuffle = (list) => { const o = [...list]; for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1));[o[i], o[j]] = [o[j], o[i]] } return o }
  return r
}

// ---- filters -------------------------------------------------------------------------------------------------------
export function coef(type, f, q, sr, gain = 0) {
  const w = TAU * Math.min(f, sr * .48) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q), A = 10 ** (gain / 40)
  let b0, b1, b2, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al
  if (type === 'lp') { b0 = b2 = (1 - c) / 2; b1 = 1 - c }
  else if (type === 'hp') { b0 = b2 = (1 + c) / 2; b1 = -1 - c }
  else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al }
  else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a2 = 1 - al / A }   // peak
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}
export function filter(x, type, f, q, sr, gain) {
  const [b0, b1, b2, a1, a2] = coef(type, f, q, sr, gain); let z1 = 0, z2 = 0
  for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + z1; z1 = b1 * v - a1 * y + z2; z2 = b2 * v - a2 * y; x[i] = y }
  return x
}
/** A filter whose centre moves: f(t in seconds) is read every 32 samples. */
export function sweep(x, type, f, q, sr) {
  let z1 = 0, z2 = 0, k = coef(type, f(0), q, sr)
  for (let i = 0; i < x.length; i++) { if ((i & 31) === 0) k = coef(type, f(i / sr), q, sr); const v = x[i], y = k[0] * v + z1; z1 = k[1] * v - k[3] * y + z2; z2 = k[2] * v - k[4] * y; x[i] = y }
  return x
}

// ---- building blocks -----------------------------------------------------------------------------------------------
export const make = (sr, dur) => new Float32Array(Math.max(1, Math.ceil(sr * dur)))
export function white(sr, dur, r) { const x = make(sr, dur); for (let i = 0; i < x.length; i++) x[i] = r() * 2 - 1; return x }
export function pink(sr, dur, r) {
  const x = make(sr, dur); let a = 0, b = 0, c = 0, d = 0, e = 0
  for (let i = 0; i < x.length; i++) { const w = r() * 2 - 1; a = .997 * a + w * .029591; b = .985 * b + w * .032534; c = .95 * c + w * .048056; d = .85 * d + w * .090579; e = .55 * e + w * .10899; x[i] = (a + b + c + d + e + w * .0538) * 1.6 }
  return x
}
export function brown(sr, dur, r) { const x = make(sr, dur); let y = 0; for (let i = 0; i < x.length; i++) { y = .996 * y + (r() * 2 - 1) * .09; x[i] = y } return x }
/** Multiplies by an envelope given as [seconds, level] points; straight lines between them. */
export function env(x, sr, points) {
  let k = 0
  for (let i = 0; i < x.length; i++) { const t = i / sr; while (k < points.length - 2 && t >= points[k + 1][0]) k++; const [t0, v0] = points[k], [t1, v1] = points[k + 1]; x[i] *= t <= t0 ? v0 : t >= t1 ? v1 : v0 + (v1 - v0) * (t - t0) / (t1 - t0) }
  return x
}
/** Attack then exponential fall; d is the time to fall 60 dB. */
export function hit(x, sr, a, d) { const k = Math.exp(-6.9 / (d * sr)), n = Math.max(1, a * sr); let e = 1; for (let i = 0; i < x.length; i++) { if (i < n) x[i] *= i / n; else { x[i] *= e; e *= k } } return x }
export function add(out, x, sr, at = 0, g = 1) { const o = Math.round(at * sr); for (let i = 0; i < x.length; i++) { const j = i + o; if (j >= 0 && j < out.length) out[j] += x[i] * g } return out }
/** Ringing modes: [frequency, level, seconds to fall 60 dB]. */
export function modes(out, sr, list, at = 0, g = 1, r = null) {
  const o = Math.round(at * sr)
  for (const [f, a, d] of list) {
    if (f > sr * .45) continue
    const rr = Math.exp(-6.9 / (d * sr)), k = 2 * rr * Math.cos(TAU * f / sr), rr2 = rr * rr, n = Math.min(out.length - o, Math.ceil(d * 1.2 * sr)), ph = r ? r() * TAU : 0
    let y2 = Math.sin(ph - TAU * f / sr) / rr, y1 = Math.sin(ph)
    const up = Math.max(1, Math.min(48, sr / f / 2))        // short rise, so nothing starts with a step
    for (let i = 0; i < n; i++) { out[o + i] += y1 * a * g * (i < up ? i / up : 1); const y = k * y1 - rr2 * y2; y2 = y1; y1 = y }
  }
  return out
}
/** A tone whose pitch is f(t); shape(phase 0..1) gives the wave. */
export function tone(sr, dur, f, shape = (p) => Math.sin(TAU * p)) { const x = make(sr, dur); let p = 0; for (let i = 0; i < x.length; i++) { x[i] = shape(p); p += (typeof f === 'number' ? f : f(i / sr)) / sr; if (p >= 1) p -= Math.floor(p) } return x }
export const drive = (x, k) => { const n = Math.tanh(k); for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * k) / n; return x }
export const scale = (x, g) => { for (let i = 0; i < x.length; i++) x[i] *= g; return x }
export function peakOf(...ch) { let p = 0; for (const x of ch) for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > p) p = v } return p }
export function normal(x, peak = .9) { const p = peakOf(x); return p > 0 ? scale(x, peak / p) : x }
/** Removes rumble and offset, and ramps both ends to silence so a sound can never click. */
export function tidy(x, sr, { low = 28, fadeIn = .0008, fadeOut = .012 } = {}) {
  filter(x, 'hp', low, .707, sr); const a = Math.max(2, Math.round(fadeIn * sr)), b = Math.min(x.length, Math.round(fadeOut * sr))
  for (let i = 0; i < a && i < x.length; i++) x[i] *= i / a
  for (let i = 0; i < b; i++) x[x.length - 1 - i] *= i / b
  return x
}
/** Makes a bed loop without a seam: the tail is folded into the head with an equal-power cross-fade. */
export function seamless(x, sr, over = .6) {
  const n = Math.round(over * sr), len = x.length - n, y = x.slice(0, len)
  for (let i = 0; i < n; i++) { const t = i / n * Math.PI / 2; y[i] = x[i] * Math.sin(t) + x[len + i] * Math.cos(t) }
  return y
}
/** Loudest short moment, with the ear's low-frequency deafness roughly applied. In dB. */
export function loudest(chs, sr, win = .08) {
  const n = Math.max(1, Math.round(win * sr)); let best = 0
  const ys = chs.map((c) => filter(Float32Array.from(c), 'hp', 80, .6, sr)), len = ys[0].length
  let sum = 0; const sq = new Float32Array(len); for (let i = 0; i < len; i++) { let v = 0; for (const y of ys) v += y[i] * y[i]; sq[i] = v / ys.length }
  for (let i = 0; i < len; i++) { sum += sq[i]; if (i >= n) sum -= sq[i - n]; if (sum > best) best = sum }
  return 10 * Math.log10(best / n + 1e-12)
}

// ---- strings -------------------------------------------------------------------------------------------------------
/** A plucked string (Karplus-Strong) in tune to a fraction of a sample. bright 0..1, pick = where along the string, ring = seconds to fall 60 dB. */
export function pluck(sr, f, dur, { bright = .5, pick = .16, ring = 3, damp = .3, grit = .12, seed = 1 } = {}) {
  const r = rng(seed), out = make(sr, dur), P = sr / f, s = clamp(damp, .02, .5)
  let M = Math.floor(P - s - .2), d = P - s - M; if (d < .2) { M--; d++ }
  const c = (1 - d) / (1 + d), g = 10 ** (-3 / (f * ring)), line = new Float32Array(M), n = Math.max(4, Math.ceil(P))
  // the pluck itself: a rounded impulse with a little noise, minus its reflection from the bridge side
  let ex = new Float32Array(Math.ceil(n * 1.5)); ex[1] = 1
  for (let i = 1; i < n; i++) ex[i] += (r() * 2 - 1) * grit * Math.exp(-i / n * 2)
  const lp = 1 - bright * .94; let y = 0; for (let k = 0; k < 2; k++) { y = 0; for (let i = 0; i < ex.length; i++) { y += (1 - lp) * (ex[i] - y); ex[i] = y } }
  const back = Math.max(1, Math.round(pick * P)), e2 = ex.slice(); for (let i = back; i < ex.length; i++) e2[i] -= ex[i - back]
  let pos = 0, x1 = 0, ap1 = 0, l1 = 0
  for (let i = 0; i < out.length; i++) {
    const v = line[pos] + (i < e2.length ? e2[i] : 0); out[i] = v
    const low = g * ((1 - s) * v + s * l1); l1 = v
    const ap = c * low + x1 - c * ap1; x1 = low; ap1 = ap; line[pos] = ap; if (++pos >= M) pos = 0
  }
  return out
}

// ---- reverb --------------------------------------------------------------------------------------------------------
/** A stereo room: a few early reflections, then a tail that darkens as it dies. */
export function room(sr, { time = 1.8, pre = .012, bright = 6000, dark = 1400, low = 160, early = 9, seed = 7, size = .05 } = {}) {
  const r = rng(seed)
  return [0, 1].map(() => {
    const n = make(sr, time + pre), o = Math.round(pre * sr); let y = 0
    for (let i = o; i < n.length; i++) { const t = (i - o) / sr / time, cut = mix(bright, dark, Math.min(1, t * 2.2)), a = 1 - Math.exp(-TAU * cut / sr); y += a * ((r() * 2 - 1) - y); n[i] = y * 10 ** (-3 * t) * Math.min(1, (i - o) / (sr * .02) + .15) / Math.sqrt(a) }
    for (let k = 0; k < early; k++) n[o + Math.floor(r.range(.1, 1) * size * sr)] += (r() < .5 ? -1 : 1) * r.range(.5, 1.5)
    filter(n, 'hp', low, .7, sr); for (let i = 0; i < sr * .02; i++) n[n.length - 1 - i] *= i / (sr * .02)
    let e = 0; for (const v of n) e += v * v; return scale(n, 1 / Math.sqrt(e))       // unit energy: the send level means what it says
  })
}

// ---- talking -------------------------------------------------------------------------------------------------------
const VOWELS = { a: [760, 1250, 2600], e: [500, 1850, 2550], i: [300, 2250, 3000], o: [480, 880, 2500], u: [330, 800, 2350], w: [380, 1050, 2400], y: [640, 1700, 2550] }
const STARTS = ['m', 'n', 'l', 'b', 'd', 'k', 't', 's', 'h', 'w', 'y', '', 'sh', 'p', 'g', 'v']
export const VOICES = {
  ikenna: { f0: 128, tract: .97, rate: 6.6, breath: .1, range: 1.35, warm: .75, vowels: 'aoeaui' },
  nyx: { f0: 226, tract: 1.17, rate: 7.6, breath: .13, range: 1.5, warm: .35, vowels: 'ieayei' },
  mateo: { f0: 98, tract: .93, rate: 3.9, breath: .2, range: .8, warm: .85, vowels: 'aoeuoa' },
  pi: { f0: 112, tract: .95, rate: 4.8, breath: .09, range: .95, warm: .95, vowels: 'aowaeu' },
}
const MOODS = {
  neutral: { p: 1, rate: 1, range: 1, loud: 1, end: 'fall' }, happy: { p: 1.1, rate: 1.1, range: 1.35, loud: 1.05, end: 'lift' }, sad: { p: .9, rate: .72, range: .6, loud: .75, end: 'fall' },
  angry: { p: 1.12, rate: 1.15, range: 1.2, loud: 1.35, end: 'drop' }, afraid: { p: 1.28, rate: 1.3, range: 1.1, loud: 1, end: 'rise' }, excited: { p: 1.18, rate: 1.22, range: 1.6, loud: 1.2, end: 'shout' },
  question: { p: 1.03, rate: .98, range: 1.1, loud: 1, end: 'rise' }, exclaim: { p: 1.12, rate: 1.05, range: 1.45, loud: 1.2, end: 'shout' }, calm: { p: .96, rate: .85, range: .8, loud: .85, end: 'fall' },
}
/** What a voice will say: syllables with times, vowels and pitch. Kept apart from the sound so a mouth can follow it. */
export function plan({ voice = {}, mood = 'neutral', length = 7, seed = 1, end = null } = {}) {
  const r = rng(hash('say' + seed)), m = MOODS[mood] ?? MOODS.neutral, tail = end ?? m.end, v = { f0: 150, tract: 1.03, rate: 5.6, breath: .12, range: 1, warm: .6, vowels: 'aeiouwy', ...voice }
  const syl = []; let t = .02, k = 0, word = 1 + r.int(3); const n = Math.max(1, Math.round(length)), cell = Array.from({ length: 3 }, () => [r.pick(STARTS), r.pick([...v.vowels])])
  for (let i = 0; i < n; i++) {
    const last = i === n - 1, x = n > 1 ? i / (n - 1) : 1, stress = k === 0 || (last && n > 2)
    // a small stock of syllables that comes back: gibberish sounds like a language when it repeats itself
    const [c, w] = r.chance(.45) ? r.pick(cell) : [r.pick(STARTS), r.pick([...v.vowels])], dur = 1 / (v.rate * m.rate) * (stress ? 1.12 : .86) * r.range(.88, 1.14) * (last ? 1.55 : 1)
    let st = (1.6 - 3.4 * x + (stress ? 1.6 : -.4) + r.range(-.8, .8)) * v.range * m.range, glide = -.6
    if (last) { if (tail === 'rise') { st = 1.5; glide = 6.5 } else if (tail === 'shout') { st = 4.5; glide = -5 } else if (tail === 'lift') { st = 0; glide = 2.2 } else if (tail === 'drop') { st = 1; glide = -7 } else { st = -2.2; glide = -3.4 } }
    if (tail === 'rise' && i === n - 2) { st = -1.4; glide = -.4 }
    syl.push({ t, dur, c, v: w, st, glide, a: (stress ? 1 : .74) * m.loud * (last && tail === 'fall' ? .82 : 1) }); t += dur
    if (++k >= word && !last) { k = 0; word = 1 + r.int(3); t += r.chance(.28) ? .11 / m.rate : .018 }
  }
  return { syl, f0: v.f0 * m.p, dur: t + .12, v, mood }
}
/** Speaks a plan: a pulse from the throat, through a mouth that moves between vowels. */
export function talk(sr, p, seed = 1) {
  const r = rng(hash('throat' + seed)), out = make(sr, p.dur), { v } = p, n = out.length, k = v.tract
  const st = [[0, 0], [0, 0], [0, 0], [0, 0]], bw = [80, 100, 140, 220], amp = [1, .85, .62, .4]
  let ph = 0, idx = 0, f = VOWELS.a.map((x) => x * k), wob = 0, br = 0, nz = 0, nz2 = 0, co = [[], [], [], []], jitter = 0, level = 0, tilt = 0, sibH = 0
  for (let i = 0; i < n; i++) {
    const t = i / sr; while (idx < p.syl.length - 1 && t >= p.syl[idx + 1].t) idx++
    const s = p.syl[idx], x = (t - s.t) / s.dur
    if ((i & 31) === 0) {
      const target = VOWELS[s.v], nasal = 'mn'.includes(s.c || '-') && x < .3, glideIn = s.c === 'w' && x < .3 ? VOWELS.u : s.c === 'y' && x < .3 ? VOWELS.i : s.c === 'l' && x < .22 ? [360, 1300, 2700] : nasal ? [270, 1100, 2200] : target
      for (let j = 0; j < 3; j++) f[j] += (glideIn[j] * k - f[j]) * .035
      const fr = [f[0], f[1], f[2], 3500 * k]; for (let j = 0; j < 4; j++) { const rr = Math.exp(-Math.PI * bw[j] * (1.15 - v.warm * .3) / sr); co[j] = [2 * rr * Math.cos(TAU * fr[j] / sr), -rr * rr, (1 - rr * rr) * .55] }
      wob = Math.sin(t * TAU * 5.1) * .1 + (wob * .9 + (r() - .5) * .08)
      jitter = (r() - .5) * .16
    }
    // how open the mouth is
    const cl = s.c, gap = cl === '' ? 0 : 'bdgptk'.includes(cl) ? .2 : cl === 's' || cl === 'sh' ? .4 : cl === 'h' ? .18 : .1
    let open = x < 0 || x > 1 ? 0 : x < gap ? ('mnlwyv'.includes(cl || '-') ? .55 : .04) : Math.min(1, (x - gap) / .12 + .1) * (x > .8 ? 1 - (x - .8) * 3.2 : 1)
    level += (open * s.a - level) * (1 - Math.exp(-1 / (sr * .009)))
    const f0 = p.f0 * 2 ** ((s.st + s.glide * clamp(x) + wob + jitter * .4) / 12); ph += f0 / sr; if (ph >= 1) ph -= 1
    // throat pulse: opens smoothly, shuts quickly
    const oq = .62, g = ph < oq * .7 ? .5 - .5 * Math.cos(Math.PI * ph / (oq * .7)) : ph < oq ? Math.cos(Math.PI / 2 * (ph - oq * .7) / (oq * .3)) : 0, dg = g - br; br = g
    const w = r() * 2 - 1, src = dg * (8 + 90 / f0 * 10) * .5 + w * v.breath * .11 * (g + .25)
    tilt += (src - tilt) * (.95 - v.warm * .42)
    let y = 0; for (let j = 0; j < 4; j++) { const q = st[j], o = co[j][2] * tilt * level + co[j][0] * q[0] + co[j][1] * q[1]; q[1] = q[0]; q[0] = o; y += (j & 1 ? -1 : 1) * o * amp[j] * (j + 1) }
    // hisses and pops
    let hiss = 0
    if (x >= 0 && x < gap) { const e = Math.sin(Math.PI * clamp(x / gap)); if (cl === 's') hiss = .2 * e; else if (cl === 'sh') hiss = .2 * e; else if (cl === 'h') hiss = .05 * e; else if ('ptk'.includes(cl) && cl) hiss = x > gap * .62 ? .16 * (1 - (x - gap * .62) / (gap * .38)) : 0; else if ('bdgv'.includes(cl) && cl) hiss = x > gap * .75 ? .05 : 0 }
    const sib = cl === 's' ? .75 : cl === 'sh' ? .42 : .3; nz += (w - nz) * sib; const hp = w * .5 - nz * .5; nz2 += (hp - nz2) * .6; sibH += (hiss * s.a - sibH) * .02
    out[i] = y + (cl === 's' ? hp : nz2 + nz * .35) * sibH * 1.5
  }
  filter(out, 'peak', 2900, .7, sr, 8); return tidy(out, sr, { low: 70, fadeIn: .004, fadeOut: .03 })
}
