import test from 'node:test';
import assert from 'node:assert/strict';
import { findWhen, local, parseWhen, toUnix, whenText } from '../src/time.js';
import { cleanNick, parseRss, slugQueries } from '../src/letterboxd.js';
import { pickBest } from '../src/films.js';

const TZ = 'Europe/Rome', now = toUnix('2026-12-26', '19:00', TZ); // sabato
const p = (s) => parseWhen(s, now, TZ);

test('le 21:30 restano 21:30 prima e dopo il cambio di ora', () => {
  for (const d of ['2027-03-27', '2027-03-28', '2027-10-30', '2027-10-31', '2026-12-31']) {
    const l = local(toUnix(d, '21:30', TZ), TZ);
    assert.deepEqual([l.date, l.time], [d, '21:30']);
  }
  assert.equal(toUnix('2027-07-01', '21:30', TZ), Date.parse('2027-07-01T19:30:00Z') / 1000);
});
test('legge giorno e ora in coda al testo', () => {
  assert.deepEqual(p('Alien domani 21:30'), { rest: 'Alien', date: '2026-12-27', time: '21:30' });
  assert.deepEqual(p('Alien 21.30 domani'), { rest: 'Alien', date: '2026-12-27', time: '21:30' });
  assert.deepEqual(p('Alien venerdì alle 21'), { rest: 'Alien', date: '2027-01-01', time: '21:00' });
  assert.deepEqual(p('Alien stasera ore 22:15'), { rest: 'Alien', date: '2026-12-26', time: '22:15' });
  assert.deepEqual(p('Alien 27/12 21:30'), { rest: 'Alien', date: '2026-12-27', time: '21:30' });
  assert.deepEqual(p('Alien 3 gennaio 21:30'), { rest: 'Alien', date: '2027-01-03', time: '21:30' });
  assert.deepEqual(p('Alien 5/1'), { rest: 'Alien', date: '2027-01-05', time: null });
  assert.equal(p('Alien sabato 21:30').date, '2026-12-26');
  assert.equal(p('Alien sabato 18:00').date, '2027-01-02');
});
test('non rovina i titoli che contengono date', () => {
  assert.deepEqual(p('La febbre del sabato sera'), { rest: 'La febbre del sabato sera', date: null, time: null });
  assert.equal(p('La febbre del sabato sera venerdì 21:30').rest, 'La febbre del sabato sera');
  assert.equal(p('28 giorni dopo domani 21:30').rest, '28 giorni dopo');
  assert.equal(p('Apollo 13').rest, 'Apollo 13');
  assert.equal(p('Alien 31/2').date, null);
  assert.equal(p('Alien 25:70').time, null);
});
test('testo della data', () => {
  assert.equal(whenText(toUnix('2026-12-26', '21:30', TZ), now, TZ), 'stasera alle 21:30');
  assert.equal(whenText(toUnix('2026-12-27', '21:30', TZ), now, TZ), 'domani, domenica 27 dicembre, alle 21:30');
});
test('nickname Letterboxd', () => {
  assert.equal(cleanNick('https://letterboxd.com/MarioRossi/'), 'mariorossi');
  assert.equal(cleanNick('@mario_r'), 'mario_r');
  assert.throws(() => cleanNick('mario rossi')); assert.throws(() => cleanNick('')); assert.throws(() => cleanNick('../../x'));
});
test('diario RSS: prende i film visti, ignora le liste', () => {
  const xml = '<rss><item><letterboxd:watchedDate>2026-10-23</letterboxd:watchedDate><tmdb:movieId>348</tmdb:movieId></item><item><guid>letterboxd-list-1</guid></item></rss>';
  assert.deepEqual(parseRss(xml), [{ film: 348, day: '2026-10-23' }]);
});
test('titolo ricavato dal link Letterboxd', () => {
  assert.deepEqual(slugQueries('parasite-2019')[0], { q: 'parasite', year: 2019 });
  assert.deepEqual(slugQueries('blade-runner-2049'), [{ q: 'blade runner 2049' }]);
  assert.deepEqual(slugQueries('1917'), [{ q: '1917' }]);
});
test('sceglie il film giusto tra gli omonimi', () => {
  const l = [{ id: 1, title: 'Dune', original: 'Dune', year: 1984, pop: 40 }, { id: 2, title: 'Dune', original: 'Dune', year: 2021, pop: 300 }];
  assert.equal(pickBest(l, 'Dune', 1984).film.id, 1);
  assert.equal(pickBest(l, 'Dune').film.id, 2);
  assert.equal(pickBest([], 'x'), null);
});

test('trova la data nel testo libero di una proposta', () => {
  const f = (s) => { const r = findWhen(s, now, TZ); return [r.date, r.time]; };
  assert.deepEqual(f('Tocca esserci, oggettivamente il miglior film della Disney LUNEDì 28 DICEMBRE'), ['2026-12-28', null]);
  assert.deepEqual(f('Il 29 dicembre dalle 17:00 Arkaraoke su ds'), ['2026-12-29', '17:00']);
  assert.deepEqual(f('martedì 29 alle 21.30 puntuali'), ['2026-12-29', '21:30']);
  assert.deepEqual(f('ci vediamo il 3/1 ore 21'), ['2027-01-03', '21:00']);
  assert.deepEqual(f('domani sera 21:30'), ['2026-12-27', '21:30']);
  assert.deepEqual(f('sabato alle 18'), ['2027-01-02', '18:00']);
  for (const s of ['un film da sabato sera', 'Black Clover Ep 179', 'primi 2 episodi da 1h', 'episodi 1-4', 'voto 9/10 bellissimo', 'uscito il 3 dicembre', '1917']) assert.equal(f(s)[0], null, s);
  const post = toUnix('2026-12-21', '22:59', TZ); // il post vero di esempio
  assert.deepEqual(findWhen('Tocca esserci, oggettivamente il miglior film della Disney\nLUNEDì 28 DICEMBRE', post, TZ), { date: '2026-12-28', time: null });
  assert.deepEqual(f('primi 2 episodi da 1h, dura 2 ore'), [null, null]);
});
