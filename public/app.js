import { readWatchlist } from './watchlist.js';

const $ = (id) => document.getElementById(id);
const IMG = 'https://image.tmdb.org/t/p/';
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* resta in memoria */ } },
};
let token = store.get('wp_token') || '', S = null, month = null, picked = null, target = null, editing = null;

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
/** Un link alla pagina del titolo; senza titolo riconosciuto resta il contenuto da solo. */
const sheetLink = (id, props, ...kids) => (id ? el('a', { href: '#scheda=' + id, ...props }, ...kids) : kids[0]);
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
const dayText = (d) => (d === S.today ? 'Oggi, ' : d === plus(S.today, 1) ? 'Domani, ' : '') + fmt(d, { weekday: 'long', day: 'numeric', month: 'long' });
const whenLine = (p) => {
  if (p.poll) return 'Quando lo guardiamo?';
  if (p.idea) return 'Proposta, data da decidere';
  const d = p.date === S.today && p.time >= '18:00' ? 'Stasera, ' + fmt(p.date, { weekday: 'long', day: 'numeric', month: 'long' }) : dayText(p.date);
  return `${cap(d)}, ${p.tbd ? 'ora da decidere' : 'ore ' + p.time}`;
};
/** I nomi, oppure solo il numero per chi guarda da ospite. */
const wants = (n, names) => (names?.length ? `Interessa a ${names.join(', ')}` : n === 1 ? '1 persona interessata' : `${n} persone interessate`);
const isShow = (f) => !!f && f.kind !== 'film';
const nameOf = (p) => (p.film && !isShow(p.film) ? p.film.title : p.title);
const num = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** "2 stagioni, 38 episodi da 24 minuti" */
const size = (f) => [f.seasons && num(f.seasons, 'stagione', 'stagioni'), f.episodes && num(f.episodes, 'episodio', 'episodi') + (f.runtime ? ` da ${f.runtime} minuti` : '')].filter(Boolean).join(', ');
const active = () => S.parties.filter((p) => !p.off);
const coming = () => active().filter((p) => p.ends > S.now);
const all = () => [...S.parties, ...S.ideas];
const KIND = { 'serie tv': 'Serie TV', anime: 'Anime', manga: 'Manga' };
const artOf = (p) => ({ poster: p.film?.poster || p.poster });
const ANS = { yes: 'Mi interessa', maybe: 'Forse', no: 'No' };
let sel = null; // serata in primo piano

const bannerText = (t, link) => { $('banner').firstElementChild.textContent = t; $('banner').querySelector('[data-link]').hidden = !link; $('bno').hidden = true; };

// ---- Programma ----
function draw() {
  if (!S) return;
  const b = $('banner');
  const other = S.me?.other, offer = other && !store.get('wp_unisci');
  b.hidden = !!S.me && !offer;
  b.querySelector('[data-link]').textContent = S.me ? 'Unisci gli account' : 'Collega questo dispositivo';
  if (!S.me) bannerText('Stai guardando come ospite. Collega questo dispositivo per rispondere, creare serate e ritrovare le tue scelte.', true);
  else if (offer) { bannerText(`Usi anche ${other}? Unisci i due account: film, risposte, voti e proposte diventano gli stessi.`, true); $('bno').hidden = false; }
  $('join').hidden = !other; $('join').textContent = `Unisci il tuo account ${other}`;
  $('who').hidden = !S.me; if (S.me) $('who').firstElementChild.textContent = `Collegato come ${S.me.name}${S.me.admin ? ', amministratore del sito' : ''}.`;
  $('new').hidden = !S.me;
  if (!all().some((p) => p.id === sel && !p.off)) sel = coming()[0]?.id ?? S.ideas.find((p) => !p.hidden)?.id ?? null;
  drawHero(); fitTitle(); drawRows(); drawMonth();
}
function select(id, scroll = true) {
  sel = id; const p = all().find((x) => x.id === id);
  if (p?.date) month = p.date.slice(0, 7);
  draw();
  if (scroll && $('hero').getBoundingClientRect().top < 0) $('hero').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
}
/** Riduce il titolo quando è lungo, perché resti grande ma dentro il riquadro. */
function sizeClass(t) {
  const word = Math.max(...t.split(/\s+/).map((x) => x.length));
  return t.length > 34 || word > 14 ? 'xs' : t.length > 20 || word > 11 ? 'sm' : t.length > 11 || word > 9 ? 'md' : '';
}
/** Se una parola non entra nel riquadro, rimpicciolisce il titolo invece di spezzarla. */
function fitTitle() { for (const box of [$('hero'), $('sheet')]) fitOne(box.querySelector('h1')); }
function fitOne(h) {
  if (!h || !h.clientWidth) return;
  h.style.fontSize = ''; h.style.overflowWrap = 'normal';
  for (let i = 0; i < 3 && h.scrollWidth > h.clientWidth; i++) h.style.fontSize = Math.max(28, Math.floor(parseFloat(getComputedStyle(h).fontSize) * h.clientWidth / h.scrollWidth) - 1) + 'px';
  h.style.overflowWrap = '';
}
// La larghezza cambia anche quando compare la barra di scorrimento o arriva il carattere del sito.
const widths = new Map(), watchW = new ResizeObserver((es) => { for (const e of es) { const w = Math.round(e.contentRect.width); if (w !== widths.get(e.target)) { widths.set(e.target, w); requestAnimationFrame(fitTitle); } } });
watchW.observe($('hero')); watchW.observe($('sheet'));
document.fonts?.ready.then(fitTitle); document.fonts?.addEventListener?.('loadingdone', fitTitle);
function drawHero() {
  const box = $('hero'), p = all().find((x) => x.id === sel);
  if (!p) {
    return box.replaceChildren(el('div', { class: 'info' }, el('h1', { class: 'sm' }, 'Nessuna serata in programma'),
      el('p', { class: 'facts' }, S.me ? 'Scegli cosa guardare e avvisa il gruppo: bastano pochi secondi.' : 'Appena qualcuno ne crea una, la trovi qui.'),
      S.me && el('button', { class: 'btn inv', onclick: () => openNew() }, 'Organizza una serata')));
  }
  const f = p.film, over = !p.idea && p.ends < S.now, t = nameOf(p), cast = [f?.actor1, f?.actor2].filter(Boolean).join(' e ');
  const kind = KIND[p.kind];
  const y = p.count.yes, m = p.count.maybe;
  const line = [y > 0 && wants(y, p.names?.yes), m > 0 && (p.names ? `Forse: ${p.names.maybe.join(', ')}` : `${m} forse`)].filter(Boolean).join('. ');
  box.replaceChildren(el('div', { class: 'info' },
    el('p', { class: 'when' }, whenLine(p)), el('h1', { class: sizeClass(t) }, t),
    isShow(f) ? el('p', { class: 'facts' }, [`${KIND[f.kind]}${f.year ? ', ' + f.year : ''}`, size(f), f.director && `Di ${f.director}`].filter(Boolean).join('. ') + '.', cast && el('br'), cast && `Con ${cast}`)
      : f ? el('p', { class: 'facts' }, `${f.runtime ? f.runtime + ' minuti' : 'Durata non disponibile'}${f.year ? ', ' + f.year : ''}. Regia di ${f.director || 'n.d.'}.`, cast && el('br'), cast && `Con ${cast}`) : kind && el('p', { class: 'facts' }, kind),
    f && el('p', { class: 'facts' }, sheetLink(f.id, { class: 'plot' }, 'Trama e dettagli')),
    p.rhythm && el('p', { class: 'facts' }, cap(p.rhythm)),
    p.note && el('p', { class: 'facts' }, p.note),
    p.poll && pollBox(p),
    S.me && !over && !p.poll && el('div', { class: 'rsvp', role: 'group', 'aria-label': 'La tua risposta' }, Object.entries(ANS).map(([k, x]) =>
      el('button', { 'aria-pressed': String(p.mine === k), onclick: () => act(() => api('rsvp', { party: p.id, answer: k })) }, x))),
    el('p', { class: 'who' }, over ? 'Serata conclusa. ' : '', line || (over ? '' : 'Ancora nessuna risposta')),
    p.host && el('p', { class: 'by' }, `${p.idea ? 'Proposta da' : 'Organizza'} ${p.host}`),
    (p.edit || (p.idea && S.me)) && el('p', { class: 'own' }, ...(p.edit ? [p.poll && el('button', { class: 'link', onclick: () => closeVote(p) }, 'Chiudi la votazione'), p.idea && !p.poll && el('button', { class: 'link', onclick: () => openVote(p) }, 'Fai votare la data'), (p.idea || p.tbd) && el('button', { class: 'link', onclick: () => openMove(p) }, p.idea ? 'Fissa la data' : 'Fissa l\'ora'), el('button', { class: 'link', onclick: () => openEdit(p) }, 'Modifica'), el('button', { class: 'link', onclick: () => openCancel(p) }, p.idea ? 'Ritira la proposta' : 'Annulla')] : []), hideBtn(p, 'link'))),
  (artOf(p).poster && sheetLink(f?.id, { class: 'art', tabindex: -1, 'aria-hidden': 'true' }, poster(artOf(p), 'w500'))) || '');
}
/** Un pulsante per ogni giorno possibile: se ne possono scegliere quanti se ne vuole. */
function pollBox(p) {
  const top = Math.max(1, ...p.poll.options.map((o) => o.n));
  return el('div', { class: 'poll' }, el('p', {}, `${S.me && p.poll.open ? 'Scegli tutti i giorni in cui puoi. ' : ''}${p.poll.open ? 'Si vota' : 'Votazione in chiusura: si votava'} fino a ${dayText(p.poll.date).toLowerCase()} alle ${p.poll.time}.`),
    ...p.poll.options.map((o) => {
      const inner = [el('span', { class: 'bar', style: `width:${(o.n / top) * 100}%` }), el('b', {}, `${cap(fmt(o.date, { weekday: 'short', day: 'numeric', month: 'short' }))}, ${o.time || 'ora da decidere'}`), el('span', { class: 'v' }, o.names?.length ? o.names.join(', ') : ''), el('strong', {}, String(o.n))];
      return S.me && p.poll.open ? el('button', { class: 'opt', 'aria-pressed': String(o.mine), 'aria-label': `${fmt(o.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${o.time || 'ora da decidere'}: ${o.n} voti${o.mine ? ', hai votato' : ''}`, onclick: () => act(() => api('vote', { option: o.id })) }, inner) : el('div', { class: 'opt' }, inner);
    }));
}
/** Toglie una proposta dal proprio elenco, o ce la rimette: gli altri continuano a vederla. */
function hideBtn(p, cls) {
  return p.idea && S.me && el('button', { class: cls, 'aria-label': `${p.hidden ? 'Mostra di nuovo' : 'Nascondi'} ${nameOf(p)}`, onclick: () => act(async () => {
    const s = await api('hide', { party: p.id, on: !p.hidden }); if (!p.hidden && sel === p.id) sel = null;
    toast(p.hidden ? 'Di nuovo nel tuo elenco.' : 'Nascosta solo per te. La ritrovi sotto le proposte.'); return s;
  }) }, p.hidden ? 'Mostra di nuovo' : 'Nascondi');
}
$('ideast').onclick = () => { store.set('wp_ideas', store.get('wp_ideas') === 'chiuse' ? '' : 'chiuse'); drawRows(); };
function drawRows() {
  $('rows').replaceChildren(...coming().filter((p) => p.id !== sel).map(row));
  const props = S.ideas.filter((p) => p.id !== sel), seen = props.filter((p) => !p.hidden), gone = props.filter((p) => p.hidden), shut = store.get('wp_ideas') === 'chiuse';
  $('ideas').hidden = !props.length;
  $('ideast').setAttribute('aria-expanded', String(!shut)); $('ideast').lastElementChild.textContent = shut ? `Mostra${seen.length ? ` (${seen.length})` : ''}` : 'Nascondi';
  const list = $('ideasl'), more = list.querySelector('details'); list.hidden = shut;
  list.firstElementChild.replaceChildren(...seen.map(row));
  more.hidden = !gone.length; if (!gone.length) more.open = false;
  more.firstElementChild.textContent = num(gone.length, 'proposta nascosta', 'proposte nascoste');
  more.lastElementChild.replaceChildren(...gone.map((p) => el('p', {}, el('button', { class: 'link', onclick: () => select(p.id) }, nameOf(p)), hideBtn(p, 'link'))));
  const off = S.parties.filter((p) => p.off), o = $('off');
  o.hidden = !off.length;
  o.firstElementChild.textContent = off.length === 1 ? '1 serata annullata' : `${off.length} serate annullate`;
  o.lastElementChild.replaceChildren(...off.map((p) => el('p', {}, `${p.title}, ${dayText(p.date)}`)));
}
function row(p) {
  const f = p.film, far = !p.idea && p.date.slice(0, 7) !== S.today.slice(0, 7), n = p.count.yes;
  const facts = isShow(f) ? [[KIND[f.kind], f.year].filter(Boolean).join(', '), size(f), f.actor1 && `Con ${[f.actor1, f.actor2].filter(Boolean).join(' e ')}`].filter(Boolean).join('. ')
    : f ? [[f.runtime && f.runtime + ' minuti', f.year].filter(Boolean).join(', '), f.director, f.actor1 && `Con ${[f.actor1, f.actor2].filter(Boolean).join(' e ')}`].filter(Boolean).join('. ') : [KIND[p.kind], p.note].filter(Boolean).join('. ');
  return el('article', { class: 'row' },
    !p.idea && el('p', { class: 'd' }, el('b', {}, String(+p.date.slice(8))), el('span', {}, fmt(p.date, { weekday: 'short' }) + (far ? ' ' + fmt(p.date, { month: 'short' }) : ''))),
    (artOf(p).poster && sheetLink(f?.id, { class: 'art', tabindex: -1, 'aria-hidden': 'true' }, poster(artOf(p), 'w185'))) || el('span', { class: 'nop', 'aria-hidden': 'true' }, nameOf(p)[0]),
    el('div', { class: 'x' }, el('h2', {}, el('button', { onclick: () => select(p.id) }, nameOf(p))), el('p', {}, facts), el('p', { class: 'n' }, (n ? wants(n, p.names?.yes) : 'Nessuna risposta') + (p.poll ? ', votazione aperta' : p.idea && p.host ? `, proposta da ${p.host}` : '')),
      (p.edit || (p.idea && S.me)) && el('div', { class: 'mods' }, p.edit && el('button', { class: 'link mod', 'aria-label': `Modifica ${nameOf(p)}`, onclick: () => openEdit(p) }, 'Modifica'), hideBtn(p, 'link mod'))),
    el('div', { class: 'y' }, !p.idea && el('p', { class: 't' + (p.tbd ? ' tbd' : '') }, p.tbd ? 'Ora da decidere' : p.time),
      S.me && el('button', { class: 'ans' + (p.mine === 'yes' && !p.poll ? ' si' : ''), 'aria-label': `${nameOf(p)}: ${p.mine ? 'hai risposto ' + ANS[p.mine] + ', cambia' : 'rispondi'}`, onclick: () => { select(p.id); $('hero').querySelector('.rsvp button, .opt')?.focus({ preventScroll: true }); } }, p.poll ? 'Vota' : p.mine ? ANS[p.mine] : 'Rispondi')));
}
function drawMonth() {
  const first = month + '-01';
  $('mname').textContent = cap(fmt(first, { month: 'long' })) + (month.slice(0, 4) !== S.today.slice(0, 4) ? ' ' + month.slice(0, 4) : '');
  const lead = (D(first).getUTCDay() + 6) % 7, len = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const cells = Array.from({ length: lead }, () => el('span'));
  for (let i = 0; i < len; i++) {
    const d = plus(first, i), ps = active().filter((p) => p.date === d), on = ps.some((p) => p.id === sel), can = S.me && d >= S.today;
    const cls = ['day', ps.length && 'has', on && 'on', d < S.today && 'past', d === S.today && 'today'].filter(Boolean).join(' '), date = fmt(d, { weekday: 'long', day: 'numeric', month: 'long' });
    if (!ps.length && !can) { cells.push(el('span', { class: cls }, String(i + 1))); continue; }
    cells.push(el('button', { class: cls, 'aria-label': date + ': ' + (ps.length ? ps.map((x) => `${nameOf(x)}, ${x.tbd ? 'ora da decidere' : 'ore ' + x.time}`).join('; ') : 'organizza una serata'),
      onclick: () => { if (!ps.length) return openNew(null, d); const at = ps.findIndex((p) => p.id === sel); select(ps[(at + 1) % ps.length].id); } }, String(i + 1), ps.length > 1 && el('small', {}, String(ps.length))));
  }
  $('grid').replaceChildren(...cells);
  $('legend').textContent = S.me ? 'Tocca un giorno libero per organizzare una serata.' : 'I giorni colorati hanno una serata in programma.';
}
let topOld = false; // qualcosa è cambiato dal catalogo: il riquadro va riletto
async function drawTop() {
  topOld = false;
  try {
    const { films } = await api('films?tab=gruppo'), l = films.slice(0, 3);
    $('top3').hidden = !l.length;
    $('top3').querySelector('ul').replaceChildren(...l.map((f) => el('li', {}, sheetLink(f.id, { class: 'link' }, f.title), el('span', {}, wants(f.n, f.names)))));
  } catch { /* il riquadro resta nascosto */ }
}
addEventListener('hashchange', () => { if (topOld) drawTop(); });
async function act(fn) { try { S = await fn(); draw(); } catch (e) { toast(e.message); } }

function shift(n) { const d = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + n, 1)); month = d.toISOString().slice(0, 7); drawMonth(); }
$('prev').onclick = () => shift(-1);
$('next').onclick = () => shift(1);

// ---- Tema: Notte di base, Giallo a scelta ----
const SUN = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 1v3M12 20v3M1 12h3M20 12h3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M19.8 4.2l-2.1 2.1M6.3 17.7l-2.1 2.1', MOON = 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z';
function paintTheme() {
  const y = document.documentElement.dataset.tema === 'giallo';
  $('tema').setAttribute('aria-label', y ? 'Passa al tema Notte' : 'Passa al tema Giallo');
  $('tema').title = y ? 'Tema Notte' : 'Tema Giallo';
  $('tema').innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${y ? MOON : SUN}"/></svg>`;
  document.querySelector('meta[name=theme-color]').content = y ? '#ffcf2e' : '#17134f';
}
$('tema').onclick = () => { const t = document.documentElement.dataset.tema === 'giallo' ? 'notte' : 'giallo'; document.documentElement.dataset.tema = t; store.set('wp_tema', t); paintTheme(); };
paintTheme();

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
  if (!S?.me) return openLink();
  editing = null; $('dnewt').textContent = 'Nuova serata'; $('fmode').hidden = false; $('fonly').hidden = true;
  err($('dnew')); choose(film || null); $('fq').value = ''; $('fnote').value = ''; $('ftitle').value = '';
  $('ftbd').checked = $('fnoday').checked = false; $('fnew').elements.mode.value = 'fixed'; newPoll = pollRows($('fpoll')); syncMode();
  for (const k of ['fep', 'fepn', 'feplast']) $(k).value = '';
  $('fdate').min = S.today; $('fdate').value = d && d >= S.today ? d : S.today; $('fkind').value = 'film'; $('frep').checked = false; syncKind();
  $('dnew').showModal(); if (!film) findFilms();
}
/** La stessa finestra di "Nuova serata", già compilata. */
function openEdit(p) {
  editing = p; err($('dnew')); $('dnewt').textContent = p.idea ? 'Modifica la proposta' : 'Modifica la serata'; $('fmode').hidden = true;
  $('fnew').elements.mode.value = 'fixed'; $('fq').value = ''; $('fnote').value = p.note || '';
  $('fdate').min = S.today; $('fdate').value = p.date || S.today; $('ftime').value = p.time || '21:30'; $('ftbd').checked = p.tbd && !p.idea; $('fnoday').checked = p.idea; syncMode();
  $('fep').value = p.rep.ep || ''; $('fepn').value = p.rep.ep ? p.rep.n || '' : ''; $('feplast').value = p.rep.last || ''; $('fdays').value = p.rep.days || 7;
  const known = p.film && (!isShow(p.film) || p.base === p.film.title);
  $('ftitle').value = known ? '' : p.base; $('fkind').value = p.kind; if (!$('fkind').value) $('fkind').value = 'altro';
  choose(known ? p.film : false); $('frep').checked = !!p.rep.days; syncKind();
  $('fonly').hidden = !p.rhythm && !p.poll; $('fonly').textContent = p.poll ? 'C\'è una votazione aperta: se fissi il giorno da qui, si chiude.' : p.rhythm ? `Un altro giorno o un'altra ora valgono solo per questa volta: le prossime restano ${p.rhythm}. Se togli il giorno, la serie si ferma.` : '';
  $('dnew').showModal();
}
function choose(f) { // film | null (da scegliere) | false (senza film)
  picked = f; syncKind(); moreInfo(f); $('pick').hidden = f !== null; $('ltitle').hidden = f !== false; $('picked').hidden = !f;
  if (f) $('picked').replaceChildren(poster(f, 'w92') || '', el('strong', {}, name(f)), el('button', { type: 'button', class: 'link', onclick: () => { choose(null); $('fq').focus(); findFilms(); } }, 'Cambia'));
  if (f === false) $('ftitle').focus();
}
const name = (f) => f.title + (f.year ? ` (${f.year})` : '');
const tag = (f) => (isShow(f) ? KIND[f.kind] : 'Film');
/** Per una serie dice quanti episodi ci sono, così si sa da dove partire. */
async function moreInfo(f) {
  const h = $('fephint'), say = (x) => { h.hidden = !x.episodes; h.textContent = x.episodes ? `Contando di fila dalla prima stagione sono ${num(x.episodes, 'episodio', 'episodi')}.${x.over ? ' La serie è finita: dopo l\'ultimo si ferma da sola.' : ''}` : ''; };
  h.hidden = true; if (!isShow(f)) return;
  say(f); try { const r = await api('film?id=' + f.id); if (picked === f) say(r.film); } catch { /* si può creare lo stesso */ }
}
let seq = 0, debT;
const debounce = (fn) => () => { clearTimeout(debT); debT = setTimeout(fn, 300); };
async function findFilms() {
  const q = $('fq').value.trim(), my = ++seq;
  try {
    const [a, b] = await Promise.all([api('films?tab=gruppo&q=' + encodeURIComponent(q)), q.length > 1 ? api('films?tab=cerca&q=' + encodeURIComponent(q)) : { films: [] }]);
    if (my !== seq) return;
    const ids = new Set(a.films.map((f) => f.id)), list = [...a.films, ...b.films.filter((f) => !ids.has(f.id))].slice(0, 20);
    $('fres').replaceChildren(...(list.length ? list.map((f) => el('button', { type: 'button', onclick: () => choose(f) }, poster(f, 'w92') || el('span'), el('span', {}, name(f), el('small', {}, tag(f) + (f.n > 0 ? '. ' + wants(f.n, f.names) : '')))))
      : [el('p', { class: 'who' }, q ? 'Nessun risultato.' : 'Scrivi un titolo.')]));
  } catch (e) { err($('dnew'), e.message); }
}
$('fq').oninput = debounce(findFilms);
$('fq').onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
/** Righe giorno e ora per la votazione, usate in "Nuova serata" e nelle proposte senza data. */
function pollRows(box) {
  const rows = el('div', { class: 'prows' }), add = el('button', { type: 'button', class: 'link' }, 'Aggiungi un altro giorno');
  const hours = el('select', {}, [[12, '12 ore'], [24, '1 giorno'], [48, '2 giorni'], [72, '3 giorni'], [168, '1 settimana']].map(([v, t]) => el('option', { value: v, selected: v === 24 }, t)));
  const sync = () => { add.hidden = rows.children.length >= 5; for (const b of rows.querySelectorAll('.del')) b.disabled = rows.children.length <= 2; };
  const row = (d) => { const r = el('div', { class: 'prow' }, el('input', { type: 'date', value: d, min: S.today, 'aria-label': 'Giorno' }), el('input', { type: 'time', value: '21:30', 'aria-label': 'Ora, vuota se da decidere' }), el('button', { type: 'button', class: 'del', 'aria-label': 'Togli questo giorno', onclick: () => { r.remove(); sync(); } }, '×')); return r; };
  let last = plus(S.today, ((5 - D(S.today).getUTCDay() + 7) % 7) || 7);
  add.onclick = () => { last = plus(last, 1); rows.append(row(last)); sync(); };
  rows.append(row(last)); add.onclick(); add.onclick();
  box.replaceChildren(el('p', {}, 'Da due a cinque giorni. Vince il più votato e la serata va in calendario da sola. Lascia vuota l\'ora se è da decidere.'), rows, add, el('label', {}, 'Si vota per', hours));
  return { hours: () => +hours.value, options: () => [...rows.children].map((r) => ({ date: r.children[0].value, time: r.children[1].value })) };
}
let newPoll = null, oldPoll = null;
const noDay = () => $('fnoday').checked;
const isPoll = () => $('fnew').elements.mode.value === 'poll';
function syncMode() {
  const v = isPoll(), none = v || noDay(); $('fixed').hidden = v; $('fpoll').hidden = !v; $('fdate').disabled = none; $('ftime').disabled = none || $('ftbd').checked;
  $('ftbd').closest('label').hidden = noDay();
  $('fgo').textContent = editing ? 'Salva le modifiche' : v ? 'Apri la votazione' : noDay() ? 'Pubblica la proposta' : 'Crea e avvisa tutti';
}
function syncKind() { const ok = !isPoll() && noDay() ? false : picked ? isShow(picked) : picked === false && ['serie tv', 'anime'].includes($('fkind').value); $('fser').hidden = !ok; if (!ok) $('frep').checked = false; $('frepbox').hidden = !$('frep').checked; }
for (const r of [...$('fnew').elements.mode, $('fnoday'), $('ftbd')]) r.onchange = () => { syncMode(); syncKind(); };
$('fkind').onchange = syncKind; $('frep').onchange = syncKind;
$('free').onclick = () => choose(false);
$('unfree').onclick = () => { choose(null); findFilms(); };
$('new').onclick = () => openNew();
submit($('fnew'), async () => {
  if (picked === null) throw new Error('Scegli cosa guardare dall\'elenco.');
  if (picked === false && !$('ftitle').value.trim()) throw new Error('Scrivi un titolo per la serata.');
  const show = !$('fser').hidden, rep = show && ($('frep').checked || $('fep').value) ? { days: $('frep').checked ? +$('fdays').value : 0, ep: $('fep').value, n: $('fepn').value, last: $('frep').checked ? $('feplast').value : null } : null;
  if (editing) {
    const p = editing, when = noDay() ? { noday: true } : { date: $('fdate').value, time: $('ftime').value, tbd: $('ftbd').checked, rep };
    S = await api('edit', { party: p.id, ...(picked ? { film: picked.id } : { title: $('ftitle').value, kind: $('fkind').value }), note: $('fnote').value, ...when });
    select(p.id);
    return toast(!S.changed ? 'Non hai cambiato nulla.' : S.told ? 'Modifiche salvate: ho avvisato il gruppo.' : 'Modifiche salvate.');
  }
  if (isPoll()) {
    S = await api('poll', { film: picked?.id, title: $('ftitle').value, kind: $('fkind').value, note: $('fnote').value, options: newPoll.options(), hours: newPoll.hours() });
    location.hash = 'calendario'; select(S.created);
    return toast(S.existed ? 'Questa votazione è già aperta.' : 'Votazione aperta: ho avvisato il gruppo.');
  }
  if (noDay()) {
    S = await api('party', { noday: true, film: picked?.id, title: $('ftitle').value, kind: $('fkind').value, note: $('fnote').value });
    location.hash = 'calendario'; select(S.created);
    return toast(S.existed ? 'Questa proposta c\'è già: la trovi qui.' : 'Proposta pubblicata: il giorno si decide dopo.');
  }
  S = await api('party', { rep, film: picked?.id, title: $('ftitle').value, kind: $('fkind').value, date: $('fdate').value, time: $('ftime').value, tbd: $('ftbd').checked, note: $('fnote').value });
  location.hash = 'calendario'; select(S.created);
  toast(S.existed ? 'Questa serata era già in programma.' : !S.sent ? 'Serata creata, ma l\'annuncio non è partito.' : 'Serata creata: ho avvisato il gruppo.' + (S.near ? ` Quasi alla stessa ora c'è anche ${S.near}.` : ''));
});
function openMove(p) { target = p; err($('dmove')); $('mdate').min = S.today; $('mdate').value = p.date || S.today; $('mtime').value = p.time || '21:30'; $('mtbd').checked = false; $('mtbd').onchange(); $('dmovet').textContent = p.idea ? 'Fissa la data' : p.tbd ? 'Fissa l\'ora o sposta' : 'Sposta la serata'; $('dmove').showModal(); }
$('mtbd').onchange = () => { $('mtime').disabled = $('mtbd').checked; };
submit($('fmove'), async () => { S = await api('move', { party: target.id, date: $('mdate').value, time: $('mtime').value, tbd: $('mtbd').checked }); select(target.id); toast('Fatto: ho avvisato il gruppo.'); });
function openVote(p) { target = p; err($('dpoll')); oldPoll = pollRows($('ppoll')); $('dpoll').showModal(); }
submit($('fvote'), async () => { S = await api('poll', { party: target.id, options: oldPoll.options(), hours: oldPoll.hours() }); select(target.id); toast('Votazione aperta: ho avvisato il gruppo.'); });
async function closeVote(p) { try { S = await api('poll/close', { party: p.id }); draw(); toast(S.decided ? 'Votazione chiusa: la serata è in calendario.' : 'Nessuno ha votato: resta tra le proposte.'); } catch (e) { toast(e.message); } }
function openCancel(p) { target = p; err($('dcancel')); $('dcancelt').textContent = p.idea ? 'Ritirare la proposta?' : 'Annullare la serata?'; $('dcancel').querySelector('.main').textContent = p.idea ? 'Ritira la proposta' : p.rhythm ? 'Salta solo questa' : 'Annulla la serata'; $('cstop').hidden = !p.rhythm;
  $('cwhat').textContent = p.idea ? `${p.title}. Il gruppo riceverà un avviso.` : `${p.title}, ${fmt(p.date, { weekday: 'long', day: 'numeric', month: 'long' })}${p.tbd ? '' : ' alle ' + p.time}. Il gruppo riceverà un avviso.`; $('dcancel').showModal(); }
$('cstop').onclick = async () => { $('cstop').disabled = true; try { S = await api('cancel', { party: target.id, stop: true }); $('dcancel').close(); draw(); toast('Serie fermata: ho avvisato il gruppo.'); } catch (e) { err($('dcancel'), e.message); } finally { $('cstop').disabled = false; } };
submit($('fcancel'), async () => { S = await api('cancel', { party: target.id }); if (S.next) sel = S.next; draw(); toast(S.next ? 'Saltata: la prossima è già in calendario.' : target.idea ? 'Proposta ritirata: ho avvisato il gruppo.' : 'Serata annullata: ho avvisato il gruppo.'); });

const feed = location.host + '/calendario.ics';
$('sub').onclick = () => $('dsub').showModal();
$('sgoogle').href = 'https://calendar.google.com/calendar/u/0/r?cid=' + encodeURIComponent('webcal://' + feed);
$('sapple').href = 'webcal://' + feed;
$('scopy').onclick = async () => { try { await navigator.clipboard.writeText('https://' + feed); toast('Indirizzo copiato.'); } catch { prompt('Copia questo indirizzo:', 'https://' + feed); } };

// ---- Film ----
let tab = 'gruppo', tipo = '', page = 0, fseq = 0;
let people = [], chi = (store.get('wp_chi') || '').split(',').map(Number).filter(Boolean), tutti = store.get('wp_tutti') === '1', wide = false; // filtro per persona
const someone = () => tab === 'gruppo' && !!S?.me && chi.length > 0;
const WHAT = { '': 'titolo', film: 'film', serie: 'serie TV', anime: 'anime' };
async function loadFilms(more) {
  const my = ++fseq, q = $('q').value.trim(); page = more ? page + 1 : 0;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  for (const b of document.querySelectorAll('[data-tipo]')) b.setAttribute('aria-pressed', String(b.dataset.tipo === tipo));
  $('q').placeholder = tab === 'popolari' ? { '': 'Cerca film, serie e anime', film: 'Cerca tra tutti i film', serie: 'Cerca tra tutte le serie TV', anime: 'Cerca tra tutti gli anime' }[tipo] : tab === 'gruppo' && S?.me ? 'Titolo, regista, attore o persona' : 'Titolo, regista o attore';
  $('imp').hidden = !S?.me || !['', 'film'].includes(tipo);
  drawPeople();
  if (tab === 'miei' && !S?.me) { $('shelf').replaceChildren(); $('more').hidden = true; $('fhint').replaceChildren('Qui trovi quello che hai già scelto, appena colleghi questo dispositivo. ', el('button', { class: 'link', onclick: () => openLink() }, 'Collega ora')); return; }
  try {
    const r = await api(`films?tab=${tab}&tipo=${tipo}&page=${page}&q=${encodeURIComponent(q)}${someone() ? `&chi=${chi}${tutti && chi.length > 1 ? '&tutti=1' : ''}` : ''}`);
    if (my !== fseq) return;
    if (tab === 'gruppo' && S?.me) { people = r.people; if (chi.length) chi = chi.filter((x) => r.who.includes(x)); drawPeople(); }
    if (!more) cards.clear();
    const list = r.films.map(card);
    if (more) $('shelf').append(...list); else $('shelf').replaceChildren(...list);
    $('more').hidden = !r.more;
    $('fhint').textContent = someone() ? whoHint(r.total, q) : r.total && r.found?.length ? foundHint(r.found) : r.films.length || more ? `Tocca una locandina per leggere la trama. Con "Voglio vederlo" aggiungi il titolo alla tua lista${S?.me ? ', e con un altro tocco lo togli' : ': la prima volta ti chiedo di collegare questo dispositivo'}.`
      : q ? (tab === 'popolari' ? 'Nessun risultato.' : 'Qui non c\'è. Prova a cercarlo in Popolari: la ricerca guarda dappertutto.')
        : tab === 'miei' ? `Non hai ancora scelto ${tipo === 'serie' ? 'nessuna serie TV' : 'nessun ' + WHAT[tipo]}. Apri Popolari e scegli cosa vuoi vedere.` : `Nel catalogo del gruppo non c'è ancora ${tipo === 'serie' ? 'nessuna serie TV' : 'nessun ' + WHAT[tipo]}. Apri Popolari e scegli.`;
  } catch (e) { if (my === fseq) $('fhint').textContent = e.message; }
}
/** I tag delle persone: uno o più, e con almeno due si può chiedere solo quello che hanno in comune. */
const personName = (p) => (p.me ? 'Tu' : p.name);
function setWho(ids, all = tutti) { chi = ids; tutti = all; store.set('wp_chi', chi.join()); store.set('wp_tutti', all ? '1' : ''); loadFilms(); }
function drawPeople() {
  const box = $('people'), held = box.contains(document.activeElement) && document.activeElement.dataset.k;
  box.hidden = tab !== 'gruppo' || !S?.me || people.length < 2;
  if (box.hidden) return;
  // In vista chi ha più titoli e chi è scelto; gli altri con "Mostra tutti".
  const top = 3, few = people.length <= top + 1, shown = people.filter((p, i) => wide || few || i < top || chi.includes(p.id));
  box.replaceChildren(
    el('div', { class: 'tags', role: 'group', 'aria-label': 'Di chi' }, el('span', { class: 'of', 'aria-hidden': 'true' }, 'Di chi'),
      shown.map((p) => { const on = chi.includes(p.id); return el('button', { class: 'tag', 'data-k': 'p' + p.id, 'aria-pressed': String(on), 'aria-label': `${personName(p)}, ${num(p.n, 'titolo', 'titoli')}`, onclick: () => setWho(on ? chi.filter((x) => x !== p.id) : [...chi, p.id]) }, el('span', {}, personName(p)), el('small', {}, String(p.n))); }),
      !few && el('button', { class: 'link', 'data-k': 'wide', 'aria-expanded': String(wide), onclick: () => { wide = !wide; drawPeople(); } }, wide ? 'Mostra meno' : `Mostra tutti (${people.length})`)),
    chi.length > 0 ? el('div', { class: 'both' },
      chi.length > 1 && el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-k': 'all', checked: tutti, onchange: (e) => setWho(chi, e.target.checked) }), 'Solo i titoli che hanno in comune'),
      el('button', { class: 'link', 'data-k': 'none', onclick: () => setWho([]) }, 'Togli il filtro')) : '');
  if (held) box.querySelector(`[data-k="${held}"]`)?.focus({ preventScroll: true });
}
/** La ricerca ha riconosciuto delle persone: si dice di chi sono i titoli aggiunti. */
function foundHint(ids) {
  const l = people.filter((p) => ids.includes(p.id)).map((p) => (p.me ? 'te' : p.name)), few = l.slice(0, 3), rest = l.length - few.length;
  return `Qui ci sono anche tutti i titoli che interessano a ${rest ? `${few.join(', ')} e ${rest === 1 ? 'un\'altra persona' : `altre ${rest} persone`}` : few.length > 1 ? `${few.slice(0, -1).join(', ')} e ${few.at(-1)}` : few[0]}.`;
}
function whoHint(n, q) {
  const l = people.filter((p) => chi.includes(p.id)).map((p) => (p.me ? 'te' : p.name)), names = l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l.at(-1)}` : l[0];
  const both = tutti && l.length > 1, what = tipo === 'film' ? ['film', 'film'] : ['titolo', 'titoli'];
  if (!n) return `${both ? `Niente in comune tra ${names}` : `Niente da mostrare per ${names}`}${q ? ' con questa ricerca' : tipo ? ' in questa sezione' : ''}.`;
  return `${num(n, ...what)} ${both ? `in comune tra ${names}` : `di ${names}`}.${l.length > 1 && !both ? ' Prima quelli scelti da più di loro.' : ''}`;
}
const cards = new Map(); // schede ora nel catalogo: id -> elemento
function card(f) {
  const c = el('article', { class: 'film' });
  cards.set(f.id, c); paint(c, f); return c;
}
/** Aggiunge o toglie dalla propria lista, mostrando subito il risultato. */
async function wish(f, show) {
  if (!S?.me) return openLink(f.id);
  const on = !f.mine; show({ ...f, mine: on });
  try { f = { ...f, ...(await api('wish', { film: f.id, on })).film }; topOld = true; } catch (e) { toast(e.message); }
  show(f); if (cards.has(f.id)) paint(cards.get(f.id), f);
}
const wishText = (f) => (f.mine ? '✓ Voglio vederlo' : '＋ Voglio vederlo');
function paint(c, f) {
  const held = c.contains(document.activeElement) && document.activeElement.className === 'w';
  const facts = [...(isShow(f) ? [[KIND[f.kind], f.seasons && num(f.seasons, 'stagione', 'stagioni')].filter(Boolean).join(', '), f.episodes && num(f.episodes, 'episodio', 'episodi') + (f.runtime ? ` da ${f.runtime} min` : ''), f.director && `Di ${f.director}`] : [f.runtime && `${f.runtime} min`, f.director && `Regia: ${f.director}`]), [f.actor1, f.actor2].filter(Boolean).join(', ')].filter(Boolean);
  c.classList.toggle('mine', !!f.mine);
  c.replaceChildren(el('div', { class: 'p' }, sheetLink(f.id, { tabindex: -1, 'aria-hidden': 'true' }, poster(f, 'w342') || el('span', {}, f.title)),
    el('button', { class: 'w', 'aria-pressed': String(!!f.mine), 'aria-label': `Voglio vedere ${f.title}`, onclick: () => wish(f, (x) => paint(c, x)) }, wishText(f))),
  sheetLink(f.id, { class: 't' }, name(f)), ...facts.map((x) => el('span', { class: 'd' }, x)), f.n > 0 ? el('span', { class: 'c' }, wants(f.n, f.names)) : '');
  if (held) c.querySelector('.w').focus({ preventScroll: true });
}

// ---- Pagina di un titolo ----
let back = null, sheetSeq = 0; // da dove si arriva e a che altezza
async function loadSheet(id) {
  const my = ++sheetSeq, known = all().find((p) => p.film?.id === id)?.film;
  if (known) drawSheet(known, true); else $('sheet').replaceChildren(el('p', { class: 'hint' }, 'Apro la scheda…'));
  try { const { film } = await api('scheda?id=' + id); if (my === sheetSeq) drawSheet(film); }
  catch (e) { if (my === sheetSeq) $('sheet').replaceChildren(el('p', { class: 'hint' }, e.message)); }
}
function drawSheet(f, loading) {
  const t = f.title, show = isShow(f), plans = all().filter((p) => p.film?.id === f.id && !p.off && (p.idea || p.ends > S.now));
  const held = document.activeElement?.id === 'swish'; document.title = `${t}, Arkanight WatchParty`;
  const hero = el('div', { class: 'hero' }, el('div', { class: 'info' },
    el('p', { class: 'when' }, [tag(f), f.year].filter(Boolean).join(', ')), el('h1', { class: sizeClass(t) }, t),
    el('p', { class: 'facts' }, [show ? size(f) : f.runtime && `${f.runtime} minuti`, f.director && `${show ? 'Di' : 'Regia di'} ${f.director}`].filter(Boolean).join('. ') || 'Dettagli non disponibili'),
    f.genres?.length > 0 && el('p', { class: 'facts' }, f.genres.join(', ')),
    f.original && el('p', { class: 'facts' }, `Titolo originale: ${f.original}`),
    !loading && el('div', { class: 'do' }, el('button', { class: 'btn' + (f.mine ? ' inv' : ''), id: 'swish', 'aria-pressed': String(!!f.mine), onclick: () => wish(f, (x) => drawSheet(x)) }, wishText(f)),
      el('button', { class: 'btn', onclick: () => openNew(f) }, 'Organizza una serata')),
    !loading && el('p', { class: 'who' }, f.n > 0 ? wants(f.n, f.names) : 'Nessuno l\'ha ancora in lista')),
  poster(f, 'w500') || '');
  const side = el('aside', { class: 'panel' }, f.cast?.length > 0 && [el('h2', {}, show ? 'Con le voci e i volti di' : 'Nel cast'), el('ul', { class: 'cast' }, f.cast.map((c) => el('li', {}, el('b', {}, c.name), c.role && el('span', {}, c.role))))],
    f.trailer && el('a', { class: 'btn hi', href: 'https://www.youtube.com/watch?v=' + encodeURIComponent(f.trailer), target: '_blank', rel: 'noopener' }, 'Guarda il trailer'),
    el('a', { class: 'link', href: `https://www.themoviedb.org/${f.id < 0 ? 'tv/' + -f.id : 'movie/' + f.id}?language=it-IT`, target: '_blank', rel: 'noopener' }, 'Apri su TMDB'));
  $('sheet').replaceChildren(hero, loading ? el('p', { class: 'hint' }, 'Carico la trama…') : el('div', { class: 'below' }, el('div', {},
    el('h2', {}, 'Trama'), el('p', { class: 'story', lang: f.english ? 'en' : null }, f.plot || (f.partial ? 'In questo momento non riesco a leggere la trama. Riprova tra poco.' : 'Nessuno ha ancora scritto la trama di questo titolo.')),
    f.english && el('p', {}, 'La trama in italiano non c\'è ancora: questa è in inglese.'),
    plans.length > 0 && el('section', { class: 'plans' }, el('h2', {}, 'In programma'), el('ul', {}, plans.map((p) => el('li', {}, el('button', { class: 'link', onclick: () => { location.hash = 'calendario'; select(p.id); } }, p.title === name(f) ? whenLine(p) : `${p.title}. ${whenLine(p)}`)))))), side));
  fitTitle(); if (held) $('swish')?.focus({ preventScroll: true });
}
$('sback').onclick = () => { if (back) history.back(); else location.hash = 'film'; };
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; loadFilms(); };
for (const b of document.querySelectorAll('[data-tipo]')) b.onclick = () => { tipo = b.dataset.tipo; loadFilms(); };
$('q').oninput = debounce(() => loadFilms());
$('more').onclick = () => loadFilms(true);

// ---- Visti: archivio, voti e classifica dell'anno ----
let A = null;
const it = (n) => String(n).replace('.', ',');
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
async function loadSeen(year) { try { A = await api('archive?year=' + (year || A?.year || '')); drawSeen(); } catch (e) { $('yhint').textContent = e.message; } }
function drawSeen() {
  const s = A.stats;
  $('ytitle').textContent = `Il nostro ${A.year}`;
  $('year').replaceChildren(...A.years.map((y) => el('option', { value: y, selected: y === A.year }, String(y)))); $('year').closest('label').hidden = A.years.length < 2;
  $('yhint').textContent = !s.nights ? 'Ancora nessuna serata conclusa. Dopo ogni serata qui trovate cosa avete visto e i vostri voti.' : `${count(s.nights, 'serata', 'serate')}, circa ${count(s.hours, 'ora', 'ore')} insieme.${S?.me ? '' : ' Per votare collega questo dispositivo.'}`;
  const box = (t, l, f) => l.length > 0 && el('div', {}, el('h2', {}, t), el('ol', {}, l.map((x) => el('li', {}, el('span', {}, x.title || x.name), el('b', {}, f(x))))));
  $('stats').replaceChildren(...[box('I più amati', s.best, (x) => it(x.avg)), box('I meno amati', s.worst, (x) => it(x.avg)), box('Chi organizza di più', s.hosts, (x) => count(x.n, 'serata', 'serate')), box('I più presenti', s.regulars, (x) => count(x.hours, 'ora', 'ore'))].filter(Boolean));
  $('seen').replaceChildren(...A.parties.map((p) => el('article', { class: 'row' },
    el('p', { class: 'd' }, el('b', {}, String(+p.date.slice(8))), el('span', {}, fmt(p.date, { month: 'short' }))),
    poster(p, 'w185') || el('span', { class: 'nop', 'aria-hidden': 'true' }, p.title[0]),
    el('div', { class: 'x' }, el('h2', {}, sheetLink(p.film, {}, p.title)), el('p', {}, p.names?.length ? p.names.join(', ') : p.votes ? count(p.votes, 'voto', 'voti') : 'Ancora nessun voto'),
      S?.me && el('div', { class: 'stars', role: 'group', 'aria-label': `Il tuo voto per ${p.title}` }, [1, 2, 3, 4, 5].map((n) => el('button', { class: n <= p.mine ? 'on' : null, 'aria-label': `${n} su 5`, 'aria-pressed': String(p.mine === n), onclick: () => rateIt(p, p.mine === n ? 0 : n) }, '★'))),
      p.edit && !p.votes && el('button', { class: 'link', onclick: () => notDone(p) }, 'Non si è fatta')),
    el('p', { class: 't avg' }, p.avg ? it(p.avg) : '–'))));
}
async function rateIt(p, stars) { try { A = await api('rate', { party: p.id, stars, year: A.year }); drawSeen(); } catch (e) { toast(e.message); } }
async function notDone(p) { if (!confirm(`Togliere "${p.title}" dalle serate viste?`)) return; try { S = await api('cancel', { party: p.id }); await loadSeen(); draw(); } catch (e) { toast(e.message); } }
$('year').onchange = () => loadSeen($('year').value);

// ---- Importazione: il file resta nel browser, al server vanno solo titolo e anno ----
$('imp').onclick = () => { err($('dimp')); $('istat').textContent = ''; $('icopy').textContent = "copia l'indirizzo"; $('dimp').showModal(); };
$('icopy').onclick = async () => { const a = 'letterboxd.com/data/export'; try { await navigator.clipboard.writeText(a); $('icopy').textContent = 'indirizzo copiato'; } catch { prompt('Copia questo indirizzo:', a); } };
$('ifile').onchange = async (ev) => {
  const file = ev.target.files[0]; if (!file) return;
  err($('dimp')); ev.target.disabled = true;
  try {
    const items = await readWatchlist(await file.arrayBuffer(), file.name);
    await api('import', { items });
    let r;
    do {
      r = await api('import/step', {});
      $('istat').textContent = r.pending ? `Film importati: ${items.length - r.pending} di ${items.length}. Puoi anche chiudere la pagina: continuo da solo.` : 'Completo durata, regista e attori…';
    } while (r.pending || r.details);
    $('istat').textContent = `Fatto: ${items.length - r.failed.length} film nella tua lista.` + (r.failed.length ? ` Non trovati: ${r.failed.slice(0, 15).join(', ')}.` : '');
    tab = 'miei'; tipo = ''; loadFilms();
  } catch (e) { err($('dimp'), e.message); } finally { ev.target.disabled = false; ev.target.value = ''; }
};

// ---- Collegare un dispositivo: si conferma dal bot, la pagina aspetta e si aggiorna ----
let link = null, linkT, wishAfter = null;
try { link = JSON.parse(store.get('wp_login')); } catch { /* nessuna richiesta in corso */ }
const alive = () => link && link.expires * 1000 > Date.now() + 5000;
async function openLink(film = null) {
  const merge = !!S?.me, other = S?.me?.other; // già collegati: il codice serve a unire l'altro account
  if (merge && !other) return toast('I tuoi account sono già uniti.');
  wishAfter = film; err($('dlink'));
  $('dlinkt').textContent = merge ? `Unisci il tuo account ${other}` : 'Collega questo dispositivo';
  $('dlinkw').textContent = merge ? `Sul sito sei ${S.me.name}. Conferma dal bot su ${other}: film, risposte, voti e proposte dei due account diventano gli stessi, e potrai modificare anche quello che hai scritto di là.` : 'Così ritrovi qui le tue scelte, le tue risposte e i tuoi voti, uguali su telefono e PC.';
  if (!$('dlink').open) $('dlink').showModal();
  try {
    if (!alive() || !!link.merge !== merge) { $('ltg').hidden = $('lcode').hidden = true; $('lwait').textContent = 'Preparo il codice…'; link = await api('login', { merge }); store.set('wp_login', JSON.stringify(link)); }
    $('ltg').hidden = !link.telegram; if (link.telegram) $('ltg').href = link.telegram;
    $('lcode').hidden = false; $('lcode').firstElementChild.textContent = !link.discord ? 'Oppure scrivi al bot:' : `${link.telegram ? 'Oppure su' : 'Su'} Discord, ${link.board ? `nel post "${link.board.name}"` : 'in un canale qualsiasi del server'}, scrivi:`;
    $('ldc').hidden = !link.board; if (link.board) $('ldc').href = link.board.url; $('lcode').querySelector('.code').textContent = '/entra ' + link.code;
    $('lwait').textContent = 'Aspetto la conferma. Poi torna qui: la pagina si aggiorna da sola.';
    clearInterval(linkT); linkT = setInterval(checkLink, 2500);
  } catch (e) { $('lwait').textContent = ''; err($('dlink'), e.message); }
}
let checking = false;
async function checkLink() {
  if (document.hidden || checking || !link || !!link.merge !== !!S?.me) return;
  checking = true;
  try {
    const r = await api('login/check', { secret: link.secret });
    if (r.expired) { link = null; store.set('wp_login', ''); if ($('dlink').open) await openLink(wishAfter); }
    if (r.token) {
      token = r.token; store.set('wp_token', token); link = null; store.set('wp_login', ''); clearInterval(linkT);
      const film = wishAfter, merged = !!S?.me; wishAfter = null; $('dlink').close();
      if (film) await api('wish', { film, on: true }).catch(() => {});
      await start(); toast(merged ? 'Account uniti: da ora sei la stessa persona su Discord e Telegram.' : `Dispositivo collegato: ciao ${S.me.name}!`);
    }
  } catch { /* si riprova al giro dopo */ } finally { checking = false; }
}
$('dlink').addEventListener('close', () => clearInterval(linkT));
document.addEventListener('visibilitychange', () => { if (alive()) checkLink(); });
for (const b of document.querySelectorAll('[data-link]')) b.onclick = () => openLink();
$('join').onclick = () => openLink();
$('bno').onclick = () => { store.set('wp_unisci', 'no'); draw(); };
$('leave').onclick = () => { if (!confirm('Scollegare questo dispositivo? Le tue scelte e le tue risposte restano salvate.')) return; token = ''; store.set('wp_token', ''); start(); };

// ---- Avvio ----
function route() {
  const m = location.hash.match(/^#(film|io)=([0-9a-f]{40})$/);
  if (m) {
    token = m[2]; store.set('wp_token', token);
    history.replaceState(null, '', location.pathname + location.search + (m[1] === 'film' ? '#film' : '#calendario'));
    if (S) return start();
  }
  const film = location.hash === '#film', seen = location.hash === '#visti', id = +(location.hash.match(/^#scheda=(-?\d+)$/)?.[1] || 0);
  const now = id ? 'scheda' : film ? 'film' : seen ? 'visti' : 'calendario', was = ['calendario', 'film', 'visti'].find((x) => !$(x).hidden);
  if (id && was && S) back = { from: was, y: scrollY };
  for (const x of ['calendario', 'film', 'visti', 'scheda']) $(x).hidden = x !== now;
  if (id) { $('sheet').replaceChildren(); scrollTo(0, 0); if (S) loadSheet(id); } else document.title = 'Arkanight WatchParty';
  // Tornando da una scheda si ritrova l'elenco dov'era, senza ricaricarlo.
  const kept = !id && back?.from === now ? back : null; if (!id) back = null;
  for (const a of document.querySelectorAll('[data-nav]')) a.toggleAttribute('aria-current', a.dataset.nav === (film || id ? 'film' : seen ? 'visti' : location.hash === '#mese' ? 'mese' : 'calendario'));
  if (kept && $(now).querySelector('.film, .row')) { fitTitle(); requestAnimationFrame(() => scrollTo(0, kept.y)); return; }
  if (film && S) loadFilms();
  if (seen && S) loadSeen();
  if (location.hash === '#mese') $('mese').scrollIntoView();
  if (now === 'calendario') fitTitle();
  if (location.hash === '#calendario') scrollTo(0, 0);
}
async function start() {
  try { S = await api('state'); } catch (e) { $('banner').hidden = false; bannerText(e.message); return; }
  const id = +new URLSearchParams(location.search).get('serata');
  const p = all().find((x) => x.id === id) || S.parties.find((x) => !x.off && x.ends > S.now);
  sel ??= p?.id ?? null; month ||= (p?.date || S.today).slice(0, 7);
  draw(); route(); drawTop();
  if (alive()) checkLink();
  // Dal bot: ?modifica=12 apre subito la finestra
  const edit = +new URLSearchParams(location.search).get('modifica'), q = edit && all().find((x) => x.id === edit);
  if (edit) history.replaceState(null, '', location.pathname + location.hash);
  if (q?.edit) { select(q.id); openEdit(q); } else if (edit && S.me) toast('Questa serata non si può più modificare.');
}
addEventListener('hashchange', route);
document.addEventListener('visibilitychange', async () => { if (!document.hidden && S && !document.querySelector('dialog[open]')) { try { S = await api('state'); draw(); } catch { /* resta quanto già mostrato */ } } });
route(); start();
