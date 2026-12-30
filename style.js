/* How something is said, apart from who says it: pitch, melody, pace, stress. Used to keep the take whose manner is closest to the sample. */
const RATE = 24000, HOP = 480;
const pct = (a, p) => { const s = Float64Array.from(a).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + .5))] : 0; };
export function manner(wave, text) {
  const n = Math.max(0, Math.floor((wave.length - 1440) / HOP)), rms = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * HOP; k < i * HOP + 1440; k++) s += wave[k] * wave[k]; rms[i] = Math.sqrt(s / 1440); }
  const top = pct(rms, .9) || 1e-6, low = new Float32Array(Math.floor(wave.length / 4));
  for (let i = 0; i < low.length; i++) low[i] = (wave[4 * i] + wave[4 * i + 1] + wave[4 * i + 2] + wave[4 * i + 3]) / 4;      // 6000 samples a second is plenty for pitch
  const st = [];
  for (let i = 0; i < n; i++) {
    if (rms[i] < .25 * top) continue;
    const o = i * HOP / 4, W = 240; if (o + W + 100 > low.length) break;
    let e0 = 1e-9; for (let k = 0; k < W; k++) e0 += low[o + k] ** 2;
    const r = new Float64Array(101); let best = 0;
    for (let lag = 13; lag <= 100; lag++) { let s = 0, e = 1e-9; for (let k = 0; k < W; k++) { s += low[o + k] * low[o + k + lag]; e += low[o + k + lag] ** 2; } r[lag] = s / Math.sqrt(e0 * e); best = Math.max(best, r[lag]); }
    if (best < .6) continue;
    for (let lag = 14; lag < 100; lag++) if (r[lag] > .88 * best && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) {     // the first strong peak, so not an octave below
      const d = (r[lag - 1] - r[lag + 1]) / (2 * (r[lag - 1] - 2 * r[lag] + r[lag + 1]) || 1); st.push(12 * Math.log2(6000 / (lag + d) / 100)); break;
    }
  }
  const mid = pct(st, .5), near = st.filter(v => Math.abs(v - mid) < 11), loud = rms.filter(v => v > .1 * top), db = [...loud].map(v => 20 * Math.log10(v)), mean = db.reduce((a, b) => a + b, 0) / (db.length || 1);
  let move = 0; for (let i = 1; i < near.length; i++) move += Math.abs(near[i] - near[i - 1]);
  return [mid, pct(near, .9) - pct(near, .1), move / Math.max(1, near.length - 1), text.replace(/[^\p{L}\p{N}]/gu, '').length / Math.max(.2, loud.length * HOP / RATE), Math.sqrt(db.reduce((a, b) => a + (b - mean) ** 2, 0) / (db.length || 1))];
}
const SCALE = [2, 3, .5, 3, 2];                          // a clearly audible difference in each
export const closeness = (a, b) => Math.exp(-a.reduce((s, x, i) => s + Math.min(3, Math.abs(x - b[i]) / SCALE[i]), 0) / a.length);
