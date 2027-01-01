import { UserError, json, randomHex, safeEqual, usable } from './util.js';
import { logError, setCfg } from './db.js';
import { tmdbCheck } from './films.js';
import { COMMANDS } from './discord.js';
import { TG_COMMANDS } from './telegram.js';
import { dc, tg, hasDc, hasTg } from './net.js';
import { syncPosts } from './posts.js';
import { boardOf, setBoard } from './board.js';

// Vedere il canale, scrivere, incorporare link, menzionare @everyone, entrare in vocale, gestire e creare eventi, leggere e scrivere nei post dei forum
const PERMS = [10n, 11n, 14n, 16n, 17n, 20n, 33n, 38n, 44n].reduce((a, b) => a | (1n << b), 0n).toString();

export async function handleSetup(app, req, url) {
  const b = await req.json().catch(() => ({}));
  const key = app.env.ADMIN_KEY || '';
  if (key.length < 8) return json({ error: 'ADMIN_KEY manca o è troppo corta (almeno 8 caratteri): cambiala su Cloudflare, nelle impostazioni del Worker.' }, 400);
  if (!safeEqual(b.key || '', key)) return json({ error: 'Password sbagliata.' }, 401);
  try {
    if (app.base !== url.origin) await setCfg(app, { base: url.origin }), app.base = url.origin;
    if (b.action === 'discord') await saveDiscord(app, b);
    if (b.action === 'admin') await app.run(`UPDATE people SET boss=? WHERE id=?`, b.on ? 1 : 0, +b.person || 0);
    if (b.action === 'board') await setBoard(app, !!b.on);
    if (b.action === 'sync') await syncPosts(app, 6);
    if (b.action === 'test') return json({ test: await sendTest(app) });
    return json(await install(app));
  } catch (e) {
    if (!(e instanceof UserError)) await logError(app, 'configurazione', e);
    return json({ error: e.message }, 400);
  }
}

/** Dopo un aggiornamento registra da solo i comandi nuovi, senza ripassare dalla configurazione. */
const cmdsId = () => { let h = 5381; for (const ch of JSON.stringify([COMMANDS, TG_COMMANDS])) h = (h * 33 ^ ch.charCodeAt(0)) >>> 0; return String(h); };
export async function refreshCommands(app) {
  const id = cmdsId();
  if (app.cfg.cmds === id || (!hasTg(app) && !hasDc(app))) return;
  if (hasTg(app)) await tg(app, 'setMyCommands', { commands: TG_COMMANDS });
  if (hasDc(app)) await dc(app, 'PUT', `/applications/${app.cfg.dc_app}/guilds/${app.cfg.dc_guild}/commands`, COMMANDS);
  await setCfg(app, { cmds: id });
}

/** Si può ripetere quante volte si vuole: ogni apertura ricontrolla e sistema tutto. */
async function install(app) {
  const guard = (p) => p.catch((e) => ({ error: e.message }));
  const [films, telegram, discord] = await Promise.all([
    guard(tmdbCheck(app).then(() => ({ ok: true }))),
    usable(app.env.TELEGRAM_TOKEN) ? guard(installTelegram(app)) : { skipped: true },
    usable(app.env.DISCORD_TOKEN) ? guard(installDiscord(app)) : { skipped: true },
  ]);
  const last = app.cfg.last_error ? JSON.parse(app.cfg.last_error) : null;
  const letterboxd = await app.one(`SELECT COUNT(lb) linked, COUNT(lb_error) errors, MAX(lb_error) error FROM people WHERE lb IS NOT NULL`);
  // auto: amministra già il gruppo Telegram o il server Discord
  const people = await app.all(`SELECT p.id, p.name, COALESCE(p.boss,0) boss, MAX(a.admin) auto, group_concat(DISTINCT a.platform) via FROM people p JOIN accounts a ON a.person_id=p.id GROUP BY p.id ORDER BY p.name COLLATE NOCASE LIMIT 1000`);
  return { base: app.base, films, telegram, discord, letterboxd, people, lastError: last && app.now - last.at < 7 * 86400 ? last : null };
}

async function installTelegram(app) {
  const me = await tg(app, 'getMe');
  const secret = app.cfg.tg_secret || randomHex();
  const code = app.cfg.tg_code || 'gruppo_' + randomHex(8);
  await setCfg(app, { tg_secret: secret, tg_code: code, tg_bot: me.username });
  await tg(app, 'setWebhook', { url: `${app.base}/telegram`, secret_token: secret, allowed_updates: ['message', 'callback_query'] });
  await tg(app, 'setMyCommands', { commands: TG_COMMANDS });
  return { ok: true, bot: me.username, group: app.cfg.tg_chat ? app.cfg.tg_title : null, link: `https://t.me/${me.username}?startgroup=${code}` };
}

async function installDiscord(app) {
  const a = await dc(app, 'GET', '/applications/@me');
  // Senza questo consenso Discord nasconde il testo dei messaggi: serve per leggere le proposte del forum.
  const READ = (1 << 18) | (1 << 19);
  let reads = !!(a.flags & READ);
  if (!reads) reads = await dc(app, 'PATCH', '/applications/@me', { flags: (a.flags || 0) | (1 << 19) }).then((r) => !!(r.flags & READ), () => false);
  await setCfg(app, { dc_app: a.id, dc_key: a.verify_key, dc_reads: reads ? '1' : '' });
  let endpoint = null;
  if (a.interactions_endpoint_url !== `${app.base}/discord`) {
    endpoint = await dc(app, 'PATCH', '/applications/@me', { interactions_endpoint_url: `${app.base}/discord` }).then(() => null, (e) => e.message);
  }
  if (app.cfg.dc_guild) await dc(app, 'PUT', `/applications/${a.id}/guilds/${app.cfg.dc_guild}/commands`, COMMANDS).catch((e) => logError(app, 'comandi Discord', e));
  const guilds = await dc(app, 'GET', '/users/@me/guilds');
  const out = [];
  for (const g of guilds.slice(0, 5)) {
    const [ch, roles] = await Promise.all([dc(app, 'GET', `/guilds/${g.id}/channels`), dc(app, 'GET', `/guilds/${g.id}/roles`)]);
    const by = (t) => ch.filter((c) => t.includes(c.type)).sort((x, y) => x.position - y.position).map((c) => ({ id: c.id, name: c.name, forum: c.type === 15 }));
    out.push({ id: g.id, name: g.name, text: by([0, 5, 15]), voice: by([2]), roles: roles.filter((r) => r.id !== g.id && !r.managed).map((r) => ({ id: r.id, name: r.name })) });
  }
  const c = app.cfg;
  return {
    ok: true, bot: a.name, endpointError: endpoint, endpoint: `${app.base}/discord`, guilds: out,
    invite: `https://discord.com/oauth2/authorize?client_id=${a.id}&scope=bot+applications.commands&permissions=${PERMS}`,
    chosen: c.dc_channel ? { guild: c.dc_guild, channel: c.dc_channel, voice: c.dc_voice || '', ping: c.dc_ping || '', alerts: c.dc_alerts === '1' } : null,
    forum: c.dc_forum ? { reads, board: boardOf(app)?.name || null, boardOff: c.dc_board === 'no', last: c.dc_sync ? JSON.parse(c.dc_sync) : null, posts: (await app.one(`SELECT COUNT(party_id) n FROM posts`)).n } : null,
  };
}

async function saveDiscord(app, b) {
  const id = (v) => /^\d{5,25}$/.test(v || '');
  if (!id(b.guild) || !id(b.channel)) throw new UserError('Scegli il server e il canale degli annunci.');
  const channel = await dc(app, 'GET', `/channels/${b.channel}`);
  await dc(app, 'PUT', `/applications/${app.cfg.dc_app}/guilds/${b.guild}/commands`, COMMANDS);
  if (b.channel !== app.cfg.dc_channel) await setCfg(app, { dc_board: '', dc_board_msg: '', dc_board_sig: '', dc_board_seek: '0' });
  await setCfg(app, { dc_guild: b.guild, dc_channel: b.channel, dc_forum: channel.type === 15 ? '1' : '', dc_alerts: b.alerts ? '1' : '', dc_voice: id(b.voice) ? b.voice : '', dc_ping: b.ping === 'everyone' || id(b.ping) ? b.ping : '' });
}

async function sendTest(app) {
  const text = 'Prova riuscita: gli annunci delle serate arriveranno qui.';
  const run = (on, f) => (on ? f().then(() => 'ok', (e) => e.message) : 'non collegato');
  const [discord, telegram] = await Promise.all([
    // In un forum il messaggio di prova aprirebbe un post: si controlla solo l'accesso.
    run(hasDc(app), () => (app.cfg.dc_forum ? dc(app, 'GET', `/channels/${app.cfg.dc_channel}`) : dc(app, 'POST', `/channels/${app.cfg.dc_channel}/messages`, { content: text }))),
    run(hasTg(app), () => tg(app, 'sendMessage', { chat_id: app.cfg.tg_chat, text, ...(app.cfg.tg_topic ? { message_thread_id: +app.cfg.tg_topic } : {}) })),
  ]);
  return { discord, telegram };
}
