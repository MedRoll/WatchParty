import { randomHex, UserError } from './util.js';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS people(id INTEGER PRIMARY KEY, name TEXT NOT NULL, token TEXT UNIQUE NOT NULL, lb TEXT, lb_checked INTEGER DEFAULT 0, lb_error TEXT, boss INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS accounts(platform TEXT, pid TEXT, person_id INTEGER NOT NULL, name TEXT, admin INTEGER DEFAULT 0, member_until INTEGER DEFAULT 0, PRIMARY KEY(platform,pid))`,
  `CREATE INDEX IF NOT EXISTS accounts_person ON accounts(person_id)`,
  `CREATE TABLE IF NOT EXISTS films(id INTEGER PRIMARY KEY, title TEXT NOT NULL, original TEXT, year INTEGER, runtime INTEGER, director TEXT, actor1 TEXT, actor2 TEXT, poster TEXT, ready INTEGER DEFAULT 0, kind TEXT DEFAULT 'film', seasons INTEGER, episodes INTEGER, over INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS wishes(film_id INTEGER, person_id INTEGER, PRIMARY KEY(film_id,person_id)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS wishes_person ON wishes(person_id)`,
  `CREATE TABLE IF NOT EXISTS seen(person_id INTEGER, film_id INTEGER, day TEXT, PRIMARY KEY(person_id,film_id,day)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS parties(id INTEGER PRIMARY KEY, film_id INTEGER, title TEXT NOT NULL, starts INTEGER NOT NULL, note TEXT, host INTEGER, status TEXT DEFAULT 'on', created INTEGER, changed INTEGER, seq INTEGER DEFAULT 0, r_am INTEGER DEFAULT 0, r_30 INTEGER DEFAULT 0, started INTEGER DEFAULT 0, ended INTEGER DEFAULT 0, dc_msg TEXT, dc_event TEXT, tg_msg INTEGER, tg_photo INTEGER DEFAULT 0, tbd INTEGER DEFAULT 0, dc_chan TEXT, kind TEXT, poster TEXT, poll_end INTEGER, rep_days INTEGER, rep_at INTEGER, ep INTEGER, ep_n INTEGER, ep_last INTEGER, r_vote INTEGER DEFAULT 0, checked INTEGER DEFAULT 0)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS parties_unique ON parties(title,starts) WHERE status='on'`,
  `CREATE INDEX IF NOT EXISTS films_todo ON films(id) WHERE ready=0`,
  `CREATE INDEX IF NOT EXISTS parties_starts ON parties(starts)`,
  `CREATE TABLE IF NOT EXISTS rsvps(party_id INTEGER, person_id INTEGER, answer TEXT, src TEXT, PRIMARY KEY(party_id,person_id)) WITHOUT ROWID`,
  // Votazione della data: i giorni possibili e chi li ha scelti
  `CREATE TABLE IF NOT EXISTS options(id INTEGER PRIMARY KEY, party_id INTEGER NOT NULL, starts INTEGER NOT NULL, tbd INTEGER DEFAULT 0, UNIQUE(party_id,starts))`,
  `CREATE TABLE IF NOT EXISTS votes(option_id INTEGER, person_id INTEGER, PRIMARY KEY(option_id,person_id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS ratings(party_id INTEGER, person_id INTEGER, stars INTEGER NOT NULL, PRIMARY KEY(party_id,person_id)) WITHOUT ROWID`,
  // Dispositivi in attesa di conferma, e link personali di account poi uniti
  `CREATE TABLE IF NOT EXISTS logins(code TEXT PRIMARY KEY, secret TEXT UNIQUE NOT NULL, person_id INTEGER, expires INTEGER NOT NULL, merge INTEGER)`,
  `CREATE TABLE IF NOT EXISTS old_tokens(token TEXT PRIMARY KEY, person_id INTEGER NOT NULL)`,
  // Proposte che una persona non vuole più vedere nel suo elenco
  `CREATE TABLE IF NOT EXISTS hidden(person_id INTEGER, party_id INTEGER, PRIMARY KEY(person_id,party_id)) WITHOUT ROWID`,
  // Post scritti a mano nel forum Discord, già visti dal bot
  `CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, party_id INTEGER, checked INTEGER DEFAULT 0, said TEXT)`,
  `CREATE TABLE IF NOT EXISTS imports(id INTEGER PRIMARY KEY, person_id INTEGER, title TEXT, year INTEGER, failed INTEGER DEFAULT 0, UNIQUE(person_id,title,year))`,
];

/** Colonne aggiunte dopo la prima versione: chi aggiorna conserva tutti i dati. */
const ADDED = {
  parties: ['tbd INTEGER DEFAULT 0', 'dc_chan TEXT', 'kind TEXT', 'poster TEXT', 'poll_end INTEGER', 'rep_days INTEGER', 'rep_at INTEGER', 'ep INTEGER', 'ep_n INTEGER', 'ep_last INTEGER', 'r_vote INTEGER DEFAULT 0', 'checked INTEGER DEFAULT 0'],
  rsvps: ['src TEXT'],
  logins: ['merge INTEGER'],
  people: ['boss INTEGER DEFAULT 0'], // amministratore scelto dalla pagina di configurazione
  films: ["kind TEXT DEFAULT 'film'", 'seasons INTEGER', 'episodes INTEGER', 'over INTEGER DEFAULT 0'],
};
let schemaOk = false;
export async function ensureSchema(env) {
  if (schemaOk) return;
  const row = await env.DB.prepare(`SELECT v FROM kv WHERE k='schema'`).first().catch(() => null);
  if (row?.v !== '12') {
    if (row) for (const [table, cols] of Object.entries(ADDED)) for (const col of cols) {
      await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${col}`).run().catch((e) => { if (!/duplicate column/i.test(e.message)) throw e; });
    }
    // Da versioni molto vecchie le schede si rileggono tutte, poche al minuto: titoli in italiano e nomi leggibili.
    const again = +row?.v < 9 ? [`UPDATE films SET ready=0`] : [];
    await env.DB.batch([...SCHEMA, ...again, `INSERT INTO kv VALUES('schema','12') ON CONFLICT(k) DO UPDATE SET v='12'`].map((s) => env.DB.prepare(s)));
  }
  schemaOk = true;
}

/** Contesto condiviso da tutti i moduli: database, impostazioni, orologio. */
export async function makeApp(env, ctx) {
  await ensureSchema(env);
  const { results } = await env.DB.prepare(`SELECT k,v FROM kv`).all();
  const cfg = Object.fromEntries(results.map((r) => [r.k, r.v]));
  return {
    env, cfg, base: cfg.base || '', tz: env.TIMEZONE || 'Europe/Rome',
    now: Math.floor(Date.now() / 1000),
    wait: (p) => ctx.waitUntil(p),
    q: (sql, ...a) => env.DB.prepare(sql).bind(...a),
    all: async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results,
    one: (sql, ...a) => env.DB.prepare(sql).bind(...a).first(),
    run: (sql, ...a) => env.DB.prepare(sql).bind(...a).run(),
  };
}

export async function setCfg(app, values) {
  Object.assign(app.cfg, values);
  await app.run(`INSERT INTO kv(k,v) SELECT key, value FROM json_each(?) WHERE true ON CONFLICT(k) DO UPDATE SET v=excluded.v`, JSON.stringify(values));
}

export async function logError(app, where, e) {
  console.error(where, e?.stack || e);
  await setCfg(app, { last_error: JSON.stringify({ at: app.now, where, msg: String(e?.message || e).slice(0, 300) }) }).catch(() => {});
}

/** Trova o crea la persona dietro un account Discord ('dc') o Telegram ('tg'). */
export async function personFor(app, platform, pid, name, admin) {
  pid = String(pid);
  const find = () => app.one(`SELECT p.*, a.admin, a.name aname FROM accounts a JOIN people p ON p.id=a.person_id WHERE a.platform=? AND a.pid=?`, platform, pid);
  let p = await find();
  if (!p) {
    const { id } = await app.one(`INSERT INTO people(name,token) VALUES(?,?) RETURNING id`, name, randomHex());
    await app.run(`INSERT INTO accounts(platform,pid,person_id,name,admin) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`, platform, pid, id, name, admin ? 1 : 0);
    p = await find();
    if (p.id !== id) await app.run(`DELETE FROM people WHERE id=?`, id);
  } else if (p.aname !== name || (admin !== undefined && !!p.admin !== !!admin)) {
    await app.env.DB.batch([
      app.q(`UPDATE accounts SET name=?, admin=? WHERE platform=? AND pid=?`, name, (admin ?? p.admin) ? 1 : 0, platform, pid),
      app.q(`UPDATE people SET name=? WHERE id=?`, name, p.id),
    ]);
    p.name = name; p.admin = (admin ?? p.admin) ? 1 : 0;
  }
  return { ...p, admin: p.admin || p.boss ? 1 : 0 };
}

/** Come personFor, ma per molti account Discord insieme: poche query, per i limiti del piano gratuito. */
export async function peopleFor(app, users) {
  if (!users.length) return [];
  const ids = async () => new Map((await app.all(`SELECT pid, person_id FROM accounts WHERE platform='dc' AND pid IN (SELECT value FROM json_each(?))`, JSON.stringify(users.map((u) => u.pid)))).map((r) => [r.pid, r.person_id]));
  let known = await ids();
  const fresh = users.filter((u) => !known.has(u.pid)).map((u) => ({ ...u, token: randomHex() }));
  if (fresh.length) {
    const js = JSON.stringify(fresh);
    await app.env.DB.batch([
      app.q(`INSERT INTO people(name,token) SELECT value->>'name', value->>'token' FROM json_each(?)`, js),
      app.q(`INSERT OR IGNORE INTO accounts(platform,pid,person_id,name) SELECT 'dc', j.value->>'pid', p.id, p.name FROM json_each(?) j JOIN people p ON p.token=j.value->>'token'`, js),
    ]);
    known = await ids();
  }
  return users.map((u) => known.get(u.pid));
}

export const personByToken = (app, token) => token ? app.one(
  `SELECT p.*, MAX(COALESCE(p.boss,0), COALESCE((SELECT MAX(admin) FROM accounts WHERE person_id=p.id),0)) admin, (SELECT group_concat(DISTINCT platform) FROM accounts WHERE person_id=p.id) via FROM people p WHERE p.token=?1 OR p.id=(SELECT person_id FROM old_tokens WHERE token=?1)`, token) : null;

/** Una persona non può avere due account della stessa piattaforma. */
export const sharedPlatform = async (app, a, b) => (await app.one(`SELECT x.platform FROM accounts x JOIN accounts y ON y.platform=x.platform WHERE x.person_id=? AND y.person_id=? LIMIT 1`, a, b))?.platform;

/** Unisce due persone in una: tutto quello che era di `a` passa a `b`. Tutto insieme o niente. */
export async function mergePeople(app, a, b, ...extra) {
  await app.env.DB.batch([
    app.q(`UPDATE OR IGNORE wishes SET person_id=? WHERE person_id=?`, b, a),
    app.q(`DELETE FROM wishes WHERE person_id=?`, a),
    // Una risposta data con i pulsanti vale più di una reazione
    app.q(`DELETE FROM rsvps WHERE person_id=?1 AND src='react' AND party_id IN (SELECT party_id FROM rsvps WHERE person_id=?2)`, a, b),
    app.q(`UPDATE OR REPLACE rsvps SET person_id=? WHERE person_id=?`, b, a),
    app.q(`UPDATE OR IGNORE votes SET person_id=? WHERE person_id=?`, b, a),
    app.q(`DELETE FROM votes WHERE person_id=?`, a),
    app.q(`UPDATE OR REPLACE ratings SET person_id=? WHERE person_id=?`, b, a),
    app.q(`UPDATE OR IGNORE seen SET person_id=? WHERE person_id=?`, b, a),
    app.q(`DELETE FROM seen WHERE person_id=?`, a),
    app.q(`UPDATE OR IGNORE imports SET person_id=? WHERE person_id=?`, b, a),
    app.q(`DELETE FROM imports WHERE person_id=?`, a),
    app.q(`UPDATE OR IGNORE hidden SET person_id=? WHERE person_id=?`, b, a),
    app.q(`DELETE FROM hidden WHERE person_id=?`, a),
    app.q(`UPDATE parties SET host=? WHERE host=?`, b, a),
    app.q(`UPDATE accounts SET person_id=? WHERE person_id=?`, b, a),
    app.q(`UPDATE people SET lb=COALESCE(lb,(SELECT lb FROM people WHERE id=?1)), lb_checked=0, lb_error=NULL, boss=MAX(COALESCE(boss,0), COALESCE((SELECT boss FROM people WHERE id=?1),0)) WHERE id=?2`, a, b),
    app.q(`UPDATE logins SET person_id=? WHERE person_id=?`, b, a),
    app.q(`UPDATE logins SET merge=? WHERE merge=?`, b, a),
    // I dispositivi già collegati col vecchio link restano collegati
    app.q(`UPDATE old_tokens SET person_id=? WHERE person_id=?`, b, a),
    app.q(`INSERT OR IGNORE INTO old_tokens(token,person_id) SELECT token, ? FROM people WHERE id=?`, b, a),
    app.q(`DELETE FROM people WHERE id=?`, a),
    ...extra,
  ]);
}

/** Associa il nickname; se la stessa persona usa anche l'altra piattaforma, unisce i due account. */
export async function setNickname(app, person, nick) {
  const other = await app.one(`SELECT * FROM people WHERE lb=? AND id<>?`, nick, person.id);
  if (!other) {
    await app.run(`UPDATE people SET lb=?, lb_checked=0, lb_error=NULL WHERE id=?`, nick, person.id);
    return { merged: false };
  }
  if (await sharedPlatform(app, person.id, other.id)) throw new UserError(`Il nickname ${nick} è già collegato a un'altra persona del gruppo.`);
  await mergePeople(app, person.id, other.id);
  return { merged: true, id: other.id, token: other.token };
}
