/* The voice engine, run on the phone itself. One worker does one job (read / think / speak) and is closed afterwards,
   because a phone browser only gets that memory back when the worker ends. */
import * as ort from './ort/ort.wasm.min.mjs';
import { Tokenizer } from './text.js';

const CACHE = 'sada-model', PART = 32 * 2 ** 20;
const url = n => new URL('model/' + n, import.meta.url).href;
ort.env.wasm.wasmPaths = new URL('ort/', import.meta.url).href;
ort.env.logLevel = 'error';

let index, session, words, tok;
async function file(name) {
  const cache = await caches.open(CACHE), f = index.files[name] || index.saudi.files[name], out = new Uint8Array(f.size);
  let at = 0;
  for (const [part, size] of f.parts) {
    const r = await cache.match(url(part));
    if (!r) throw new Error('missing');
    const b = new Uint8Array(await r.arrayBuffer());
    if (b.length !== size) { await cache.delete(url(part)); throw new Error('missing'); }
    out.set(b, at); at += size;
  }
  return out;
}
async function open(job, threads) {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
  const inner = { think: 'lm8.onnx_data', speak: 'dec8.onnx_data', read: 'enc4.onnx_data' }[job];
  session = await ort.InferenceSession.create(await file(job + '.onnx'), {
    executionProviders: ['wasm'], externalData: [{ path: inner, data: job === 'think' ? await wideFile() : await file(job + '.data') }],
    graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false,
  });
}
/* The Saudi engine: four small graphs that stay open together. */
let sa = null;
async function openSaudi(threads) {
  ort.env.wasm.numThreads = self.crossOriginIsolated ? threads : 1; sa = {};
  for (const n of ['mel', 'text', 'voc', 'step']) sa[n] = await ort.InferenceSession.create(await file(`sa-${n}.onnx`), {
    executionProviders: ['wasm'], externalData: [{ path: `${n}8.onnx_data`, data: await file(`sa-${n}.data`) }], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false,
  });
  sa.id = new Map(new TextDecoder().decode(await file('sa-words.txt')).split('\n').map((c, i) => [c, i]));
}
/* The language model is downloaded small (4 bits) and widened once, on the phone, to the 8-bit form its processor multiplies fast. */
async function widen() {
  const cache = await caches.open(CACHE), src = index.files['think.pack'], { size, plan } = JSON.parse(new TextDecoder().decode(await file('plan.json')));
  const near = [];                                                     // the last parts read
  async function part(i) {
    let p = near.find(e => e.i === i);
    if (!p) { const r = await cache.match(url(src.parts[i][0])); if (!r) throw new Error('missing'); near.push(p = { i, b: new Uint8Array(await r.arrayBuffer()) }); if (near.length > 2) near.shift(); }
    return p.b;
  }
  async function read(at, len) {
    const out = new Uint8Array(len);
    for (let got = 0; got < len;) { const i = Math.floor((at + got) / PART), b = await part(i), o = at + got - i * PART, n = Math.min(len - got, b.length - o); out.set(b.subarray(o, o + n), got); got += n; }
    return out;
  }
  let block = new Uint8Array(PART), base = 0;
  const flush = () => cache.put(url(`wide-${index.version}-${base / PART}`), new Response(block));
  async function write(at, bytes) {
    for (let i = 0; i < bytes.length;) {
      while (at + i >= base + PART) { await flush(); base += PART; block = new Uint8Array(Math.min(PART, size - base)); }
      const n = Math.min(bytes.length - i, base + block.length - at - i);
      block.set(bytes.subarray(i, i + n), at + i - base); i += n;
    }
  }
  for (let k = 0; k < plan.length; k++) {
    const p = plan[k];
    if (p[0] === 'c') await write(p[1], await read(p[3], p[2]));
    if (p[0] === 'w') {
      const [, at, K, N, B, qa, sa, ca] = p, blocks = Math.ceil(K / B), q = await read(qa, N * blocks * B / 2), s = wide(new Uint16Array((await read(sa, N * blocks * 2)).buffer)), c = new Float32Array((await read(ca, N * 4)).buffer), out = new Int8Array(K * N), map = new Int8Array(16);
      for (let j0 = 0; j0 < N; j0 += 64) for (let b = 0; b < blocks; b++) for (let j = j0; j < Math.min(N, j0 + 64); j++) {
        const f = s[j * blocks + b] / c[j]; for (let v = 0; v < 16; v++) map[v] = Math.max(-127, Math.min(127, Math.floor((v - 8) * f + .5)));
        for (let i = 0, a = (j * blocks + b) * B / 2, o = b * B * N + j; i < B / 2; i++, a++, o += 2 * N) { const x = q[a]; out[o] = map[x & 15]; out[o + N] = map[x >> 4]; }
      }
      await write(at, new Uint8Array(out.buffer));
    }
    if (k % 8 === 0) postMessage({ step: k / plan.length });
  }
  await flush();
  for (const [n] of src.parts) await cache.delete(url(n));                 // no longer needed
}
async function wideFile() {
  const cache = await caches.open(CACHE), { size } = JSON.parse(new TextDecoder().decode(await file('plan.json'))), out = new Uint8Array(size);
  for (let at = 0; at < size; at += PART) { const r = await cache.match(url(`wide-${index.version}-${at / PART}`)); if (!r) throw new Error('missing'); out.set(new Uint8Array(await r.arrayBuffer()), at); }
  return out;
}
const T = (type, data, dims) => new ort.Tensor(type, data, dims);
const f1 = x => T('float32', [x], []);
const free = o => { for (const t of Object.values(o)) t.dispose?.(); };

/* half precision -> normal numbers */
function wide(h) {
  const o = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const v = h[i], s = v & 0x8000 ? -1 : 1, e = v >> 10 & 31, m = v & 1023;
    o[i] = e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m * 2 ** -24;
  }
  return o;
}
const D = 1024, TPOS = 2454, BOS = 4504, BPOS = 4505, EMO = 4506, CHUNK = 16;
function random(seed) { let a = seed >>> 0; return () => { a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const row = r => words.subarray(r * D, r * D + D);
const pasts = () => session.inputNames.filter(k => k.startsWith('in.'));
const empty = n => Object.fromEntries(pasts().map(k => [k, T('float32', new Float32Array(0), [n, 16, 0, 64])]));
/* Read some more input without speaking yet. */
async function take(x, n, past) {
  const r = await session.run({ ...past, x: T('float32', x, [n, x.length / n / D, D]), seen: T('bool', new Uint8Array(8194), [8194]), pos: T('int64', [0n], [1]), noise: T('float32', new Float32Array(8194), [1, 8194]), temp: f1(1), rep: f1(1), cfg: f1(0), logminp: f1(-3), steps: T('int64', [1n], []) });
  const next = Object.fromEntries(pasts().map(k => [k, r['out.' + k.slice(3)]]));
  free(past);
  return next;
}
const jobs = {
  /* sample -> what the engine remembers of the voice */
  async read({ sound }) {
    const r = await session.run({ audio_values: T('float32', sound, [1, sound.length]) });
    const out = {};
    for (const [k, t] of Object.entries(r)) out[k] = { type: t.type, dims: [...t.dims], data: t.type === 'int64' ? Int32Array.from(t.data, Number) : t.data.slice() };
    free(r);
    return out;
  },
  /* The voice itself is read into the engine once, one step at a time (8-bit maths stays exact that way), and kept with the voice. */
  async prime({ voice, feel }) {
    const cond = voice.audio_features, C = cond.dims[1], emo = row(EMO).map(v => v * feel);
    let past = empty(1);
    for (let i = 0; i <= C; i++) { past = await take(i < C ? cond.data.subarray(i * D, i * D + D) : emo, 1, past); postMessage({ step: i / C }); }
    const names = Object.keys(past), size = past[names[0]].data.length, all = new Float32Array(size * names.length);
    names.forEach((k, i) => all.set(past[k].data, i * size));
    free(past);
    return { data: all, len: C + 1 };
  },
  /* text -> sound tokens */
  async think({ memory, text, lang, guide, seed, limit }) {
    const ids = tok.encode(text, lang), n = guide ? 2 : 1, size = 16 * memory.len * 64;      // the second row never sees the text; its difference sharpens the first
    const bos = new Float32Array(n * D), rows = [];
    for (let b = 0; b < n; b++) {
      const x = new Float32Array(ids.length * D), end = bos.subarray(b * D, b * D + D), w0 = row(BOS), q0 = row(BPOS);
      ids.forEach((id, p) => { const w = row(id), q = row(TPOS + p), at = p * D; for (let i = 0; i < D; i++) x[at + i] = (b ? 0 : w[i]) + q[i]; });
      for (let i = 0; i < D; i++) end[i] = w0[i] + q0[i];
      const start = Object.fromEntries(pasts().map((k, i) => [k, T('float32', memory.data.slice(i * size, i * size + size), [1, 16, memory.len, 64])]));
      rows.push(await take(end.slice(), 1, await take(x, 1, start)));
    }
    const past = n === 1 ? rows[0] : Object.fromEntries(pasts().map(k => { const [a, b] = rows.map(r => r[k]), d = new Float32Array(a.data.length * 2); d.set(a.data); d.set(b.data, a.data.length); return [k, T('float32', d, [2, ...a.dims.slice(1)])]; }));
    const seen = new Uint8Array(8194); seen[6561] = 1;
    const rnd = random(seed), noise = new Float32Array(CHUNK * 8194), out = [];
    let feed = { ...past, x: T('float32', bos, [n, 1, D]), seen: T('bool', seen, [8194]), pos: T('int64', [0n], [1]) }, done = false;
    const fixed = { temp: f1(.7), rep: f1(1.2), cfg: f1(guide), logminp: f1(Math.log(.05)), steps: T('int64', [BigInt(CHUNK)], []) };
    while (!done && out.length < limit) {
      for (let i = 0; i < noise.length; i++) noise[i] = -Math.log(-Math.log(rnd() * .9999998 + 1e-7));
      const r = await session.run({ ...feed, ...fixed, noise: T('float32', noise, [CHUNK, 8194]) });
      for (const v of r.tokens.data) { if (v === 6562n) { done = true; break; } if (v < 6561n) out.push(Number(v)); }
      free(feed); feed = { x: r.next_x, seen: r.next_seen, pos: r.next_pos };
      for (const k of pasts()) feed[k] = r['out.' + k.slice(3)];
      postMessage({ step: out.length });
    }
    free(feed);
    return { tokens: Int32Array.from(out), done };
  },
  /* sound tokens -> sound */
  async speak({ voice, tokens }) {
    const a = voice.audio_tokens.data, all = new BigInt64Array(a.length + tokens.length);
    a.forEach((v, i) => all[i] = BigInt(v)); tokens.forEach((v, i) => all[a.length + i] = BigInt(v));
    const r = await session.run({ speech_tokens: T('int64', all, [1, all.length]), speaker_embeddings: T('float32', voice.speaker_embeddings.data, voice.speaker_embeddings.dims), speaker_features: T('float32', voice.speaker_features.data, voice.speaker_features.dims) });
    const w = r.waveform.data.slice(0, -960);
    free(r);
    return w;
  },
};
/* Saudi: sample + what it says + new text -> sound. Noise becomes speech in seven steps, each looking at the sample; the guided steps run twice, with and without the text, to press the difference. */
const TIMES = [0, 0.004815280437469482, 0.0192146897315979, 0.04305964708328247, 0.07612049579620361, 0.2928932309150696, 0.6173166036605835, 1], GUIDE = 2;
const bytes = s => new TextEncoder().encode(s).length;
/* texts: phrases spoken in one take. */
const PROBE = [3, 4]; let last = null;
jobs.saudi = async ({ ref, said, texts, pace, seed }) => {
  const text = texts.join(' ');
  let e = 0; for (const v of ref) e += v * v; e = Math.sqrt(e / ref.length);
  const mel = (await sa.mel.run({ sound: T('float32', e < .1 ? ref.map(v => v * .1 / e) : ref, [1, ref.length]) })).mel, own = mel.dims[1], F = Math.floor(ref.length / 256);
  said = said.trim(); said += /[.!?؟]$/.test(said) ? ' ' : '. ';
  const ids = [...said + text].map(c => (sa.id.get(c) ?? 0) + 1), n = Math.max(F + Math.floor(F / bytes(said) * bytes(text) / pace), ids.length + 1, own + 1);
  const row = new BigInt64Array(n); ids.forEach((v, i) => row[i] = BigInt(v));
  const words = (await sa.text.run({ ids: T('int64', row, [1, n]) })).text, start = [...said].length; let from = start;
  const spans = texts.map(t => { const a = from, b = a + [...t].length; from = b + 1; return [a, b]; }), looks = [];
  const cond = new Float32Array(n * 200); cond.set(mel.data);
  const both = { cond: T('float32', cond, [2, n, 100]), text: words };
  const rnd = random(seed), x = new Float32Array(n * 100); for (let i = 0; i < x.length; i++) x[i] = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  for (let k = 0; k < 7; k++) {
    const at = T('int64', [BigInt(k)], []), now = T('float32', x, [1, n, 100]), r = await sa.step.run({ x: now, k: at, ...both }), v = r.v.data, d = TIMES[k + 1] - TIMES[k], h = x.length;
    postMessage({ step: (k + 1) / 7 });
    if (PROBE.includes(k) && texts.length > 1) looks.push({ k, x: x.slice(), v: v.slice(0, h) });
    for (let i = 0; i < h; i++) x[i] += d * (v[i] + GUIDE * (v[i] - v[h + i]));
    free(r);
  }
  const r = await sa.voc.run({ mel: T('float32', x.slice(F * 100), [1, n - F, 100]) }), out = r.sound.data.slice(); free(r); free(both);
  if (!out.every(Number.isFinite)) throw new Error('broken');
  last = { looks, spans, row, F, n, cond: cond.slice(0, n * 100) }; return out;
};
/* Where does each phrase of the last take end? Its words are hidden for a moment, and the change in the engine's own guess is measured. */
jobs.hide = async () => {
  const { looks, spans, row, F, n, cond } = last, hide = spans.map(() => new Float32Array(n - F)), own = T('float32', cond, [1, n, 100]); let done = 0;
  for (const [p, s] of spans.entries()) {
    const t = (await sa.text.run({ ids: T('int64', row.slice().fill(0n, ...s), [1, n]) })).text, text = T('float32', t.data.slice(0, n * 512), [1, n, 512]); t.dispose?.();
    for (const { k, x, v } of looks) {
      const q = await sa.step.run({ x: T('float32', x, [1, n, 100]), k: T('int64', [BigInt(k)], []), cond: own, text }), u = q.v.data;
      for (let f = F; f < n; f++) { let e = 0; for (let i = f * 100; i < f * 100 + 100; i++) e += Math.abs(u[i] - v[i]); hide[p][f - F] += e / 100; }
      free(q); postMessage({ step: ++done / (spans.length * looks.length) });
    }
  }
  return hide;
};
onmessage = async ({ data: m }) => {
  try {
    if (m.open) {
      index = m.index;
      if (m.open === 'widen') { await widen(); return postMessage({ ok: true }); }
      if (m.open === 'saudi') { await openSaudi(m.threads); return postMessage({ ok: true }); }
      if (m.open === 'think') { words = wide(new Uint16Array((await file('words.bin')).buffer)); tok = new Tokenizer(JSON.parse(new TextDecoder().decode(await file('tokenizer.json')))); }
      await open(m.open, m.threads); postMessage({ ok: true });
    } else postMessage({ ok: true, result: await jobs[m.job](m) });
  } catch (e) { postMessage({ error: String(e?.message || e) }); }
};
