const $ = (id) => document.getElementById(id);
const IMG = 'https://image.tmdb.org/t/p/';
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* resta in memoria */ } },
};
let token = store.get('wp_token') || '', S = null, month = null, day = null, picked = null, target = null;

/** Crea elementi senza mai passare testo come HTML. */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const poster = (f, size) => f?.poster && el('img', { src: IMG + size + f.poster, alt: '', loading: 'lazy' });

async function api(path, body) {
  let r;
  try {
    r = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  } catch { throw new Error('Connessione assente. Controlla la rete e riprova.'); }
  const d = await r.json().catch(() => ({ error: 'Il sito non risponde. Riprova tra poco.' }));
  if (!r.ok) throw new Error(d.error);
  return d;
}
let toastT;
function toast(t) { $('toast').textContent = t; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').textContent = ''; }, 5000); }

// ---- Date (il fuso lo decide il server: qui si lavora su stringhe AAAA-MM-GG) ----
const D = (s) => new Date(s + 'T12:00:00Z');
const fmt = (s, o) => new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', ...o }).format(D(s));
const plus = (s, n) => new Date(D(s).getTime() + n * 864e5).toISOString().slice(0, 10);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
function dayName(d) {
  if (d === S.today) return S.parties.some((p) => p.date === d && !p.off && p.time >= '18:00') ? 'Stasera' : 'Oggi';
  return d === plus(S.today, 1) ? 'Domani' : cap(fmt(d, { weekday: 'long' }));
}
const live = (d) => S.parties.filter((p) => p.date === d);

// ---- Calendario ----
function draw() {
  if (!S) return;
  const b = $('banner');
  b.hidden = !!S.me;
  if (!S.me) b.textContent = 'Stai guardando il programma. Per rispondere, creare serate e scegliere film scrivi /calendario al bot su Discord o Telegram: ti dà il tuo link personale.';
  $('new').hidden = !S.me;
  drawMonth(); drawNight();
}
function drawMonth() {
  const first = month + '-01';
  $('mname').textContent = fmt(first, { month: 'long', year: 'numeric' });
  const lead = (D(first).getUTCDay() + 6) % 7, start = plus(first, -lead);
  const len = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < Math.ceil((lead + len) / 7) * 7; i++) {
    const d = plus(start, i), out = d.slice(0, 7) !== month, ps = out ? [] : live(d).filter((p) => !p.off), p = ps[0];
    cells.push(el('button', {
      class: ['day', out && 'out', p && 'has', d < S.today && 'past', d === S.today && 'today'].filter(Boolean).join(' '),
      tabindex: out ? -1 : null, 'aria-pressed': String(d === day),
      'aria-label': fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }) + (ps.length ? ': ' + ps.map((x) => `${x.title}, ${x.tbd ? 'ora da decidere' : 'ore ' + x.time}`).join('; ') : ''),
      onclick: () => pickDay(d, true),
    }, p && (poster(p.film, 'w185') || el('span', { class: 't' }, p.title)), el('span', { class: 'n' }, String(+d.slice(8))),
    p && el('span', { class: 'h' }, (p.time || 'ora ?') + (ps.length > 1 ? ` +${ps.length - 1}` : ''))));
  }
  $('grid').replaceChildren(...cells);
}
function pickDay(d, scroll) {
  day = d; month = d.slice(0, 7); draw();
  if (scroll && matchMedia('(max-width:900px)').matches) $('night').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
}
function drawNight() {
  const ps = live(day), box = $('night'), date = fmt(day, { day: 'numeric', month: 'long' });
  const head = el('h1', {}, el('small', {}, cap(fmt(day, { weekday: 'long' })) + ' ' + date), ps.length && ps[0].time ? `${dayName(day)} alle ${ps[0].time}` : ps.length ? `${dayName(day)}, ora da decidere` : dayName(day));
  if (!ps.length) {
    const can = S.me && day >= S.today, next = S.parties.find((p) => p.date > day && !p.off && p.starts > S.now);
    return box.replaceChildren(head, el('div', { class: 'empty' },
      el('p', {}, day < S.today ? 'Quella sera non c\'era nulla in programma.' : 'Nessuna serata in programma.'),
      can && el('button', { class: 'btn main', onclick: () => openNew(null, day) }, 'Organizza una serata qui'), ' ',
      next && el('button', { class: 'link', onclick: () => pickDay(next.date) }, `Vai alla prossima: ${next.title}`)));
  }
  box.replaceChildren(head, ...ps.map((p) => show(p, ps.length > 1)));
}
function show(p, many) {
  const f = p.film, over = p.ends < S.now;
  const row = (k, v) => v && [el('dt', {}, k), el('dd', {}, v)];
  const line = (label, n, names) => n > 0 && el('p', { class: 'who' }, el('b', {}, `${label} (${n})`), names ? ' ' + names.join(', ') : '');
  return el('article', { class: 'show' + (f?.poster ? '' : ' nop') + (p.off ? ' off' : '') }, poster(f, 'w342'), el('div', {},
    many && el('p', { class: 'at' }, p.tbd ? 'Ora da decidere' : 'Ore ' + p.time), el('h2', {}, p.title), p.off && el('p', { class: 'at' }, 'Serata annullata'),
    f && el('dl', { class: 'facts' }, row('Durata', f.runtime ? `${f.runtime} min` : 'n.d.'), row('Regia', f.director || 'n.d.'), row('Con', [f.actor1, f.actor2].filter(Boolean).join(', ') || 'n.d.'), row('Organizza', p.host)),
    p.note && el('p', {}, p.note),
    !p.off && !over && S.me && el('div', { class: 'rsvp', role: 'group', 'aria-label': 'La tua risposta' }, [['yes', 'Ci sono'], ['maybe', 'Forse'], ['no', 'No']].map(([k, t]) =>
      el('button', { class: 'btn', 'aria-pressed': String(p.mine === k), onclick: () => act(() => api('rsvp', { party: p.id, answer: k })) }, t))),
    !p.off && line('Presenti', p.count.yes, p.names?.yes), !p.off && line('Forse', p.count.maybe, p.names?.maybe),
    p.edit && el('div', { class: 'own' }, el('button', { class: 'link', onclick: () => openMove(p) }, p.tbd ? 'Fissa l\'ora o sposta' : 'Sposta'), el('button', { class: 'link', onclick: () => openCancel(p) }, 'Annulla'))));
}
async function act(fn) { try { S = await fn(); draw(); } catch (e) { toast(e.message); } }

function shift(n) { const d = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + n, 1)); month = d.toISOString().slice(0, 7); drawMonth(); }
$('prev').onclick = () => shift(-1);
$('next').onclick = () => shift(1);

// ---- Finestre ----
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
const err = (dlg, t = '') => { dlg.querySelector('.err').textContent = t; };
/** Invio di un modulo: disattiva il pulsante, mostra l'errore nella finestra. */
function submit(form, fn) {
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dlg = form.closest('dialog'), go = form.querySelector('.main'); err(dlg); go.disabled = true;
    try { await fn(); dlg.close(); } catch (e) { err(dlg, e.message); } finally { go.disabled = false; }
  });
}
function openNew(film, d) {
  if (!S?.me) return toast('Per creare una serata scrivi /calendario al bot e apri il tuo link personale.');
  err($('dnew')); choose(film || null); $('fq').value = ''; $('fnote').value = ''; $('ftitle').value = '';
  $('ftbd').checked = false; $('ftbd').onchange();
  $('fdate').min = S.today; $('fdate').value = d && d >= S.today ? d : day >= S.today ? day : S.today;
  $('dnew').showModal(); if (!film) findFilms();
}
function choose(f) { // film | null (da scegliere) | false (senza film)
  picked = f; $('pick').hidden = f !== null; $('ltitle').hidden = f !== false; $('picked').hidden = !f;
  if (f) $('picked').replaceChildren(poster(f, 'w92') || '', el('strong', {}, name(f)), el('button', { type: 'button', class: 'link', onclick: () => { choose(null); $('fq').focus(); findFilms(); } }, 'Cambia'));
  if (f === false) $('ftitle').focus();
}
const name = (f) => f.title + (f.year ? ` (${f.year})` : '');
let seq = 0, debT;
const debounce = (fn) => () => { clearTimeout(debT); debT = setTimeout(fn, 300); };
async function findFilms() {
  const q = $('fq').value.trim(), my = ++seq;
  try {
    const [a, b] = await Promise.all([api('films?tab=gruppo&q=' + encodeURIComponent(q)), q.length > 1 ? api('films?tab=cerca&q=' + encodeURIComponent(q)) : { films: [] }]);
    if (my !== seq) return;
    const ids = new Set(a.films.map((f) => f.id)), list = [...a.films, ...b.films.filter((f) => !ids.has(f.id))].slice(0, 20);
    $('fres').replaceChildren(...(list.length ? list.map((f) => el('button', { type: 'button', onclick: () => choose(f) }, poster(f, 'w92') || el('span'), el('span', {}, name(f), f.n > 0 && el('small', {}, f.n === 1 ? 'Lo vuole vedere 1 persona' : `Lo vogliono vedere in ${f.n}`))))
      : [el('p', { class: 'who' }, q ? 'Nessun film trovato.' : 'Scrivi il titolo di un film.')]));
  } catch (e) { err($('dnew'), e.message); }
}
$('fq').oninput = debounce(findFilms);
$('fq').onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
$('free').onclick = () => choose(false);
$('new').onclick = () => openNew();
submit($('fnew'), async () => {
  if (picked === null) throw new Error('Scegli un film dall\'elenco.');
  if (picked === false && !$('ftitle').value.trim()) throw new Error('Scrivi un titolo per la serata.');
  S = await api('party', { film: picked?.id, title: $('ftitle').value, date: $('fdate').value, time: $('ftime').value, tbd: $('ftbd').checked, note: $('fnote').value });
  location.hash = 'calendario'; pickDay($('fdate').value);
  toast(S.existed ? 'Questa serata era già in programma.' : !S.sent ? 'Serata creata, ma l\'annuncio non è partito.' : 'Serata creata: ho avvisato il gruppo.' + (S.near ? ` Quasi alla stessa ora c'è anche ${S.near}.` : ''));
});
function openMove(p) { target = p; err($('dmove')); $('mdate').min = S.today; $('mdate').value = p.date; $('mtime').value = p.time || '21:30'; $('mtbd').checked = false; $('mtbd').onchange(); $('dmovet').textContent = p.tbd ? 'Fissa l\'ora o sposta' : 'Sposta la serata'; $('dmove').showModal(); }
for (const k of ['f', 'm']) $(k + 'tbd').onchange = () => { $(k + 'time').disabled = $(k + 'tbd').checked; };
submit($('fmove'), async () => { S = await api('move', { party: target.id, date: $('mdate').value, time: $('mtime').value, tbd: $('mtbd').checked }); pickDay($('mdate').value); toast('Fatto: ho avvisato il gruppo.'); });
function openCancel(p) { target = p; err($('dcancel')); $('cwhat').textContent = `${p.title}, ${fmt(p.date, { weekday: 'long', day: 'numeric', month: 'long' })}${p.tbd ? '' : ' alle ' + p.time}. Il gruppo riceverà un avviso.`; $('dcancel').showModal(); }
submit($('fcancel'), async () => { S = await api('cancel', { party: target.id }); draw(); toast('Serata annullata: ho avvisato il gruppo.'); });

const feed = location.host + '/calendario.ics';
$('sub').onclick = () => $('dsub').showModal();
$('sgoogle').href = 'https://calendar.google.com/calendar/u/0/r?cid=' + encodeURIComponent('webcal://' + feed);
$('sapple').href = 'webcal://' + feed;
$('scopy').onclick = async () => { try { await navigator.clipboard.writeText('https://' + feed); toast('Indirizzo copiato.'); } catch { prompt('Copia questo indirizzo:', 'https://' + feed); } };

// ---- Film ----
let tab = 'gruppo', page = 0, fseq = 0;
async function loadFilms(more) {
  const my = ++fseq, q = $('q').value.trim(); page = more ? page + 1 : 0;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  $('q').placeholder = tab === 'popolari' ? 'Cerca tra tutti i film' : 'Titolo, regista o attore';
  $('imp').hidden = !S?.me;
  if (tab !== 'gruppo' && !S?.me) { $('shelf').replaceChildren(); $('more').hidden = true; $('fhint').textContent = 'Per scegliere i film scrivi /scegli al bot e apri il tuo link personale.'; return; }
  try {
    const r = await api(`films?tab=${tab}&page=${page}&q=${encodeURIComponent(q)}`);
    if (my !== fseq) return;
    const cards = r.films.map(card);
    if (more) $('shelf').append(...cards); else $('shelf').replaceChildren(...cards);
    $('more').hidden = !r.more;
    $('fhint').textContent = r.films.length || more ? (S?.me ? 'Tocca una locandina per dire che vuoi vedere quel film. Toccala di nuovo per toglierlo.' : 'Per scegliere i film scrivi /scegli al bot e apri il tuo link personale.')
      : q ? (tab === 'popolari' ? 'Nessun film trovato.' : 'Nessun film trovato qui. Prova a cercarlo in Popolari: la ricerca guarda tra tutti i film.')
        : tab === 'miei' ? 'Non hai ancora scelto nessun film. Apri Popolari e tocca quelli che vuoi vedere.' : 'Il catalogo del gruppo è vuoto. Apri Popolari e scegli i primi film.';
  } catch (e) { if (my === fseq) $('fhint').textContent = e.message; }
}
function card(f) {
  const c = el('button', { class: 'film', 'aria-pressed': String(!!f.mine), disabled: !S?.me, onclick: async () => {
    const on = !f.mine; paint(c, { ...f, mine: on });
    try { f = (await api('wish', { film: f.id, on })).film; } catch (e) { toast(e.message); }
    paint(c, f);
  } });
  paint(c, f); return c;
}
function paint(c, f) {
  c.setAttribute('aria-pressed', String(!!f.mine));
  const facts = [f.runtime && `${f.runtime} min`, f.director && `Regia: ${f.director}`, [f.actor1, f.actor2].filter(Boolean).join(', ')].filter(Boolean);
  c.replaceChildren(el('span', { class: 'p' }, poster(f, 'w342') || el('span', {}, f.title), S?.me && el('span', { class: 'w' }, f.mine ? '✓ Voglio vederlo' : '＋ Voglio vederlo')),
    el('b', {}, name(f)), ...facts.map((x) => el('span', { class: 'd' }, x)), f.n > 0 ? el('span', { class: 'c' }, f.n === 1 ? '1 persona interessata' : `${f.n} persone interessate`) : '');
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; loadFilms(); };
$('q').oninput = debounce(() => loadFilms());
$('more').onclick = () => loadFilms(true);

// ---- Importazione: il file resta nel browser, al server vanno solo titolo e anno ----
async function unzipCsv(buf, wanted) {
  const v = new DataView(buf); let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Questo file non è un archivio valido.');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n--;) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const file = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl));
    if (file === wanted || file.endsWith('/' + wanted) && !/deleted|orphaned/.test(file)) {
      const s = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = new Blob([new Uint8Array(buf, s, size)]);
      return method ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : raw.text();
    }
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  throw new Error('In questo archivio non c\'è la watchlist. Scegli quello scaricato da Letterboxd.');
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
$('imp').onclick = () => { err($('dimp')); $('istat').textContent = ''; $('dimp').showModal(); };
$('ifile').onchange = async (ev) => {
  const file = ev.target.files[0]; if (!file) return;
  err($('dimp')); ev.target.disabled = true;
  try {
    const rows = csv(/\.csv$/i.test(file.name) ? await file.text() : await unzipCsv(await file.arrayBuffer(), 'watchlist.csv'));
    const h = rows[0].map((x) => x.replace(/^\uFEFF/, '')), t = h.indexOf('Name'), y = h.indexOf('Year');
    if (t < 0 || y < 0) throw new Error('Questo file non sembra una watchlist di Letterboxd.');
    const items = rows.slice(1).filter((r) => r[t]).map((r) => ({ title: r[t], year: +r[y] || 0 }));
    if (!items.length) throw new Error('La watchlist in questo file è vuota.');
    await api('import', { items });
    let r;
    do {
      r = await api('import/step', {});
      $('istat').textContent = r.pending ? `Film importati: ${items.length - r.pending} di ${items.length}. Puoi anche chiudere la pagina: continuo da solo, più lentamente.` : 'Completo durata, regista e attori…';
    } while (r.pending || r.details);
    $('istat').textContent = `Fatto: ${items.length - r.failed.length} film nella tua lista.` + (r.failed.length ? ` Non trovati: ${r.failed.slice(0, 15).join(', ')}.` : '');
    tab = 'miei'; loadFilms();
  } catch (e) { err($('dimp'), e.message); } finally { ev.target.disabled = false; ev.target.value = ''; }
};

// ---- Avvio ----
function route() {
  const m = location.hash.match(/^#(film|io)=([0-9a-f]{40})$/);
  if (m) {
    token = m[2]; store.set('wp_token', token);
    history.replaceState(null, '', location.pathname + location.search + (m[1] === 'film' ? '#film' : '#calendario'));
    if (S) return start();
  }
  const film = location.hash === '#film';
  $('film').hidden = !film; $('calendario').hidden = film;
  for (const a of document.querySelectorAll('[data-nav]')) a.toggleAttribute('aria-current', (a.dataset.nav === 'film') === film);
  if (film && S) loadFilms();
}
async function start() {
  try { S = await api('state'); } catch (e) { $('banner').hidden = false; $('banner').textContent = e.message; return; }
  const id = +new URLSearchParams(location.search).get('serata');
  const p = S.parties.find((x) => x.id === id) || S.parties.find((x) => !x.off && x.ends > S.now);
  day ||= p?.date || S.today; month ||= day.slice(0, 7);
  draw(); route();
}
addEventListener('hashchange', route);
document.addEventListener('visibilitychange', async () => { if (!document.hidden && S && !document.querySelector('dialog[open]')) { try { S = await api('state'); draw(); } catch { /* resta quanto già mostrato */ } } });
route(); start();
