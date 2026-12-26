import { UserError, randomHex } from './util.js';
import { hasDc, hasTg } from './net.js';

const LIFE = 15 * 60;

/** Un dispositivo chiede di essere collegato: codice da mostrare al bot, segreto che resta al dispositivo. */
export async function openLogin(app) {
  await app.run(`DELETE FROM logins WHERE expires<?`, app.now);
  if ((await app.one(`SELECT COUNT(*) n FROM logins`)).n >= 300) throw new UserError('Troppe richieste insieme. Riprova tra qualche minuto.');
  const secret = randomHex(), expires = app.now + LIFE;
  for (let i = 0; i < 5; i++) {
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const r = await app.run(`INSERT OR IGNORE INTO logins(code,secret,expires) VALUES(?,?,?)`, code, secret, expires);
    if (r.meta.changes) return { code, secret, expires, telegram: hasTg(app) && app.cfg.tg_bot ? `https://t.me/${app.cfg.tg_bot}?start=entra${code}` : null, discord: !!hasDc(app) };
  }
  throw new UserError('Non riesco a creare il codice. Riprova.');
}

/** Il dispositivo chiede se qualcuno ha confermato. */
export async function checkLogin(app, secret) {
  const r = await app.one(`SELECT l.person_id, p.token FROM logins l LEFT JOIN people p ON p.id=l.person_id WHERE l.secret=? AND l.expires>?`, String(secret || ''), app.now);
  return !r ? { expired: true } : r.token ? { token: r.token } : { waiting: true };
}

export const cleanCode = (s) => String(s || '').replace(/\D/g, '');

/** Conferma dal bot: da qui il dispositivo agisce a nome di questa persona. */
export async function approveLogin(app, code, person) {
  code = cleanCode(code);
  if (code.length !== 6) throw new UserError('Scrivi il codice di 6 cifre che vedi sul sito, per esempio: /entra 123456');
  const r = await app.run(`UPDATE logins SET person_id=? WHERE code=? AND expires>? AND (person_id IS NULL OR person_id=?)`, person.id, code, app.now, person.id);
  if (!r.meta.changes) throw new UserError('Questo codice non è valido o è scaduto. Sul sito tocca di nuovo "Collega questo dispositivo".');
  return `Fatto: il dispositivo è collegato a ${person.name}. Torna alla pagina, si aggiorna da sola.`;
}
