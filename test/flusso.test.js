import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, day } from './mondo.js';
import { SCHEMA } from '../src/db.js';
import { deflateRawSync, crc32 } from 'node:zlib';

let w;
const last = (calls, end) => calls.filter((c) => c.path.endsWith(end)).at(-1);
const count = (sql) => w.db.prepare(sql).first().then((r) => r.n);
before(async () => { w = await makeWorld(); await w.setup(); });
after(() => w.mf.dispose());

test('configurazione: password, webhook, comandi', async () => {
  assert.equal((await w.post('/api/setup', { key: 'sbagliata' })).status, 401);
  assert.ok(last(w.calls, 'setWebhook').body.url === 'https://wp.test/telegram');
  assert.equal(last(w.calls, '/guilds/70000/commands').body.length, 14);
  const kv = Object.fromEntries((await w.db.prepare('SELECT * FROM kv').all()).results.map((r) => [r.k, r.v]));
  assert.equal(kv.tg_chat, '-500'); assert.equal(kv.tg_code, '');
});

test('estranei: firma falsa, altro server, altro gruppo, chat privata', async () => {
  assert.equal(await w.dc(1, 1, {}, { badSign: true }), 401);
  assert.match((await w.cmd(1, 'serate', {}, { guild: '666' })).data.content, /solo nel server/);
  assert.equal((await w.post('/telegram', { message: {} })).status, 401);
  const c = await w.since(() => w.tgMsg(99, '/serata Alien domani 21:30', true));
  assert.match(last(c, 'sendMessage').body.text, /Non ti riconosco/);
  assert.equal(await count('SELECT COUNT(*) n FROM parties'), 0);
  assert.equal((await w.api('party', 'x'.repeat(40), { film: 348, date: day(1), time: '21:30' })).status, 400);
});

test('serata creata da Discord: annunciata ovunque, un doppio invio non la duplica', async () => {
  const c = await w.since(() => w.cmd(10, 'serata', { film: 'id:348', giorno: day(3), ora: '21:30' }));
  const m = last(c, '/channels/80000/messages').body;
  assert.match(m.content, /@everyone Nuova serata/); assert.deepEqual(m.allowed_mentions.parse, ['everyone']);
  for (const x of ['117 min', 'Ridley Scott', 'Sigourney Weaver, Tom Skerritt']) assert.ok(m.embeds[0].description.includes(x), x);
  assert.match(last(c, 'sendPhoto').body.caption, /117 min[\s\S]*Ridley Scott[\s\S]*Sigourney Weaver, Tom Skerritt/);
  assert.equal(last(c, '/scheduled-events').body.channel_id, '81000');
  assert.match(last(c, '@original').body.content, /Ho avvisato il gruppo/);
  const again = await w.since(() => Promise.all([w.cmd(10, 'serata', { film: 'id:348', giorno: day(3), ora: '21.30' }), w.cmd(10, 'serata', { film: 'id:348', giorno: day(3), ora: '21:30' })]));
  assert.ok(!last(again, 'sendPhoto')); assert.equal(await count('SELECT COUNT(*) n FROM parties'), 1);
});

test('risposta da Telegram: si aggiorna anche la scheda Discord', async () => {
  const c = await w.since(() => w.tgPress(2, 'r:1:yes'));
  const f = c.find((x) => x.method === 'PATCH' && x.path.includes('/channels/80000/messages/')).body.embeds[0].fields[0];
  assert.match(f.name, /\(2\)/); assert.match(f.value, /Disc10, Tele2/);
  assert.match(last(c, 'editMessageCaption').body.caption, /Mi interessa \(2\)/);
  const r = await w.dc(11, 3, { custom_id: 'r:1:maybe' });
  assert.equal(r.type, 7); assert.match(r.data.embeds[0].fields[1].name, /Forse \(1\)/);
});

test('la scheda Telegram viene registrata, e ricollegata se mancava', async () => {
  const row = () => w.db.prepare('SELECT tg_msg, tg_photo FROM parties WHERE id=1').first();
  const before = await row(); assert.ok(before.tg_msg > 0); assert.equal(before.tg_photo, 1);
  await w.reset(1, 'tg_msg=NULL, tg_photo=0');
  const c = await w.since(() => w.tgPress(2, 'r:1:yes', false, { message_id: 77, photo: [{ file_id: 'a' }] }));
  assert.equal(last(c, 'editMessageCaption').body.message_id, 77); assert.deepEqual(await row(), { tg_msg: 77, tg_photo: 1 });
});

test('Telegram: percorso guidato film, giorno, ora', async () => {
  let c = await w.since(() => w.tgMsg(2, '/serata alien'));
  let kb = last(c, 'sendMessage').body.reply_markup.inline_keyboard;
  assert.deepEqual(kb.map((r) => r[0].text), ['Alien (1979)', 'Aliens - Scontro finale (1986)']);
  c = await w.since(() => w.tgPress(3, kb[1][0].callback_data));
  assert.match(last(c, 'answerCallbackQuery').body.text, /spetta a chi/);
  c = await w.since(() => w.tgPress(2, kb[1][0].callback_data));
  kb = last(c, 'editMessageText').body.reply_markup.inline_keyboard; assert.equal(kb[0][1].text, 'Domani');
  c = await w.since(() => w.tgPress(2, kb[1][1].callback_data));
  kb = last(c, 'editMessageText').body.reply_markup.inline_keyboard; assert.equal(kb.at(-1)[0].text, 'Ora da decidere');
  for (const b of kb.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  c = await w.since(() => w.tgPress(2, kb[1][0].callback_data));
  assert.match(last(c, 'editMessageText').body.text, /Fatto: Aliens/);
  assert.ok(last(c, '/channels/80000/messages'));
});

test('spostare e annullare: solo chi organizza o un amministratore', async () => {
  let c = await w.since(() => w.cmd(11, 'annulla', { serata: '1' }));
  assert.match(last(c, '@original').body.content, /solo chi ha creato/);
  c = await w.since(() => w.cmd(10, 'sposta', { serata: '1', giorno: day(4), ora: '22' }));
  assert.match(last(c, '/channels/80000/messages').body.content, /<@10> <@11> Serata spostata/);
  assert.match(last(c, 'sendMessage').body.text, /spostata[\s\S]*tg:\/\/user\?id=2/);
  assert.ok(c.find((x) => x.path.includes('/scheduled-events/') && x.body.scheduled_start_time));
  c = await w.since(() => w.cmd(12, 'annulla', { serata: '2' }, { admin: true }));
  assert.match(last(c, 'sendMessage').body.text, /annullata/);
  assert.equal(c.find((x) => x.path.includes('/scheduled-events/')).body.status, 4);
});

test('promemoria: una volta sola, e se una piattaforma è giù l\'altra avvisa', async () => {
  const now = Math.floor(Date.now() / 1000);
  await w.reset(1, `starts=${now + 1700}, r_30=0`);
  w.down.add('discord.com');
  const c = await w.since(async () => { await Promise.all([w.tick(), w.tick()]); });
  w.down.clear();
  const tgm = c.filter((x) => x.path.endsWith('sendMessage'));
  assert.equal(tgm.length, 1); assert.match(tgm[0].body.text, /Si comincia tra 28 minuti[\s\S]*Tele2/);
  assert.equal((await w.since(() => w.tick())).filter((x) => /sendMessage|\/messages$/.test(x.path)).length, 0);
  await w.reset(1, `r_30=0`); w.down.add('discord.com').add('api.telegram.org');
  await w.tick(); w.down.clear();
  const d = await w.since(() => w.tick());
  assert.match(last(d, '/channels/80000/messages').body.content, /<@10> <@11> Si comincia/);
});

test('inizio e fine: l\'evento Discord parte e si chiude da solo', async () => {
  const now = Math.floor(Date.now() / 1000);
  await w.reset(1, `starts=${now - 60}`);
  assert.equal(last(await w.since(() => w.tick()), '').body.status, 2);
  await w.reset(1, `starts=${now - 5 * 3600}`);
  assert.equal((await w.since(() => w.tick())).find((x) => x.path.includes('/scheduled-events/')).body.status, 3);
});

test('catalogo senza duplicati, con tutti i campi, da Discord e Telegram', async () => {
  await w.cmd(10, 'aggiungi', { film: 'id:348' }); await w.tgMsg(2, 'https://letterboxd.com/film/alien/', true);
  await w.tgMsg(2, '/aggiungi https://letterboxd.com/mario/film/parasite-2019/'); await w.tgMsg(2, 'https://www.imdb.com/title/tt0078748/', true);
  const r = await w.cmd(11, 'film'), d = r.data.embeds[0].description;
  assert.match(d, /\*\*Alien \(1979\)\*\*\n117 min, regia di Ridley Scott, con Sigourney Weaver, Tom Skerritt\nInteressa a [^\n,]+, [^\n,]+/);
  assert.match(d, /Parasite \(2019\)/); assert.equal(d.match(/Alien \(1979\)/g).length, 1);
  const c = await w.since(() => w.tgMsg(3, '/film bong'));
  assert.match(last(c, 'sendMessage').body.text, /1\. <b>Parasite/);
  const s = await w.dc(10, 4, { name: 'serata', options: [{ name: 'film', value: 'ali', focused: true }] });
  assert.deepEqual(s.data.choices.map((x) => x.value), ['id:348', 'id:679']);
});

test('Letterboxd: nickname, unione degli account, film visti tolti da soli', async () => {
  let c = await w.since(() => w.cmd(10, 'letterboxd', { nickname: 'nessuno' }));
  assert.match(last(c, '@original').body.content, /non esiste nessun profilo/);
  await w.cmd(10, 'letterboxd', { nickname: 'Mario' });
  c = await w.since(() => w.tgMsg(2, '/letterboxd mario', true));
  assert.match(last(c, 'sendMessage').body.text, /condividono la tua lista[\s\S]*watchlist NON arriva da sola/);
  assert.equal(await w.token('dc', 10), await w.token('tg', 2));
  assert.equal(await count('SELECT COUNT(*) n FROM wishes WHERE film_id=348'), 1);
  c = await w.since(() => w.cmd(11, 'letterboxd', { nickname: 'mario' }));
  assert.match(last(c, '@original').body.content, /già collegato/);
  w.diary = 3; await w.db.prepare('UPDATE people SET lb_checked=0').run(); await w.tick(1);
  assert.equal(await count('SELECT COUNT(*) n FROM wishes WHERE film_id=348'), 0);
  await w.cmd(10, 'aggiungi', { film: 'id:348' }); await w.db.prepare('UPDATE people SET lb_checked=0').run(); await w.tick(1);
  assert.equal(await count('SELECT COUNT(*) n FROM wishes WHERE film_id=348'), 1, 'chi vuole rivederlo può riaggiungerlo');
});

test('nel gruppo Telegram non compaiono mai i link personali', () => {
  for (const c of w.calls.filter((x) => x.host === 'api.telegram.org' && x.body?.chat_id !== 2 && x.body?.chat_id !== 99)) assert.doesNotMatch(JSON.stringify(c.body), /#(film|io)=/);
});

test('sito: nomi solo a chi è del gruppo; creazione, note con HTML, calendario', async () => {
  const t = await w.token('tg', 2);
  const r = await w.api('party', t, { film: 603, date: day(5), time: '21:00', note: '<b>pizza</b>, birra; e "altro"' });
  assert.equal(r.status, 200); assert.equal(r.parties.at(-1).film.director, 'Lana Wachowski e Lilly Wachowski');
  const anon = await w.api('state'); assert.equal(anon.parties.at(-1).names, null); assert.equal(anon.parties.at(-1).host, null); assert.equal(anon.parties.at(-1).count.yes, 1);
  assert.match(last(w.calls, 'sendMessage').body.text, /&lt;b&gt;pizza/);
  assert.match((await w.api('party', t, { film: 603, date: '2020-01-01', time: '21:00' })).error, /passata/);
  assert.match((await w.api('party', t, { title: '', date: day(5), time: '21:00' })).error, /Scegli cosa guardare/);
  assert.equal((await w.api('party', t, { title: 'Serata horror', date: day(6), time: '21:00' })).status, 200);
  const ics = await (await w.mf.dispatchFetch(w.base + '/calendario.ics')).text();
  assert.match(ics, /SUMMARY:Matrix \(1999\)/); assert.match(ics.replace(/\r\n /g, ''), /<b>pizza<\/b>\\, birra\\; e/);
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)); assert.match(ics, /STATUS:CANCELLED/);
});

test('importazione: film trovati, omonimi, non trovati, ripetizione', async () => {
  const t = await w.token('dc', 11);
  const items = [{ title: 'The Matrix', year: 1999 }, { title: 'Parasite', year: 2019 }, { title: 'Film Inesistente', year: 1950 }];
  await w.api('import', t, { items }); await w.api('import', t, { items });
  let r; do { r = await w.api('import/step', t, {}); } while (r.pending || r.details);
  assert.deepEqual(r.failed, ['Film Inesistente']);
  const mine = await w.api('films?tab=miei', t);
  assert.deepEqual(mine.films.map((f) => f.title).sort(), ['Matrix', 'Parasite']); assert.ok(mine.films.every((f) => f.runtime));
  assert.equal((await w.api('films?tab=popolari')).status, 200, 'si vedono anche da ospite');
});

test('TMDB non risponde: messaggio chiaro, nessuna serata a metà', async () => {
  const n = await count('SELECT COUNT(*) n FROM parties'); w.down.add('api.themoviedb.org');
  const c = await w.since(() => w.tgMsg(3, '/serata Matrix domani 21:30')); w.down.clear();
  assert.match(last(c, 'sendMessage').body.text, /archivio dei film non risponde/);
  assert.equal(await count('SELECT COUNT(*) n FROM parties'), n);
});

test('ora da decidere: creata, ricordata al mattino, poi fissata', async () => {
  const w2 = await makeWorld();
  try {
    await w2.setup();
    let c = await w2.since(() => w2.cmd(10, 'serata', { film: 'id:348', giorno: day(2) }));
    assert.match(last(c, 'sendPhoto').body.caption, /ora da decidere/); assert.match(last(c, '/channels/80000/messages').body.embeds[0].description, /ora da decidere/);
    assert.doesNotMatch(JSON.stringify(c.map((x) => x.body)), /23:59|<t:/); assert.ok(!last(c, '/scheduled-events'), 'nessun evento Discord con un orario finto');
    assert.match(last(c, '@original').body.content, /\/sposta/);
    const t = await w2.token('dc', 10); let s = await w2.api('state', t);
    assert.deepEqual([s.parties[0].tbd, s.parties[0].time, s.parties[0].date], [true, null, day(2)]);
    let ics = await (await w2.mf.dispatchFetch(w2.base + '/calendario.ics')).text();
    assert.match(ics, new RegExp('DTSTART;VALUE=DATE:' + day(2).replace(/-/g, ''))); assert.doesNotMatch(ics, /VALARM/);
    // a ridosso di mezzanotte non parte nessun "si comincia tra"
    const keep = (await w2.db.prepare('SELECT starts FROM parties').first()).starts;
    await w2.reset(1, `starts=${Math.floor(Date.now() / 1000) + 1200}`);
    assert.equal((await w2.since(() => w2.tick())).filter((x) => /sendMessage|\/messages$/.test(x.path) && /Si comincia/.test(JSON.stringify(x.body))).length, 0);
    await w2.reset(1, `starts=${keep}`);
    // si fissa solo l'ora
    c = await w2.since(() => w2.cmd(10, 'sposta', { serata: '1', ora: '21:15' }));
    assert.match(last(c, '/channels/80000/messages').body.content, /@everyone Ora decisa/); assert.match(last(c, 'sendMessage').body.text, /Ora decisa[\s\S]*alle 21:15/);
    assert.ok(last(c, '/scheduled-events').body.scheduled_start_time);
    s = await w2.api('state', t); assert.deepEqual([s.parties[0].time, s.parties[0].date], ['21:15', day(2)]);
    // si sposta solo il giorno: l'ora resta
    c = await w2.since(() => w2.cmd(10, 'sposta', { serata: '1', giorno: day(5) }));
    s = await w2.api('state', t); assert.deepEqual([s.parties[0].time, s.parties[0].date], ['21:15', day(5)]);
    assert.match(last(c, 'sendMessage').body.text, /Prima era[\s\S]*21:15/);
    c = await w2.since(() => w2.cmd(10, 'sposta', { serata: '1' })); assert.equal(c.length, 0);
    // si torna a "da decidere": l'evento Discord viene tolto
    c = await w2.since(() => w2.api('move', t, { party: 1, date: day(6), tbd: true }));
    assert.equal(c.find((x) => x.path.includes('/scheduled-events/')).body.status, 4);
    assert.match((await w2.api('move', t, { party: 1, date: day(6), tbd: true })).error, /Non è cambiato nulla/);
  } finally { await w2.mf.dispose(); }
});

test('Telegram: spostare con un orario preciso, o solo il giorno', async () => {
  const w2 = await makeWorld();
  try {
    await w2.setup();
    await w2.tgMsg(2, '/serata parasite domani 21:30');
    const t = await w2.token('tg', 2), st = async () => { const p = (await w2.api('state', t)).parties[0]; return [p.date, p.time]; };
    let c = await w2.since(() => w2.tgMsg(2, '/sposta 21:15')), kb = last(c, 'sendMessage').body.reply_markup.inline_keyboard;
    await w2.tgPress(2, kb[0][0].callback_data); assert.deepEqual(await st(), [day(1), '21:15']);
    c = await w2.since(() => w2.tgMsg(2, '/sposta')); kb = last(c, 'sendMessage').body.reply_markup.inline_keyboard;
    c = await w2.since(() => w2.tgPress(2, kb[0][0].callback_data)); kb = last(c, 'editMessageText').body.reply_markup.inline_keyboard;
    assert.equal(kb[0][0].text, 'Stesso giorno');
    c = await w2.since(() => w2.tgPress(2, kb[1][2].callback_data)); kb = last(c, 'editMessageText').body.reply_markup.inline_keyboard;
    assert.equal(kb[0][0].text, 'Stessa ora'); for (const b of kb.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
    await w2.tgPress(2, kb[0][0].callback_data); assert.deepEqual(await st(), [day(2), '21:15']);
    c = await w2.since(() => w2.tgMsg(2, '/sposta boh')); assert.match(last(c, 'sendMessage').body.text, /Non capisco la nuova data/);
    c = await w2.since(() => w2.tgMsg(2, '/sposta')); kb = last(c, 'sendMessage').body.reply_markup.inline_keyboard;
    await w2.tgPress(2, kb[0][0].callback_data.replace(':-:-:', ':=:x:')); assert.deepEqual(await st(), [day(2), null]);
  } finally { await w2.mf.dispose(); }
});

test('aggiornamento: il database già in uso conserva le serate', async () => {
  const w2 = await makeWorld();
  try {
    const old = SCHEMA.map((x) => x.replace(/, tbd INTEGER DEFAULT 0, dc_chan[^)]*checked INTEGER DEFAULT 0/, '').replace(', src TEXT', '').replace(', boss INTEGER DEFAULT 0', '').replace(', merge INTEGER', '')); assert.notDeepEqual(old, SCHEMA);
    await w2.db.batch([...old, `INSERT INTO kv VALUES('schema','1')`, `INSERT INTO parties(title,starts,created,changed) VALUES('Inception (2010)',${Math.floor(Date.now() / 1000) + 9000},1,1)`].map((x) => w2.db.prepare(x)));
    const s = await w2.api('state'); assert.equal(s.parties[0].title, 'Inception (2010)'); assert.equal(s.parties[0].tbd, false); assert.ok(s.parties[0].time);
    assert.equal((await w2.db.prepare(`SELECT v FROM kv WHERE k='schema'`).first()).v, '12');
  } finally { await w2.mf.dispose(); }
});

test('forum Discord: ogni serata diventa un post con etichetta, avvisi e titolo aggiornati', async () => {
  const w2 = await makeWorld();
  try {
    await w2.setup('82000');
    let c = await w2.since(() => w2.cmd(10, 'serata', { film: 'id:348', giorno: day(2), ora: '21:30' }));
    const post = last(c, '/channels/82000/threads').body;
    assert.match(post.name, /^Alien \(1979\), .* 21:30$/); assert.deepEqual(post.applied_tags, ['1']); assert.match(post.message.content, /@everyone/); assert.equal(post.message.components[0].components.length, 4);
    const row = await w2.db.prepare('SELECT dc_msg, dc_chan FROM parties').first(); assert.equal(row.dc_msg, row.dc_chan);
    c = await w2.since(() => w2.tgPress(2, 'r:1:yes')); assert.ok(c.some((x) => x.path.endsWith(`/channels/${row.dc_chan}/messages/${row.dc_msg}`)));
    w2.archived = true; c = await w2.since(() => w2.tgPress(3, 'r:1:yes'));
    assert.equal(c.filter((x) => x.method === 'PATCH' && x.path.includes(`/messages/${row.dc_msg}`)).length, 2, 'riapre il post archiviato e riprova');
    c = await w2.since(() => w2.cmd(10, 'sposta', { serata: '1', giorno: day(3) }));
    assert.match(c.find((x) => x.method === 'PATCH' && x.path.endsWith(`/channels/${row.dc_chan}`)).body.name, /21:30$/);
    assert.ok(c.some((x) => x.method === 'POST' && x.path.endsWith(`/channels/${row.dc_chan}/messages`)), 'gli avvisi vanno nel post');
    c = await w2.since(() => w2.cmd(10, 'annulla', { serata: '1' })); assert.match(c.find((x) => x.body?.name && x.path.endsWith(`/channels/${row.dc_chan}`)).body.name, /^ANNULLATA/);
    const t = await w2.token('dc', 10);
    for (const [kind, tag] of [['serie tv', '2'], ['manga', '4'], ['inventato', '5']]) {
      c = await w2.since(() => w2.api('party', t, { title: 'Prova ' + kind, kind, date: day(4), tbd: true })); assert.deepEqual(last(c, '/channels/82000/threads').body.applied_tags, [tag]);
    }
    assert.match(last(c, '/channels/82000/threads').body.name, /ora da decidere$/);
    c = await w2.since(() => w2.post('/api/setup', { key: 'chiave-di-prova', action: 'test' })); assert.ok(!last(c, '/threads'));
  } finally { await w2.mf.dispose(); }
});

test('dal forum al sito: post vecchi in silenzio, post nuovi con scheda, date riconosciute', async () => {
  const w2 = await makeWorld();
  try {
    await w2.setup('82000');
    assert.ok(w2.flags & (1 << 19), 'il bot chiede di poter leggere il testo dei messaggi');
    const dmy = (n) => { const [y, m, d] = day(n).split('-'); return `${+d}/${+m}/${y}`; };
    w2.addPost('Black Clover Ep 179', 'chi c\'è? <@50>', '3', { ago: 5 * 86400 });
    w2.addPost('Film di ieri', `Il ${dmy(-3)} dalle 17:00`, '1', { ago: 6 * 86400 });
    w2.addPost('Un manga insieme', 'leggiamo!', '4', { ago: 86400 }); const other = w2.addPost('Arkaraoke', 'karaoke', '5', { ago: 86400, nth: 7 }); w2.addPost('Senza etichetta', 'boh', null, { ago: 86400, nth: 8 });
    let c = await w2.since(() => w2.tick());
    assert.equal(c.filter((x) => x.method === 'POST' && /messages$|sendMessage|sendPhoto/.test(x.path)).length, 0, 'nessun messaggio per i post già presenti');
    const t = await w2.token('dc', 50); let s = await w2.api('state', t);
    assert.deepEqual(s.ideas.map((p) => [p.title, p.kind, p.poster, p.host, p.date]), [['Black Clover Ep 179', 'anime', '/clover.jpg', 'Autore 50', null]]);
    assert.equal(s.parties.length, 0, 'la serata già passata non entra');

    await new Promise((r) => setTimeout(r, 1100));
    const film = w2.addPost('Parasite', `Tocca esserci! ${dmy(2)} alle 21:30 https://x.y/z`, '1', { ago: 0, user: 51 });
    const idea = w2.addPost('Serata a sorpresa', 'scegliamo insieme', '2', { ago: 0, user: 52, nth: 1 });
    c = await w2.since(() => Promise.all([w2.tick(), w2.tick()]));
    s = await w2.api('state', t);
    assert.deepEqual(s.parties.map((p) => [p.title, p.date, p.time, p.film.director, p.host]), [['Parasite (2019)', day(2), '21:30', 'Bong Joon-ho', 'Autore 51']]);
    assert.deepEqual(s.ideas.map((p) => p.title), ['Serata a sorpresa', 'Black Clover Ep 179']);
    const cards = c.filter((x) => x.path.endsWith(`/channels/${film.id}/messages`)); assert.equal(cards.length, 1); assert.doesNotMatch(cards[0].body.content, /@everyone/);
    assert.equal(c.filter((x) => /sendPhoto|sendMessage/.test(x.path)).length, 2, 'una volta sola su Telegram, per ciascuna'); assert.ok(last(c, '/scheduled-events')); assert.ok(!last(c, '/channels/82000/threads'), 'non apre un secondo post');

    // si risponde e si fissa la data
    const id = s.ideas[0].id;
    c = await w2.since(() => w2.dc(10, 3, { custom_id: `r:${id}:yes` })); assert.match(last(c, '').body.caption || last(c, '').body.text, /data da decidere[\s\S]*Mi interessa \(2\)/);
    assert.match((await w2.api('move', t, { party: id, date: day(4), time: '21:00' })).error, /solo chi ha creato/);
    c = await w2.since(() => w2.cmd(52, 'sposta', { serata: String(id), ora: '21:00' })); assert.match(last(c, '@original').body.content, /indica anche quello/);
    c = await w2.since(() => w2.cmd(52, 'sposta', { serata: String(id), giorno: day(4) }));
    assert.match(c.find((x) => x.path.endsWith(`/channels/${idea.id}/messages`)).body.content, /Data decisa/);
    s = await w2.api('state', t); assert.ok(s.parties.some((p) => p.id === id && p.tbd && p.date === day(4)));

    // l'autore aggiunge la data al post; un altro post viene cancellato
    const later = w2.addPost('Matrix', 'quando volete', '1', { ago: 0, user: 53, nth: 2 }), gone = w2.addPost('Boh', 'mah', '3', { ago: 0, user: 53, nth: 3 });
    await w2.tick(); s = await w2.api('state', t); assert.equal(s.ideas.length, 3);
    later.msg.content = `facciamo il ${dmy(6)}`; later.msg.edited_timestamp = new Date().toISOString(); gone.msg = null;
    await w2.db.prepare('UPDATE parties SET checked=0').run(); for (let i = 0; i < 3; i++) await w2.tick();
    s = await w2.api('state', t); assert.ok(s.parties.some((p) => p.title === 'Matrix (1999)' && p.date === day(6))); assert.deepEqual(s.ideas.map((p) => p.title), ['Black Clover Ep 179']);

    // nel post cambia solo l'ora: il giorno spostato dal sito non viene toccato
    await w2.api('move', await w2.token('dc', 51), { party: s.parties.find((p) => p.title.startsWith('Parasite')).id, date: day(7), time: '20:00' });
    film.msg.content = `Tocca esserci! ${dmy(2)} alle 22:15`; film.msg.edited_timestamp = new Date().toISOString();
    await w2.db.prepare('UPDATE parties SET checked=0').run(); for (let i = 0; i < 3; i++) await w2.tick();
    s = await w2.api('state', t); assert.deepEqual(s.parties.filter((p) => p.title.startsWith('Parasite')).map((p) => [p.date, p.time]), [[day(7), '22:15']]);
    // etichetta corretta dopo: ora entra
    other.applied_tags = ['3']; await w2.tick(); s = await w2.api('state', t); assert.deepEqual(s.ideas.map((p) => p.title), ['Arkaraoke', 'Black Clover Ep 179']);
    await w2.api('cancel', await w2.token('dc', 50), { party: s.ideas[0].id }); s = await w2.api('state', t);

    // una proposta ritirata non torna; il calendario non contiene proposte senza data
    c = await w2.since(() => w2.api('cancel', t, { party: s.ideas[0].id })); assert.match(last(c, 'sendMessage').body.text, /Proposta ritirata/);
    await w2.tick(); assert.equal((await w2.api('state', t)).ideas.length, 0);
    assert.doesNotMatch(await (await w2.mf.dispatchFetch(w2.base + '/calendario.ics')).text(), /1970|Black Clover/);

    // senza accesso al canale: errore visibile in configurazione, promemoria comunque attivi
    w2.down.add('discord.com'); await w2.tick(); w2.down.clear();
    const st = await (await w2.post('/api/setup', { key: 'chiave-di-prova' })).json(); assert.match(st.discord.forum.last.error, /giù/); assert.equal(st.discord.forum.reads, true);
    const ok = await (await w2.post('/api/setup', { key: 'chiave-di-prova', action: 'sync' })).json(); assert.equal(ok.discord.forum.last.error, undefined);
  } finally { await w2.mf.dispose(); }
});

const NOW = () => Math.floor(Date.now() / 1000);
const w2do = (channel, fn, alerts = true) => async () => { const w2 = await makeWorld(); try { await w2.setup(channel, alerts); await fn(w2); } finally { await w2.mf.dispose(); } };
const row1 = (w2, sql) => w2.db.prepare(sql).first();

test('chi aveva il film in lista viene avvisato per nome, chi organizza no', w2do('80000', async (w2) => {
  for (const u of [10, 11]) await w2.cmd(u, 'aggiungi', { film: 'id:348' });
  await w2.tgMsg(3, '/aggiungi https://www.themoviedb.org/movie/348');
  const c = await w2.since(() => w2.cmd(10, 'serata', { film: 'id:348', giorno: day(2), ora: '21:30' }));
  const m = last(c, '/channels/80000/messages').body;
  assert.match(m.content, /Volevate vederlo: <@11>$/); assert.deepEqual(m.allowed_mentions, { parse: ['everyone'], users: ['11'] });
  assert.match(last(c, 'sendMessage').body.text, /Volevate vedere <b>Alien<\/b>: <a href="tg:\/\/user\?id=3">Tele3/);
  const d = await w2.since(() => w2.cmd(10, 'serata', { film: 'id:603', giorno: day(2), ora: '21:30' })); assert.ok(!d.some((x) => /Volevate/.test(x.body?.text || ''))); assert.doesNotMatch(last(d, '/channels/80000/messages').body.content, /Volevate/);
}));

test('votazione della data: voti da ovunque, pareggio al giorno più vicino, chiusura da sola', w2do('82000', async (w2) => {
  let c = await w2.since(() => w2.tgMsg(2, `/vota Alien (1979) ${day(3).slice(8)}/${day(3).slice(5, 7)} 21:30, ${day(4).slice(8)}/${day(4).slice(5, 7)} 21:00, ${day(5).slice(8)}/${day(5).slice(5, 7)}`));
  const post = last(c, '/channels/82000/threads').body; assert.match(post.name, /data da votare$/); assert.equal(post.message.components[0].components.length, 3); assert.match(post.message.content, /Votate la data/);
  assert.ok(!last(c, '/scheduled-events')); assert.equal(last(c, 'sendPhoto').body.reply_markup.inline_keyboard.length, 3);
  const o = (await w2.db.prepare('SELECT id FROM options ORDER BY starts').all()).results.map((x) => x.id), t = await w2.token('tg', 2);
  let r = await w2.dc(10, 3, { custom_id: `o:${o[1]}` }); assert.equal(r.type, 7); assert.match(r.data.components[0].components[1].label, /21:00 \(1\)$/);
  await w2.tgPress(2, `o:${o[1]}`); await w2.tgPress(2, `o:${o[0]}`); await w2.tgPress(3, `o:${o[0]}`);
  await w2.tgPress(3, `o:${o[2]}`); await w2.tgPress(3, `o:${o[2]}`); // messo e tolto
  let s = await w2.api('state', t); assert.deepEqual(s.ideas[0].poll.options.map((x) => [x.n, x.mine]), [[2, true], [2, true], [0, false]]); assert.equal(s.ideas[0].count.yes, 3); assert.equal(s.ideas[0].poll.options[2].time, null);
  assert.equal((await w2.api('state')).ideas[0].poll.options[0].names, null);
  assert.match((await w2.api('poll/close', await w2.token('dc', 10), { party: 1 })).error, /solo chi ha creato/);
  await w2.tick(); assert.equal((await w2.api('state', t)).parties.length, 0, 'non si chiude prima del tempo');
  await w2.reset(1, `poll_end=${NOW() - 5}`); c = await w2.since(() => Promise.all([w2.tick(), w2.tick()]));
  assert.equal(c.filter((x) => /Votazione chiusa, 2 voti/.test(JSON.stringify(x.body))).length, 2, 'un avviso per piattaforma');
  s = await w2.api('state', t); assert.deepEqual([s.parties[0].date, s.parties[0].time, s.ideas.length], [day(3), '21:30', 0]); assert.ok(last(c, '/scheduled-events'));
  assert.match(c.find((x) => x.body?.name && x.method === 'PATCH').body.name, /21:30$/);
  assert.match((await w2.api('vote', t, { option: o[0] })).error, /chiusa/);
}));

test('votazione: errori chiari, titoli con virgole, nessun voto, data fissata a mano', w2do('80000', async (w2) => {
  let c = await w2.since(() => w2.cmd(10, 'vota', { film: 'id:348', date: 'boh, domani 21:30' })); assert.match(JSON.stringify(c), /./) ;
  assert.match((await w2.cmd(10, 'vota', { film: 'id:348', date: 'boh, domani 21:30' })).data.content, /Non capisco "boh"/);
  c = await w2.since(() => w2.cmd(10, 'vota', { film: 'id:348', date: 'domani 21:30' })); assert.match(last(c, '@original').body.content, /almeno due giorni/);
  const t = await w2.token('dc', 10), op = (...d) => d.map((n) => ({ date: day(n), time: '21:00' }));
  assert.match((await w2.api('poll', t, { film: 348, options: op(1, 2, 3, 4, 5, 6) })).error, /cinque/); assert.match((await w2.api('poll', t, { film: 348, options: op(2, 2) })).error, /almeno due/);
  let s = await w2.api('poll', t, { title: 'Attack on Titan', kind: 'anime', options: op(4, 6), hours: 48 }); const id = s.created; assert.equal(s.ideas[0].kind, 'anime');
  c = await w2.since(() => w2.api('poll/close', t, { party: id })); assert.match(last(c, '/channels/80000/messages').body.content, /Nessuno ha votato/); s = await w2.api('state', t); assert.equal(s.ideas[0].poll, null);
  s = await w2.api('poll', t, { party: id, options: op(5, 7) }); assert.deepEqual(s.ideas[0].poll.options.map((x) => x.date), [day(5), day(7)]);
  s = await w2.api('move', t, { party: id, date: day(8), time: '20:00' }); assert.equal(s.parties.find((p) => p.id === id).poll, null); assert.equal(s.ideas.length, 0);
  const { parseOptions } = await import('../src/polls.js'), app = { now: NOW(), tz: 'Europe/Rome' };
  const w = parseOptions(app, 'Il buono, il brutto, il cattivo venerdì 21:30, sabato alle 21'); assert.equal(w.title, 'Il buono, il brutto, il cattivo'); assert.equal(w.options.length, 2);
}));

test('serie: la prossima puntata nasce da sola, si salta, si ferma, finisce', w2do('82000', async (w2) => {
  let c = await w2.since(() => w2.cmd(10, 'serie', { titolo: 'Black Clover', tipo: 'anime', giorno: day(2), ora: '21:30', episodio: 179, per_volta: 2, ultimo: 183 }));
  const post = last(c, '/channels/82000/threads').body; assert.match(post.name, /^Black Clover, ogni \S+ 21:30$/); assert.match(post.message.embeds[0].title, /episodi 179-180/); assert.match(post.message.embeds[0].description, /ogni /);
  await w2.tgPress(2, 'r:1:yes'); await w2.tgPress(3, 'r:1:no');
  const slot = (await row1(w2, 'SELECT rep_at FROM parties WHERE id=1')).rep_at, thread = (await row1(w2, 'SELECT dc_chan FROM parties WHERE id=1')).dc_chan;
  // questa volta era stata anticipata: la successiva torna all'orario fisso
  await w2.reset(1, `starts=${NOW() - 5 * 3600}, r_30=1`); c = await w2.since(() => Promise.all([w2.tick(), w2.tick()]));
  let p = await row1(w2, 'SELECT * FROM parties WHERE id=2'); assert.deepEqual([p.ep, p.ep_n, p.dc_chan], [181, 2, thread]); assert.ok(Math.abs(p.starts - slot - 7 * 86400) <= 3600);
  assert.equal((await row1(w2, 'SELECT COUNT(*) n FROM parties')).n, 2); assert.ok(!last(c, '/channels/82000/threads'), 'continua nello stesso post'); assert.match(last(c, `/channels/${thread}/messages`).body.content, /<@10> Prossimo appuntamento/);
  assert.deepEqual((await w2.db.prepare('SELECT answer FROM rsvps WHERE party_id=2').all()).results.map((x) => x.answer), ['yes', 'yes'], 'chi seguiva resta, chi aveva detto no no');
  const t = await w2.token('dc', 10); let s = await w2.api('state', t); assert.match(s.parties.at(-1).title, /episodi 181-182/); assert.match(s.parties.at(-1).rhythm, /^ogni /);
  // saltata: stesso episodio la volta dopo
  c = await w2.since(() => w2.cmd(10, 'annulla', { serata: '2' })); assert.match(last(c, '@original').body.content, /Saltata[\s\S]*La prossima/); assert.ok(c.some((x) => /si salta/.test(x.body?.content || '')));
  p = await row1(w2, 'SELECT * FROM parties WHERE id=3'); assert.equal(p.ep, 181);
  // l'ultima è più corta, poi la serie finisce
  await w2.reset(3, `starts=${NOW() - 5 * 3600}`); await w2.tick(); p = await row1(w2, 'SELECT * FROM parties WHERE id=4'); assert.deepEqual([p.ep, p.ep_n], [183, 1]);
  await w2.reset(4, `starts=${NOW() - 6 * 3600}`); await w2.tick(); assert.equal(await row1(w2, 'SELECT * FROM parties WHERE id=5'), null);
  // fermata
  s = await w2.api('party', t, { title: 'Harry Potter', kind: 'serie tv', date: day(1), time: '21:00', rep: { days: 7 } }); await w2.api('cancel', t, { party: s.created, stop: true }); assert.equal((await w2.api('state', t)).parties.filter((x) => !x.off && /Harry/.test(x.title)).length, 0);
  assert.match((await w2.api('party', t, { title: 'X', kind: 'anime', date: day(1), time: '21:00', rep: { days: 3 } })).error, /si ripete/);
}));

test('reazioni: contano come interesse, si tolgono, non scavalcano le risposte', w2do('82000', async (w2) => {
  await new Promise((r) => setTimeout(r, 1100));
  const t = w2.addPost('Parasite', 'dai!', '1', { ago: 0, user: 51 }); await w2.tick();
  await w2.dc(61, 3, { custom_id: 'r:1:no' });
  w2.reactions[t.id] = { '❤️': [60, 61, 62], '✅': [62, 63], '❌': [64], '😂': [65] };
  const c = await w2.since(() => w2.tick());
  const get = async () => { const s = await w2.api('state', await w2.token('dc', 51)); return s.ideas[0].names.yes; };
  assert.deepEqual(await get(), ['Autore 51', 'Reatt 60', 'Reatt 62', 'Reatt 63']); assert.ok(c.some((x) => x.path.endsWith('editMessageCaption')), 'le schede si aggiornano');
  w2.reactions[t.id] = { '❤️': [60] }; await w2.db.prepare('UPDATE parties SET checked=0').run(); await w2.tick(); assert.deepEqual(await get(), ['Autore 51', 'Reatt 60']);
  await w2.db.prepare('UPDATE parties SET checked=0').run(); assert.ok(!(await w2.since(() => w2.tick())).some((x) => x.path.endsWith('editMessageCaption')), 'se non cambia nulla non tocca le schede');
}));

test('voti, archivio e classifica', w2do('80000', async (w2) => {
  await w2.cmd(11, 'aggiungi', { film: 'id:348' }); await w2.cmd(10, 'serata', { film: 'id:348', giorno: day(1), ora: '21:30' }); await w2.tgPress(2, 'r:1:yes');
  const t = await w2.token('dc', 10); assert.match((await w2.api('rate', t, { party: 1, stars: 5 })).error, /dopo averlo visto/);
  await w2.reset(1, `starts=${NOW() - 30 * 3600}, ended=1`);
  if (+new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(new Date()) >= 10) {
    const c = await w2.since(() => Promise.all([w2.tick(), w2.tick()])); const q = c.filter((x) => /Com'era/.test(JSON.stringify(x.body || ''))); assert.equal(q.length, 2, 'una domanda per piattaforma');
    assert.match(q.find((x) => x.host === 'discord.com').body.content, /<@10>/); assert.match(q.find((x) => x.host !== 'discord.com').body.text, /user\?id=2/);
  }
  const r = await w2.dc(11, 3, { custom_id: 'k:1:4' }); assert.match(r.data.content, /Media 4 su 5, 1 voto/);
  assert.equal((await row1(w2, 'SELECT COUNT(*) n FROM wishes')).n, 0, 'chi vota ha visto: il film esce dalla sua lista');
  const c = await w2.since(() => w2.tgPress(2, 'k:1:5')); assert.match(last(c, 'editMessageText').body.text, /Media 4,5 su 5, 2 voti/);
  const y = +day(-1).slice(0, 4), a = await w2.api('archive?year=' + new Date(Date.now() - 30 * 36e5).getFullYear(), t); assert.ok(y);
  assert.deepEqual(a.parties.map((p) => [p.title, p.avg, p.votes, p.mine]), [['Alien', 4.5, 2, 0]]); assert.equal(a.stats.hours, 2); assert.equal(a.stats.hosts[0].name, 'Disc10'); assert.equal(a.stats.regulars.length, 3);
  const anon = await w2.api('archive?year=' + a.year); assert.deepEqual([anon.stats.hosts, anon.stats.regulars, anon.parties[0].names, anon.parties[0].host], [[], [], null, null]); assert.equal(anon.stats.best[0].title, 'Alien');
  assert.equal((await w2.api('rate', t, { party: 1, stars: 3, year: a.year })).parties[0].avg, 4);
  if (a.year === new Date().getFullYear()) { assert.match((await w2.cmd(10, 'classifica')).data.embeds[0].description, /I più amati\*\*\n1\. Alien, 4 su 5/); assert.match(last(await w2.since(() => w2.tgMsg(2, '/classifica')), 'sendMessage').body.text, /Chi organizza/); }
  // non si è fatta: tolta dall'archivio in silenzio
  const q = await w2.since(() => w2.api('cancel', t, { party: 1 })); assert.equal(q.filter((x) => x.host !== 'api.themoviedb.org').length, 0); assert.equal((await w2.api('archive?year=' + a.year, t)).parties.length, 0);
}));

test('il calendario avvisa che gli orari sono indicativi', async () => {
  assert.match((await (await w.mf.dispatchFetch(w.base + '/calendario.ics')).text()).replace(/\r\n /g, ''), /DESCRIPTION:Gli orari sono indicativi e possono subire variazioni/);
});

test('un dispositivo si collega con la conferma dal bot', w2do('80000', async (w2) => {
  // da ospite si vedono i film popolari e la ricerca, ma non si segna nulla
  const pop = await w2.api('films?tab=popolari'); assert.equal(pop.status, 200); assert.ok(pop.films.length > 0); assert.ok(pop.films.every((f) => !f.mine));
  assert.ok((await w2.api('films?tab=popolari&q=matrix')).films.length > 0);
  assert.match((await w2.api('wish', null, { film: 348, on: true })).error, /collega/);
  // Telegram: il link chiede conferma, solo il pulsante collega
  await w2.tgMsg(3, '/serate');
  await w2.tgMsg(3, '/aggiungi https://www.themoviedb.org/movie/348');
  const a = await w2.api('login', null, {}); assert.match(a.code, /^\d{6}$/); assert.equal(a.telegram, `https://t.me/${(await row1(w2, "SELECT v FROM kv WHERE k='tg_bot'")).v}?start=entra${a.code}`);
  const check = (l) => w2.api('login/check', null, { secret: l.secret });
  const c = await w2.since(() => w2.tgMsg(3, '/start entra' + a.code, true));
  const m = last(c, 'sendMessage').body; assert.ok(m.text.includes(a.code)); assert.equal((await check(a)).waiting, true);
  await w2.tgPress(3, m.reply_markup.inline_keyboard[0][0].callback_data, true);
  const got = await check(a); assert.equal(got.token, await w2.token('tg', 3));
  assert.deepEqual((await w2.api('films?tab=miei', got.token)).films.map((f) => f.id), [348]);
  // un altro non può prendersi un codice già usato
  assert.match(last(await w2.since(() => w2.tgMsg(4, '/entra ' + a.code)), 'sendMessage').body.text, /non è valido/); assert.equal((await check(a)).token, got.token);
  // Discord: si scrive il codice
  const b = await w2.api('login', null, {}); assert.match((await w2.cmd(10, 'entra', { codice: b.code.slice(0, 3) + ' ' + b.code.slice(3) })).data.content, /Fatto/); assert.equal((await check(b)).token, await w2.token('dc', 10));
  // scaduto o inventato
  const d = await w2.api('login', null, {}); await w2.db.prepare('UPDATE logins SET expires=1').run(); assert.equal((await check(d)).expired, true); assert.match((await w2.cmd(10, 'entra', { codice: d.code })).data.content, /non è valido/);
  assert.equal((await w2.api('login/check', null, {})).expired, true);
}));

test('unendo i due account, i dispositivi già collegati restano collegati', w2do('80000', async (w2) => {
  await w2.cmd(10, 'aggiungi', { film: 'id:348' }); await w2.tgMsg(2, '/serate'); const old = await w2.token('tg', 2);
  await w2.cmd(10, 'letterboxd', { nickname: 'mario' }); await w2.tgMsg(2, '/letterboxd mario', true);
  assert.notEqual(await w2.token('tg', 2), old);
  assert.deepEqual((await w2.api('films?tab=miei', old)).films.map((f) => f.id), [348]);
}));

test('dopo un aggiornamento i comandi nuovi si registrano da soli, una volta', w2do('80000', async (w2) => {
  await w2.db.prepare("DELETE FROM kv WHERE k='cmds'").run();
  const c = await w2.since(() => w2.tick()); assert.ok(last(c, '/commands').body.some((x) => x.name === 'entra')); assert.ok(last(c, 'setMyCommands'));
  assert.ok(!last(await w2.since(() => w2.tick()), '/commands'));
}));

/** Un vero archivio ZIP, come quello di Letterboxd: file in cartelle, compressi, con le liste cancellate. */
function zip(files) {
  const local = [], central = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), z = deflateRawSync(raw), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(h, n, z); central.push(c, n); at += 30 + n.length + z.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22), k = Object.keys(files).length;
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(k, 8); e.writeUInt16LE(k, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...local, cd, e]);
}
const WL = 'Date,Name,Year,Letterboxd URI\n2026-01-01,The Matrix,1999,x\n2026-01-02,Parasite,2019,x\n2026-01-03,"Titolo, ""strano""",1950,x\n';

test('la watchlist arriva mandando lo ZIP al bot in privato', w2do('80000', async (w2) => {
  await w2.tgMsg(3, '/serate');
  assert.match(last(await w2.since(() => w2.tgMsg(3, '/importa')), 'sendMessage').body.reply_markup.inline_keyboard[0][0].url, /start=importa$/);
  const help = last(await w2.since(() => w2.tgMsg(3, '/start importa', true)), 'sendMessage').body; assert.match(help.text, /data\/export[\s\S]*file ZIP/);
  assert.deepEqual(help.reply_markup.inline_keyboard, [[{ text: "Copia l'indirizzo", copy_text: { text: 'letterboxd.com/data/export' } }]], 'un link aprirebbe l\'app, che non esporta');
  let c = await w2.since(() => w2.tgDoc(3, 'f1', 'letterboxd-mario-2026.zip', zip({ 'profile.csv': 'a,b\n', 'deleted/watchlist.csv': 'Name,Year\nAlien,1979\n', 'watchlist.csv': WL, 'watched.csv': 'Date,Name,Year\n1,Aliens,1986\n' })));
  assert.match(last(c, 'sendMessage').body.text, /Ricevuto: 3 film/);
  await w2.since(() => Promise.all([w2.minute(), w2.minute()])); await w2.minute();
  const done = w2.calls.filter((x) => /^Fatto:/.test(x.body?.text || '')); assert.equal(done.length, 1, 'un solo avviso');
  assert.equal(done[0].body.chat_id, 3); assert.match(done[0].body.text, /<b>2<\/b> film[\s\S]*Titolo, &quot;strano&quot;/);
  const mine = await w2.api('films?tab=miei', await w2.token('tg', 3)); assert.deepEqual(mine.films.map((f) => f.title).sort(), ['Matrix', 'Parasite']);
  await w2.minute(); assert.ok((await w2.api('films?tab=miei', await w2.token('tg', 3))).films.every((f) => f.runtime));
  // solo il CSV va bene, ma non quello dei film visti
  c = await w2.since(() => w2.tgDoc(3, 'f2', 'watched.csv', Buffer.from('Date,Name,Year\n1,Aliens,1986\n'))); assert.match(last(c, 'sendMessage').body.text, /già visti/);
  c = await w2.since(() => w2.tgDoc(3, 'f3', 'watchlist.csv', Buffer.from('Date,Name,Year\n1,Aliens,1986\n'))); assert.match(last(c, 'sendMessage').body.text, /Ricevuto: 1 film/);
  await w2.minute(); assert.equal((await w2.api('films?tab=miei', await w2.token('tg', 3))).films.length, 3);
}));

test('file sbagliati: risposta chiara, niente nella lista', w2do('80000', async (w2) => {
  await w2.tgMsg(3, '/serate');
  const say = async (...a) => last(await w2.since(() => w2.tgDoc(3, ...a)), 'sendMessage')?.body.text;
  assert.match(await say('a', 'foto.pdf', Buffer.from('x')), /non so cosa fare/);
  assert.match(await say('b', 'rotto.zip', Buffer.from('non è uno zip, ma ha un nome da zip')), /non è un archivio valido/);
  assert.match(await say('c', 'altro.zip', zip({ 'ciao.txt': 'ciao' })), /non c'è la watchlist/);
  const z = zip({ 'watchlist.csv': WL }); z.fill(0xff, 45, 70); assert.match(await say('d', 'corrotto.zip', z), /Non riesco a leggere/);
  assert.match(await say('e', 'enorme.zip', Buffer.from('x'), true, { file_size: 3e7 }), /20 MB/);
  assert.match(last(await w2.since(() => w2.tgDoc(99, 'g', 'watchlist.csv', Buffer.from(WL))), 'sendMessage').body.text, /Non ti riconosco/);
  assert.equal(await say('f', 'watchlist.csv', Buffer.from(WL), false), undefined, 'nel gruppo i file si ignorano');
  assert.equal((await row1(w2, 'SELECT COUNT(*) n FROM imports')).n, 0);
  assert.equal((await row1(w2, "SELECT COUNT(*) n FROM kv WHERE k='last_error'")).n, 0, 'non sono errori del bot');
}));

test('catalogo: film, serie e anime insieme, senza confondere i numeri', w2do('80000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10);
  const pop = async (tipo) => (await w2.api('films?tab=popolari&tipo=' + tipo)).films.map((f) => [f.title, f.kind]);
  assert.deepEqual(await pop('serie'), [['Fargo', 'serie tv']]);
  assert.deepEqual(await pop('anime'), [['Cowboy Bebop', 'anime'], ['Black Clover', 'anime']], 'senza titolo italiano si usa quello inglese');
  assert.deepEqual((await pop('')).slice(0, 3), [['Alien', 'film'], ['Fargo', 'serie tv'], ['Cowboy Bebop', 'anime']], 'alternati');
  const hit = (await w2.api('films?tab=popolari&q=cowboy&tipo=')).films; assert.deepEqual(hit.map((f) => f.id), [-30991]);
  // Alien e Fargo hanno lo stesso numero su TMDB
  await w2.api('wish', t, { film: 348, on: true }); const f = (await w2.api('wish', t, { film: -348, on: true })).film;
  assert.deepEqual([f.title, f.kind, f.runtime, f.seasons, f.episodes, f.director, f.actor1, f.over], ['Fargo', 'serie tv', 53, 5, 51, 'Noah Hawley', 'Billy Bob Thornton', false]);
  await w2.api('wish', t, { film: -73223, on: true });
  const mine = async (tipo) => (await w2.api('films?tab=miei&tipo=' + tipo, t)).films.map((x) => x.id).sort((a, b) => a - b);
  assert.deepEqual(await mine(''), [-73223, -348, 348]); assert.deepEqual(await mine('film'), [348]); assert.deepEqual(await mine('serie'), [-348]); assert.deepEqual(await mine('anime'), [-73223]);
  assert.equal((await w2.api('films?tab=gruppo&tipo=anime')).films[0].actor1, 'Gakuto Kajiwara', 'nomi leggibili');
  await w2.api('wish', t, { film: 348, on: false }); assert.deepEqual(await mine(''), [-73223, -348]);
}));

test('serate dal catalogo: episodi, puntate, fine da sola, lista che resta', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10); await w2.tgMsg(3, '/aggiungi https://www.themoviedb.org/tv/30991');
  assert.match(last(w2.calls, 'sendMessage').body.text, /Cowboy Bebop \(1998, anime\)<\/b>\nAnime: 1 stagione, 26 episodi da 25 min, con Koichi Yamadera/);
  let c = await w2.since(() => w2.api('party', t, { film: -30991, date: day(2), time: '21:00', rep: { days: 7, ep: 23, n: 3 } }));
  const post = last(c, '/channels/82000/threads').body; assert.deepEqual(post.applied_tags, ['3']); assert.match(post.message.embeds[0].title, /^Cowboy Bebop, episodi 23-25$/); assert.match(post.message.embeds[0].description, /Anime: 1 stagione/); assert.doesNotMatch(post.message.embeds[0].description, /Regia|n\.d\./);
  assert.ok(c.some((x) => /Volevate vedere <b>Cowboy Bebop/.test(x.body?.text || '')));
  const p = await row1(w2, 'SELECT * FROM parties WHERE id=1'); assert.deepEqual([p.film_id, p.kind, p.ep_last], [-30991, 'anime', 26], 'la serie è finita: si conosce l\'ultimo episodio');
  // guardata e votata: resta in lista finché non è finita; la prossima non richiama chi l'aveva in lista
  await w2.reset(1, `starts=${NOW() - 5 * 3600}`); c = await w2.since(() => w2.tick());
  const n = await row1(w2, 'SELECT * FROM parties WHERE id=2'); assert.deepEqual([n.film_id, n.ep, n.ep_n], [-30991, 26, 1]); assert.ok(!c.some((x) => /Volevate/.test(JSON.stringify(x.body || ''))));
  const wants = async () => (await row1(w2, 'SELECT COUNT(*) n FROM wishes WHERE film_id=-30991')).n;
  await w2.tgPress(3, 'k:1:5'); assert.equal(await wants(), 1);
  await w2.reset(2, `starts=${NOW() - 6 * 3600}, ended=1`); await w2.tgPress(3, 'k:2:5'); assert.equal(await wants(), 0);
  assert.equal(await row1(w2, 'SELECT id FROM parties WHERE id=3'), null);
  const a = await w2.api('archive', t); assert.deepEqual(a.stats.best.map((x) => [x.title, x.n]), [['Cowboy Bebop', 2]]); assert.ok(a.parties.some((y) => y.title === 'Cowboy Bebop, episodio 26'));
  // una volta sola, con gli episodi
  const s = await w2.api('party', t, { film: -73223, date: day(4), time: '21:00', rep: { days: 0, ep: 5, n: 2 } }); const x = s.parties.find((y) => y.id === s.created);
  assert.deepEqual([x.title, x.rhythm, (x.ends - x.starts) / 60, x.film.kind], ['Black Clover, episodi 5-6', null, 2 * 24 + 20, 'anime']);
  assert.match(await (await w2.mf.dispatchFetch(w2.base + '/calendario.ics')).text(), /SUMMARY:Black Clover\\, episodi 5-6/);
}));

test('serie e anime dai bot: scelta chiara, suggerimenti, titolo a mano, votazione', w2do('80000', async (w2) => {
  let c = await w2.since(() => w2.tgMsg(3, '/serata a domani 21:30'));
  const names = last(c, 'sendMessage').body.reply_markup.inline_keyboard.flat().map((b) => b.text); assert.ok(names.includes('Alien (1979)') && names.includes('Fargo (2014, serie TV)') && names.includes('Black Clover (2017, anime)'), names.join('|'));
  c = await w2.since(() => w2.tgMsg(3, '/aggiungi Fargo (2014, serie TV)')); assert.match(last(c, 'sendMessage').body.text, /Aggiunto: <b>Fargo \(2014, serie TV\)<\/b>\nSerie TV: 5 stagioni, 51 episodi da 53 min, di Noah Hawley, con Billy Bob/);
  const sug = async (name, opt, value) => (await w2.dc(10, 4, { name, options: [{ name: opt, value, focused: true }] })).data.choices.map((x) => x.value);
  assert.deepEqual(await sug('serie', 'titolo', 'black'), ['id:-73223']); assert.deepEqual(await sug('serie', 'titolo', 'alien'), []); assert.ok((await sug('serata', 'film', 'alien')).includes('id:348'));
  c = await w2.since(() => w2.cmd(10, 'serie', { titolo: 'id:-73223', giorno: day(2), ora: '21:00', episodio: 1, per_volta: 3 }));
  assert.match(last(c, '/channels/80000/messages').body.content, /Black Clover, episodi 1-3/);
  // scritto a mano: se la serie esiste si aggancia la scheda, altrimenti va bene lo stesso
  await w2.cmd(10, 'serie', { titolo: 'Fargo', giorno: day(3), ora: '21:00' }); let p = await row1(w2, "SELECT * FROM parties WHERE title='Fargo'"); assert.deepEqual([p.film_id, p.kind, p.rep_days], [-348, 'serie tv', 7]);
  await w2.cmd(10, 'serie', { titolo: 'Serie inventata', tipo: 'anime', giorno: day(4), ora: '21:00' }); p = await row1(w2, "SELECT * FROM parties WHERE title='Serie inventata'"); assert.deepEqual([p.film_id, p.kind], [null, 'anime']);
  c = await w2.since(() => w2.cmd(10, 'vota', { film: 'id:-30991', date: 'domani 21:30, dopodomani 21:00' })); p = await row1(w2, 'SELECT * FROM parties ORDER BY id DESC LIMIT 1'); assert.deepEqual([p.title, p.film_id, p.kind, p.status], ['Cowboy Bebop', -30991, 'anime', 'idea']);
}));

test('i titoli si chiedono in italiano: elenchi, ricerca e schede', w2do('80000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10);
  assert.ok((await w2.api('films?tab=popolari')).films.some((f) => f.title === 'Aliens - Scontro finale'));
  for (const q of ['aliens', 'aliens&tipo=film']) assert.equal((await w2.api('films?tab=popolari&q=' + q)).films[0].title, 'Aliens - Scontro finale');
  assert.equal((await w2.api('wish', t, { film: 679, on: true })).film.title, 'Aliens - Scontro finale');
  assert.ok(w2.calls.filter((c) => c.host === 'api.themoviedb.org' && !c.path.endsWith('/configuration')).every((c) => c.lang), 'la lingua è sempre indicata');
}));

test('se TMDB inciampa una volta si riprova da soli', w2do('80000', async (w2) => {
  w2.stumble = 1; assert.equal((await w2.api('films?tab=popolari&q=fargo&tipo=serie')).films?.length, 1);
  w2.stumble = 2; assert.match((await w2.api('films?tab=popolari&q=fargo&tipo=serie')).error, /non risponde/);
}));

test('modificare una serata: solo chi l\'ha creata, avvisi solo quando servono', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario'); const t = await w2.token('dc', 10), other = await w2.token('dc', 20);
  await w2.api('wish', other, { film: 348, on: true });
  let s = await w2.api('party', t, { film: 496243, date: day(2), time: '21:00', note: 'In italiano' }); const id = s.created;
  await w2.api('rsvp', other, { party: id, answer: 'yes' });
  const edit = async (body, who = t) => { let r; const c = await w2.since(async () => { r = await w2.api('edit', who, { party: id, ...body }); }); return { r, c, p: r.parties?.find((x) => x.id === id) }; };
  const tgText = (c) => c.filter((x) => x.path.endsWith('/sendMessage')).map((x) => x.body.text);

  let e = await edit({ note: 'Mia!' }, other); assert.match(e.r.error, /solo chi ha creato/); assert.equal(e.c.filter((x) => x.host !== 'api.themoviedb.org').length, 0);
  assert.match((await edit({ note: 'x' }, null)).r.error, /collega/);

  // solo le note: scheda aggiornata, nessun avviso
  e = await edit({ film: 496243, date: day(2), time: '21:00', note: 'Con sottotitoli', rep: null }); assert.deepEqual([e.r.changed, e.r.told, e.p.note, e.p.title], [true, false, 'Con sottotitoli', 'Parasite (2019)']);
  assert.equal(tgText(e.c).length, 0); assert.match(last(e.c, 'editMessageCaption').body.caption, /Con sottotitoli/); assert.match(e.c.find((x) => /scheduled-events\/\w+$/.test(x.path)).body.description, /Con sottotitoli/);
  // niente di diverso: non succede nulla
  e = await edit({ film: 496243, date: day(2), time: '21:00', note: 'Con sottotitoli', rep: null }); assert.deepEqual([e.r.changed, e.c.filter((x) => /telegram|discord/.test(x.host)).length], [false, 0]);

  // un altro film: foto, evento, post e un solo avviso, con chi lo voleva vedere
  e = await edit({ film: 348 }); assert.deepEqual([e.p.title, e.p.film.id, e.p.note, e.p.count.yes], ['Alien (1979)', 348, 'Con sottotitoli', 2]);
  assert.match(last(e.c, 'editMessageMedia').body.media.media, /image\.tmdb\.org/); assert.ok(!last(e.c, 'editMessageCaption')); assert.equal(e.c.find((x) => /scheduled-events\/\w+$/.test(x.path)).body.name, 'Alien (1979)');
  assert.deepEqual(tgText(e.c).length, 1); assert.match(tgText(e.c)[0], /Cambio di programma: ora guardiamo <b>Alien \(1979\)<\/b> invece di <b>Parasite \(2019\)<\/b>/);
  const dcMsg = e.c.filter((x) => /invece di/.test(x.body?.content || '')); assert.equal(dcMsg.length, 1); assert.match(dcMsg[0].body.content, /Volevate vederlo: <@20>/); assert.ok(dcMsg[0].body.allowed_mentions.users.includes('20'));
  assert.ok(e.c.some((x) => /^Alien \(1979\), /.test(x.body?.name || '') && /\/channels\//.test(x.path)), 'il post cambia nome');

  // film e giorno insieme: un avviso solo
  e = await edit({ film: 496243, date: day(3), time: '20:30' }); assert.deepEqual([e.p.title, e.p.date, e.p.time], ['Parasite (2019)', day(3), '20:30']);
  assert.equal(tgText(e.c).length, 1); assert.match(tgText(e.c)[0], /Serata spostata[\s\S]*invece di <b>Alien/);
  // titolo a mano, senza locandina: scheda nuova al posto della foto
  e = await edit({ title: 'Serata a sorpresa', kind: 'altro' }); assert.deepEqual([e.p.title, e.p.film, e.p.kind], ['Serata a sorpresa', null, 'altro']); assert.ok(last(e.c, 'deleteMessage'));
  assert.equal((await row1(w2, 'SELECT tg_photo FROM parties WHERE id=' + id)).tg_photo, 0);
  // ora di nuovo da decidere
  e = await edit({ tbd: true }); assert.equal(e.p.tbd, true); assert.equal(e.p.date, day(3));
  // non deve sovrapporsi a una uguale, né si modifica dopo l'inizio
  await w2.api('party', t, { film: 348, date: day(5), time: '21:00' }); assert.match((await edit({ film: 348, date: day(5), time: '21:00' })).r.error, /già una serata uguale/); assert.equal((await row1(w2, 'SELECT title FROM parties WHERE id=' + id)).title, 'Serata a sorpresa');
  assert.match((await edit({ date: day(-1), time: '21:00' })).r.error, /già passata/);
  await w2.reset(id, `starts=${NOW() - 60}`); assert.match((await edit({ note: 'tardi' })).r.error, /già iniziata/);
}));

test('modificare serie, proposte e dai bot', w2do('80000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10), party = async (id) => row1(w2, 'SELECT * FROM parties WHERE id=' + id);
  let s = await w2.api('party', t, { film: -73223, date: day(2), time: '21:00', rep: { days: 7, ep: 5, n: 2 } }); const id = s.created;
  let p = s.parties.find((x) => x.id === id); assert.deepEqual([p.base, p.rep], ['Black Clover', { days: 7, ep: 5, n: 2, last: null }]);
  const at = (await party(id)).rep_at;
  // altro giorno e altri episodi: la cadenza resta quella
  s = await w2.api('edit', t, { party: id, film: -73223, date: day(3), time: '21:00', note: '', rep: { days: 7, ep: 7, n: 1 } }); p = s.parties.find((x) => x.id === id); assert.equal(p.title, 'Black Clover, episodio 7'); assert.equal((await party(id)).rep_at, at);
  // smette di ripetersi, poi diventa un film
  await w2.api('edit', t, { party: id, film: -73223, rep: { days: 0, ep: 7, n: 1 } }); assert.deepEqual([(await party(id)).rep_days, (await party(id)).rep_at, (await party(id)).ep], [null, null, 7]);
  await w2.api('edit', t, { party: id, film: 348 }); p = await party(id); assert.deepEqual([p.title, p.kind, p.ep, p.film_id], ['Alien (1979)', 'film', null, 348]);
  // Discord
  let c = await w2.since(() => w2.cmd(10, 'modifica', { serata: String(id), film: 'id:-30991', episodio: 4, note: 'Doppiato' })); p = await party(id); assert.deepEqual([p.title, p.ep, p.ep_n, p.note], ['Cowboy Bebop', 4, 1, 'Doppiato']);
  assert.match(last(c, '/messages/@original').body.content, /^Fatto: Cowboy Bebop, episodio 4/);
  await w2.cmd(10, 'modifica', { serata: String(id), note: '-' }); assert.equal((await party(id)).note, null);
  assert.match((await w2.cmd(10, 'modifica', { serata: String(id) })).data.content, /almeno una cosa/);
  c = await w2.since(() => w2.cmd(20, 'modifica', { serata: String(id), note: 'no' })); assert.match(last(c, '/messages/@original').body.content, /solo chi ha creato/);
  // Telegram: in privato i link già pronti, nel gruppo no
  await w2.tgMsg(3, '/serata Matrix domani 21:30'); const mine = (await row1(w2, "SELECT id FROM parties WHERE title='Matrix (1999)'")).id;
  assert.match(last(await w2.since(() => w2.tgMsg(3, '/modifica')), 'sendMessage').body.reply_markup.inline_keyboard[0][0].url, /start=modifica$/);
  const kb = last(await w2.since(() => w2.tgMsg(3, '/start modifica', true)), 'sendMessage').body.reply_markup.inline_keyboard; assert.equal(kb.length, 1); assert.ok(kb[0][0].url.endsWith(`/?modifica=${mine}#io=${await w2.token('tg', 3)}`));
  // proposta in votazione: cambia il film, la votazione resta
  s = await w2.api('poll', t, { film: 348, options: [{ date: day(4), time: '21:00' }, { date: day(5), time: '21:00' }], hours: 24 });
  c = await w2.since(async () => { s = await w2.api('edit', t, { party: s.created, film: 679, note: 'Versione lunga' }); }); const i = s.ideas[0]; assert.deepEqual([i.film.id, i.note, i.poll.options.length, i.idea], [679, 'Versione lunga', 2, true]); assert.ok(c.some((x) => /Proposta cambiata: ora è <b>Aliens/.test(x.body?.text || '')));
}));

test('Discord senza avvisi: solo i post nel forum, Telegram continua ad avvisare', w2do('82000', async (w2) => {
  const st = await (await w2.post('/api/setup', { key: 'chiave-di-prova' })).json(); assert.equal(st.discord.chosen.alerts, false);
  await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario'); const t = await w2.token('dc', 10), other = await w2.token('dc', 20);
  await w2.api('wish', other, { film: 348, on: true });
  // scritture del bot su Discord, escluse le risposte private ai comandi
  const writes = (c) => c.filter((x) => x.host === 'discord.com' && x.body && !/webhooks|applications/.test(x.path)).map((x) => x.path.replace(/^\/api\/v\d+/, ''));
  const run = async (f) => { let r; const c = await w2.since(async () => { r = await f(); }); return [c, r]; };

  let [c, s] = await run(() => w2.api('party', t, { film: 348, date: day(2), time: '21:00' })); const id = s.created;
  assert.deepEqual(writes(c), ['/channels/82000/threads']);
  const m = last(c, '/channels/82000/threads').body.message; assert.deepEqual(m.allowed_mentions, { parse: [] }); assert.doesNotMatch(m.content, /@|Volevate/); assert.ok(m.embeds.length && m.components.length, 'scheda e pulsanti ci sono');
  assert.ok(last(c, 'sendPhoto'));
  const post = (await row1(w2, 'SELECT dc_chan FROM parties WHERE id=' + id)).dc_chan, onlyCard = (list) => list.length > 0 && list.every((x) => x === `/channels/${post}` || x === `/channels/${post}/messages/${post}`);
  await w2.api('rsvp', other, { party: id, answer: 'yes' });
  // spostamento e modifica: si aggiornano scheda e titolo del post, nessun messaggio nuovo
  [c] = await run(() => w2.api('move', t, { party: id, date: day(3), time: '21:00' })); assert.ok(onlyCard(writes(c)), writes(c).join()); assert.match(last(c, 'sendMessage').body.text, /spostata/);
  [c] = await run(() => w2.api('edit', t, { party: id, film: 679 })); assert.ok(onlyCard(writes(c)), writes(c).join());
  // promemoria e richiesta di voto: solo Telegram
  await w2.reset(id, `starts=${NOW() + 25 * 60}, r_30=0`); [c] = await run(() => w2.tick()); assert.deepEqual(writes(c), []); assert.match(last(c, 'sendMessage').body.text, /Si comincia tra/);
  [c] = await run(() => w2.tick()); assert.ok(!last(c, 'sendMessage'), 'un solo promemoria');
  // annullamento: la scheda e il titolo lo dicono
  await w2.reset(id, `starts=${NOW() + 5 * 3600}`); [c] = await run(() => w2.api('cancel', t, { party: id })); assert.ok(onlyCard(writes(c)), writes(c).join()); assert.ok(c.some((x) => /^ANNULLATA/.test(x.body?.name || '')));
  // serie: la puntata successiva continua nello stesso post, senza menzioni
  s = await w2.api('party', t, { film: -73223, date: day(1), time: '21:00', rep: { days: 7, ep: 1, n: 1 } }); await w2.reset(s.created, `starts=${NOW() - 5 * 3600}, r_vote=1`); [c] = await run(() => w2.tick());
  const nx = c.filter((x) => /\/messages$/.test(x.path) && x.host === 'discord.com' && x.body); assert.equal(nx.length, 1); assert.match(nx[0].body.content, /^Prossimo appuntamento/); assert.deepEqual(nx[0].body.allowed_mentions, { parse: [] });
}, false));

test('Discord senza avvisi: i post scritti a mano entrano in silenzio, ma si possono votare', async () => {
  const w2 = await makeWorld();
  try {
    await w2.setup('82000', false); await w2.tick();
    await new Promise((r) => setTimeout(r, 1100)); w2.addPost('Matrix', 'Lo guardiamo?', '1', { ago: 0 });
    const c = await w2.since(() => w2.tick()); assert.equal(c.filter((x) => x.host === 'discord.com' && x.body && /\/messages$/.test(x.path)).length, 0); assert.ok(last(c, 'sendMessage') || last(c, 'sendPhoto'));
    const t = await w2.token('dc', 50), idea = (await w2.api('state', t)).ideas[0]; assert.equal(idea.film.id, 603);
    const v = await w2.since(() => w2.api('poll', t, { party: idea.id, options: [{ date: day(4), time: '21:00' }, { date: day(5), time: '21:00' }], hours: 24 }));
    const cards = v.filter((x) => x.host === 'discord.com' && x.body && /\/messages$/.test(x.path)); assert.equal(cards.length, 1); assert.ok(cards[0].body.components.length); assert.deepEqual(cards[0].body.allowed_mentions, { parse: [] });
  } finally { await w2.mf.dispose(); }
});

test('chi è interessato: nomi per chi è collegato, solo il numero per gli ospiti', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario'); const a = await w2.token('dc', 10), b = await w2.token('dc', 20);
  const na = (await w2.api('state', a)).me.name, nb = (await w2.api('state', b)).me.name, both = [na, nb].sort((x, y) => x.localeCompare(y, 'it'));
  assert.deepEqual((await w2.api('wish', a, { film: 348, on: true })).film.names, [na]);
  assert.deepEqual((await w2.api('wish', b, { film: 348, on: true })).film.names, both);
  const pick = (r) => { const f = r.films.find((x) => x.id === 348); return [f.n, f.names]; };
  for (const q of ['films?tab=gruppo', 'films?tab=cerca&q=alien']) { assert.deepEqual(pick(await w2.api(q, a)), [2, both], q); assert.deepEqual(pick(await w2.api(q, '')), [2, null], q); }
  const d = await w2.cmd(10, 'film'); assert.ok(d.data.embeds[0].description.includes('Interessa a '));
  assert.deepEqual((await w2.api('wish', b, { film: 348, on: false })).film.names, [na]);
}));

test('pagina di un titolo: trama, cast, trailer; la leggono anche gli ospiti', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10); await w2.api('wish', t, { film: 348, on: true });
  let { film: f } = await w2.api('scheda?id=348', t);
  assert.match(f.plot, /Nostromo/); assert.equal(f.trailer, 'it1'); assert.deepEqual(f.genres, ['Horror']); assert.deepEqual(f.cast[0], { name: 'Sigourney Weaver', role: 'Ripley' });
  assert.deepEqual([f.n, f.mine, f.names.length, f.director, f.original], [1, true, 1, 'Ridley Scott', null]);
  f = (await w2.api('scheda?id=348', '')).film; assert.deepEqual([f.n, f.names, f.mine], [1, null, false]);
  f = (await w2.api('scheda?id=603', t)).film; assert.match(f.plot, /hacker/); assert.equal(f.english, true); assert.equal(f.original, 'The Matrix');
  f = (await w2.api('scheda?id=496243', t)).film; assert.equal(f.plot, null);
  f = (await w2.api('scheda?id=-73223', t)).film; assert.equal(f.kind, 'anime'); assert.equal(f.cast[0].name, 'Gakuto Kajiwara'); assert.match(f.plot, /Asta/);
  assert.match((await w2.api('scheda?id=5555', t)).error, /non trovato/i); assert.match((await w2.api('scheda?id=abc', t)).error, /non trovato/i);
  w2.down.add('api.themoviedb.org'); f = (await w2.api('scheda?id=348', t)).film; assert.equal(f.title, 'Alien'); assert.equal(f.partial, true);
}, false));

test('proposta senza data: si pubblica, si fissa, si torna indietro', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario'); const t = await w2.token('dc', 10), other = await w2.token('dc', 20);
  let s; let c = await w2.since(async () => { s = await w2.api('party', t, { film: 348, noday: true, note: 'quando volete' }); });
  const id = s.created, mine = (x) => x.ideas.find((p) => p.id === id) || x.parties.find((p) => p.id === id);
  assert.equal(s.ideas.length, 1); assert.deepEqual([mine(s).idea, mine(s).date, mine(s).mine, mine(s).note, mine(s).poll], [true, null, 'yes', 'quando volete', null]);
  assert.match(last(c, '/channels/82000/threads').body.name, /^Alien.*data da decidere$/); assert.match(last(c, 'sendPhoto').body.caption, /data da decidere/);
  assert.equal((await w2.api('party', t, { film: 348, noday: true })).existed, true); assert.equal((await w2.api('state', t)).ideas.length, 1);
  assert.match((await w2.api('party', '', { film: 348, noday: true })).error, /collega/);
  await w2.api('rsvp', other, { party: id, answer: 'maybe' });
  assert.match((await w2.api('edit', other, { party: id, date: day(3), time: '21:00' })).error, /solo chi ha creato/);
  // dalla finestra di modifica si fissano giorno, ora e nota insieme
  c = await w2.since(async () => { s = await w2.api('edit', t, { party: id, film: 348, note: 'nota nuova', date: day(3), time: '21:00' }); });
  assert.deepEqual([mine(s).idea, mine(s).date, mine(s).time, mine(s).note, mine(s).count.maybe], [false, day(3), '21:00', 'nota nuova', 1]); assert.equal(s.told, true);
  assert.match(last(c, 'sendMessage').body.text, /Data decisa/); assert.ok(c.some((x) => x.host === 'discord.com' && /21:00/.test(x.body?.name || '')), 'titolo del post aggiornato');
  // e si può togliere la data
  c = await w2.since(async () => { s = await w2.api('edit', t, { party: id, film: 348, note: 'nota nuova', noday: true }); });
  assert.deepEqual([mine(s).idea, mine(s).date, mine(s).count.maybe, s.told], [true, null, 1, true]); assert.match(last(c, 'sendMessage').body.text, /Data da decidere.*non è più/s);
  assert.ok(c.some((x) => x.host === 'discord.com' && /data da decidere/.test(x.body?.name || '')));
  assert.equal((await w2.api('edit', t, { party: id, film: 348, note: 'nota nuova', noday: true })).changed, false);
  assert.ok(!(await (await w2.mf.dispatchFetch(w2.base + '/calendario.ics')).text()).includes('BEGIN:VEVENT'));
  // una serie che si ripete si ferma, l'episodio resta
  s = await w2.api('party', t, { film: -73223, date: day(1), time: '21:00', rep: { days: 7, ep: 3, n: 2 } }); const k = s.created;
  s = await w2.api('edit', t, { party: k, noday: true }); let p = s.ideas.find((x) => x.id === k); assert.equal(p.rhythm, null); assert.equal(p.rep.ep, 3);
  s = await w2.api('edit', t, { party: k, date: day(2), time: '22:00', rep: { days: 7, ep: 3, n: 2 } }); p = s.parties.find((x) => x.id === k); assert.match(p.rhythm, /^ogni /); assert.equal(p.time, '22:00');
}));

test('amministratori del sito: scelti in configurazione, modificano le serate di tutti', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario'); const t = await w2.token('dc', 10), boss = await w2.token('dc', 20);
  const id = (await w2.api('party', t, { film: 348, date: day(3), time: '21:00' })).created;
  const seen = async () => { const s = await w2.api('state', boss); return [s.me.admin, s.parties.find((p) => p.id === id).edit]; };
  assert.deepEqual(await seen(), [false, false]); assert.match((await w2.api('move', boss, { party: id, date: day(4), time: '21:00' })).error, /solo chi ha creato/);
  const setup = async (b) => (await w2.post('/api/setup', { key: 'chiave-di-prova', ...b })).json(), pid = (await row1(w2, "SELECT person_id FROM accounts WHERE platform='dc' AND pid='20'")).person_id;
  assert.equal((await w2.post('/api/setup', { key: 'sbagliata', action: 'admin', person: pid, on: true })).status, 401); assert.deepEqual(await seen(), [false, false]);
  const r = await setup({ action: 'admin', person: pid, on: true }); assert.equal(r.people.find((p) => p.id === pid).boss, 1);
  assert.deepEqual(await seen(), [true, true]); assert.equal((await w2.api('edit', boss, { party: id, date: day(4), time: '20:00', note: 'sposto io' })).parties.find((p) => p.id === id).time, '20:00');
  await w2.cmd(20, 'calendario'); assert.deepEqual(await seen(), [true, true], 'usare il bot non toglie la nomina');
  await setup({ action: 'admin', person: pid, on: false }); assert.deepEqual(await seen(), [false, false]);
}));

test('Visti si apre sull\'ultimo anno con serate concluse', w2do('82000', async (w2) => {
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10), now = new Date().getFullYear();
  assert.equal((await w2.api('archive', t)).year, now);
  await w2.db.prepare(`INSERT INTO parties(title,starts,created,changed,ended) VALUES('Vecchia',?,1,1,1)`).bind(Date.UTC(now - 1, 5, 1) / 1000).run();
  const a = await w2.api('archive', t); assert.equal(a.year, now - 1); assert.equal(a.parties.length, 1); assert.deepEqual(a.years, [now, now - 1]);
  assert.equal((await w2.api('archive?year=' + now, t)).parties.length, 0);
}));

test('unire Discord e Telegram dal sito, con conferma dal bot', w2do('82000', async (w2) => {
  await w2.tgMsg(3, '/serate'); await w2.cmd(10, 'calendario'); await w2.cmd(20, 'calendario');
  const tg = await w2.token('tg', 3), dc = await w2.token('dc', 10), host = await w2.token('dc', 20), me = async (t) => (await w2.api('state', t)).me;
  assert.deepEqual([(await me(tg)).other, (await me(dc)).other], ['Discord', 'Telegram']);
  // Discord: una proposta sua, un film e una risposta; Telegram: un altro film e un voto diverso sulla stessa serata
  const mine = (await w2.api('party', dc, { film: 348, noday: true })).created, his = (await w2.api('party', host, { film: 679, date: day(3), time: '21:00' })).created;
  await w2.api('wish', dc, { film: 348, on: true }); await w2.api('wish', tg, { film: 348, on: true }); await w2.api('wish', tg, { film: 603, on: true });
  await w2.api('rsvp', tg, { party: his, answer: 'maybe' }); await w2.db.prepare("INSERT INTO rsvps(party_id,person_id,answer,src) VALUES(?,(SELECT person_id FROM accounts WHERE pid='10' AND platform='dc'),'yes','react')").bind(his).run();
  assert.equal((await w2.api('state', tg)).ideas.find((p) => p.id === mine).edit, false);

  assert.match((await w2.api('login', null, { merge: true })).error, /collega/);
  const l = await w2.api('login', tg, { merge: true }), check = () => w2.api('login/check', null, { secret: l.secret });
  assert.match(l.code, /^\d{8}$/); assert.deepEqual([l.telegram, l.discord, l.merge], [null, true, true]);
  // il codice da solo non unisce: serve il pulsante
  const ask = (await w2.cmd(10, 'entra', { codice: l.code })).data; assert.match(ask.content, /Vuoi unire/); assert.equal((await check()).waiting, true); assert.equal((await me(dc)).other, 'Telegram');
  const id = ask.components[0].components[0].custom_id, done = await w2.dc(10, 3, { custom_id: id }); assert.match(done.data.content, /stessa persona/); assert.deepEqual(done.data.components, []);
  assert.match((await w2.dc(10, 3, { custom_id: id })).data.content, /stessa persona/, 'un secondo tocco non fa danni');
  assert.equal((await check()).token, tg);
  // stesso elenco da tutti e due i link, niente doppioni, la risposta data vince sulla reazione
  for (const t of [tg, dc]) {
    const s = await w2.api('state', t); assert.equal(s.me.other, null); assert.equal(s.ideas.find((p) => p.id === mine).edit, true);
    const p = s.parties.find((x) => x.id === his); assert.deepEqual([p.mine, p.count.yes, p.count.maybe], ['maybe', 1, 1]);
    assert.deepEqual((await w2.api('films?tab=miei', t)).films.map((f) => [f.id, f.n]).sort(), [[348, 1], [603, 1]]);
  }
  assert.match((await w2.api('login', tg, { merge: true })).error, /già uniti/);
  // due account Discord diversi non si possono unire; un codice inventato non vale
  await w2.cmd(30, 'calendario'); const k = await w2.api('login', await w2.token('dc', 30), { merge: true }); assert.ok(k.telegram.endsWith('entra' + k.code)); assert.equal(k.discord, false);
  assert.match((await w2.cmd(20, 'entra', { codice: k.code })).data.content, /non si possono unire/); assert.match((await w2.cmd(20, 'entra', { codice: '12345678' })).data.content, /non è valido/);
  assert.match((await w2.dc(20, 3, { custom_id: 'u:' + k.code })).data.content, /non si possono unire/);
  // e da Telegram: il link apre la domanda, il pulsante unisce
  await w2.tgMsg(2, '/serate'); const c = await w2.since(() => w2.tgMsg(2, '/start entra' + k.code, true)), m = last(c, 'sendMessage').body; assert.match(m.text, /Vuoi unire/);
  await w2.tgPress(2, m.reply_markup.inline_keyboard[0][0].callback_data, true); assert.equal((await me(await w2.token('dc', 30))).other, null);
  assert.equal((await row1(w2, 'SELECT COUNT(*) n FROM people')).n, 3);
}));

test('post CALENDARIO: un solo messaggio col programma, aggiornato in silenzio', w2do('82000', async (w2) => {
  const cal = w2.addPost('📅 CALENDARIO', 'qui le date', '1', { ago: 90000 }), P = `/channels/${cal.id}`;
  const to = (c) => c.filter((x) => x.host === 'discord.com' && x.body && x.path.includes(P)), posts = (c) => to(c).filter((x) => x.method === 'POST'), edits = (c) => to(c).filter((x) => /messages\/\d+$/.test(x.path) && x.method === 'PATCH');
  await w2.cmd(10, 'calendario'); const t = await w2.token('dc', 10);
  const s = await w2.api('party', t, { film: 348, date: day(2), time: '21:00' }); await w2.api('party', t, { film: 603, noday: true });
  let c = await w2.since(() => Promise.all([w2.tick(), w2.tick()])); assert.equal(posts(c).length, 1, 'uno solo anche con due controlli insieme');
  let m = posts(c)[0].body; assert.equal(m.flags, 4096); assert.deepEqual(m.allowed_mentions, { parse: [] }); assert.equal(m.content, undefined);
  assert.match(m.embeds[0].description, /Prossime serate[\s\S]*Alien[\s\S]*<t:\d+:F>[\s\S]*Proposte senza data[\s\S]*Matrix[\s\S]*\/entra/);
  assert.ok(!(await w2.api('state', t)).ideas.some((p) => /calendario/i.test(p.title)), 'non diventa una proposta');
  c = await w2.since(() => w2.tick()); assert.equal(to(c).length, 0, 'se non cambia nulla non scrive');
  await w2.api('move', t, { party: s.created, date: day(3), tbd: true }); c = await w2.since(() => w2.tick()); assert.equal(posts(c).length, 0); assert.equal(edits(c).length, 1); assert.match(edits(c)[0].body.embeds[0].description, /ora da decidere/);
  // il sito manda lì chi deve scrivere il codice
  const l = await w2.api('login', null, {}); assert.deepEqual(l.board, { name: '📅 CALENDARIO', url: `https://discord.com/channels/70000/${cal.id}` });
  // messaggio cancellato: se ne scrive un altro; post cancellato: si smette senza errori a ripetizione
  const val = async (k) => (await row1(w2, `SELECT v FROM kv WHERE k='${k}'`))?.v; w2.gone.add(await val('dc_board_msg')); await w2.api('cancel', t, { party: s.created });
  c = await w2.since(() => w2.tick()); assert.equal(posts(c).length, 1);
  w2.gone.add(cal.id); w2.threads = []; await w2.api('party', t, { film: 679, noday: true }); await w2.tick(); assert.equal(await val('dc_board'), ''); assert.equal((await w2.api('login', null, {})).board, null);
  // ritrovato tra gli archiviati, poi spento dalla configurazione
  const two = w2.addPost('Calendario', 'x', null, { ago: 50 }); w2.threads.pop(); w2.old.push(two);
  const setup = async (b) => (await w2.post('/api/setup', { key: 'chiave-di-prova', ...b })).json(); assert.equal((await setup({ action: 'board', on: true })).discord.forum.board, 'Calendario');
  c = await w2.since(() => setup({ action: 'board', on: false })); assert.ok(c.some((x) => x.method === 'DELETE' && x.path.includes(two.id)));
  c = await w2.since(() => w2.tick()); assert.ok(!c.some((x) => x.path.includes(two.id))); assert.equal((await setup({})).discord.forum.boardOff, true);
}, false));

test('catalogo filtrato per persone: di almeno una, o in comune', w2do('82000', async (w2) => {
  for (const u of [10, 20, 30]) await w2.cmd(u, 'calendario');
  const [a, b, c] = await Promise.all([10, 20, 30].map((u) => w2.token('dc', u))), wish = (t, film) => w2.api('wish', t, { film, on: true });
  await wish(a, 348); await wish(a, 603); await wish(b, 348); await wish(b, -73223); await wish(c, 679);
  const all = await w2.api('films?tab=gruppo', a), id = async (u) => (await row1(w2, `SELECT person_id p FROM accounts WHERE pid='${u}'`)).p, [A, B, C] = [await id(10), await id(20), await id(30)];
  assert.equal(all.total, 4); assert.deepEqual(all.people.map((p) => [p.id, p.n, p.me]).sort(), [[A, 2, true], [B, 2, false], [C, 1, false]].sort()); assert.deepEqual(all.who, []);
  const get = async (q, t = a) => { const r = await w2.api('films?tab=gruppo' + q, t); assert.equal(r.total, r.films.length); return r.films.map((f) => f.id); };
  assert.deepEqual((await get('&chi=' + B)).sort(), [-73223, 348].sort());
  assert.deepEqual(await get(`&chi=${B},${C}`), [348, 679, -73223].sort((x, y) => (x === 348 ? -1 : y === 348 ? 1 : 0) || (x === 679 ? -1 : 1)));
  const ab = await get(`&chi=${A},${B}`); assert.equal(ab[0], 348, 'prima i titoli voluti da entrambi'); assert.equal(ab.length, 3);
  assert.deepEqual(await get(`&chi=${A},${B}&tutti=1`), [348]); assert.deepEqual(await get(`&chi=${A},${C}&tutti=1`), []);
  assert.deepEqual(await get(`&chi=${B}&tipo=anime`), [-73223]); assert.deepEqual(await get(`&chi=${A}&q=matrix`), [603]);
  const f = (await w2.api('films?tab=gruppo&chi=' + B, a)).films.find((x) => x.id === 348); assert.deepEqual([f.n, f.names.length, f.mine], [2, 2, true], 'gli interessati restano tutti');
  assert.equal((await w2.api('films?tab=gruppo&tipo=anime', a)).people.find((p) => p.id === C).n, 0);
  // persone che non ci sono più, valori strani, ospiti: nessun filtro e nessun nome
  for (const x of ['9999', 'abc', "1' OR 1", '']) assert.equal((await get('&chi=' + encodeURIComponent(x))).length, 4, x);
  const g = await w2.api('films?tab=gruppo&chi=' + B, ''); assert.equal(g.total, 4); assert.deepEqual(g.people, []); assert.deepEqual(g.who, []);
  assert.deepEqual((await w2.api('films?tab=miei&chi=' + B, a)).films.length, 2);
}));

test('nascondere una proposta vale solo per chi la nasconde', w2do('82000', async (w2) => {
  for (const u of [10, 20]) await w2.cmd(u, 'calendario'); await w2.tgMsg(3, '/serate');
  const a = await w2.token('dc', 10), b = await w2.token('dc', 20), tg = await w2.token('tg', 3);
  const id = (await w2.api('party', a, { film: 348, noday: true })).created, hid = async (t) => { const s = await w2.api('state', t); return [...s.ideas, ...s.parties].find((p) => p.id === id).hidden; };
  const c = await w2.since(() => w2.api('hide', b, { party: id, on: true })); assert.ok(!c.some((x) => x.host === 'discord.com' || x.host === 'api.telegram.org'), 'nessuno viene avvisato');
  await w2.api('hide', b, { party: id, on: true }); assert.deepEqual([await hid(b), await hid(a), await hid('')], [true, false, false]);
  assert.match((await w2.api('hide', null, { party: id, on: true })).error, /collega/); assert.ok(!(await w2.api('hide', b, { party: 999, on: true })).error);
  await w2.api('move', a, { party: id, date: day(3), time: '21:00' }); assert.equal(await hid(b), false, 'con una data torna visibile');
  await w2.api('edit', a, { party: id, noday: true }); assert.equal(await hid(b), true); await w2.api('hide', b, { party: id, on: false }); assert.equal(await hid(b), false);
  // unendo gli account la scelta resta
  await w2.api('hide', b, { party: id, on: true }); const l = await w2.api('login', tg, { merge: true }); await w2.dc(20, 3, { custom_id: 'u:' + l.code }); assert.equal(await hid(tg), true);
}));

test('la ricerca del catalogo riconosce anche le persone', w2do('82000', async (w2) => {
  for (const u of [10, 20]) await w2.cmd(u, 'calendario'); const a = await w2.token('dc', 10), b = await w2.token('dc', 20);
  await w2.db.prepare("UPDATE people SET name='Matriciano Rossi' WHERE token=?").bind(b).run();
  await w2.api('wish', a, { film: 603, on: true }); await w2.api('wish', a, { film: 679, on: true }); for (const film of [348, -73223]) await w2.api('wish', b, { film, on: true });
  const get = async (q, t = a, x = '') => { const r = await w2.api(`films?tab=gruppo&q=${encodeURIComponent(q)}${x}`, t); return [r.films.map((f) => f.id), r.found?.length]; };
  let r = await get('matri'); assert.equal(r[0][0], 603, 'prima il titolo'); assert.deepEqual([...r[0]].sort(), [-73223, 348, 603].sort()); assert.equal(r[1], 1);
  assert.deepEqual((await get('ROSSI'))[0].sort(), [-73223, 348].sort(), 'anche il cognome, maiuscole comprese');
  assert.deepEqual(await get('rossi', a, '&tipo=anime'), [[-73223], 1]); assert.equal((await get('ma'))[1], 0, 'due lettere non bastano'); assert.deepEqual(await get('ciano'), [[], 0]);
  assert.deepEqual(await get('rossi', ''), [[], 0], 'agli ospiti i nomi non si svelano');
}));
