// Legge la watchlist dall'archivio di Letterboxd. Usato sia dal sito (nel browser) sia dal bot Telegram.
const no = (t) => Object.assign(new Error(t), { friendly: true });
const MAX = 8e6;

async function unzip(buf, wanted) {
  const v = new DataView(buf); let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw no('Questo file non è un archivio valido.');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n--;) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const file = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl));
    if (file === wanted || (file.endsWith('/' + wanted) && !/deleted|orphaned/.test(file))) {
      if (full > MAX) throw no('La watchlist in questo archivio è troppo grande.');
      const s = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = new Blob([new Uint8Array(buf, s, size)]);
      return method ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : raw.text();
    }
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  throw no('In questo archivio non c\'è la watchlist. Serve quello scaricato da Letterboxd, così com\'è.');
}
function csv(text) {
  const rows = [[]]; let f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { rows.at(-1).push(f); f = ''; }
    else if (c === '\n') { rows.at(-1).push(f.replace(/\r$/, '')); f = ''; rows.push([]); }
    else f += c;
  }
  rows.at(-1).push(f); return rows;
}

/** @returns {Promise<{title:string,year:number}[]>} */
export async function readWatchlist(buf, name = '') {
  try {
    // Gli altri file dell'archivio hanno le stesse colonne, ma contengono film già visti
    if (/^(watched|ratings|diary|reviews|films)\b.*\.csv$/i.test(name)) throw no('Questo è l\'elenco dei film già visti. Serve watchlist.csv, oppure l\'archivio ZIP intero.');
    const text = /\.csv$/i.test(name) ? new TextDecoder().decode(buf) : await unzip(buf, 'watchlist.csv');
    if (text.length > MAX) throw no('Questo file è troppo grande.');
    const rows = csv(text), h = rows[0].map((x) => x.replace(/^\uFEFF/, '')), t = h.indexOf('Name'), y = h.indexOf('Year');
    if (t < 0 || y < 0) throw no('Questo file non sembra una watchlist di Letterboxd.');
    const items = rows.slice(1).filter((r) => r[t]).map((r) => ({ title: r[t], year: +r[y] || 0 }));
    if (!items.length) throw no('La watchlist in questo file è vuota.');
    return items;
  } catch (e) { throw e.friendly ? e : no('Non riesco a leggere questo file. Scaricalo di nuovo da Letterboxd e riprova.'); }
}
