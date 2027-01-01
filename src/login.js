import { UserError, randomHex } from './util.js';
import { mergePeople, sharedPlatform } from './db.js';
import { hasDc, hasTg } from './net.js';
import { boardOf } from './board.js';

const LIFE = 15 * 60, NAME = { dc: 'Discord', tg: 'Telegram' };
const has = (person, p) => (person?.via || '').split(',').includes(p);

/** La piattaforma che questa persona non ha ancora collegato, se il gruppo le usa entrambe. */
export function missing(app, person) {
  if (!person || !hasDc(app) || !hasTg(app)) return null;
  const p = ['dc', 'tg'].find((x) => !has(person, x));
  return p ? NAME[p] : null;
}

/**
 * Un dispositivo chiede di essere collegato: codice da mostrare al bot, segreto che resta al dispositivo.
 * Con `person` il codice serve invece a unirle l'altro account. È più lungo, perché indovinarlo darebbe accesso ai suoi dati.
 */
export async function openLogin(app, person = null) {
  await app.run(`DELETE FROM logins WHERE expires<?`, app.now);
  const other = person && missing(app, person);
  if (person && !other) throw new UserError('I tuoi account Discord e Telegram sono già uniti.');
  if ((await app.one(`SELECT COUNT(*) n FROM logins`)).n >= 300) throw new UserError('Troppe richieste insieme. Riprova tra qualche minuto.');
  const secret = randomHex(), expires = app.now + LIFE, low = person ? 10000000 : 100000;
  for (let i = 0; i < 5; i++) {
    const code = String(low + (crypto.getRandomValues(new Uint32Array(1))[0] % (low * 9)));
    const r = await app.run(`INSERT OR IGNORE INTO logins(code,secret,expires,merge) VALUES(?,?,?,?)`, code, secret, expires, person?.id ?? null);
    if (r.meta.changes) {
      return { code, secret, expires, merge: !!person, telegram: other !== NAME.dc && hasTg(app) && app.cfg.tg_bot ? `https://t.me/${app.cfg.tg_bot}?start=entra${code}` : null, discord: other !== NAME.tg && !!hasDc(app), board: other !== NAME.tg ? boardOf(app) : null };
    }
  }
  throw new UserError('Non riesco a creare il codice. Riprova.');
}

/** Il dispositivo chiede se qualcuno ha confermato. */
export async function checkLogin(app, secret) {
  const r = await app.one(`SELECT l.person_id, p.token FROM logins l LEFT JOIN people p ON p.id=l.person_id WHERE l.secret=? AND l.expires>?`, String(secret || ''), app.now);
  return !r ? { expired: true } : r.token ? { token: r.token } : { waiting: true };
}

const cleanCode = (s) => String(s || '').replace(/\D/g, '');
const BAD = 'Questo codice non è valido o è scaduto. Sul sito chiedine uno nuovo.';

/** Conferma dal bot: da qui il dispositivo agisce a nome di questa persona. */
export async function approveLogin(app, code, person) {
  code = cleanCode(code);
  if (code.length !== 6) throw new UserError('Scrivi il codice che vedi sul sito, per esempio: /entra 123456');
  const r = await app.run(`UPDATE logins SET person_id=? WHERE code=? AND merge IS NULL AND expires>? AND (person_id IS NULL OR person_id=?)`, person.id, code, app.now, person.id);
  if (!r.meta.changes) throw new UserError(BAD);
  return `Fatto: il dispositivo è collegato a ${person.name}. Torna alla pagina, si aggiorna da sola.`;
}

/** Il codice serve a unire due account? @returns {Promise<null|{code:string, id:number, name:string, same:boolean}>} null: è un codice per un dispositivo */
export async function readMerge(app, code, person) {
  code = cleanCode(code);
  if (code.length !== 8) return null;
  const r = await app.one(`SELECT p.id, p.name FROM logins l JOIN people p ON p.id=l.merge WHERE l.code=? AND l.expires>?`, code, app.now);
  if (!r) throw new UserError(BAD);
  const same = r.id === person.id, twin = same ? null : await sharedPlatform(app, person.id, r.id);
  if (twin) throw new UserError(`Sul sito sei collegato come ${r.name}, che ha già un altro account ${NAME[twin]}: non si possono unire.`);
  return { code, ...r, same };
}
export const mergeAsk = (m, person) => `Vuoi unire questo account (${person.name}) a quello collegato sul sito (${m.name})? Film, risposte, voti e proposte diventano gli stessi.\n\nConferma solo se sono tutti e due tuoi e l'hai chiesto tu dal sito: chi usa quell'account potrà agire a tuo nome, e non si può tornare indietro.`;

export async function confirmMerge(app, code, person) {
  const m = await readMerge(app, code, person);
  if (!m) throw new UserError(BAD);
  if (!m.same) await mergePeople(app, person.id, m.id, app.q(`UPDATE logins SET person_id=merge WHERE code=?`, m.code));
  return 'Fatto: Discord e Telegram ora sono la stessa persona. Torna alla pagina, si aggiorna da sola.';
}
