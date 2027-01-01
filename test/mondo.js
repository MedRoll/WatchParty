// Worker vero (workerd) con Discord, Telegram, TMDB e Letterboxd simulati.
import { Miniflare, Response } from 'miniflare';
import { webcrypto as c } from 'node:crypto';

const FILMS = {
  348: ['Alien', 'Alien', '1979-05-25', 117, ['Ridley Scott'], ['Sigourney Weaver', 'Tom Skerritt', 'John Hurt'], '/alien.jpg', 90],
  679: ['Aliens - Scontro finale', 'Aliens', '1986-07-18', 137, ['James Cameron'], ['Sigourney Weaver', 'Michael Biehn'], '/aliens.jpg', 60],
  496243: ['Parasite', '기생충', '2019-05-30', 133, ['Bong Joon-ho'], ['Song Kang-ho', 'Lee Sun-kyun'], '/parasite.jpg', 80],
  603: ['Matrix', 'The Matrix', '1999-03-31', 136, ['Lana Wachowski', 'Lilly Wachowski'], ['Keanu Reeves', 'Laurence Fishburne'], null, 95],
};
// Serie e anime: la seconda ha nomi solo in giapponese nella versione italiana, come capita su TMDB
const TV = {
  348: { name: 'Fargo', original_name: 'Fargo', first_air_date: '2014-04-15', genre_ids: [80], original_language: 'en', poster_path: '/fargo.jpg', popularity: 70, by: ['Noah Hawley'], cast: ['Billy Bob Thornton', 'Allison Tolman'], len: 53, s: 5, e: 51, status: 'Returning Series' },
  73223: { name: 'Black Clover', original_name: 'ブラッククローバー', first_air_date: '2017-10-03', genre_ids: [16, 10759], original_language: 'ja', poster_path: '/clover.jpg', popularity: 60, by: [], cast: ['梶原岳人', '島﨑信長'], en: ['Gakuto Kajiwara', 'Nobunaga Shimazaki'], len: 24, s: 4, e: 170, status: 'Returning Series' },
  30991: { name: 'カウボーイビバップ', original_name: 'カウボーイビバップ', enName: 'Cowboy Bebop', first_air_date: '1998-04-03', genre_ids: [16], original_language: 'ja', poster_path: '/bebop.jpg', popularity: 50, by: [], cast: ['Koichi Yamadera'], len: 25, s: 1, e: 26, status: 'Ended' },
};
const tv = (id, lang) => { const { by, cast, en, len, s, e, status, enName, ...t } = TV[id]; return { ...t, id: +id, name: (lang !== 'it-IT' && enName) || t.name }; };
const EN = { 679: 'Aliens', 603: 'The Matrix' };
const film = (id, lang) => { const f = FILMS[id]; return { id: +id, title: (lang !== 'it-IT' && EN[id]) || f[0], original_title: f[1], release_date: f[2], poster_path: f[6], popularity: f[7] }; };

// Trame: Matrix solo in inglese, Parasite per niente, come capita su TMDB
const PLOT = { 348: { 'it-IT': 'L\'equipaggio della Nostromo riceve un segnale da un pianeta sconosciuto e porta a bordo qualcosa che non doveva.' }, 603: { 'en-US': 'A hacker learns the truth about his reality.' }, '-73223': { 'it-IT': 'Asta e Yuno sognano di diventare Imperatore Magico.' } };
const more = (id, lang) => ({ overview: PLOT[id]?.[lang] || '', videos: { results: +id === 348 ? [{ site: 'YouTube', type: 'Clip', key: 'no', iso_639_1: 'it' }, { site: 'YouTube', type: 'Trailer', key: 'en1', iso_639_1: 'en' }, { site: 'YouTube', type: 'Trailer', key: 'it1', iso_639_1: 'it' }] : [] } });
const role = (n) => ({ 'Sigourney Weaver': 'Ripley', 'Tom Skerritt': 'Dallas' })[n];

export async function makeWorld({ vars = {} } = {}) {
  const calls = [], down = new Set(), members = { 1: 'creator', 2: 'member', 3: 'member' };
  let msg = 100, endpoint = null;
  const keys = await c.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const hex = (b) => Buffer.from(b).toString('hex'), pub = hex(await c.subtle.exportKey('raw', keys.publicKey));
  const J = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });

  async function outside(req) {
    const u = new URL(req.url), body = req.method === 'GET' ? null : await req.json().catch(() => null);
    const host = u.hostname, call = { host, method: req.method, path: u.pathname, body, lang: u.searchParams.get('language') };
    calls.push(call);
    if (down.has(host)) return J({ message: 'giù' }, 503);
    if (host === 'api.themoviedb.org') {
      if (world.stumble > 0) { world.stumble--; return J({}, 502); }
      const lang = u.searchParams.get('language');
      if (u.pathname.endsWith('/configuration')) return J({ images: {} });
      if (u.pathname.endsWith('/search/movie')) {
        const q = u.searchParams.get('query').toLowerCase(), y = u.searchParams.get('year');
        return J({ results: Object.keys(FILMS).map((id) => film(id, lang)).filter((f) => (f.title + '|' + f.original_title).toLowerCase().includes(q) && (!y || f.release_date.startsWith(y))) });
      }
      const isTv = (t, q) => [t.name, t.original_name, TV[t.id].enName].some((x) => x?.toLowerCase().includes(q));
      if (u.pathname.endsWith('/search/tv')) { const q = u.searchParams.get('query').toLowerCase(), y = u.searchParams.get('first_air_date_year'); return J({ results: Object.keys(TV).map((id) => tv(id, lang)).filter((t) => isTv(t, q) && (!y || t.first_air_date.startsWith(y))) }); }
      if (u.pathname.endsWith('/search/multi')) {
        const q = u.searchParams.get('query').toLowerCase();
        return J({ results: [...Object.keys(FILMS).map((id) => ({ ...film(id, lang), media_type: 'movie' })).filter((f) => (f.title + '|' + f.original_title).toLowerCase().includes(q)), ...Object.keys(TV).map((id) => ({ ...tv(id, lang), media_type: 'tv' })).filter((t) => isTv(t, q)), { id: 9, media_type: 'person', name: 'Persona ' + q }] });
      }
      if (u.pathname.endsWith('/discover/tv')) return J({ results: Object.keys(TV).map((id) => tv(id, lang)).filter((t) => (u.searchParams.get('with_original_language') === 'ja') === (t.original_language === 'ja')) });
      const show = u.pathname.match(/\/tv\/(\d+)$/)?.[1];
      if (show) { const t = TV[show]; return t ? J({ ...tv(show, lang), ...more('-' + show, lang), genre_ids: undefined, genres: t.genre_ids.map((id) => ({ id, name: { 16: 'Animazione', 80: 'Crime' }[id] })), created_by: t.by.map((name) => ({ name })), episode_run_time: [], last_episode_to_air: { runtime: t.len }, number_of_seasons: t.s, number_of_episodes: t.e, status: t.status, credits: { cast: ((lang !== 'it-IT' && t.en) || t.cast).map((name, order) => ({ name, order })) } }) : J({}, 404); }
      if (u.pathname.endsWith('/discover/movie')) return J({ results: Object.keys(FILMS).map((id) => film(id, lang)) });
      if (u.pathname.includes('/find/')) return J({ movie_results: [film(348)] });
      const id = u.pathname.split('/').pop(), f = FILMS[id];
      if (!f) return J({}, 404);
      return J({ ...film(id, lang), ...more(id, lang), genres: [{ id: 27, name: 'Horror' }], runtime: f[3], credits: { crew: f[4].map((name) => ({ job: 'Director', name })), cast: f[5].map((name, order) => ({ name, order, character: role(name) })).reverse() } });
    }
    if (host === 'letterboxd.com') {
      if (u.pathname.startsWith('/nessuno')) return new Response('no', { status: 404 });
      return new Response(`<rss><channel><item><letterboxd:watchedDate>2026-10-2${world.diary}</letterboxd:watchedDate><tmdb:movieId>${world.diary ? 348 : 9}</tmdb:movieId></item></channel></rss>`);
    }
    if (host === 'api.telegram.org') {
      const m = u.pathname.split('/').pop();
      if (u.pathname.startsWith('/file/')) return new Response(world.files[m]);
      if (m === 'getFile') return J({ ok: true, result: { file_id: body.file_id, file_path: 'documents/' + body.file_id } });
      if (m === 'getMe') return J({ ok: true, result: { username: 'provabot' } });
      if (m === 'getChatMember') return members[body.user_id] ? J({ ok: true, result: { status: members[body.user_id] } }) : J({ ok: true, result: { status: 'left' } });
      const sent = { message_id: ++msg, date: 1, chat: { id: body?.chat_id } }; // come le risposte vere
      if (m === 'sendPhoto') return J({ ok: true, result: { ...sent, caption: 'x', photo: [{ file_id: 'a', width: 90, height: 135 }, { file_id: 'b', width: 342, height: 513 }] } });
      return J({ ok: true, result: { ...sent, text: 'x' } });
    }
    if (host === 'discord.com') {
      const p = u.pathname.replace('/api/v10', '');
      if (p === '/applications/@me') { if (body) { endpoint = body.interactions_endpoint_url; } return J({ id: '900', name: 'Prova', verify_key: pub, flags: (world.flags |= body?.flags || 0), interactions_endpoint_url: endpoint }); }
      if (p === '/users/@me/guilds') return J([{ id: '70000', name: 'Amici' }]);
      if (p.endsWith('/channels')) return J([{ id: '80000', name: 'annunci', type: 0, position: 1 }, { id: '81000', name: 'Cinema', type: 2, position: 2 }, { id: '82000', name: 'proposte-watchparty', type: 15, position: 3 }]);
      if (p === '/channels/80000' && !body) return J({ id: '80000', type: 0 });
      if (p === '/channels/82000' && !body) return J({ id: '82000', type: 15, flags: 16, available_tags: [{ id: '1', name: 'film' }, { id: '2', name: 'serie tv' }, { id: '3', name: 'anime' }, { id: '4', name: 'manga' }, { id: '5', name: 'altro' }] });
      if (p.endsWith('/threads/active')) return J({ threads: world.threads.map(({ msg, ...t }) => t) });
      if (p.includes('/threads/archived/')) return J({ threads: world.old.map(({ msg, ...t }) => t) });
      const ids = p.match(/^\/channels\/(\d+)(?:\/messages\/(\d+))?/) || [];
      if (world.gone.has(ids[1])) return J({ message: 'Unknown Channel' }, 404);
      if (world.gone.has(ids[2])) return J({ message: 'Unknown Message' }, 404);
      const re = p.match(/\/messages\/(\d+)\/reactions\/(.+)$/);
      if (re) return J((world.reactions[re[1]]?.[decodeURIComponent(re[2])] || []).map((id) => ({ id: String(id), username: 'reatt' + id, global_name: 'Reatt ' + id })));
      const mid = p.match(/\/messages\/(\d+)$/)?.[1], rx = Object.entries(world.reactions[mid] || {}).map(([name, l]) => ({ count: l.length, emoji: { id: null, name } }));
      const post = call.method === 'GET' && world.threads.find((t) => p === `/channels/${t.id}/messages/${t.id}`);
      if (post) return post.msg ? J({ ...post.msg, reactions: rx }) : J({ message: 'Unknown Message' }, 404);
      if (call.method === 'GET' && mid) return J({ id: mid, content: 'x', author: { id: '900' }, reactions: rx });
      if (p === '/channels/82000/threads') { const id = String(++msg); return J({ id, message: { id } }); }
      if (world.archived && call.method === 'PATCH' && p.includes('/messages/')) { return J({ message: 'Thread is archived', code: 50083 }, 400); }
      if (body?.archived === false) world.archived = false;
      if (p.endsWith('/roles')) return J([{ id: '70000', name: '@everyone' }, { id: '71000', name: 'Cinefili' }]);
      return J({ id: String(++msg) });
    }
    return J({}, 500);
  }

  const mf = new Miniflare({
    modules: true, scriptPath: 'dist/index.js', compatibilityDate: '2026-07-30', d1Databases: ['DB'],
    bindings: { TIMEZONE: 'Europe/Rome', ADMIN_KEY: 'chiave-di-prova', TMDB_TOKEN: 'tok', DISCORD_TOKEN: 'd', TELEGRAM_TOKEN: 't', ...vars }, outboundService: outside,
  });
  const base = 'https://wp.test', db = await mf.getD1Database('DB');
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const world = {
    mf, db, calls, down, diary: 0, threads: [], old: [], gone: new Set(), files: {}, stumble: 0, flags: 0, reactions: {},
    /** Un post scritto a mano nel forum, `ago` secondi fa. */
    addPost(name, content, tag, { ago = 60, user = 50, nth = 0 } = {}) {
      const id = String((BigInt(Date.now() - ago * 1000) - 1420070400000n) << 22n | BigInt(nth)), t = { id, name, parent_id: '82000', owner_id: String(user), flags: 0, applied_tags: tag ? [tag] : [], msg: { id, content, author: { id: String(user), username: 'autore' + user, global_name: 'Autore ' + user } } };
      world.threads.push(t); return t;
    }, wait, base,
    since(fn) { const n = calls.length; return fn().then(wait).then(() => calls.slice(n)); },
    post: (path, body, headers = {}) => mf.dispatchFetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
    async setup(channel = '80000', alerts = true) {
      await world.post('/api/setup', { key: 'chiave-di-prova' });
      await world.post('/api/setup', { key: 'chiave-di-prova', action: 'discord', guild: '70000', channel, voice: '81000', ping: 'everyone', alerts });
      const code = (await db.prepare(`SELECT v FROM kv WHERE k='tg_code'`).first()).v;
      await world.tgMsg(1, `/start@provabot ${code}`);
    },
    async secret() { return (await db.prepare(`SELECT v FROM kv WHERE k='tg_secret'`).first()).v; },
    async tgSend(update) { const r = await world.post('/telegram', update, { 'x-telegram-bot-api-secret-token': await world.secret() }); await wait(); return r; },
    tgMsg: (uid, text, priv) => world.tgSend({ message: { message_id: ++msg, text, chat: priv ? { id: uid, type: 'private' } : { id: -500, type: 'supergroup', title: 'Amici TG' }, from: { id: uid, first_name: 'Tele' + uid } } }),
    /** Un file mandato al bot. */
    tgDoc: (uid, id, file_name, buf, priv = true, extra = {}) => { world.files[id] = buf; return world.tgSend({ message: { message_id: ++msg, document: { file_id: id, file_name, file_size: buf.length, ...extra }, chat: priv ? { id: uid, type: 'private' } : { id: -500, type: 'supergroup', title: 'Amici TG' }, from: { id: uid, first_name: 'Tele' + uid } } }); },
    async minute() { const w = await mf.getWorker(); await w.scheduled({ cron: '* * * * *', scheduledTime: new Date() }); await wait(); },
    tgPress: (uid, data, priv, extra) => world.tgSend({ callback_query: { id: 'q', data, from: { id: uid, first_name: 'Tele' + uid }, message: { message_id: 7, ...extra, chat: priv ? { id: uid, type: 'private' } : { id: -500, type: 'supergroup' } } } }),
    async dc(uid, type, data, { guild = '70000', admin = false, badSign = false } = {}) {
      const body = JSON.stringify({ type, data, guild_id: guild, application_id: '900', token: 'itok', member: { permissions: admin ? '32' : '0', nick: 'Disc' + uid, user: { id: String(uid), username: 'u' + uid } } });
      const ts = '123', sig = hex(await c.subtle.sign({ name: 'Ed25519' }, keys.privateKey, Buffer.from(ts + body + (badSign ? 'x' : ''))));
      const r = await mf.dispatchFetch(base + '/discord', { method: 'POST', headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts }, body });
      const out = r.status === 200 ? await r.json() : r.status; // subito: dopo l'attesa il corpo può non esserci più
      await wait(); return out;
    },
    cmd: (uid, name, options = {}, o) => world.dc(uid, 2, { name, options: Object.entries(options).map(([name, value]) => ({ name, value })) }, o),
    api: (path, token, body) => mf.dispatchFetch(base + '/api/' + path, { method: body ? 'POST' : 'GET', headers: token ? { authorization: 'Bearer ' + token } : {}, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) })),
    async tick(turn = 0) { const w = await mf.getWorker(); await w.scheduled({ cron: '*/5 * * * *', scheduledTime: new Date(turn * 300000) }); await wait(); },
    token: async (platform, pid) => (await db.prepare(`SELECT token FROM people JOIN accounts ON person_id=id WHERE platform=? AND pid=?`).bind(platform, String(pid)).first())?.token,
    reset: (id, sql) => db.prepare(`UPDATE parties SET ${sql} WHERE id=?`).bind(id).run(),
  };
  return world;
}
export const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(Date.now() + n * 864e5));
