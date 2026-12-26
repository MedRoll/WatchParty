// Fusi orari e lettura delle date scritte a mano ("domani 21:30", "sab 21", "27/12 alle 21").

const fmtCache = {};
function partsFmt(tz) {
  return fmtCache[tz] ||= new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

/** Secondi Unix -> { date:'YYYY-MM-DD', time:'HH:MM', hour } nel fuso indicato. */
export function local(ts, tz) {
  const p = {};
  for (const x of partsFmt(tz).formatToParts(new Date(ts * 1000))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: +p.hour, sec: +p.second };
}

/** Data e ora locali -> secondi Unix, corretto anche con l'ora legale. */
export function toUnix(date, time, tz) {
  const want = Date.parse(`${date}T${time}:00Z`) / 1000;
  let ts = want;
  for (let i = 0; i < 2; i++) {
    const l = local(ts, tz);
    ts += want - Date.parse(`${l.date}T${l.time}:00Z`) / 1000;
  }
  return ts;
}

export function addDays(date, n) {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
}

export function validDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return false;
  const t = Date.parse(d + 'T12:00:00Z');
  return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}
export const validTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');

const itDay = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const itShort = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
export const dayLong = (date) => itDay.format(new Date(date + 'T12:00:00Z'));
export const dayShort = (date) => itShort.format(new Date(date + 'T12:00:00Z'));

/** Valore dell'ora quando il giorno è fissato ma l'ora no. */
export const TBD = 'tbd';

/** "stasera alle 21:30", "domani, domenica 27 dicembre, alle 21:30", "sabato 2 gennaio, ora da decidere" */
export function whenText(ts, now, tz, tbd = false) {
  const l = local(ts, tz), today = local(now, tz).date;
  let d = dayLong(l.date);
  if (l.date === today) d = l.hour >= 18 && !tbd ? 'stasera' : 'oggi';
  else if (l.date === addDays(today, 1)) d = `domani, ${d},`;
  return tbd ? `${d.replace(/,$/, '')}, ora da decidere` : `${d} alle ${l.time}`;
}

const DAYS = ['domenica', 'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const strip1 = (s) => [...s.normalize('NFC')].map((c) => c.normalize('NFD')[0]).join('').toLowerCase();

const RE_TIME = [
  /(?:^|[\s,])(?:alle|ore|h)\s*(\d{1,2})(?:[:.](\d{2}))?$/,
  /(?:^|[\s,])(\d{1,2})[:.](\d{2})$/,
];
const RE_REL = /(?:^|[\s,])(oggi|stasera|domani|dopodomani)$/;
const RE_DOW = /(?:^|[\s,])(dom(?:enica)?|lun(?:edi)?|mar(?:tedi)?|mer(?:coledi)?|gio(?:vedi)?|ven(?:erdi)?|sab(?:ato)?)$/;
const RE_NUM = /(?:^|[\s,])(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/;
const RE_MON = /(?:^|[\s,])(\d{1,2})\s+(gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic)([a-z]*)$/;

/**
 * Legge data e ora solo in coda al testo, così i titoli restano interi
 * ("La febbre del sabato sera venerdì 21:30").
 * @returns {{rest:string,date:string|null,time:string|null}}
 */
export function parseWhen(text, now, tz) {
  const today = local(now, tz).date;
  let src = text.normalize('NFC').trim(), date = null, time = null, dow = false;
  for (let guard = 0; guard < 4; guard++) {
    const s = strip1(src);
    let m;
    if (!time && (m = RE_TIME.map((r) => s.match(r)).find(Boolean))) {
      const t = `${m[1].padStart(2, '0')}:${m[2] || '00'}`;
      if (!validTime(t)) break;
      time = t;
    } else if (!date && (m = s.match(RE_REL))) {
      date = addDays(today, { oggi: 0, stasera: 0, domani: 1, dopodomani: 2 }[m[1]]);
    } else if (!date && (m = s.match(RE_DOW))) {
      const want = DAYS.findIndex((d) => d.startsWith(m[1].slice(0, 3)));
      const cur = new Date(today + 'T12:00:00Z').getUTCDay();
      date = addDays(today, (want - cur + 7) % 7); dow = true;
    } else if (!date && ((m = s.match(RE_NUM)) || (m = s.match(RE_MON)))) {
      let mon = +m[2], year = /^\d{4}$/.test(m[3] || '') ? +m[3] : null;
      if (isNaN(mon)) {
        const full = m[2] + m[3];
        const i = MONTHS.findIndex((x) => x.startsWith(m[2]));
        if (full.length > 3 && full !== MONTHS[i]) break;
        mon = i + 1;
      }
      const mk = (y) => `${y}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      let d = mk(year || +today.slice(0, 4));
      if (!validDate(d)) break;
      if (!year && d < today) d = mk(+today.slice(0, 4) + 1);
      date = d;
    } else break;
    src = src.slice(0, m.index).trim().replace(/[,;]$/, '').trim();
  }
  if (dow && time && toUnix(date, time, tz) <= now) date = addDays(date, 7);
  return { rest: src, date, time };
}

const FULL = MONTHS.join('|');
/**
 * Cerca giorno e ora in un testo libero, come il messaggio di una proposta.
 * Prudente: un giorno della settimana da solo ("sabato") vale solo se c'è anche l'ora.
 * @returns {{date:string|null,time:string|null}}
 */
export function findWhen(text, now, tz) {
  const s = strip1(text), today = local(now, tz).date, year = +today.slice(0, 4);
  let time = null, m = s.match(/\b(?:alle|dalle|ore|h)\s*(?:ore\s*)?(\d{1,2})(?:[:.](\d{2}))?\b/) || s.match(/\b(\d{1,2}):(\d{2})\b/);
  if (m) { const t = `${m[1].padStart(2, '0')}:${m[2] || '00'}`; if (validTime(t)) time = t; }
  const make = (d, mon, y) => {
    const at = (yy) => `${yy}-${String(mon).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (y) return validDate(at(y)) ? at(y) : null;
    if (!validDate(at(year))) return null;
    // una data molto indietro è dell'anno prossimo; una da poco passata non è un appuntamento ("uscito il 3 dicembre")
    if (at(year) >= today) return at(year);
    return at(year) < addDays(today, -150) ? at(year + 1) : null;
  };
  let date = null;
  if ((m = s.match(new RegExp(`\\b(\\d{1,2})\\s+(${FULL}|gen|feb|apr|giu|lug|ago|ott|nov|dic)\\b(?:\\s+(\\d{4}))?`)))) date = make(+m[1], MONTHS.findIndex((x) => x.startsWith(m[2].slice(0, 3))) + 1, +m[3] || 0);
  // "9/10" e "4/5" di solito sono voti: valgono come data solo con un'ora o un giorno della settimana accanto
  const sure = time || new RegExp(`\\b(${DAYS.join('|')})\\b`).test(s);
  if (!date && (m = s.match(/(?:^|[\s(,])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?=$|[\s),.;!])/)) && (sure || m[3] || ![5, 10].includes(+m[2]))) date = make(+m[1], +m[2], +m[3] || 0);
  const dow = `(${DAYS.join('|')})`;
  if (!date && (m = s.match(new RegExp(`\\b${dow}\\s+(\\d{1,2})\\b(?![:.]\\d)`)))) {
    for (let i = 0; i < 62 && !date; i++) { const d = addDays(today, i); if (+d.slice(8) === +m[2] && new Date(d + 'T12:00:00Z').getUTCDay() === DAYS.indexOf(m[1])) date = d; }
  }
  if (!date && (m = s.match(/\b(dopodomani|domani|stasera|oggi)\b/))) date = addDays(today, { oggi: 0, stasera: 0, domani: 1, dopodomani: 2 }[m[1]]);
  if (!date && time && (m = s.match(new RegExp(`\\b${dow}\\b`)))) {
    date = addDays(today, (DAYS.indexOf(m[1]) - new Date(today + 'T12:00:00Z').getUTCDay() + 7) % 7);
    if (toUnix(date, time, tz) <= now) date = addDays(date, 7);
  }
  return { date, time };
}
