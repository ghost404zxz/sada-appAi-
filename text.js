/* Text -> what the voice engine reads: sentence pieces, language, numbers as words, token ids. */
const DIG = { '٫': '.', '٬': ',' };
const plainDigits = s => s.replace(/[٠-٩۰-۹٫٬０-９]/g, c => DIG[c] || String(c.charCodeAt(0) & 15));

/* ---- numbers, the way each language says them ---- */
const AR = {
  ones: 'صفر واحد اثنين ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة عشرة احدعش اثنعش ثلطعش أربعطعش خمسطعش ستطعش سبعطعش ثمنطعش تسعطعش'.split(' '),
  tens: '- - عشرين ثلاثين أربعين خمسين ستين سبعين ثمانين تسعين'.split(' '),
  hundreds: '- مية ميتين ثلاثمية أربعمية خمسمية ستمية سبعمية ثمانمية تسعمية'.split(' '),
  short: '- - - ثلاث أربع خمس ست سبع ثمان تسع عشر'.split(' '),
};
export function arNumber(n) {
  if (n < 20) return AR.ones[n];
  if (n < 100) return (n % 10 ? AR.ones[n % 10] + ' و' : '') + AR.tens[Math.floor(n / 10)];
  if (n < 1000) return AR.hundreds[Math.floor(n / 100)] + (n % 100 ? ' و' + arNumber(n % 100) : '');
  for (const [size, one, two, many] of [[1e9, 'مليار', 'مليارين', 'مليارات'], [1e6, 'مليون', 'مليونين', 'ملايين'], [1e3, 'ألف', 'ألفين', 'آلاف']]) {
    if (n < size) continue;
    const k = Math.floor(n / size), rest = n % size;
    return (k === 1 ? one : k === 2 ? two : k <= 10 ? AR.short[k] + ' ' + many : arNumber(k) + ' ' + one) + (rest ? ' و' + arNumber(rest) : '');
  }
}
const EN1 = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const EN10 = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
export function enNumber(n) {
  if (n < 20) return EN1[n];
  if (n < 100) return EN10[Math.floor(n / 10)] + (n % 10 ? '-' + EN1[n % 10] : '');
  if (n < 1000) return EN1[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' and ' + enNumber(n % 100) : '');
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']])
    if (n >= size) return enNumber(Math.floor(n / size)) + ' ' + name + (n % size ? ' ' + enNumber(n % size) : '');
}
const JA1 = ['ゼロ', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];
export function jaNumber(n) {
  if (n < 10) return JA1[n];
  const under = m => {
    const t = Math.floor(m / 1000), h = Math.floor(m / 100) % 10, d = Math.floor(m / 10) % 10, o = m % 10;
    return ['', 'せん', 'にせん', 'さんぜん', 'よんせん', 'ごせん', 'ろくせん', 'ななせん', 'はっせん', 'きゅうせん'][t]
      + ['', 'ひゃく', 'にひゃく', 'さんびゃく', 'よんひゃく', 'ごひゃく', 'ろっぴゃく', 'ななひゃく', 'はっぴゃく', 'きゅうひゃく'][h]
      + (d ? (d > 1 ? JA1[d] : '') + 'じゅう' : '') + (o ? JA1[o] : '');
  };
  let out = '';
  for (const [size, name] of [[1e8, 'おく'], [1e4, 'まん']]) if (n >= size) { out += (n >= size && Math.floor(n / size) === 1 ? 'いち' : under(Math.floor(n / size) % 1e4)) + name; n %= size; }
  return out + (n ? under(n) : '');
}
const WORDS = {
  ar: { n: arNumber, digit: d => AR.ones[d], point: ' فاصلة ', gap: ' ', sym: { '%': ' بالمية ', '٪': ' بالمية ', '$': ' دولار ', '&': ' و ', '+': ' زائد ', '=': ' يساوي ', '@': ' آت ' } },
  en: { n: enNumber, digit: d => EN1[d], point: ' point ', gap: ' ', sym: { '%': ' percent ', '$': ' dollars ', '&': ' and ', '+': ' plus ', '=': ' equals ', '@': ' at ' } },
  ja: { n: jaNumber, digit: d => JA1[d], point: 'てん', gap: '', sym: { '%': 'パーセント', '％': 'パーセント', '$': 'ドル', '&': 'アンド', '+': 'プラス', '=': 'イコール', '@': 'アット' } },
};
export function spoken(text, lang) {
  const W = WORDS[lang];
  let t = plainDigits(text).replace(/\$\s*(\d[\d.,]*\d|\d)/g, '$1$$');
  t = t.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (m, at) => {
    const [whole, part] = m.replace(/,/g, '').split('.');
    let out;
    if (whole.length > 12 || (whole.length > 1 && whole[0] === '0')) out = [...whole].map(d => W.digit(+d)).join(W.gap);
    else {
      const n = +whole, next = t.slice(at + m.length);
      out = lang === 'ar' && !part && n >= 3 && n <= 10 && /^\s*[\u0621-\u064a]{2}/.test(next) ? AR.short[n] : W.n(n);
    }
    if (part) out += W.point + [...part].map(d => W.digit(+d)).join(W.gap);
    return W.gap + out + W.gap;
  });
  t = t.replace(/[%٪％$&+=@]/g, c => W.sym[c] ?? ' ');
  t = t.replace(/[()\[\]{}«»"“”‘*_#~|<>\\/–—「」『』]/g, ' ').replace(lang === 'en' ? /(?!)/g : /[-'’]/g, ' ');
  t = t.replace(/\s+([.!؟?،,؛:。、！？])/g, '$1').replace(/(^| )و (?=[\u0621-\u064a])/g, '$1و');
  return t.replace(/\s+/g, ' ').trim();
}

/* ---- language and pieces ---- */
export function langOf(s) {
  const ja = (s.match(/[\u3040-\u30ff\u3400-\u9fff々]/g) || []).length * 2, ar = (s.match(/[\u0600-\u06ff]/g) || []).length, en = (s.match(/[A-Za-z]/g) || []).length;
  return ja && ja >= ar && ja >= en ? 'ja' : ar && ar >= en ? 'ar' : en ? 'en' : null;
}
const LIMIT = { ar: 110, en: 170, ja: 45 };
/* Whole sentences where they fit, joined while short, cut at commas or spaces when too long. A blank line is a longer pause. */
export function pieces(text, want = 'auto') {
  const out = [];
  plainDigits(text).replace(/\r/g, '').replace(/(\d)\.(?=\d)/g, '$1\u0001').split(/\n\s*\n/).forEach((para, p) => {
    let first = true;
    const flat = para.replace(/([^\s.!؟?،,؛:。、！？])[ \t]*\n+/g, '$1، ').replace(/\n+/g, ' ').trim();
    let last = want === 'auto' ? langOf(flat) || 'ar' : want;
    for (const raw of flat.match(/[^.!؟?。！？…]+[.!؟?。！？…]*/g) || []) {
      const lang = want === 'auto' ? langOf(raw) || last : want, max = LIMIT[last = lang];
      let rest = raw.replace(/\u0001/g, '.').trim();
      while (rest) {
        let cut = rest.length;
        if (cut > max) {
          const head = rest.slice(0, max), mark = Math.max(...[...'،,؛:、;'].map(c => head.lastIndexOf(c)));
          cut = mark > max * .4 ? mark + 1 : head.lastIndexOf(' ') > max * .4 ? head.lastIndexOf(' ') : max;
        }
        const s = rest.slice(0, cut).trim(); rest = rest.slice(cut).trim();
        if (!/[\p{L}\p{N}]/u.test(s)) continue;
        const prev = out[out.length - 1];
        if (!first && prev && prev.lang === lang && prev.text.length + s.length < max * .75) prev.text += (lang === 'ja' ? '' : ' ') + s;
        else out.push({ text: s, lang, pause: out.length ? (first ? .55 : .18) : 0 });
        first = false;
      }
    }
  });
  return out;
}

/* ---- tokenizer (same rules as the engine's tokenizer.json) ---- */
export class Tokenizer {
  constructor(j) {
    this.v = j.model.vocab; this.rank = new Map(j.model.merges.map((m, i) => [Array.isArray(m) ? m.join('\u0000') : m.replace(' ', '\u0000'), i]));
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); this.added = new Map(j.added_tokens.map(a => [a.content, a.id]));
    this.split = new RegExp('(' + [...this.added.keys()].sort((a, b) => b.length - a.length).map(esc).join('|') + ')');
  }
  bpe(w) {
    let p = [...w];
    for (;;) {
      let best = Infinity, at = -1;
      for (let i = 0; i < p.length - 1; i++) { const r = this.rank.get(p[i] + '\u0000' + p[i + 1]); if (r < best) { best = r; at = i; } }
      if (at < 0) return p;
      const a = p[at], b = p[at + 1], q = [];
      for (let i = 0; i < p.length; i++) if (p[i] === a && p[i + 1] === b) { q.push(a + b); i++; } else q.push(p[i]);
      p = q;
    }
  }
  /* [START] [lang] text [STOP] */
  encode(text, lang) {
    const ids = [255, this.added.get(`[${lang}]`)];
    for (const part of text.normalize('NFKD').replace(/ /g, '[SPACE]').split(this.split)) {
      if (!part) continue;
      if (this.added.has(part)) { ids.push(this.added.get(part)); continue; }
      for (const w of part.match(/[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\u200c\u200d]+|[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\u200c\u200d\s]+/gu) || [])
        for (const t of this.bpe(w)) ids.push(this.v[t] ?? 1);
    }
    return [...ids, 0];
  }
}
/* Kanji -> hiragana; kana stays as written. */
export function kana(tokens) {
  return tokens.map(t => /[\u3400-\u9fff々]/.test(t.surface_form) && t.reading ? t.reading.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)) : t.surface_form).join('');
}
