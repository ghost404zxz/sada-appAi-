import { pieces, spoken, langOf, kana } from './text.js';
import { manner, closeness } from './style.js';
import { tone, split } from './tone.js';

/* ========== 1. Helpers ========== */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const time = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const wait = ms => new Promise(r => setTimeout(r, ms));
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const say = (id, t, bad) => { $(id).textContent = t; $(id).className = bad ? 'note bad' : 'note'; };
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
const RATE = 24000, CACHE = 'sada-model', PART = 32 * 2 ** 20, FEEL = .5;
const iPhone = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const asApp = navigator.standalone || matchMedia('(display-mode:standalone)').matches;
let awake = null;                                        // keeps the screen on during long work
const stayAwake = async on => { try { if (on) awake = awake && !awake.released ? awake : await navigator.wakeLock.request('screen'); else { await awake?.release(); awake = null; } } catch { awake = null; } };

/* ========== 2. Voices and clips, kept on this phone ========== */
let dbp;
const db = () => dbp ??= new Promise((ok, no) => { const r = indexedDB.open('sada', 1); r.onupgradeneeded = () => { r.result.createObjectStore('voices', { keyPath: 'id' }); r.result.createObjectStore('clips', { keyPath: 'id' }); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const idb = async (name, mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(name, mode), r = f(t.objectStore(name)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };
const put = (name, v) => idb(name, 'readwrite', s => s.put(v)), all = name => idb(name, 'readonly', s => s.getAll()), del = (name, id) => idb(name, 'readwrite', s => s.delete(id));

/* ========== 3. The engine files ========== */
/* Two engines: `saudi` (Arabic, Saudi dialect) and `world` (Arabic, English, Japanese). Each is downloaded on its own. */
let index = null, has = { saudi: false, world: false }, want = 'saudi', ready = false;
const pack = () => want === 'saudi' ? index.saudi : index;
const mb = n => Math.round(n / 1e6);
const partUrl = n => new URL('model/' + n, location.href).href;
const wideNames = () => Array.from({ length: Math.ceil(index.wide / PART) }, (_, i) => `wide-${index.version}-${i}`);
async function loadIndex() {
  try { const r = await fetch('model/files.json', { cache: 'no-cache' }); if (!r.ok) throw 0; index = await r.json(); store.set('sada.index', index); }
  catch { index = store.get('sada.index', null); }
}
async function missing(which = want) {
  const cache = await caches.open(CACHE), have = new Set((await cache.keys()).map(r => r.url));
  const wide = which === 'saudi' || wideNames().every(n => have.has(partUrl(n)));
  const parts = Object.entries((which === 'saudi' ? index.saudi : index).files).filter(([n]) => !(wide && n === 'think.pack')).flatMap(([, f]) => f.parts);
  return { wide, parts: parts.filter(([n]) => !have.has(partUrl(n))), have: parts.filter(([n]) => have.has(partUrl(n))).reduce((a, p) => a + p[1], 0) + (which === 'world' && wide ? index.files['think.pack'].size : 0) };
}
const bar = (id, f) => { const p = Math.max(0, Math.min(100, f * 100)); $(id).firstElementChild.style.width = p + '%'; $(id).setAttribute('aria-valuenow', Math.round(p)); };
let getting = false, resume = false, tried = new Set();    // resume: stopped by the network or the phone, so carry on without being asked
async function install() {
  if (getting) return; getting = true; resume = false; $('bring').hidden = true;
  $('get').disabled = true; $('get').textContent = 'أنزّل…'; $('bar').hidden = false; $('getHere').hidden = true; $('setupNote').textContent = '';
  stayAwake(true);
  try {
    await navigator.storage?.persist?.().catch(() => {});
    const cache = await caches.open(CACHE), m = await missing();
    /* Four files at a time: one connection alone rarely fills a fast line. If one gives up, the others stop too; finished files stay. */
    const queue = [...m.parts], live = new Map(), stop = new AbortController(); let done = m.have;
    const show = () => { const n = [...live.values()].reduce((x, y) => x + y, done); bar('bar', n / pack().total * .95); $('setupNote').textContent = `${mb(n)} من ${mb(pack().total)} ميقا. خل الصفحة مفتوحة.`; };
    show();
    const line = async () => {
      for (let part; (part = queue.shift());) {
        const [name, size] = part;
        const out = new Uint8Array(size); let at = 0;                       // kept between tries: a cut line goes on from the same byte
        for (let tries = 0; ; tries++) {
          const go = new AbortController(), end = () => go.abort(); tried.add(go); stop.signal.addEventListener('abort', end);
          try {
            if (stop.signal.aborted) throw new Error('stopped');
            const r = await fetch(partUrl(name), { signal: go.signal, headers: at ? { Range: `bytes=${at}-` } : {} }); if (!r.ok) throw new Error('http ' + r.status);
            if (at && !(r.status === 206 && r.headers.get('content-range')?.startsWith(`bytes ${at}-`))) at = 0;
            const rd = r.body.getReader();
            for (;;) { const { done: over, value } = await rd.read(); if (over) break; if (at + value.length > size) { at = 0; throw new Error('size'); } out.set(value, at); at += value.length; tries = 0; live.set(name, at); show(); }
            if (at !== size) throw new Error('short');
            await cache.put(partUrl(name), new Response(out)); break;
          } catch (e) { if (stop.signal.aborted || e?.name === 'QuotaExceededError' || tries >= 4) { live.delete(name); throw e; } await wait(go.signal.aborted ? 100 : 1500 * (tries + 1)); }
          finally { tried.delete(go); stop.signal.removeEventListener('abort', end); }
        }
        live.delete(name); done += size; show();
      }
    };
    let broke; await Promise.all(Array.from({ length: 4 }, () => line().catch(e => { broke ??= e; stop.abort(); }))); if (broke) throw broke;
    if (!m.wide) await prepare();
    finished();
  } catch (e) {
    $('setupNote').textContent = e?.name === 'QuotaExceededError' || /quota/i.test(e) ? 'المساحة ما تكفي. فضّي حوالي 2 قيقا من جوالك وجرّب.' : navigator.onLine === false ? 'النت مقطوع. اللي تنزّل محفوظ، كمّل لما يرجع.' : 'وقف التنزيل. اللي تنزّل محفوظ، اضغط كمّل.';
    $('get').textContent = 'كمّل التنزيل'; resume = !(e?.name === 'QuotaExceededError' || /quota/i.test(e));
  }
  getting = false; $('get').disabled = false; $('bring').hidden = has[want]; stayAwake(false); draw();
}
async function prepare() {
  $('setupNote').textContent = 'أجهّز المحرك لجوالك…';
  const w = new Engine(); w.onstep = f => bar('bar', .95 + f * .05);
  try { await w.open('widen'); } finally { w.close(); }
}
function finished() {
  has[want] = ready = true; $('setup').hidden = true; if (!voices.length) $('clone').hidden = false;
  say('note', want === 'saudi' ? (voices.length ? 'المحرك السعودي جاهز. أعد نسخ أصواتك القديمة عشان تطلع باللهجة.' : 'المحرك السعودي جاهز. ابدأ بصوت جديد.') : 'الياباني والإنجليزي جاهزين.');
}
/* The red card: what is about to be downloaded, or what is left of it. */
async function card(which) {
  if (getting) return;
  want = which; const m = await missing(), sa = want === 'saudi'; $('setup').hidden = false; $('bring').hidden = false; $('setupNote').textContent = ''; $('bar').hidden = true;
  $('h-setup').textContent = sa ? 'نزّل المحرك السعودي مرة وحدة' : 'أضف الياباني والإنجليزي';
  $('setupText').textContent = `${mb(pack().total - m.have)} ميقا، والأفضل على واي فاي. ` + (sa ? 'ينسخ الصوت والأسلوب باللهجة السعودية، وبعدها يولّد بلا حدود وبدون نت ولا حساب.' : 'تحتاجه عشان تنسخ صوت ياباني أو إنجليزي ويتكلم بكل اللغات، أو عشان صوتك يتكلم ياباني وإنجليزي.');
  $('get').textContent = m.have ? 'كمّل التنزيل' : 'نزّل المحرك'; $('later').hidden = !ready;
  $('bringLink').href = `https://github.com/ghost404zxz/sada-appAi-/archive/refs/heads/engine-${want}.zip`;
}
/* What a ZIP holds: name -> [start, packed size, size, method]. Null when the file is cut short or is not a ZIP. */
async function unzip(f) {
  const from = Math.max(0, f.size - 66000), tail = new DataView(await f.slice(from).arrayBuffer()); let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) return null;
  const len = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true), d = new DataView(await f.slice(at, at + len).arrayBuffer()), list = new Map();
  for (let p = 0; p + 46 <= d.byteLength && d.getUint32(p, true) === 0x02014b50;) {
    const n = d.getUint16(p + 28, true), name = new TextDecoder().decode(new Uint8Array(d.buffer, p + 46, n));
    list.set(name.split('/').slice(1).join('/'), [d.getUint32(p + 42, true), d.getUint32(p + 20, true), d.getUint32(p + 24, true), d.getUint16(p + 10, true)]);
    p += 46 + n + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
  }
  return list;
}
async function unpack(f, [at, packed, size, method]) {
  const h = new DataView(await f.slice(at, at + 30).arrayBuffer()), start = at + 30 + h.getUint16(26, true) + h.getUint16(28, true), b = f.slice(start, start + packed);
  const out = await (method ? new Response(b.stream().pipeThrough(new DecompressionStream('deflate-raw'))) : b).arrayBuffer();
  if (out.byteLength !== size) throw new Error('size');
  return out;
}
/* The engine as one file: GitHub's ZIP of this project, downloaded by the browser itself (that goes on in the background) and then picked here. */
async function bring(f) {
  if (getting || !f) return;
  const zip = await unzip(f).catch(() => null), whole = Object.values(pack().files).flatMap(x => x.parts);
  if (!zip || !whole.every(([n, size]) => zip.get('model/' + n)?.[2] === size)) { $('setupNote').textContent = zip ? 'هذا مو ملف المحرك. اختر الملف اللي اسمه يبدأ بـ sada-appAi.' : 'الملف ناقص أو مو ملف المحرك. تأكد إن التنزيل خلص وجرّب.'; return; }
  getting = true; resume = false; $('get').disabled = true; $('bring').hidden = true; $('home').hidden = true; $('bar').hidden = false; stayAwake(true);
  try {
    await navigator.storage?.persist?.().catch(() => {});
    const cache = await caches.open(CACHE), m = await missing(), need = new Set(m.parts.map(p => p[0])); let at = 0;
    for (const { parts } of Object.values(pack().files)) for (const [name, size] of parts) {
      if (need.has(name)) await cache.put(partUrl(name), new Response(await unpack(f, zip.get('model/' + name))));
      at += size; bar('bar', at / pack().total * .95); $('setupNote').textContent = 'أنقل المحرك للتطبيق…';
    }
    if (!m.wide) await prepare();
    finished(); $('note').textContent += ' وتقدر تحذف ملف المحرك من تطبيق الملفات.';
  } catch (e) { $('bring').hidden = false; $('setupNote').textContent = e?.name === 'QuotaExceededError' || /quota/i.test(e) ? 'المساحة ما تكفي. فضّي حوالي 2 قيقا من جوالك وجرّب.' : 'ما قدرت أقرأ الملف. اختره مرة ثانية.'; }
  getting = false; $('get').disabled = false; stayAwake(false); draw();
}
/* Back from another app: the phone froze the lines, so open them again from where they stopped. */
let left = 0;
const back = () => { if (getting) { stayAwake(true); for (const g of tried) g.abort(); } else if (resume && navigator.onLine !== false) install(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) left = Date.now(); else if (resume || Date.now() - left > 3000) back(); });
addEventListener('online', back);

/* ========== 4. Running the engine ==========
   One part is open at a time: that is what lets it fit in a phone's memory. */
let threads = Math.max(1, Math.min(store.get('sada.threads', 4), navigator.hardwareConcurrency || 2));
const lighter = () => { threads = threads > 2 ? 2 : 1; store.set('sada.threads', threads); };   // after a failure: fewer cores, less memory
class Engine {
  constructor() {
    this.w = new Worker('engine.js', { type: 'module' });
    this.w.onmessage = ({ data }) => { if (data.step != null) this.onstep?.(data.step); else if (data.error) this.no?.(new Error(data.error)); else this.ok?.(data.result); };
    this.w.onerror = e => this.no?.(new Error(e.message || 'worker'));
  }
  ask(m) { return new Promise((ok, no) => { this.ok = ok; this.no = no; this.w.postMessage(m); }); }
  open(job) { return this.ask({ open: job, index, threads }); }
  close() { this.w.terminate(); this.no?.(new Error('closed')); }
}
let engine = null, engineJob = null, idle = 0;
async function use(job) {
  clearTimeout(idle);
  if (engineJob === job) return engine;
  drop(); engine = new Engine(); engineJob = job; store.set('sada.at', job);
  try { await engine.open(job); }
  catch (e) {
    if (stopped || threads === 1 || e.message === 'missing') throw e;
    lighter(); drop(); await wait(500); return use(job);
  }
  return engine;
}
function drop() { clearTimeout(idle); engine?.close(); engine = engineJob = null; store.set('sada.at', null); }
const rest = () => { store.set('sada.at', null); clearTimeout(idle); idle = setTimeout(drop, 45000); };

/* ========== 5. Voices ========== */
let voices = [], clips = [], voice = store.get('sada.voice', null), busy = false, stopped = false, sample = null;
const current = () => voices.find(v => v.id === voice);

/* Any recording -> clean mono sound -> the six seconds with the most speech */
const other = () => $('fromOther').checked;               // a Japanese or English sample: no transcript, spoken by the three-language engine
const sampleSaid = () => say('sampleNote', other() ? 'تمام. هذا أوضح جزء، اسمعه وتأكد إنه صوت شخص واحد.' : $('said').value ? 'تمام. اسمعه، ولو قلت شيء غير المكتوب تحت عدّله.' : 'تمام. هذا أوضح جزء. اسمعه واكتب كلامه تحت.');
async function readSample(file, fromScript = false) {
  say('sampleNote', 'أقرأ التسجيل…'); sample = null; gate();
  try {
    if (file.size > 150e6) throw { big: 1 };
    const Ctx = window.AudioContext || window.webkitAudioContext, ctx = new Ctx(), a = await ctx.decodeAudioData(await file.arrayBuffer()); ctx.close?.();
    const o = new OfflineAudioContext(1, Math.ceil(Math.min(a.duration, 180) * RATE), RATE), s = o.createBufferSource(); s.buffer = a; s.connect(o.destination); s.start();
    const all = (await o.startRendering()).getChannelData(0), { part: x, whole } = clearPart(all);
    sample = x; $('saidBox').hidden = other(); $('said').value = !other() && fromScript && whole ? $('script').textContent.trim() : ''; $('sample').src = URL.createObjectURL(wav(toPcm(x))); $('sample').hidden = false;
    sampleSaid();
  } catch (e) {
    $('sample').hidden = $('saidBox').hidden = true;
    say('sampleNote', e?.brief ? 'الكلام في التسجيل قصير. نحتاج 4 ثواني على الأقل، والأفضل من 6 إلى 30.' : e?.quiet ? 'التسجيل صامت. جرّب ثاني.' : e?.big ? 'الملف كبير. قص منه نص دقيقة وارفعها.' : 'ما قدرت أفتح هالملف. جرّب تسجيل من مسجّل الجوال أو ملف MP3.', true);
  }
  gate();
}
/* The Saudi engine copies manner from the sample itself, so give it whole phrases: from one pause to another, about 7 seconds (longer only costs time), or all of a recording that is no longer than 9. */
export function clearPart(x) {
  const F = RATE / 50, n = Math.floor(x.length / F), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * F; k < i * F + F; k++) s += x[k] * x[k]; e[i] = Math.sqrt(s / F); }
  const loud = [...e].sort((a, b) => a - b)[Math.floor(n * .95)] || 0; if (loud < .002) throw { quiet: 1 };
  const runs = [];                                       // stretches of speech with no pause of 140 ms inside
  for (let i = 0; i < n; i++) if (e[i] > loud * .08) { const l = runs.at(-1); if (l && i - l[1] < 7) l[1] = i + 1; else runs.push([i, i + 1]); }
  let best = null;
  for (let a = 0; a < runs.length; a++) for (let b = a, sum = 0, hole = 0; b < runs.length; b++) {
    sum += runs[b][1] - runs[b][0]; if (b > a) hole = Math.max(hole, runs[b][0] - runs[b - 1][1]);
    const len = runs[b][1] - runs[a][0], every = a === 0 && b === runs.length - 1; if (len > 460) break;
    if (len >= 175 && (len <= 360 || every)) { const score = every ? 1e9 : sum - Math.max(0, hole - 25) * 2; if (!best || score > best[0]) best = [score, runs[a][0], runs[b][1], every]; }
  }
  if (!best) return { part: bestPart(x), whole: false };
  const y = x.slice(Math.max(0, best[1] - 4) * F, Math.min(n, best[2] + 5) * F), out = new Float32Array(y.length + RATE * .12); let top = 0;
  for (const v of y) top = Math.max(top, Math.abs(v)); for (let i = 0; i < y.length; i++) out[i] = y[i] * .5 / top;
  return { part: out, whole: best[3] };
}
export function bestPart(x) {
  const F = RATE / 50, n = Math.floor(x.length / F), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * F; k < i * F + F; k++) s += x[k] * x[k]; e[i] = Math.sqrt(s / F); }
  const loud = [...e].sort((a, b) => a - b)[Math.floor(n * .95)] || 0; if (loud < .002) throw { quiet: 1 };
  const on = i => e[i] > loud * .12 ? 1 : 0, W = 300;                       // 300 frames of 20 ms = 6 seconds
  let best = -1, at = 0, sum = 0;
  for (let i = 0; i < n; i++) {
    sum += on(i); if (i >= W) sum -= on(i - W);
    const from = Math.max(0, i - W + 1), quietStart = from === 0 || !on(from - 1), score = sum + (quietStart ? 12 : 0);
    if (i >= Math.min(W, n) - 1 && score > best) { best = score; at = from; }
  }
  let from = at, to = Math.min(n, at + W); while (from < to && !on(from)) from++; while (to > from && !on(to - 1)) to--;
  from = Math.max(0, from - 3); to = Math.min(n, to + 5); if ((to - from) / 50 < 3.5) throw { brief: 1 };
  const y = x.slice(from * F, to * F); let top = 0; for (const v of y) top = Math.max(top, Math.abs(v));
  for (let i = 0; i < y.length; i++) y[i] *= .9 / top;
  return y;
}
const toPcm = x => { const p = new Int16Array(x.length); for (let i = 0; i < x.length; i++) p[i] = Math.max(-1, Math.min(1, x[i])) * 32767; return p; };
function wav(pcm) {
  const h = new DataView(new ArrayBuffer(44)), w = (o, t) => [...t].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0))), n = pcm.length * 2;
  w(0, 'RIFF'); h.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, RATE, true); h.setUint32(28, RATE * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, n, true);
  return new Blob([h, pcm], { type: 'audio/wav' });
}
const gate = () => { $('sendVoice').disabled = !sample || busy || !ready || !$('name').value.trim() || (!other() && $('said').value.trim().length < 8); };
let mic = null;
async function record() {
  if (mic) return mic.stop();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
  catch { return say('sampleNote', 'المايك مقفول. اسمح له من إعدادات المتصفح، أو سجّل من مسجّل الصوت وارفع الملف.', true); }
  const chunks = [], began = Date.now(), ctx = new (window.AudioContext || window.webkitAudioContext)(), an = ctx.createAnalyser(), buf = new Uint8Array(an.fftSize);
  ctx.createMediaStreamSource(stream).connect(an);
  mic = new MediaRecorder(stream); $('sample').hidden = true; $('level').hidden = false; $('pickFile').disabled = true;
  const tick = setInterval(() => {
    an.getByteTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v - 128));
    $('level').firstElementChild.style.width = Math.min(100, p * 1.1) + '%';
    const s = (Date.now() - began) / 1000; $('rec').textContent = 'أوقف التسجيل ' + time(s); if (s >= 45) mic?.stop();
  }, 80);
  mic.ondataavailable = e => chunks.push(e.data);
  mic.onstop = () => { const type = mic.mimeType; mic = null; clearInterval(tick); ctx.close(); stream.getTracks().forEach(t => t.stop()); $('rec').textContent = 'سجّل من جديد'; $('level').hidden = true; $('pickFile').disabled = false; readSample(new Blob(chunks, { type }), true); };
  mic.start(); say('sampleNote', 'أسمعك… تكلّم بشكل طبيعي.');
}
async function addVoice() {
  if (!sample || busy) return;
  const said = other() ? '' : $('said').value.trim().replace(/\s+/g, ' '), rate = said.replace(/[^\p{L}\p{N}]/gu, '').length / (sample.length / RATE);
  if (other() && !has.world) { say('sampleNote', 'العينة اليابانية أو الإنجليزية تحتاج تنزيل إضافي من البطاقة الحمراء فوق. نزّله وارجع اضغط انسخ، عينتك باقية.', true); await card('world'); return $('setup').scrollIntoView({ block: 'start' }); }
  if (said && !has.saudi) { say('sampleNote', 'العينة السعودية تحتاج المحرك السعودي من البطاقة الحمراء فوق. عينتك باقية.', true); await card('saudi'); return $('setup').scrollIntoView({ block: 'start' }); }
  if (said && langOf(said) !== 'ar') return say('sampleNote', 'اكتب كلام العينة بالعربي. وإذا هي بلغة ثانية اختر «ياباني أو غيره» فوق.', true);
  if (said && (rate < 4 || rate > 24)) return say('sampleNote', 'المكتوب ما يطابق طول العينة. اسمعها ثاني واكتب كل كلامها، لا أكثر ولا أقل.', true);
  await work(async show => {
    const v = { id: 'v' + Date.now().toString(36), name: $('name').value.trim(), at: Date.now(), ref: sample, said };
    if (v.said) v.manner = manner(sample, spoken(said, 'ar')); else await learn(v, show);
    await put('voices', v); voices.push(v); voice = v.id; store.set('sada.voice', voice);
    $('name').value = $('said').value = ''; sample = null; $('sample').hidden = $('saidBox').hidden = true; say('sampleNote', ''); $('clone').hidden = true;
    say('note', 'صوت ' + v.name + ' جاهز. اكتب النص.');
  });
}
/* What the three-language engine needs to remember of a voice; done the first time it is used. */
async function learn(v, show) {
  show(.02, 'أقرأ الصوت…');
  const seen = await (await use('read')).ask({ job: 'read', sound: bestPart(v.ref) }); drop();
  show(.35, 'أحفظ البصمة…');
  const w = await use('think'); w.onstep = f => show(.45 + f * .5, 'أحفظ البصمة…');
  v.memory = await w.ask({ job: 'prime', voice: seen, feel: FEEL }); w.onstep = null;
  const { audio_tokens, speaker_embeddings, speaker_features } = seen; v.seen = { audio_tokens, speaker_embeddings, speaker_features };
}

/* ========== 6. Text to speech ========== */
let reader = null;                                       // Japanese dictionary, fetched the first time kanji is used
const readKanji = async s => {
  reader ??= (async () => {
    if (!window.kuromoji) await new Promise((ok, no) => { const e = document.createElement('script'); e.src = 'ja/kuromoji.js'; e.onload = ok; e.onerror = no; document.head.append(e); });
    return new Promise((ok, no) => window.kuromoji.builder({ dicPath: 'ja/' }).build((e, t) => e ? no(e) : ok(t)));
  })().catch(e => { reader = null; throw new Error('dictionary'); });
  return kana((await reader).tokenize(s));
};
const PACE = { ar: 11, en: 15, ja: 7.5 };                 // letters said in a second
const guess = p => p.say.length / PACE[p.lang] + .4;
async function plan(text) {
  const list = pieces(text, $('lang').value);
  for (const p of list) { p.say = spoken(p.text, p.lang); if (p.lang === 'ja' && /[\u3400-\u9fff々]/.test(p.say)) p.say = await readKanji(p.say); if (!/[.!?؟。！？،,、…]$/.test(p.say)) p.say += p.lang === 'ja' ? '。' : '.'; }
  return list;
}
async function generate(text, seed = 0, from = null) {
  const v = from ? voices.find(x => x.id === from.voice) || current() : current(), best = from ? from.mode === 'best' : $('best').checked;
  if (!text || !v || busy) return;
  await work(async show => {
    const began = performance.now(); show(.01, 'أقرأ النص…');
    const list = await plan(text); if (!list.length) throw new Error('empty');
    const total = list.reduce((a, p) => a + guess(p), 0); let done = 0;
    const local = p => p.lang === 'ar' && has.saudi && v.said, world = list.filter(p => !local(p)), saudi = list.filter(local);
    if (world.length && !has.world) throw new Error(world.some(p => p.lang !== 'ar') ? 'world' : 'old');
    if (saudi.length) {
      const w = await use('saudi'), takes = best ? 2 : 1; v.manner ??= manner(v.ref, spoken(v.said, 'ar')); v.pace ??= 1;
      const count = t => t.replace(/[^\p{L}\p{N}]/gu, '').length, say = p => p.say.replace(/[؟?!！？]*[!！][؟?!！？]*$/, m => /[؟?？]/.test(m) ? '؟' : '.'), said = spoken(v.said, 'ar');      // the shock is added afterwards
      const groups = []; for (const p of saudi) { const g = groups.at(-1); if (g && list.indexOf(p) === list.indexOf(g.at(-1)) + 1 && p.pause < 1 && g.length < 5 && g.reduce((a, q) => a + q.say.length, p.say.length) < 95) g.push(p); else groups.push([p]); }
      const take = async (g, seed) => {                   // several phrases in one breath, with real stops between them
        const x = await w.ask({ job: 'saudi', ref: v.ref, said, texts: g.map((p, i) => say(p) + (i + 1 < g.length ? ' ...' : '')), pace: v.pace, seed });
        if (g.length < 2) return { x, parts: [x], whole: true };
        const size = g.map(p => count(p.say)), clear = split(x, null, size); if (clear) return { x, ...clear };
        w.onstep = f => { $('workText').textContent = `أضبط السكتات… ${Math.round(f * 100)}٪`; };
        return { x, ...split(x, await w.ask({ job: 'hide' }), size) };
      };
      for (const [i, g] of groups.entries()) {
        const text = g.map(p => p.say).join(' '), size = g.reduce((a, p) => a + guess(p), 0), long = count(text) > 12, where = groups.length > 1 ? `، جزء ${i + 1} من ${groups.length}` : ''; let pick = null, first = 1 + seed * 7919 + i * 101;
        for (let t = 0, good = 0; t < 3 && good < (long ? takes : 1); t++) {      // each take learns the pace of the one before; the closest in manner stays
          w.onstep = f => show(.03 + .93 * (done + size * Math.min(1, (good + f) / takes)) / total, (t ? `أنطقها مرة ثانية أحسن` : 'أنطقها بأسلوبه') + where + '…');
          const r = await take(g, first + t * 13); if (!r.whole) continue;
          good++; const now = manner(trim(r.x), text), like = long ? closeness(v.manner, now) : 0;
          if (long) v.pace = Math.min(1.1, Math.max(.75, v.pace * (v.manner[3] / now[3]) ** .5));
          if (!pick || like > pick.like) pick = { parts: r.parts, like };
          if (like > .5) break;                          // already as close as the person is to themselves
        }
        if (!pick) { pick = { parts: [] }; for (const p of g) pick.parts.push((await take([p], first)).x); }      // words kept getting lost: one phrase at a time
        w.onstep = null; g.forEach((p, k) => { p.sound = trim(pick.parts[k]); }); done += size;
      }
      put('voices', v).catch(() => {}); if (world.length) drop();
    }
    if (world.length) {
      if (!v.memory) await learn(v, show).then(() => put('voices', v));
      const thinker = await use('think');
      for (const [i, p] of world.entries()) {
        const sec = guess(p), limit = Math.ceil(25 * (sec * 2.2 + 1.5)); let pick = null;
        for (let t = 0; t < 3; t++) {                    // a take that runs on or stops too soon is made again
          thinker.onstep = n => show(.05 + .65 * (done + Math.min(sec, n / 25)) / total, world.length > 1 ? `أفكر في النطق، جزء ${i + 1} من ${world.length}…` : 'أفكر في النطق…');
          const r = await thinker.ask({ job: 'think', memory: v.memory, text: p.say, lang: p.lang, guide: best ? .4 : 0, seed: 1 + seed * 7919 + i * 101 + t * 13, limit });
          const good = r.done && r.tokens.length / 25 > sec * .4;
          if (good || !pick || (r.done && !pick.done)) pick = r;
          if (good) break;
        }
        thinker.onstep = null; p.tokens = pick.tokens; done += sec;
      }
      show(.8, 'أطلّع الصوت…');
      const speaker = await use('speak');
      for (const p of world) p.sound = trim(await speaker.ask({ job: 'speak', voice: v.seen, tokens: p.tokens }));
    }
    show(.98, 'أرتب المقطع…');
    const parts = [], marks = []; let at = 0;
    for (const p of list) { const w = level(tone(p.sound, p.text.match(/[^\p{L}\p{N}]*$/u)[0], p.text)), gap = new Float32Array(p.pause * RATE | 0); parts.push(gap, w); at += gap.length; marks.push([at / RATE, p.text]); at += w.length; }
    const whole = new Float32Array(at + RATE * .15 | 0); at = 0; for (const p of parts) { whole.set(p, at); at += p.length; }
    let top = 0; for (const x of whole) top = Math.max(top, Math.abs(x)); if (top > .02) for (let i = 0; i < whole.length; i++) whole[i] *= .92 / top;
    const c = { id: 'c' + Date.now().toString(36), voice: v.id, name: v.name, text, mode: best ? 'best' : 'fast', seed, at: Date.now(), seconds: whole.length / RATE, marks, sound: wav(toPcm(whole)), took: Math.round((performance.now() - began) / 1000) };
    await put('clips', c); clips.unshift(c); say('note', `جاهز خلال ${c.took} ثانية. اضغط زر التشغيل.`); open(c.id);
  });
}
function level(w) { let e = 0; for (const v of w) e += v * v; const g = .1 / (Math.sqrt(e / w.length) || 1); return w.map(v => v * g); }      // both engines equally loud
function trim(w) {
  let top = 0; for (const x of w) top = Math.max(top, Math.abs(x)); const th = top * .02; let a = 0, b = w.length;
  while (a < b && Math.abs(w[a]) < th) a++; while (b > a && Math.abs(w[b - 1]) < th) b--;
  a = Math.max(0, a - RATE * .015 | 0); b = Math.min(w.length, b + RATE * .04 | 0); const y = w.slice(a, b), f = Math.min(240, y.length >> 1);
  for (let i = 0; i < f; i++) { y[i] *= i / f; y[y.length - 1 - i] *= i / f; }
  return y;
}
/* One long job at a time, with progress, cancel and a readable reason when it fails */
async function work(f) {
  busy = true; stopped = false; $('work').hidden = false; say('note', ''); stayAwake(true); draw();
  const show = (p, t) => { bar('workBar', p); $('workText').textContent = t; };
  try { await f(show); rest(); }
  catch (e) {
    const m = String(e?.message || e); drop(); console.error(m); if (m === 'world') { card('world'); $('setup').scrollIntoView({ block: 'start' }); }
    say('note', stopped ? 'وقفته.' : m === 'missing' ? 'ملفات المحرك ناقصة. حدّث الصفحة ونزّل الناقص.' : m === 'dictionary' ? 'قاموس الياباني يحتاج نت أول مرة. اتصل وجرّب.' : m === 'world' ? 'النص فيه إنجليزي أو ياباني، وهذا يحتاج تنزيل إضافي من البطاقة الحمراء فوق.' : m === 'old' ? 'هالصوت يحتاج المحرك الياباني والإنجليزي، أو انسخه من جديد بعينة سعودية.' : m === 'empty' ? 'اكتب كلام ينقال.' : e?.name === 'QuotaExceededError' ? 'المساحة امتلت. احذف مقاطع ما تحتاجها.' : /memory|alloc|range/i.test(m) ? 'ذاكرة الجوال ما كفت. سكّر التطبيقات والصفحات الثانية وجرّب.' : 'ما ضبط هالمرة. جرّب مرة ثانية.', !stopped);
  }
  busy = false; $('work').hidden = true; stayAwake(false); draw();
}

/* ========== 7. Player ========== */
const au = $('au'); let P = null;
function open(id, play) {
  const c = clips.find(x => x.id === id); if (!c) return;
  if (P?.id !== id) { if (P) URL.revokeObjectURL(P.url); P = { id, url: URL.createObjectURL(c.sound) }; au.src = P.url; drawClips(); }
  if (play) toggle();
}
function toggle() { try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {} if (au.paused) au.play().catch(e => { if (e.name !== 'AbortError') say('note', 'ما قدرت أشغّل المقطع. حدّث الصفحة وجرّب.', true); }); else au.pause(); }
function paint() {
  const el = document.querySelector('article.open'); if (!el || !P) return;
  const c = clips.find(x => x.id === P.id), t = au.currentTime || 0, len = c.seconds, on = !au.paused, b = el.querySelector('.play'), r = el.querySelector('input');
  el.classList.toggle('playing', on);
  if (b.dataset.s !== String(on)) { b.dataset.s = on; b.innerHTML = on ? PAUSE : PLAY; b.setAttribute('aria-label', on ? 'إيقاف' : 'تشغيل'); }
  r.max = len; if (!r.matches(':active')) r.value = t; el.querySelector('.clock').textContent = time(t) + ' / ' + time(len);
  const now = c.marks.findLastIndex(m => m[0] <= t + .05); el.querySelectorAll('.words span').forEach((s, i) => s.classList.toggle('now', i === now));
}
(function loop() { if (!au.paused) paint(); requestAnimationFrame(loop); })();
for (const e of ['play', 'pause', 'ended', 'seeked']) au.addEventListener(e, paint);

/* ========== 8. Drawing ========== */
function draw() {
  $('voices').innerHTML = `<button type="button" class="chip new" id="new" aria-expanded="${!$('clone').hidden}">صوت جديد</button>` + voices.map(v => `<button type="button" class="chip" data-v="${esc(v.id)}" aria-pressed="${v.id === voice}">${esc(v.name)}</button>`).join('');
  $('voiceNote').textContent = voices.length ? '' : 'ابدأ بصوت جديد: ترفع عينة قصيرة مرة وحدة، وبعدها تكتب بس.';
  $('voiceDel').hidden = !current() || !$('clone').hidden || busy; $('wipe').hidden = !ready || busy; $('addWorld').hidden = has.world || !ready || busy;
  $('status').textContent = ready ? (threads > 1 && self.crossOriginIsolated ? 'جاهز، ويشتغل بدون نت' : 'جاهز') : 'يشتغل داخل جوالك';
  count(); gate(); drawClips();
}
function count() {
  const t = $('text').value.trim(), l = $('lang').value === 'auto' ? langOf(t) : $('lang').value;
  $('count').textContent = t ? `${t.length.toLocaleString('en')} حرف، يعني حوالي ${time(Math.max(1, t.length / PACE[l || 'ar']))} من الصوت.` : 'اكتب بأي طول. الفاصلة سكتة قصيرة، و؟ سؤال، و! صدمة، و... سكتة أطول.';
  $('go').disabled = busy || !t || !ready || !current(); $('sendVoice').textContent = busy ? 'انتظر…' : 'انسخ الصوت';
}
function drawClips() {
  $('empty').hidden = clips.length > 0;
  $('clips').innerHTML = clips.map(c => {
    const on = P?.id === c.id, d = new Date(c.at).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    const tools = on ? `<div class="row"><button type="button" class="plain" data-do="save">احفظه أو شاركه</button><button type="button" class="plain" data-do="again"${busy ? ' disabled' : ''}>أعد التوليد</button><button type="button" class="plain" data-do="edit">عدّل النص</button><button type="button" class="plain" data-do="del">احذفه</button></div>` : '';
    return `<article data-id="${esc(c.id)}" class="${on ? 'open' : ''}"><button type="button" class="play" aria-label="تشغيل">${PLAY}</button><div><div class="words" dir="auto">${on ? c.marks.map(m => `<span data-t="${Number(m[0]) || 0}">${esc(m[1])}</span>`).join(' ') : esc(c.text)}</div>${on ? '<input type="range" min="0" step="0.05" value="0" aria-label="مكان التشغيل">' : ''}<p class="soft">${esc(c.name)}، ${c.mode === 'best' ? 'جودة' : 'سرعة'}، ${esc(d)}، <span class="clock" dir="ltr">${time(c.seconds)}</span></p>${tools}</div></article>`;
  }).join('');
  paint();
}
async function save(c) {
  const f = new File([c.sound], `sada-${c.id}.wav`, { type: 'audio/wav' });
  if (iPhone && navigator.canShare?.({ files: [f] })) { try { return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const sure = (b, text) => { if (b.dataset.sure) { b.dataset.sure = ''; return true; } const was = b.textContent; b.dataset.sure = 1; b.textContent = text; setTimeout(() => { b.dataset.sure = ''; b.textContent = was; }, 4000); return false; };

/* ========== 9. Events ========== */
$('bringPick').onclick = () => $('bringFile').click(); $('bringFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; bring(f); };
$('get').onclick = install; $('getHere').onclick = () => { $('home').hidden = true; $('get').hidden = false; $('getHere').hidden = true; install(); };
$('voices').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.id === 'new') $('clone').hidden = !$('clone').hidden; else { voice = b.dataset.v; store.set('sada.voice', voice); $('clone').hidden = true; } draw(); };
$('pickFile').onclick = () => $('file').click(); $('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) readSample(f); };
$('rec').onclick = record; $('rec').hidden = !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder; $('name').oninput = $('said').oninput = gate; for (const id of ['fromSaudi', 'fromOther']) $(id).onchange = () => { $('ask').hidden = other(); $('askOther').hidden = !other(); if (sample) { $('saidBox').hidden = other(); sampleSaid(); } gate(); };
$('later').onclick = () => { $('setup').hidden = true; }; $('addWorld').onclick = () => { card('world'); $('setup').scrollIntoView({ block: 'start' }); }; $('sendVoice').onclick = addVoice;
$('voiceDel').onclick = async e => { const v = current(); if (!v || !sure(e.target, 'متأكد؟ اضغط ثاني')) return; await del('voices', v.id); voices = voices.filter(x => x !== v); voice = voices.at(-1)?.id ?? null; store.set('sada.voice', voice); draw(); };
$('wipe').onclick = async e => { if (!sure(e.target, 'متأكد؟ بتحتاج تنزّله من جديد')) return; drop(); await caches.delete(CACHE); location.reload(); };
$('text').oninput = () => { store.set('sada.draft', $('text').value); count(); }; $('lang').onchange = () => { store.set('sada.lang', $('lang').value); count(); };
for (const id of ['fast', 'best']) $(id).onchange = () => store.set('sada.mode', id);
$('go').onclick = () => generate($('text').value.trim()); $('cancel').onclick = () => { stopped = true; drop(); };
$('clips').onclick = async e => {
  const id = e.target.closest('article')?.dataset.id, c = clips.find(x => x.id === id), b = e.target.closest('button,span[data-t],.words'); if (!c || !b) return;
  const act = b.dataset.do;
  if (b.classList.contains('play') || (P?.id !== id)) P?.id === id ? toggle() : open(id, true);
  else if (b.dataset.t) { au.currentTime = Number(b.dataset.t); if (au.paused) toggle(); }
  else if (act === 'save') save(c); else if (act === 'again') generate(c.text, (c.seed || 0) + 1, c);
  else if (act === 'edit') { $('text').value = c.text; $('text').oninput(); $('text').focus(); }
  else if (act === 'del' && sure(b, 'متأكد؟')) { au.pause(); au.removeAttribute('src'); P = null; clips = clips.filter(x => x !== c); await del('clips', c.id); drawClips(); }
};
$('clips').addEventListener('input', e => { if (e.target.type === 'range') { au.currentTime = Number(e.target.value); paint(); } });

/* ========== 10. Start ========== */
$('text').value = store.get('sada.draft', ''); $('lang').value = store.get('sada.lang', 'auto'); if (store.get('sada.mode') === 'best') $('best').checked = true;
/* The service worker keeps the app working offline and lets the engine use several processor cores; that needs one reload. */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(async () => {
    if (self.crossOriginIsolated || sessionStorage.getItem('sada.again')) return;
    for (let i = 0; i < 30 && !navigator.serviceWorker.controller; i++) await wait(100);
    sessionStorage.setItem('sada.again', 1); if (!getting && !busy && !sample) location.reload();
  }).catch(() => {});
}
try { [voices, clips] = await Promise.all([all('voices'), all('clips')]); voices.sort((a, b) => a.at - b.at); clips.sort((a, b) => b.at - a.at); if (!current()) voice = voices.at(-1)?.id ?? null; }
catch { say('note', 'المتصفح مانع الحفظ. اطلع من التصفح الخاص وافتح الصفحة من جديد.', true); }
draw();
await loadIndex();
if (!window.caches || !index) { $('setup').hidden = false; $('get').hidden = $('bring').hidden = true; $('setupText').textContent = index ? 'المتصفح هنا مانع الحفظ. افتح الصفحة في سفاري أو كروم، وبدون تصفح خاص.' : 'ما قدرت أوصل للمحرك. تأكد من النت وحدّث الصفحة.'; }
else {
  for (const k of ['saudi', 'world']) { const m = await missing(k); has[k] = m.wide && !m.parts.length; }
  ready = has.saudi || has.world;
  if (!has.saudi) {
    await card('saudi');
    if (iPhone && !asApp && !ready) { $('home').hidden = $('getHere').hidden = false; $('get').hidden = true; $('setupText').textContent += ' وعشان الآيفون ما يمسحه لو ما فتحته أسبوع، ضيف التطبيق أول:'; }
  }
}
if (store.get('sada.at')) { store.set('sada.at', null); lighter(); say('note', 'الصفحة انقفلت في نص الشغل، وغالباً ذاكرة الجوال ما كفت. حوّلته لوضع أخف: سكّر التطبيقات الثانية وجرّب.', true); }
draw();
