import { UserError, json, cut } from './util.js';
import { TBD, addDays, local } from './time.js';
import { personByToken, logError } from './db.js';
import { catalog, factLine, fillDetails, filmFacts, filmSheet, getFilm, importStep, isShow, popular, queueImport, searchAll, setWish, wishers, wishPeople, findPeople } from './films.js';
import { openPoll, closePoll, vote } from './polls.js';
import { archive, rate } from './archive.js';
import { checkLogin, missing, openLogin } from './login.js';
import { editParty } from './edit.js';
import { answer, between, cancelParty, createIdea, createParty, duration, ideas, isIdea, loadParty, moveParty, refreshCards, rhythm } from './parties.js';

/** I nomi di chi è interessato li vede solo chi ha collegato il dispositivo; gli ospiti vedono il numero. */
const filmOut = (f, me) => f && { names: me && f.names ? f.names : null, id: f.id, title: f.title, year: f.year, runtime: f.runtime, director: f.director, actor1: f.actor1, actor2: f.actor2, poster: f.poster, n: f.n, mine: !!f.mine, ready: f.ready !== 0, kind: f.kind || 'film', seasons: f.seasons, episodes: f.episodes, over: !!f.over };

export async function handleApi(app, req, url) {
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
    const me = await personByToken(app, token);
    const path = url.pathname.slice(5), body = req.method === 'POST' ? await req.json().catch(() => ({})) : null;
    const need = () => { if (!me) throw new UserError('Per farlo collega prima questo dispositivo: tocca "Collega questo dispositivo".'); return me; };

    if (path === 'state') return json(await state(app, me));
    if (path === 'archive') return json(await archive(app, me, +url.searchParams.get('year')));
    if (path === 'film') { need(); return json({ film: filmOut(await getFilm(app, +url.searchParams.get('id'), { fresh: true })) }); }
    if (path === 'scheda') return json({ film: await sheet(app, me, +url.searchParams.get('id')) });
    if (path === 'films') return json(await films(app, me, url.searchParams));
    if (req.method !== 'POST') return json({ error: 'Pagina non trovata.' }, 404);
    if (path === 'login') return json(await openLogin(app, body.merge ? need() : null));
    if (path === 'login/check') return json(await checkLogin(app, body.secret));
    if (path === 'wish') { const r = await setWish(app, need(), +body.film, !!body.on); return json({ film: filmOut({ ...r.film, names: r.names, n: r.n, mine: r.on, ready: 1 }, me) }); }
    if (path === 'rsvp') { const p = await answer(app, +body.party, need(), body.answer); app.wait(refreshCards(app, p)); return json(await state(app, me)); }
    if (path === 'hide') {
      if (body.on) await app.run(`INSERT OR IGNORE INTO hidden(person_id,party_id) SELECT ?, id FROM parties WHERE id=?`, need().id, +body.party || 0);
      else await app.run(`DELETE FROM hidden WHERE person_id=? AND party_id=?`, need().id, +body.party || 0);
      return json(await state(app, me));
    }
    if (path === 'party') {
      const r = body.noday ? await createIdea(app, { filmId: +body.film || null, title: body.title, kind: body.kind, note: body.note, person: need() }) : await createParty(app, { filmId: +body.film || null, title: body.title, kind: body.kind, date: body.date, time: body.tbd ? TBD : body.time, note: body.note, person: need(), rep: body.rep });
      return json({ ...(await state(app, me)), created: r.party.id, sent: r.sent !== false, existed: !!r.existed, near: r.near?.title });
    }
    if (path === 'move') { await moveParty(app, +body.party, { date: body.date, time: body.tbd ? TBD : body.time }, need()); return json(await state(app, me)); }
    if (path === 'edit') {
      const r = await editParty(app, +body.party, { filmId: +body.film || null, title: body.title, kind: body.kind, noday: !!body.noday, date: body.date, time: body.tbd ? TBD : body.time, note: body.note, rep: body.rep }, need());
      return json({ ...(await state(app, me)), changed: r.changed, told: r.told });
    }
    if (path === 'cancel') { const p = await cancelParty(app, +body.party, need(), { stop: !!body.stop }); return json({ ...(await state(app, me)), next: p.next?.id }); }
    if (path === 'poll') {
      const r = await openPoll(app, { partyId: +body.party || null, filmId: +body.film || null, title: body.title, kind: body.kind, note: body.note, hours: body.hours, person: need(),
        options: (Array.isArray(body.options) ? body.options : []).map((o) => ({ date: o.date, time: o.time || TBD })) });
      return json({ ...(await state(app, me)), created: r.party.id, sent: r.sent !== false, existed: !!r.existed });
    }
    if (path === 'vote') { const v = await vote(app, +body.option, need()); app.wait(refreshCards(app, v.party)); return json(await state(app, me)); }
    if (path === 'poll/close') { const p = await closePoll(app, +body.party, need()); return json({ ...(await state(app, me)), decided: p.status === 'on' }); }
    if (path === 'rate') { await rate(app, +body.party, need(), +body.stars); return json(await archive(app, me, +body.year)); }
    if (path === 'import') return json({ queued: await queueImport(app, need(), body.items) });
    if (path === 'import/step') {
      const s = await importStep(app, need().id);
      const details = s.pending ? 1 : await fillDetails(app, 6);
      return json({ pending: s.pending, failed: JSON.parse(s.failed), details });
    }
    return json({ error: 'Pagina non trovata.' }, 404);
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    await logError(app, 'sito', e);
    return json({ error: 'Qualcosa è andato storto. Riprova tra poco.' }, 500);
  }
}

/** Chi non ha il link personale vede il programma, ma non i nomi. */
async function state(app, me) {
  const [list, props] = await Promise.all([between(app, app.now - 62 * 86400, app.now + 366 * 86400), ideas(app)]);
  const rs = await app.all(`SELECT r.party_id, r.person_id, r.answer, p.name FROM rsvps r JOIN people p ON p.id=r.person_id JOIN parties x ON x.id=r.party_id WHERE x.starts > ? OR x.status='idea' ORDER BY p.name`, app.now - 62 * 86400);
  const by = Map.groupBy(rs, (r) => r.party_id);
  const os = await app.all(`SELECT o.id, o.party_id, o.starts, o.tbd, v.person_id, pe.name FROM options o JOIN parties p ON p.id=o.party_id AND p.status='idea' AND p.poll_end IS NOT NULL
    LEFT JOIN votes v ON v.option_id=o.id LEFT JOIN people pe ON pe.id=v.person_id ORDER BY o.starts, pe.name`);
  const away = new Set(me ? (await app.all(`SELECT party_id FROM hidden WHERE person_id=?`, me.id)).map((r) => r.party_id) : []);
  const polls = Map.groupBy(os, (o) => o.party_id);
  const optionsOf = (id) => [...Map.groupBy(polls.get(id) || [], (o) => o.id).values()].map((v) => {
    const l = local(v[0].starts, app.tz), who = v.filter((x) => x.person_id);
    return { id: v[0].id, date: l.date, time: v[0].tbd ? null : l.time, n: who.length, mine: !!me && who.some((x) => x.person_id === me.id), names: me ? who.map((x) => x.name) : null };
  });
  const view = (p) => {
    const a = by.get(p.id) || [], idea = isIdea(p), l = idea ? {} : local(p.starts, app.tz);
    return {
      id: p.id, title: p.title, base: p.base, rep: { days: p.rep_days, ep: p.ep, n: p.ep_n, last: p.ep_last }, starts: p.starts, ends: p.starts + duration(p), date: l.date || null, time: p.tbd ? null : l.time, tbd: !!p.tbd, idea, hidden: idea && away.has(p.id), note: p.note, off: p.status === 'off',
      film: filmOut(p.film), poster: p.film?.poster || p.poster, kind: p.kind, host: me ? p.hostname : null, edit: !!me && p.status !== 'off' && (idea || p.starts > app.now) && (!!me.admin || p.host === me.id),
      rhythm: rhythm(app, p) || null, poll: p.poll_end ? { ...(({ date, time }) => ({ date, time }))(local(p.poll_end, app.tz)), open: p.poll_end > app.now, options: optionsOf(p.id) } : null,
      mine: me ? a.find((r) => r.person_id === me.id)?.answer || null : null,
      count: { yes: a.filter((r) => r.answer === 'yes').length, maybe: a.filter((r) => r.answer === 'maybe').length },
      names: me ? { yes: a.filter((r) => r.answer === 'yes').map((r) => r.name), maybe: a.filter((r) => r.answer === 'maybe').map((r) => r.name) } : null,
    };
  };
  return {
    now: app.now, tz: app.tz, today: local(app.now, app.tz).date,
    me: me && { name: me.name, admin: !!me.admin, other: missing(app, me), letterboxd: me.lb, diaryError: me.lb_error },
    parties: list.filter((p) => p.status === 'on' || p.starts > app.now).map(view), ideas: props.map(view),
  };
}

/** La pagina di un titolo: la possono leggere tutti, i nomi solo chi è del gruppo. */
async function sheet(app, me, id) {
  const [f, who, mine] = await Promise.all([filmSheet(app, id), wishers(app, [id]), me && app.one(`SELECT 1 x FROM wishes WHERE film_id=? AND person_id=?`, id, me.id)]);
  const names = who.get(id) || [];
  return { ...filmOut({ ...f, n: names.length, names, mine, ready: 1 }, me), original: f.original, genres: f.genres, cast: f.cast, plot: f.plot, english: !!f.english, trailer: f.trailer || null, partial: !!f.partial };
}

const KIND = { film: 'film', serie: 'serie tv', anime: 'anime' };
async function films(app, me, sp) {
  const kind = KIND[sp.get('tipo')] || '';
  const tab = sp.get('tab') || 'gruppo', q = cut((sp.get('q') || '').trim(), 80), page = Math.min(50, Math.max(0, +sp.get('page') || 0));
  if (tab === 'gruppo' || tab === 'miei') {
    if (tab === 'miei' && !me) return { films: [], total: 0, more: false };
    // Filtrare per persona equivale a vedere i nomi: solo per chi ha collegato il dispositivo.
    const people = tab === 'gruppo' && me ? await wishPeople(app, kind) : [], want = new Set((sp.get('chi') || '').split(',').map(Number));
    const who = people.filter((p) => want.has(p.id)).map((p) => p.id); // chi non c'è più si ignora
    const also = findPeople(people, q).map((p) => p.id);
    const { rows, total } = await catalog(app, { q, also, page, size: 40, person: me?.id || 0, mine: tab === 'miei', kind, who, all: sp.get('tutti') === '1' });
    return { films: rows.map((f) => filmOut(f, me)), people: people.map((p) => ({ ...p, me: p.id === me.id })), who, found: also, total, more: (page + 1) * 40 < total };
  }
  const { list, more } = q ? { list: await searchAll(app, q, { kind }), more: false } : await popular(app, page + 1, kind);
  const js = JSON.stringify(list.map((f) => f.id));
  const known = await app.all(`SELECT f.*, (SELECT COUNT(*) FROM wishes WHERE film_id=f.id) n, EXISTS(SELECT 1 FROM wishes WHERE film_id=f.id AND person_id=?) mine
    FROM films f WHERE f.id IN (SELECT value FROM json_each(?))`, me?.id || 0, js);
  const who = me ? await wishers(app, known.map((k) => k.id)) : new Map();
  const map = new Map(known.map((k) => [k.id, { ...k, names: who.get(k.id) || [] }]));
  return { films: list.map((f) => filmOut(map.get(f.id) || { ...f, n: 0, ready: 0 }, me)), more };
}

// ---- Calendario abbonabile ----

const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const icsTime = (ts) => new Date(ts * 1000).toISOString().replace(/[-:]|\.\d{3}/g, '');
function fold(line) {
  const enc = new TextEncoder(); let out = '', len = 0;
  for (const ch of line) { const n = enc.encode(ch).length; if (len + n > 73) { out += '\r\n '; len = 1; } out += ch; len += n; }
  return out;
}

export async function calendarFeed(app) {
  const list = await between(app, app.now - 62 * 86400, app.now + 366 * 86400);
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Arkanight WatchParty//IT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Arkanight WatchParty', `X-WR-TIMEZONE:${app.tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const p of list) {
    const f = p.film && filmFacts(p.film), day = local(p.starts, app.tz).date;
    L.push('BEGIN:VEVENT', `UID:serata-${p.id}@arkanight-watchparty`, `DTSTAMP:${icsTime(p.changed)}`, `LAST-MODIFIED:${icsTime(p.changed)}`, `SEQUENCE:${p.seq}`,
      ...(p.tbd ? [`DTSTART;VALUE=DATE:${day.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDays(day, 1).replace(/-/g, '')}`] : [`DTSTART:${icsTime(p.starts)}`, `DTEND:${icsTime(p.starts + duration(p))}`]),
      `SUMMARY:${icsText((p.status === 'on' ? '' : 'ANNULLATA: ') + p.title + (p.tbd ? ' (ora da decidere)' : ''))}`,
      `DESCRIPTION:${icsText(['Gli orari sono indicativi e possono subire variazioni.', p.rep_days && `Si ripete ${rhythm(app, p)}`, f && (isShow(p.film) ? factLine(p.film) : `Durata: ${f.durata}\nRegia: ${f.regia}\nCon: ${f.attori}`), p.note, app.base && `${app.base}/?serata=${p.id}`].filter(Boolean).join('\n'))}`,
      `STATUS:${p.status === 'on' ? 'CONFIRMED' : 'CANCELLED'}`);
    if (p.status === 'on' && !p.tbd) L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT30M', `DESCRIPTION:${icsText(p.title)}`, 'END:VALARM');
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return new Response(L.map(fold).join('\r\n') + '\r\n', { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'max-age=300' } });
}
