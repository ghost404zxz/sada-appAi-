/* Tone of the mark at the end of a phrase: a question rises, an exclamation is startled. The pitch is moved period by period, so the colour of the voice stays. */
const RATE = 24000, HOP = 120;
const mid = a => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };

/* Pitch period, in samples, every 5 ms (0 = no voice). */
function periods(w) {
  const n = Math.floor(w.length / HOP), low = new Float32Array(Math.floor(w.length / 4)), out = new Float64Array(n), L0 = 13, L1 = 92, W = 150;
  for (let i = 0; i < low.length; i++) low[i] = (w[4 * i] + w[4 * i + 1] + w[4 * i + 2] + w[4 * i + 3]) / 4;
  let top = 0; const rms = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0, a = Math.max(0, i * HOP - 360), b = Math.min(w.length, i * HOP + 360); for (let k = a; k < b; k++) s += w[k] * w[k]; rms[i] = Math.sqrt(s / (b - a)); top = Math.max(top, rms[i]); }
  /* candidates of every frame, then the smoothest path through them */
  const cand = [];
  for (let i = 0; i < n; i++) {
    const c = [], o = Math.round(i * HOP / 4 - W / 2); cand.push(c); if (rms[i] < .04 * top || o < L1 || o + W + L1 > low.length) continue;
    const r = new Float64Array(L1 + 1);
    for (let l = L0 - 1; l <= L1; l++) { let s = 0, e0 = 1e-9, e1 = 1e-9; const a = o - (l >> 1); for (let k = 0; k < W; k++) { const x = low[a + k], y = low[a + k + l]; s += x * y; e0 += x * x; e1 += y * y; } r[l] = s / Math.sqrt(e0 * e1); }
    for (let l = L0; l < L1; l++) if (r[l] > .4 && r[l] >= r[l - 1] && r[l] >= r[l + 1]) { const d = (r[l - 1] - r[l + 1]) / (2 * (r[l - 1] - 2 * r[l] + r[l + 1]) || 1); c.push({ p: 4 * (l + d), cost: 1 - r[l] + l * .0012 }); }
  }
  let prev = null;
  for (let i = 0; i < n; i++) {
    for (const c of cand[i]) { c.sum = c.cost; if (prev) { let b = Infinity; for (const q of prev) { const j = q.sum + 1.2 * Math.abs(Math.log2(c.p / q.p)); if (j < b) { b = j; c.from = q; } } c.sum += b; } }
    if (!cand[i].length && prev) { let c = prev.reduce((a, b) => a.sum < b.sum ? a : b); for (let k = i - 1; c; k--, c = c.from) out[k] = c.p; prev = null; } else prev = cand[i].length ? cand[i] : null;
  }
  if (prev) { let c = prev.reduce((a, b) => a.sum < b.sum ? a : b); for (let k = n - 1; c; k--, c = c.from) out[k] = c.p; }
  for (let i = 0; i < n;) { if (!out[i]) { i++; continue; } let k = i; k++; while (k < n && out[k] && Math.abs(Math.log2(out[k] / out[k - 1])) < .28) k++; if (k - i < 7) out.fill(0, i, k); i = k; }      // a blip or a sudden jump is not a voice
  return out;
}

/* Move the pitch by shift[frame] semitones, keeping the length (overlap-add, one period at a time). */
function repitch(w, per, shift) {
  const n = per.length, marks = [], at = s => Math.min(n - 1, Math.max(0, Math.round(s / HOP))), step = s => per[at(s)] || 120;
  for (let i = 0; i < n;) {                                   // marks: the peak of every period, 5 ms apart where there is no voice
    let k = i; const v = !!per[i]; while (k < n && !!per[k] === v) k++;
    const a = i * HOP, b = k === n ? w.length : k * HOP; let s = Math.max(a, marks.length ? marks.at(-1) + step(a) * .7 : 0);
    if (v) {
      const p = step(a); let best = s, m = -1, sign = 1, hi = 0, lo = 0;
      for (let q = a; q < b; q++) { hi = Math.max(hi, w[q]); lo = Math.max(lo, -w[q]); } sign = hi >= lo ? 1 : -1;
      for (let q = Math.floor(s); q < Math.min(b, s + p); q++) if (w[q] * sign > m) { m = w[q] * sign; best = q; }
      s = best;
      while (s < b) { marks.push(s); const d = step(s); let t = Math.round(s + d), e = -1e9; for (let q = Math.floor(s + d * .85); q <= s + d * 1.15 && q < w.length; q++) if (w[q] * sign > e) { e = w[q] * sign; t = q; } s = t; }
    } else for (; s < b; s += 120) marks.push(Math.round(s));
    i = k;
  }
  const out = new Float32Array(w.length), sum = new Float32Array(w.length); let s = marks[0] ?? 0, j = 0;
  while (s < w.length && marks.length > 2) {
    while (j + 1 < marks.length && Math.abs(marks[j + 1] - s) <= Math.abs(marks[j] - s)) j++;
    const m = marks[j], left = Math.max(24, m - (marks[j - 1] ?? m - 120)), right = Math.max(24, (marks[j + 1] ?? m + 120) - m), c = Math.round(s);
    for (let q = -left; q < right; q++) { const x = m + q, y = c + q; if (x < 0 || y < 0 || x >= w.length || y >= w.length) continue; const g = .5 + .5 * Math.cos(Math.PI * q / (q < 0 ? left : right)); out[y] += w[x] * g; sum[y] += g; }
    const f = at(s); s += (per[f] ? right : 120) * (per[f] ? Math.pow(2, -shift[f] / 12) : 1);
  }
  for (let i = 0; i < out.length; i++) out[i] = sum[i] > .05 ? out[i] / Math.max(sum[i], .5) : w[i];
  return out;
}

const ASKS = /^(?:و|ف|طيب |يعني )?(?:وش|ايش|أيش|إيش|شو|ليش|ليه|وين|متى|كيف|شلون|كم|مين|منو|من هو|لماذا|أين|ماذا|who|what|why|where|when|how|which|なに|なん|どこ|だれ|いつ|どう|なぜ)/i;
/* mark: the marks that end the phrase; "؟!" is a startled question */
export function tone(sound, mark, text = '') {
  const ask = /[؟?？]/.test(mark), wow = /[!！]/.test(mark); if (!ask && !wow) return sound;
  const PAD = 2400, wave = new Float32Array(sound.length + 2 * PAD); wave.set(sound, PAD);      // room to measure the very first and last sounds
  const per = periods(wave), n = per.length, st = Array.from(per, p => p ? 12 * Math.log2(RATE / p / 100) : NaN), all = st.map((v, i) => v === v ? i : -1).filter(i => i >= 0), base = mid(all.map(i => st[i])), on = all.filter(i => Math.abs(st[i] - base) < 9);      // hiss or an octave slip is not a note
  for (const i of all) if (Math.abs(st[i] - base) >= 9) per[i] = 0;
  if (on.length < 12) return sound;
  const first = on[0], last = on.at(-1), shift = new Float64Array(n), len = last - first, bell = (i, c, w) => Math.exp(-Math.pow(((i - first) / len - c) / w, 2));
  const own = on.map(i => st[i]).sort((a, b) => a - b), range = own[Math.floor(own.length * .92)] - own[Math.floor(own.length * .08)], wide = .4 * Math.max(0, Math.min(1, (11 - range) / 5));      // already lively: no wider
  if (wow) for (const i of on) {                              // startled: higher, wider, highest near the start
    const d = Math.max(-8, Math.min(8, st[i] - base)); shift[i] = 2.5 + wide * d + 1.5 * bell(i, .25, .25);
  }
  if (ask) {                                                  // the last stretch climbs to well above the middle of the voice
    const span = Math.min(80, Math.max(30, len * .45)), tail = on.filter(i => i > last - 14).map(i => st[i]), wh = ASKS.test(text.trim());
    const rise = Math.max(2.5, Math.min(wh ? 5 : 9, base + (wh ? 2.5 : 5.5) - mid(tail)));
    for (const i of on) { const u = Math.max(0, 1 - (last - i) / span); shift[i] += rise * u * u * (3 - 2 * u); if (wh) shift[i] += 2 * bell(i, .12, .14); }
  }
  for (const i of on) shift[i] = Math.max(-5, Math.min(9, shift[i]));
  const y = repitch(wave, per, shift); let a = 0, b = 0; for (let i = 0; i < y.length; i++) { a += wave[i] ** 2; b += y[i] ** 2; }
  const g = Math.sqrt(a / (b || 1)); return y.slice(PAD, PAD + sound.length).map(v => v * g);
}


/* One take of several phrases -> where each phrase ends. `hide[p][frame]`: how much that moment depends on phrase p's words. */
function bounds(hide) {
  const m = hide.length, n = hide[0].length, d = hide.map(h => { const o = new Float64Array(n); let top = 1e-9; for (let i = 0; i < n; i++) { let s = 0; for (let k = -2; k <= 2; k++) s += h[i + k] || 0; o[i] = s; top = Math.max(top, s); } return o.map(v => v / top); });
  let sum = null; const back = [];
  for (let p = 0; p < m; p++) {
    const c = new Float64Array(n + 1); for (let i = 0; i < n; i++) { let a = 0; for (let q = 0; q < m; q++) a += d[q][i]; c[i + 1] = c[i] + d[p][i] - a / m; }
    if (!sum) { sum = c; continue; }
    const next = new Float64Array(n + 1), from = new Int32Array(n + 1); let best = -Infinity, w = 0;
    for (let f = 0; f <= n; f++) { if (sum[f] - c[f] > best) { best = sum[f] - c[f]; w = f; } next[f] = best + c[f]; from[f] = w; }
    back.push(from); sum = next;
  }
  const out = []; let f = n; for (let p = back.length - 1; p >= 0; p--) { f = back[p][f]; out.unshift(f * 256 / 240); } return out;      // in hundredths of a second
}
/* Without `hide`: only when the stops speak for themselves, one clear stop near the place its letters suggest; otherwise null. */
function plain(stops, letters, n, first, end) {
  const clear = stops.filter(([a, z]) => z - a >= 12), talk = i => i - first - stops.reduce((s, [a, z]) => s + (z - a >= 12 && z <= i ? z - a : 0), 0), len = talk(end), all = letters.reduce((a, b) => a + b + 1.5, 0), out = []; let sum = 0;
  if (clear.length < letters.length - 1) return null;
  for (const l of letters.slice(0, -1)) {
    sum += l + 1.5; const want = len * sum / all, near = clear.filter(([a]) => Math.abs(talk(a) - want) < Math.max(16, len * .12)).sort((p, q) => q[1] - q[0] - p[1] + p[0]);
    if (!near.length || near[1] && near[1][1] - near[1][0] > .7 * (near[0][1] - near[0][0]) || out.length && near[0][0] <= out.at(-1)[2]) return null;
    out.push([1, ...near[0]]);
  }
  return out;
}
/* Cut there, at the real stop beside each end. `whole`: false when some phrase got far too little or too much time, so words were lost. */
export function split(w, hide, letters) {
  const H = 240, n = Math.floor(w.length / H), e = new Float64Array(n), stops = [];
  for (let i = 0; i < n; i++) { let s = 0; const b = Math.min(w.length, i * H + 480); for (let k = i * H; k < b; k++) s += w[k] * w[k]; e[i] = Math.sqrt(s / (b - i * H)); }
  const top = Float64Array.from(e).sort()[Math.floor(n * .95)] || 1e-6;
  for (let i = 0; i < n; i++) { let k = i; while (k < n && e[k] < .05 * top) k++; if (k - i >= 6 && i > 0 && k < n) stops.push([i, k]); i = k; }
  let i0 = 0, i1 = n; while (i0 < n && e[i0] < .05 * top) i0++; while (i1 > i0 && e[i1 - 1] < .05 * top) i1--;
  const cuts = hide ? [] : plain(stops, letters, n, i0, i1); let lo = 0; if (!cuts) return null;
  if (hide) for (const b of bounds(hide)) {
    let best = null; for (const [a, z] of stops) { const off = Math.max(0, a - b, b - z); if (a < lo + 5 || off > 22) continue; const v = Math.min(z - a, 40) - 1.5 * off; if (v > -8 && (!best || v > best[0])) best = [v, a, z]; }
    if (!best) { let k = Math.max(lo + 5, Math.min(n - 5, Math.round(b))), low = Infinity; for (let f = Math.max(lo + 5, Math.floor(b) - 9); f < Math.min(n - 5, b + 8); f++) { const v = e[f] + .004 * top * Math.abs(f - b); if (v < low) { low = v; k = f; } } best = [0, k, k]; }
    cuts.push(best); lo = best[2];
  }
  const parts = [], size = []; let at = 0;
  for (const [i, c] of [...cuts, [0, n, n]].entries()) {
    const tail = k => Math.min(8, (k[2] - k[1]) >> 1), lead = i ? Math.min(3, (cuts[i - 1][2] - cuts[i - 1][1]) >> 1) : 0;      // keep the fading end and the first breath
    parts.push(w.slice((at - lead) * H, i === cuts.length ? w.length : (c[1] + tail(c)) * H)); let a = at, z = c[1]; while (a < z && e[a] < .05 * top) a++; while (z > a && e[z - 1] < .05 * top) z--;
    size.push((z - a + 4) / (Math.max(3, letters[i]) + 1.5)); at = c[2];
  }
  const usual = mid(size); return { parts, whole: size.every(s => s > .4 * usual && s < 2.2 * usual) };
}
