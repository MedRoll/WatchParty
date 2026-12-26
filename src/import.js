import { UserError, html, plural } from './util.js';
import { readWatchlist } from '../public/watchlist.js';
import { fillDetails, importStep, queueImport } from './films.js';
import { tg, tgFile } from './net.js';

const PER_MINUTE = 12;
// Sul telefono i link e i pulsanti di letterboxd.com aprono l'app, che non ha l'esportazione: l'indirizzo diretto va incollato nel browser.
const EXPORT = 'letterboxd.com/data/export';
export const importHelp = `<b>Porta qui la tua watchlist di Letterboxd</b>
L'app di Letterboxd non permette di esportare.

<b>Dal PC (più semplice)</b>
Apri ${EXPORT} nel browser, accedi e si scarica un file ZIP. Poi mandamelo da Telegram, oppure caricalo sul sito: Catalogo, "Importa da Letterboxd".

<b>Dal telefono</b>
1. Tocca «Copia l'indirizzo» e incollalo nella barra in alto di Chrome o Safari.
2. Accedi a Letterboxd: si scarica un file ZIP.
3. Se si apre l'app, torna nel browser e incolla di nuovo lo stesso indirizzo, senza toccare pulsanti.
4. Mandami qui il file con la graffetta.

Su Android, se l'app continua ad aprirsi: Impostazioni, App, Letterboxd, "Apri per impostazione predefinita", e disattiva "Apri link supportati".

Leggo solo la watchlist. Se poi la aggiorni, rimandami un archivio nuovo.`;
export const importButtons = [[{ text: "Copia l'indirizzo", copy_text: { text: EXPORT } }]];

/** Un archivio Letterboxd mandato al bot in privato. */
export async function importFile(app, { doc, chat, person }) {
  const name = doc.file_name || '';
  if (!/\.(zip|csv)$/i.test(name) && !/zip|csv/.test(doc.mime_type || '')) throw new UserError('Di questo file non so cosa fare. Se vuoi importare la watchlist, mandami lo ZIP scaricato da Letterboxd. Istruzioni: /importa');
  if (doc.file_size > 20e6) throw new UserError('Il file supera i 20 MB e Telegram non me lo lascia aprire. Estrai lo ZIP e mandami solo watchlist.csv, oppure importalo dal sito: /scegli');
  const items = await readWatchlist(await tgFile(app, doc.file_id), name).catch((e) => { throw e.friendly ? new UserError(e.message) : e; });
  const total = await queueImport(app, person, items);
  await app.run(`INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, `imp:${chat}`, String(total));
  const min = Math.ceil(total / PER_MINUTE);
  return `Ricevuto: ${plural(total, 'film', 'film')} nella tua watchlist. Li sto aggiungendo${min > 2 ? `, ci vogliono circa ${min} minuti` : ''}: ti scrivo quando ho finito.`;
}

/** Ogni minuto: un lotto di film in attesa, altrimenti le schede incomplete; poi avvisa chi ha finito. */
export async function tickImports(app) {
  const n = (await app.one(`SELECT COUNT(*) n FROM (SELECT 1 FROM imports WHERE failed=0 LIMIT 1)`)).n;
  if (n) await importStep(app, null, PER_MINUTE); else await fillDetails(app, PER_MINUTE);
  for (const k of Object.keys(app.cfg).filter((x) => x.startsWith('imp:')).slice(0, 5)) {
    const chat = k.slice(4), total = +app.cfg[k];
    const r = await app.one(`SELECT p.token, (SELECT COUNT(*) FROM imports WHERE failed=0 AND person_id=p.id) pending, (SELECT json_group_array(title) FROM imports WHERE failed=1 AND person_id=p.id) failed
      FROM accounts a JOIN people p ON p.id=a.person_id WHERE a.platform='tg' AND a.pid=?`, chat);
    if (r?.pending) continue;
    if (!(await app.run(`DELETE FROM kv WHERE k=?`, k)).meta.changes || !r) continue; // già avvisato
    const failed = JSON.parse(r.failed), ok = Math.max(0, total - failed.length);
    await tg(app, 'sendMessage', {
      chat_id: +chat, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      text: `Fatto: <b>${ok}</b> film della tua watchlist sono sul sito.${failed.length ? `\n\nNon trovati (${failed.length}): ${html(failed.slice(0, 20).join(', '))}${failed.length > 20 ? '…' : ''}. Puoi aggiungerli a mano con /aggiungi.` : ''}`,
      reply_markup: { inline_keyboard: [[{ text: 'Vedi i tuoi film', url: `${app.base}/#film=${r.token}` }]] },
    });
  }
}
