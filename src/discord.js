import { UserError, json, md, cut, plural } from './util.js';
import { TBD, dayLong, parseWhen, validTime } from './time.js';
import { personFor, setNickname, logError } from './db.js';
import { SHOWS, catalog, factLine, filmName, isShow, resolveFilm, searchAll, searchShows, setWish, whoLine } from './films.js';
import { checkNick, cleanNick, syncDiary } from './letterboxd.js';
import { answer, cancelParty, createParty, dayChoices, dcCard, editable, loadParty, moveParty, refreshCards, TIMES, upcoming, when } from './parties.js';
import { dc } from './net.js';
import { openPoll, parseOptions, vote } from './polls.js';
import { rankingText, rate, rateDc } from './archive.js';
import { editParty, editText } from './edit.js';
import { approveLogin, confirmMerge, mergeAsk, readMerge } from './login.js';

const S = 3; // opzione di testo
const film = { type: S, name: 'film', description: 'Film, serie o anime: titolo, oppure link di Letterboxd, IMDb o TMDB', required: true, autocomplete: true };
const giorno = { type: S, name: 'giorno', description: 'Scegli o scrivi: domani, sabato, 27/12', required: true, autocomplete: true };
const ora = { type: S, name: 'ora', description: 'Per esempio 21:30. Lasciala vuota se è ancora da decidere', autocomplete: true };
const serata = { type: S, name: 'serata', description: 'Quale serata', required: true, autocomplete: true };
export const COMMANDS = [
  { name: 'serata', description: 'Organizza una serata e avvisa tutti', options: [film, giorno, ora, { type: S, name: 'note', description: 'Facoltativo: piattaforma, lingua, cosa portare', max_length: 300 }] },
  { name: 'serate', description: 'Le prossime serate in programma' },
  { name: 'film', description: 'Il catalogo di film, serie e anime che il gruppo vuole vedere', options: [{ type: S, name: 'cerca', description: 'Titolo, regista o attore' }] },
  { name: 'aggiungi', description: 'Aggiungi un film, una serie o un anime a quelli che vuoi vedere', options: [film] },
  { name: 'scegli', description: 'Apri la pagina dove scegli film, serie e anime toccando le locandine' },
  { name: 'calendario', description: 'Apri il calendario delle serate' },
  { name: 'entra', description: 'Collega al sito un telefono o un PC, col codice che vedi sulla pagina', options: [{ type: S, name: 'codice', description: 'Il codice che vedi sulla pagina', required: true, max_length: 12 }] },
  { name: 'letterboxd', description: 'Collega il tuo profilo Letterboxd (solo nickname)', options: [{ type: S, name: 'nickname', description: 'Il tuo nickname su Letterboxd', required: true }] },
  { name: 'sposta', description: 'Cambia giorno o ora di una tua serata: quello che lasci vuoto resta uguale', options: [serata, { ...giorno, required: false }, { ...ora, description: 'Per esempio 21:30, oppure "Ora da decidere"' }] },
  { name: 'modifica', description: 'Modifica una tua serata: quello che lasci vuoto resta uguale', options: [serata, { ...film, required: false }, { ...giorno, required: false }, { ...ora, description: 'Per esempio 21:30, oppure "Ora da decidere"' },
    { type: S, name: 'note', description: 'Le nuove note; scrivi - per toglierle', max_length: 300 }, { type: 4, name: 'episodio', description: 'Per le serie: da quale episodio', min_value: 1 }, { type: 4, name: 'per_volta', description: 'Per le serie: quanti episodi', min_value: 1, max_value: 24 }] },
  { name: 'annulla', description: 'Annulla una tua serata', options: [serata, { type: 5, name: 'tutta_la_serie', description: 'Per le serie a puntate: ferma anche le prossime' }] },
  { name: 'vota', description: 'Fai votare la data al gruppo', options: [film, { type: S, name: 'date', description: 'Da 2 a 5 giorni: venerdì 21:30, sabato 21:00, domenica', required: true, max_length: 200 }, { type: 4, name: 'ore', description: 'Per quante ore si vota (24 se lo lasci vuoto)', choices: [6, 12, 24, 48, 72].map((n) => ({ name: `${n} ore`, value: n })) }] },
  { name: 'serie', description: 'Una serata che si ripete, con gli episodi che avanzano da soli', options: [
    { type: S, name: 'titolo', description: "Scrivi e scegli dall'elenco, per esempio Black Clover", required: true, max_length: 100, autocomplete: true },
    { type: S, name: 'tipo', description: 'Serve solo se il titolo non è nell\'elenco', choices: [{ name: 'Serie TV', value: 'serie tv' }, { name: 'Anime', value: 'anime' }] },
    { ...giorno, description: 'Il primo appuntamento' }, { ...ora },
    { type: 4, name: 'ogni', description: 'Ogni quanto si ripete (una settimana se lo lasci vuoto)', choices: [{ name: 'Ogni settimana', value: 7 }, { name: 'Ogni due settimane', value: 14 }, { name: 'Ogni giorno', value: 1 }] },
    { type: 4, name: 'episodio', description: 'Da quale episodio partite', min_value: 1 }, { type: 4, name: 'per_volta', description: 'Quanti episodi per serata', min_value: 1, max_value: 24 }, { type: 4, name: 'ultimo', description: "L'ultimo episodio: poi la serie si ferma", min_value: 1 },
  ].sort((a, b) => !!b.required - !!a.required) },
  { name: 'classifica', description: "Il vostro anno: film più amati, chi organizza, ore insieme" },
].map((c) => ({ type: 1, ...c }));

const hex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
async function verified(req, body, publicKey) {
  const sig = req.headers.get('x-signature-ed25519'), ts = req.headers.get('x-signature-timestamp');
  if (!sig || !ts || !publicKey) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hex(publicKey), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, hex(sig), new TextEncoder().encode(ts + body));
  } catch { return false; }
}

const say = (content, extra = {}) => ({ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] }, ...extra } });
const linkBtn = (label, url) => ({ components: [{ type: 1, components: [{ type: 2, style: 5, label, url }] }] });

export async function handleDiscord(app, req) {
  const body = await req.text();
  if (!(await verified(req, body, app.cfg.dc_key))) return new Response('firma non valida', { status: 401 });
  const i = JSON.parse(body);
  if (i.type === 1) return json({ type: 1 });
  if (!app.cfg.dc_guild || i.guild_id !== app.cfg.dc_guild) return json(i.type === 4 ? { type: 8, data: { choices: [] } } : say('Questo bot funziona solo nel server in cui è stato configurato.'));
  try {
    if (i.type === 4) return json({ type: 8, data: { choices: await suggest(app, i) } });
    const person = await person4(app, i);
    return json(await (i.type === 2 ? command(app, i, person) : component(app, i, person)));
  } catch (e) {
    if (i.type === 4) return json({ type: 8, data: { choices: [] } });
    if (!(e instanceof UserError)) await logError(app, 'comando Discord', e);
    return json(say(e instanceof UserError ? e.message : 'Qualcosa è andato storto. Riprova tra poco.'));
  }
}

const opts = (i) => Object.fromEntries((i.data.options || []).map((o) => [o.name, o.value]));

async function person4(app, i) {
  const u = i.member.user;
  return personFor(app, 'dc', u.id, i.member.nick || u.global_name || u.username, (BigInt(i.member.permissions || 0) & 0x28n) !== 0n);
}

async function suggest(app, i) {
  const f = i.data.options.find((o) => o.focused), v = String(f.value || '').trim();
  if (f.name === 'giorno') {
    const days = dayChoices(app, 60).map((d, k) => ({ name: (k === 0 ? 'Oggi, ' : k === 1 ? 'Domani, ' : '') + dayLong(d), value: d }));
    const hit = v ? days.filter((d) => d.name.toLowerCase().includes(v.toLowerCase())) : days;
    if (hit.length) return hit.slice(0, 25);
    const p = parseWhen(v, app.now, app.tz).date;
    return p ? [{ name: dayLong(p), value: p }] : [];
  }
  if (f.name === 'ora') {
    const t = readTime(v), hit = TIMES.filter((x) => x.startsWith(v));
    const list = [...new Set([...(t ? [t] : []), ...hit])].map((x) => ({ name: x, value: x }));
    if (!t && 'ora da decidere'.includes(v.toLowerCase())) list.push({ name: 'Ora da decidere', value: TBD });
    return list;
  }
  if (f.name === 'serata') {
    const list = await editable(app, await person4(app, i));
    return list.filter((p) => p.title.toLowerCase().includes(v.toLowerCase())).map((p) => ({ name: cut(`${p.title}, ${when(app, p)}`, 100), value: String(p.id) })).slice(0, 25);
  }
  if (/^https?:/.test(v)) return [{ name: 'Usa questo link', value: v.slice(0, 100) }];
  const only = f.name === 'titolo'; // /serie: niente film
  const [mine, web] = await Promise.all([
    catalog(app, { q: v, size: only ? 40 : 10 }).then((c) => c.rows.filter((x) => !only || isShow(x)).slice(0, 10)),
    v.length > 1 ? (only ? searchShows : searchAll)(app, v, { timeout: 2000, raw: true }).catch(() => []) : [],
  ]);
  const seen = new Set(mine.map((x) => x.id));
  return [...mine.map((x) => ({ name: cut(`${filmName(x)}, lo ${x.n === 1 ? 'vuole 1' : `vogliono in ${x.n}`}`, 100), value: `id:${x.id}` })),
    ...web.filter((x) => !seen.has(x.id)).map((x) => ({ name: cut(filmName(x), 100), value: `id:${x.id}` }))].slice(0, 25);
}

function readTime(v) {
  const m = String(v).trim().match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
  const t = m && `${m[1].padStart(2, '0')}:${m[2] || '00'}`;
  return t && validTime(t) ? t : null;
}
function readDay(app, v) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : parseWhen(v, app.now, app.tz).date;
  if (!d) throw new UserError('Non capisco il giorno. Scegline uno dall\'elenco, oppure scrivi "domani" o "27/12".');
  return d;
}
function needTime(v) {
  if (!v || v === TBD) return TBD;
  const t = readTime(v);
  if (!t) throw new UserError("Non capisco l'ora: scrivila come 21:30.");
  return t;
}

/** Risponde subito "sto pensando" e completa dopo: Discord aspetta solo 3 secondi. */
function later(app, i, job) {
  app.wait((async () => {
    let msg;
    try { msg = await job(); } catch (e) {
      if (!(e instanceof UserError)) await logError(app, 'comando Discord', e);
      msg = { content: e instanceof UserError ? e.message : 'Qualcosa è andato storto. Riprova tra poco.' };
    }
    await dc(app, 'PATCH', `/webhooks/${i.application_id}/${i.token}/messages/@original`, { allowed_mentions: { parse: [] }, ...msg }).catch((e) => logError(app, 'risposta Discord', e));
  })());
  return { type: 5, data: { flags: 64 } };
}

async function oneFilm(app, text) {
  const r = await resolveFilm(app, text);
  if (r.id) return r.id;
  throw new UserError(`Ci sono più titoli possibili: ${r.options.map(filmName).join(', ')}.\nRipeti il comando e scegli quello giusto dall'elenco che compare mentre scrivi.`);
}

export function createdText(app, r) {
  if (r.existed) return 'Questa serata era già in programma.';
  let t = `Fatto: ${r.party.title}, ${when(app, r.party)}.`;
  t += r.sent ? ' Ho avvisato il gruppo.' : " La serata è salvata, ma l'annuncio non è partito: controlla la pagina di configurazione.";
  if (r.party.tbd) t += "\nQuando sapete l'ora, fissala con /sposta";
  if (r.near) t += `\nAttenzione: quasi alla stessa ora c'è anche ${r.near.title}.`;
  return t;
}

async function command(app, i, person) {
  const o = opts(i);
  switch (i.data.name) {
    case 'serata': {
      const date = readDay(app, o.giorno), time = needTime(o.ora);
      return later(app, i, async () => ({ content: createdText(app, await createParty(app, { filmId: await oneFilm(app, o.film), date, time, note: o.note, person })) }));
    }
    case 'serate': {
      const list = await upcoming(app, 10);
      if (!list.length) return say('Nessuna serata in programma. Creane una con /serata');
      return { type: 4, data: { embeds: [{ title: 'Prossime serate', color: 0xff9eb5, ...(app.base ? { url: app.base } : {}),
        description: list.map((p) => `**${md(p.title)}**\n${p.tbd ? when(app, p) : `<t:${p.starts}:F> (<t:${p.starts}:R>)`}`).join('\n\n') }] } };
    }
    case 'film': return { type: 4, data: await filmPage(app, 0, (o.cerca || '').slice(0, 60)) };
    case 'aggiungi': return later(app, i, async () => {
      const r = await setWish(app, person, await oneFilm(app, o.film), true);
      return { content: `Aggiunto: **${md(filmName(r.film))}**\n${factLine(r.film, md)}.\n${r.n === 1 ? 'Per ora lo vuoi vedere solo tu' : whoLine(r.names, md)}.` };
    });
    case 'scegli': return say('Questo link è personale: non condividerlo.', linkBtn('Scegli cosa vedere', `${app.base}/#film=${person.token}`));
    case 'calendario': return say('Questo link è personale: con il tuo rispondi alle serate e ne crei di nuove.', linkBtn('Apri il calendario', `${app.base}/#io=${person.token}`));
    case 'entra': {
      const m = await readMerge(app, o.codice, person);
      if (!m) return say(md(await approveLogin(app, o.codice, person)));
      if (m.same) return say('Questi account sono già uniti.');
      return say(md(mergeAsk(m, person)), { components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Sì, sono miei: unisci', custom_id: `u:${m.code}` }] }] });
    }
    case 'letterboxd': {
      const nick = cleanNick(o.nickname);
      return later(app, i, async () => ({ content: await linkNickname(app, person, nick, 'dc') , ...linkBtn('Scegli cosa vedere', `${app.base}/#film=${(await person4(app, i)).token}`) }));
    }
    case 'sposta': {
      const date = o.giorno && readDay(app, o.giorno), time = o.ora && needTime(o.ora);
      if (!date && !time) throw new UserError('Indica il nuovo giorno, la nuova ora o entrambi.');
      return later(app, i, async () => {
        const p = await moveParty(app, partyId(o.serata), { date, time }, person);
        return { content: `Fatto: ${p.title} ora è ${when(app, p)}. Ho avvisato il gruppo.` };
      });
    }
    case 'modifica': {
      if (Object.keys(o).length < 2) throw new UserError('Indica almeno una cosa da cambiare: film, giorno, ora, note o episodi. Tutto il resto si modifica dal sito.');
      const date = o.giorno && readDay(app, o.giorno), time = o.ora && needTime(o.ora);
      return later(app, i, async () => {
        const id = partyId(o.serata), filmId = o.film ? await oneFilm(app, o.film) : null, was = await loadParty(app, id);
        const rep = o.episodio || o.per_volta ? { days: was.rep_days, ep: o.episodio || was.ep, n: o.per_volta || was.ep_n, last: filmId ? null : was.ep_last } : undefined;
        return { content: md(editText(app, await editParty(app, id, { filmId, date, time, note: o.note === '-' ? '' : o.note, rep }, person))) };
      });
    }
    case 'annulla': return later(app, i, async () => ({ content: cancelText(app, await cancelParty(app, partyId(o.serata), person, { stop: o.tutta_la_serie })) }));
    case 'vota': {
      const w = parseOptions(app, o.date);
      if (w.title) throw new UserError(`Non capisco "${w.title}". Scrivi i giorni separati da virgole: venerdì 21:30, sabato 21:00, domenica.`);
      return later(app, i, async () => ({ content: pollText(await openPoll(app, { filmId: await oneFilm(app, o.film), options: w.options, hours: o.ore, person })) }));
    }
    case 'serie': {
      const date = readDay(app, o.giorno), time = needTime(o.ora);
      return later(app, i, async () => ({ content: createdText(app, await createParty(app, { ...(/^id:-\d+$/.test(o.titolo) ? { filmId: +o.titolo.slice(3) } : { title: o.titolo, kind: SHOWS.includes(o.tipo) ? o.tipo : 'serie tv' }), date, time, person, rep: { days: o.ogni || 7, ep: o.episodio, n: o.per_volta, last: o.ultimo } })) }));
    }
    case 'classifica': return { type: 4, data: { embeds: [{ color: 0xffcf2e, description: (await rankingText(app, person, { b: (x) => `**${x}**`, e: md })).slice(0, 4000), ...(app.base ? { title: 'Classifica', url: `${app.base}/#visti` } : {}) }] } };
  }
  throw new UserError('Comando sconosciuto.');
}
export const pollText = (r) => (r.existed ? 'Questa votazione è già aperta.' : r.sent ? 'Votazione aperta: ho avvisato il gruppo.' : "La votazione è salvata, ma l'annuncio non è partito: controlla la pagina di configurazione.");
export function cancelText(app, p) {
  if (p.next) return `Saltata: ${p.title}. La prossima è ${when(app, p.next)}. Per fermare tutta la serie annullala dal sito.`;
  return `Annullata: ${p.title}. Ho avvisato il gruppo.`;
}
function partyId(v) {
  if (!/^\d+$/.test(v)) throw new UserError("Scegli la serata dall'elenco che compare mentre scrivi.");
  return +v;
}

/** Usato da entrambi i bot. */
export async function linkNickname(app, person, nick, platform) {
  const how = platform === 'tg' ? 'Per averla qui scrivimi /importa: basta mandarmi un file, una volta.' : 'Per averla qui apri il pulsante sotto e tocca "Importa da Letterboxd": si fa una volta.';
  const reachable = await checkNick(nick);
  const m = await setNickname(app, person, nick, platform);
  const id = m.merged ? m.id : person.id;
  if (reachable) await syncDiary(app, { id, lb: nick });
  let t = `Collegato al profilo Letterboxd ${nick}. I film che segni nel diario spariranno da soli dalla tua lista.`;
  if (m.merged) t += '\nHo riconosciuto anche il tuo altro account: ora Discord e Telegram condividono la tua lista.';
  if (!reachable) t += '\nIn questo momento Letterboxd non risponde: riproverò da solo.';
  t += '\n\nAttenzione: la tua watchlist NON arriva da sola, perché Letterboxd non permette ai bot di leggerla. ' + how + ' Se i film sono pochi, basta toccare le locandine.';
  return t;
}

const PAGE = 10;
async function filmPage(app, page, q) {
  const { rows, total } = await catalog(app, { q, page, size: PAGE });
  if (!rows.length) return { content: q ? `Niente nel catalogo corrisponde a "${md(q)}".` : 'Il catalogo è ancora vuoto. Ognuno può aggiungere film, serie e anime con /scegli o /aggiungi', embeds: [], components: [], allowed_mentions: { parse: [] } };
  const pages = Math.ceil(total / PAGE), key = cut(q, 60);
  return {
    content: '',
    embeds: [{
      title: q ? cut(`Ricerca: ${q}`, 200) : 'Cosa vogliamo vedere', color: 0xff9eb5,
      description: rows.map((f) => {
        return `**${md(filmName(f))}**\n${factLine(f, md)}\n${whoLine(f.names, md)}`;
      }).join('\n\n').slice(0, 4000),
      footer: { text: `Pagina ${page + 1} di ${pages}, ${plural(total, 'titolo', 'titoli')}. Dati: TMDB` },
    }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: 'w', placeholder: 'Voglio vederlo anch\'io', options: rows.map((f) => ({ label: cut(filmName(f), 100), value: String(f.id) })) }] },
      ...(pages > 1 ? [{ type: 1, components: [
        { type: 2, style: 2, label: 'Indietro', custom_id: `p:${page - 1}:${key}`, disabled: page === 0 },
        { type: 2, style: 2, label: 'Avanti', custom_id: `p:${page + 1}:${key}`, disabled: page >= pages - 1 },
      ] }] : []),
    ],
    allowed_mentions: { parse: [] },
  };
}

async function component(app, i, person) {
  const [kind, a, ...rest] = i.data.custom_id.split(':');
  if (kind === 'r') {
    const p = await answer(app, +a, person, rest[0]);
    app.wait(refreshCards(app, p, 'dc'));
    return { type: 7, data: dcCard(app, p) };
  }
  if (kind === 'o') {
    const v = await vote(app, +a, person);
    app.wait(refreshCards(app, v.party, 'dc'));
    return { type: 7, data: dcCard(app, v.party) };
  }
  if (kind === 'u') return { type: 7, data: { content: md(await confirmMerge(app, a, person)), components: [] } };
  if (kind === 'k') return { type: 7, data: await rateDc(app, await rate(app, +a, person, +rest[0])) };
  if (kind === 'p') return { type: 7, data: await filmPage(app, Math.max(0, +a), rest.join(':')) };
  if (kind === 'w') {
    const r = await setWish(app, person, +i.data.values[0]);
    return say(r.on ? `**${md(filmName(r.film))}** è nella tua lista. ${whoLine(r.names, md)}.` : `**${md(filmName(r.film))}** tolto dalla tua lista.`);
  }
  throw new UserError('Pulsante non più valido.');
}
