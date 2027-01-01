const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.flat().filter((x) => x != null && x !== false)); return e;
}
async function call(body = {}) {
  $('err').textContent = '';
  const r = await fetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: $('key').value, ...body }) });
  const d = await r.json().catch(() => ({ error: 'Il sito non risponde.' }));
  if (!r.ok) throw new Error(d.error);
  return d;
}
async function run(body, after) { try { const d = await call(body); if (d.test) return after(d); draw(d); after?.(d); } catch (e) { $('err').textContent = e.message; } }
$('login').onsubmit = (e) => { e.preventDefault(); run(); };
const ok = (t) => el('p', { class: 'ok' }, '✓ ' + t), bad = (t) => el('p', { class: 'err' }, t);
const again = () => el('button', { class: 'btn', onclick: () => run() }, 'Ricontrolla');

function draw(d) {
  $('login').hidden = true;
  const s = (t, ...k) => el('section', {}, el('h2', {}, t), ...k), T = d.telegram, D = d.discord;
  $('out').replaceChildren(
    s('Archivio dei film', d.films.ok ? ok('TMDB risponde.') : bad(d.films.error)),
    s('Telegram', T.skipped ? el('p', {}, 'Non attivo: manca il token del bot.') : T.error ? bad(T.error) : [
      ok(`Il bot @${T.bot} è attivo.`), T.group ? ok(`Annuncia le serate nel gruppo "${T.group}".`) : el('p', {}, 'Ora aggiungilo al gruppo: il collegamento avviene da solo appena scegli il gruppo.'),
      el('p', {}, el('a', { class: T.group ? 'btn' : 'btn main', href: T.link, target: '_blank', rel: 'noopener' }, T.group ? 'Cambia gruppo' : 'Aggiungi il bot al gruppo'), ' ', again())]),
    s('Discord', D.skipped ? el('p', {}, 'Non attivo: manca il token del bot.') : D.error ? bad(D.error) : [
      ok(`Il bot ${D.bot} è attivo.`),
      D.endpointError && bad(`Discord non ha accettato l'indirizzo del bot (${D.endpointError}). Premi Ricontrolla; se non basta, incolla ${D.endpoint} nel Developer Portal, alla voce Interactions Endpoint URL.`),
      el('p', {}, el('a', { class: D.guilds.length ? 'btn' : 'btn main', href: D.invite, target: '_blank', rel: 'noopener' }, D.guilds.length ? 'Invita in un altro server' : 'Invita il bot nel server'), ' ', again()),
      D.guilds.length ? discordForm(D) : null,
      D.forum && el('div', {}, el('h3', {}, 'Proposte scritte nel forum'), el('p', {}, `Aggiunte al sito finora: ${D.forum.posts}. Il bot controlla ogni 5 minuti i post con etichetta film, serie tv o anime.`),
        D.forum.last?.error && bad(`Ultimo controllo non riuscito: ${D.forum.last.error}. Di solito manca al bot l'accesso al canale o il permesso "Leggere la cronologia dei messaggi".`),
        !D.forum.reads && bad('Il bot vede i titoli dei post ma non il testo, quindi non può riconoscere le date scritte dentro. Nel Developer Portal, sezione Bot, attiva "Message Content Intent" e premi Ricontrolla.'),
        el('button', { class: 'btn', onclick: () => run({ action: 'sync' }) }, 'Controlla ora'),
        el('h3', {}, 'Post CALENDARIO'), el('p', {}, D.forum.board ? `Uso il post "${D.forum.board}": lì si scrivono i comandi, e tengo aggiornato un messaggio con il programma.` : D.forum.boardOff ? 'Non in uso.' : 'Non trovo ancora un post che si chiama "Calendario" in questo forum. Lo cerco ogni mezz\'ora.'),
        el('button', { class: 'btn', onclick: () => run({ action: 'board', on: !D.forum.board }) }, D.forum.board ? 'Smetti di usarlo' : D.forum.boardOff ? 'Usa il post CALENDARIO' : 'Cerca ora'))]),
    s('Amministratori del sito', adminForm(d.people)),
    s('Letterboxd', el('p', {}, `Profili collegati: ${d.letterboxd.linked}.`), d.letterboxd.errors > 0 && bad(`Ultimo controllo non riuscito per ${d.letterboxd.errors}: ${d.letterboxd.error}. Il bot riprova ogni giorno.`)),
    s('Prova', el('p', {}, 'Manda un messaggio di prova dove arriveranno gli annunci.'), el('button', { class: 'btn main', onclick: () => run({ action: 'test' }, (r) => { $('tres').textContent = `Discord: ${r.test.discord}. Telegram: ${r.test.telegram}.`; }) }, 'Manda la prova'), el('p', { id: 'tres', role: 'status' }),
      d.lastError && el('p', {}, `Ultimo problema, il ${new Date(d.lastError.at * 1000).toLocaleString('it-IT')} (${d.lastError.where}): ${d.lastError.msg}`)),
    s('Sito del gruppo', el('p', {}, 'Il calendario che vedono tutti: ', el('a', { href: d.base }, d.base))));
}
/** Chi può modificare anche le serate degli altri. */
function adminForm(people) {
  const where = (p) => (p.via || '').split(',').map((v) => ({ dc: 'Discord', tg: 'Telegram' })[v]).filter(Boolean).join(' e '), full = (p) => `${p.name} (${where(p)})`;
  const set = (id, on) => run({ action: 'admin', person: id, on }, () => { $('toast').textContent = on ? 'Amministratore aggiunto.' : 'Amministratore tolto.'; setTimeout(() => { $('toast').textContent = ''; }, 4000); });
  const has = people.filter((p) => p.auto || p.boss), rest = people.filter((p) => !p.auto && !p.boss);
  const pick = el('select', {}, el('option', { value: '' }, 'Scegli una persona'), rest.map((p) => el('option', { value: p.id }, full(p))));
  return [el('p', {}, 'Possono modificare, spostare e annullare qualsiasi serata o proposta. Gli altri solo quelle create da loro. Chi amministra il gruppo Telegram o il server Discord lo è in automatico, da quando usa il bot.'),
    has.length > 0 && el('ul', { class: 'bosses' }, has.map((p) => el('li', {}, el('span', {}, full(p)), p.auto ? el('small', {}, 'in automatico') : el('button', { class: 'link', 'aria-label': `Togli ${p.name}`, onclick: () => set(p.id, false) }, 'Togli')))),
    rest.length > 0 && el('label', {}, 'Aggiungi un amministratore', pick), rest.length > 0 && el('button', { class: 'btn', onclick: () => pick.value && set(+pick.value, true) }, 'Aggiungi')];
}
function discordForm(D) {
  const c = D.chosen, sel = (label, opts, value) => { const x = el('select', {}, opts.map(([v, t]) => el('option', { value: v, selected: v === value }, t))); return { x, node: el('label', {}, label, x) }; };
  const g = sel('Server', D.guilds.map((x) => [x.id, x.name]), c?.guild), box = el('div'); let ch, al, vo, pi;
  const fill = () => {
    const G = D.guilds.find((x) => x.id === g.x.value);
    ch = sel('Canale degli annunci. Se scegli un forum, ogni serata diventa un post', G.text.map((x) => [x.id, (x.forum ? 'Forum: ' : '# ') + x.name]), c?.channel);
    al = sel('Cosa fa il bot su Discord', [['', 'Solo i post, senza avvisi'], ['1', 'Post, menzioni e promemoria']], c?.alerts ? '1' : '');
    vo = sel('Canale vocale dove guardate i film', [['', 'Nessuno in particolare'], ...G.voice.map((x) => [x.id, x.name])], c?.voice);
    pi = sel('Chi avvisare a ogni nuova serata e al mattino', [['everyone', 'Tutti (@everyone)'], ...G.roles.map((x) => [x.id, 'Solo il ruolo ' + x.name]), ['', 'Nessuna menzione: arriva il messaggio, spesso senza suono']], c ? c.ping : 'everyone');
    al.x.onchange = () => { vo.node.hidden = pi.node.hidden = !al.x.value; }; al.x.onchange();
    box.replaceChildren(ch.node, al.node, vo.node, pi.node);
  };
  g.x.onchange = fill; fill();
  return el('div', {}, c && ok(c.alerts ? 'Canale collegato, con avvisi.' : 'Canale collegato: il bot pubblica solo i post.'), g.node, box, el('button', { class: 'btn main', onclick: () => run({ action: 'discord', guild: g.x.value, channel: ch.x.value, voice: vo.x.value, ping: pi.x.value, alerts: !!al.x.value }, () => { $('toast').textContent = 'Discord salvato.'; setTimeout(() => { $('toast').textContent = ''; }, 4000); }) }, 'Salva'));
}
