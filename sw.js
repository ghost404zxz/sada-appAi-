/* Keeps the app working without a connection, and adds the two headers that let the engine use several processor cores. */
const SHELL = 'sada-shell-7', FILES = ['./', 'style.css', 'app.js', 'text.js', 'style.js', 'tone.js', 'engine.js', 'about.html', 'app.webmanifest', 'logo-192.png', 'alexandria-arabic-wght-normal.woff2', 'alexandria-latin-wght-normal.woff2', 'ort/ort.wasm.min.mjs', 'ort/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.wasm'];
addEventListener('install', e => { skipWaiting(); e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES))); });
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('sada-shell') && n !== SHELL).map(n => caches.delete(n)))).then(() => clients.claim())));
const dress = r => { if (!r || !r.status || r.type === 'opaque') return r; const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin'); return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h }); };
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/model/')) return;   // the page keeps the engine parts itself
  const fixed = /\/(ort|ja)\//.test(u.pathname);                                                               // never change: phone first. The rest: newest first.
  e.respondWith((async () => {
    const c = await caches.open(SHELL), old = () => c.match(e.request, { ignoreSearch: true });
    if (fixed) { const r = await old(); if (r) return dress(r); }
    try { const r = await fetch(e.request, fixed ? undefined : { cache: 'no-cache' }); if (r.ok) e.waitUntil(c.put(e.request, r.clone())); return dress(r); }
    catch (x) { const r = await old() || (e.request.mode === 'navigate' && await c.match('./')); if (r) return dress(r); throw x; }
  })());
});
