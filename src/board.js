// Il post CALENDARIO del forum Discord: lì si usano i comandi, e il bot ci tiene un solo messaggio con il programma.
import { cut, md, norm } from './util.js';
import { setCfg } from './db.js';
import { dc, hasDc } from './net.js';
import { ideas, upcoming } from './parties.js';

const link = (app, id) => `https://discord.com/channels/${app.cfg.dc_guild}/${id}`;
/** Dove scrivere i comandi su Discord, se il post c'è. */
export const boardOf = (app) => (hasDc(app) && /^\d+$/.test(app.cfg.dc_board || '') ? { name: app.cfg.dc_board_name || 'CALENDARIO', url: link(app, app.cfg.dc_board) } : null);

/** Cerca un post che si chiama "Calendario", anche tra quelli che Discord ha archiviato. */
async function find(app) {
  const pick = (r) => (r?.threads || []).filter((t) => t.parent_id === app.cfg.dc_channel && t.owner_id !== app.cfg.dc_app).map((t) => ({ t, n: norm(t.name) }))
    .filter((x) => /^calendario\b/.test(x.n)).sort((a, b) => a.n.length - b.n.length)[0]?.t;
  return pick(await dc(app, 'GET', `/guilds/${app.cfg.dc_guild}/threads/active`)) || pick(await dc(app, 'GET', `/channels/${app.cfg.dc_channel}/threads/archived/public?limit=50`).catch(() => null));
}

async function content(app) {
  const [next, open] = await Promise.all([upcoming(app, 10), ideas(app, 15)]);
  const name = (p) => { const t = md(cut(p.title, 90)); return p.dc_chan && p.dc_chan !== app.cfg.dc_channel ? `[${t}](${link(app, p.dc_chan)})` : `**${t}**`; };
  const list = [
    '### Prossime serate', ...(next.length ? next.map((p) => `${name(p)}\n${p.tbd ? `<t:${p.starts}:D>, ora da decidere` : `<t:${p.starts}:F>`}`) : ['Nessuna in programma.']),
    ...(open.length ? ['### Proposte senza data', open.map((p) => `${name(p)}${p.poll_end ? ', si vota la data' : ''}`).join('\n')] : []),
    '### Comandi, da scrivere qui sotto',
    '`/serata` crea una serata, `/sposta` e `/annulla` la cambiano\n`/film` mostra il catalogo, `/aggiungi` ci mette un titolo\n`/entra` collega il sito o unisce il tuo account Telegram',
  ];
  return {
    embeds: [{ title: 'Arkanight WatchParty', color: 0xffcf2e, description: list.join('\n').slice(0, 4000), footer: { text: 'Si aggiorna da solo ogni 5 minuti. Gli orari sono indicativi.' } }],
    components: app.base ? [{ type: 1, components: [{ type: 2, style: 5, label: 'Apri il sito', url: app.base }] }] : [], allowed_mentions: { parse: [] },
  };
}

const forget = (app) => setCfg(app, { dc_board: '', dc_board_msg: '', dc_board_sig: '', dc_board_seek: String(app.now) });

/** Ogni 5 minuti: trova il post, poi riscrive il messaggio solo se il programma è cambiato. */
export async function tickBoard(app) {
  if (!hasDc(app) || !app.cfg.dc_forum || app.cfg.dc_board === 'no') return;
  if (!app.cfg.dc_board) {
    if (app.now - +(app.cfg.dc_board_seek || 0) < 1500) return;
    await setCfg(app, { dc_board_seek: String(app.now) });
    const t = await find(app);
    if (!t) return;
    await setCfg(app, { dc_board: t.id, dc_board_name: cut(t.name, 60) });
  }
  const chan = `/channels/${app.cfg.dc_board}`, body = await content(app), sig = JSON.stringify(body);
  const wake = () => dc(app, 'PATCH', chan, { archived: false });
  try {
    // Discord archivia i post fermi da una settimana: una volta al giorno si tiene aperto.
    if (app.now - +(app.cfg.dc_board_wake || 0) > 86000) { await setCfg(app, { dc_board_wake: String(app.now) }); await wake(); }
    if (sig === app.cfg.dc_board_sig) return;
    const id = app.cfg.dc_board_msg;
    if (/^\d+$/.test(id || '')) {
      try { await dc(app, 'PATCH', `${chan}/messages/${id}`, body); return await setCfg(app, { dc_board_sig: sig }); } catch (e) { if (!/unknown message/i.test(e.message)) throw e; } // cancellato: se ne scrive uno nuovo
    }
    // Si prenota prima: due controlli insieme non devono lasciare due messaggi.
    const mine = await app.run(`INSERT INTO kv(k,v) VALUES('dc_board_msg','?'||?1) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE kv.v=?2`, app.now, id || '');
    if (!mine.meta.changes) return;
    const m = await dc(app, 'POST', `${chan}/messages`, { ...body, flags: 4096 }); // senza suono
    await setCfg(app, { dc_board_msg: m.id, dc_board_sig: sig });
  } catch (e) {
    if (/unknown channel/i.test(e.message)) return forget(app);
    if (/archived/i.test(e.message)) await wake().catch(() => null);
    throw e;
  }
}

/** Dalla configurazione: smettere di usare il post, o tornare a cercarlo. */
export async function setBoard(app, on) {
  if (!on && /^\d+$/.test(app.cfg.dc_board_msg || '') && boardOf(app)) await dc(app, 'DELETE', `/channels/${app.cfg.dc_board}/messages/${app.cfg.dc_board_msg}`).catch(() => null);
  await setCfg(app, { dc_board: on ? '' : 'no', dc_board_msg: '', dc_board_sig: '', dc_board_seek: '0' });
  if (on) await tickBoard(app);
}
