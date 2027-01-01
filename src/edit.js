// Modifica di una serata già creata: cosa si guarda, giorno, ora, note, episodi e ripetizione.
import { UserError, cut, html, md } from './util.js';
import { TBD, local } from './time.js';
import { isShow } from './films.js';
import { logError } from './db.js';
import { hasTg, tg } from './net.js';
import { POSTER, art, checkSeries, dcWhen, eventBody, isIdea, loadParty, mayEdit, moveParty, notify, patchEvent, pickWork, postName, refreshCards, renamePost, sendTgCard, startTime, tgCard, unfixParty, when, wishers } from './parties.js';

const NONE = { days: null, ep: null, n: null, last: null };

/** Se cambia la locandina va sostituita la foto del messaggio Telegram, non solo il testo. @returns vero se ci ha pensato lei */
async function swapTgArt(app, old, p) {
  if (!hasTg(app) || !p.tg_msg || !p.tg_photo || art(old) === art(p)) return false;
  try {
    if (art(p)) {
      const t = tgCard(app, p);
      await tg(app, 'editMessageMedia', { chat_id: app.cfg.tg_chat, message_id: p.tg_msg, media: { type: 'photo', media: POSTER + art(p), caption: t.text, parse_mode: 'HTML' }, reply_markup: t.keyboard });
    } else { // senza locandina non si può togliere la foto: si manda una scheda nuova al posto della vecchia
      const was = p.tg_msg, c = await sendTgCard(app, p);
      await app.run(`UPDATE parties SET tg_msg=?, tg_photo=? WHERE id=?`, c.id, c.withPhoto, p.id);
      p.tg_msg = c.id; p.tg_photo = c.withPhoto;
      await tg(app, 'deleteMessage', { chat_id: app.cfg.tg_chat, message_id: was });
    }
  } catch (e) { await logError(app, 'locandina su Telegram', e); }
  return true;
}

/**
 * Cambia solo quello che viene indicato: ciò che manca resta com'è.
 * Con `date` una proposta diventa una serata; con `noday` una serata torna proposta.
 * @param {{noday?:boolean, filmId?:number, title?:string, kind?:string, date?:string, time?:string, note?:string, rep?:object|null}} ch
 * @returns {Promise<{party:object, changed:boolean, told:boolean}>} told: il gruppo ha ricevuto un avviso
 */
export async function editParty(app, id, ch, person) {
  const old = await loadParty(app, id), idea = isIdea(old);
  mayEdit(old, person);
  if (!idea && old.starts <= app.now) throw new UserError('Questa serata è già iniziata.');

  const asked = !!ch.filmId || ch.title != null;
  const same = ch.filmId ? ch.filmId === old.film_id && (!isShow(old.film) || old.base === old.film.title)
    : String(ch.title ?? '').trim() === old.base && (!ch.kind || ch.kind === old.kind) && (!old.film || isShow(old.film));
  const swapped = asked && !same;
  const work = swapped ? await pickWork(app, ch) : { film: old.film, name: old.base, kind: old.kind };
  const note = ch.note === undefined ? old.note || null : cut(String(ch.note || '').trim(), 300) || null;

  const had = { days: old.rep_days, ep: old.ep, n: old.ep_n, last: old.ep_last };
  const s = { ...(work.kind === 'film' ? NONE : ch.rep !== undefined && (!idea || ch.date) ? { ...NONE, ...checkSeries(ch.rep, work.film) } : swapped ? { ...NONE, days: had.days } : had) };

  const was = idea ? {} : local(old.starts, app.tz), wasTime = old.tbd ? TBD : was.time, freed = !!ch.noday && !idea;
  const date = ch.date || was.date, time = ch.time || wasTime, moved = !ch.noday && (idea ? !!ch.date : date !== was.date || time !== wasTime);
  if (ch.noday) s.days = null;
  const starts = moved ? startTime(app, date, time) : old.starts;

  const changed = swapped || note !== (old.note || null) || Object.keys(NONE).some((k) => (s[k] ?? null) !== (had[k] ?? null));
  if (!changed && !moved && !freed) return { party: old, changed: false, told: false };
  const twin = 'Esiste già una serata uguale in quel momento.';
  if ((!idea || moved) && await app.one(`SELECT id FROM parties WHERE status='on' AND id<>? AND title=? AND starts=?`, id, work.name, starts)) throw new UserError(twin);

  let p = old;
  if (changed) {
    const slot = !s.days ? null : s.days === old.rep_days ? old.rep_at : starts;
    const r = await app.run(`UPDATE OR IGNORE parties SET film_id=?, title=?, kind=?, poster=?, note=?, rep_days=?, rep_at=?, ep=?, ep_n=?, ep_last=?, changed=?, seq=seq+1 WHERE id=? AND status<>'off'`,
      work.film?.id ?? null, work.name, work.kind, swapped ? null : old.poster, note, s.days ?? null, slot, s.ep ?? null, s.n ?? null, s.last ?? null, app.now, id);
    if (!r.meta.changes) throw new UserError(twin);
    p = await loadParty(app, id);
  }

  const retitled = p.title !== old.title;
  let more = null;
  if (retitled) {
    const wish = p.film && p.film_id !== old.film_id ? await wishers(app, p) : null, ask = swapped ? ' Se non ti interessa più, cambia la tua risposta.' : '';
    const say = (b, e) => `${idea ? 'Proposta cambiata' : 'Cambio di programma'}: ora ${idea ? 'è' : 'guardiamo'} ${b(e(p.title))} invece di ${b(e(old.title))}`;
    more = { dc: say((x) => `**${x}**`, md), tg: say((x) => `<b>${x}</b>`, html), ask, wish };
  }
  if (moved || freed) {
    if (changed) await swapTgArt(app, old, p);
    const also = more && { dc: ` ${more.dc}.`, tg: ` ${more.tg}.`, wish: more.wish };
    p = freed ? await unfixParty(app, id, person, also) : await moveParty(app, id, { date, time }, person, '', also);
  } else {
    await refreshCards(app, p, (await swapTgArt(app, old, p)) ? 'tg' : undefined);
    if (more) await notify(app, p, 'modifica', `${more.dc}${idea ? '' : `, ${dcWhen(app, p)}`}.${more.ask}`, `✏️ ${more.tg}${idea ? '' : `, ${when(app, p)}`}.${more.ask}`, false, more.wish);
    if (postName(app, p) !== postName(app, old)) await renamePost(app, p);
  }
  if (changed && !p.tbd && !isIdea(p)) { const { name, description, scheduled_end_time } = eventBody(app, p); await patchEvent(app, p, { name, description, scheduled_end_time }); }
  return { party: p, changed: true, told: moved || freed || retitled };
}

export const editText = (app, r) => (!r.changed ? 'Non è cambiato nulla: indica almeno una cosa diversa.'
  : `Fatto: ${r.party.title}, ${when(app, r.party)}. ${r.told ? 'Ho avvisato il gruppo.' : 'La scheda è aggiornata.'}`);
