import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, day } from './mondo.js';
import { SCHEMA } from '../src/db.js';

let w;
const last = (calls, end) => calls.filter((c) => c.path.endsWith(end)).at(-1);
const count = (sql) => w.db.prepare(sql).first().then((r) => r.n);
before(async () => { w = await makeWorld(); await w.setup(); });
after(() => w.mf.dispose());

test('configurazione: password, webhook, comandi', async () => {
  assert.equal((await w.post('/api/setup', { key: 'sbagliata' })).status, 401);
  assert.ok(last(w.calls, 'setWebhook').body.url === 'https://wp.test/telegram');
  assert.equal(last(w.calls, '/guilds/70000/commands').body.length, 9);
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
  assert.match(d, /\*\*Alien \(1979\)\*\*, 2 interessati\n117 min, regia di Ridley Scott, con Sigourney Weaver, Tom Skerritt/);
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
  assert.match(last(c, 'sendMessage').body.text, /condividono la tua lista/);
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
  assert.match((await w.api('party', t, { title: '', date: day(5), time: '21:00' })).error, /Scegli un film/);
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
  assert.equal((await w.api('films?tab=popolari')).status, 400);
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
    const old = SCHEMA.map((x) => x.replace(', tbd INTEGER DEFAULT 0, dc_chan TEXT, kind TEXT, poster TEXT', '')); assert.notDeepEqual(old, SCHEMA);
    await w2.db.batch([...old, `INSERT INTO kv VALUES('schema','1')`, `INSERT INTO parties(title,starts,created,changed) VALUES('Inception (2010)',${Math.floor(Date.now() / 1000) + 9000},1,1)`].map((x) => w2.db.prepare(x)));
    const s = await w2.api('state'); assert.equal(s.parties[0].title, 'Inception (2010)'); assert.equal(s.parties[0].tbd, false); assert.ok(s.parties[0].time);
    assert.equal((await w2.db.prepare(`SELECT v FROM kv WHERE k='schema'`).first()).v, '4');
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
    await w2.db.prepare('UPDATE posts SET checked=0').run(); for (let i = 0; i < 3; i++) await w2.tick();
    s = await w2.api('state', t); assert.ok(s.parties.some((p) => p.title === 'Matrix (1999)' && p.date === day(6))); assert.deepEqual(s.ideas.map((p) => p.title), ['Black Clover Ep 179']);

    // nel post cambia solo l'ora: il giorno spostato dal sito non viene toccato
    await w2.api('move', await w2.token('dc', 51), { party: s.parties.find((p) => p.title.startsWith('Parasite')).id, date: day(7), time: '20:00' });
    film.msg.content = `Tocca esserci! ${dmy(2)} alle 22:15`; film.msg.edited_timestamp = new Date().toISOString();
    await w2.db.prepare('UPDATE posts SET checked=0').run(); for (let i = 0; i < 3; i++) await w2.tick();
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
