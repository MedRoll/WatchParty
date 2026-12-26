import { makeApp, logError } from './db.js';
import { json } from './util.js';
import { handleDiscord } from './discord.js';
import { handleTelegram } from './telegram.js';
import { handleApi, calendarFeed } from './web.js';
import { handleSetup, refreshCommands } from './setup.js';
import { tickParties } from './parties.js';
import { recheck, syncPosts } from './posts.js';
import { tickPolls } from './polls.js';
import { askRatings } from './archive.js';
import { syncDueDiaries } from './letterboxd.js';
import { fillDetails, importStep } from './films.js';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), post = req.method === 'POST';
    const app = await makeApp(env, ctx);
    if (url.pathname === '/discord' && post) return handleDiscord(app, req);
    if (url.pathname === '/telegram' && post) return handleTelegram(app, req, await req.json().catch(() => ({})));
    if (url.pathname === '/calendario.ics') return calendarFeed(app);
    if (url.pathname === '/api/setup' && post) return handleSetup(app, req, url);
    if (url.pathname.startsWith('/api/')) return handleApi(app, req, url);
    return json({ error: 'Pagina non trovata.' }, 404);
  },

  // Ogni 5 minuti. I promemoria vengono prima di tutto il resto.
  async scheduled(event, env, ctx) {
    const app = await makeApp(env, ctx);
    const step = (name, p) => p.catch((e) => logError(app, name, e));
    await step('promemoria', tickParties(app));
    await step('votazioni', tickPolls(app));
    await step('voti', askRatings(app));
    await step('comandi', refreshCommands(app));
    // Quando arrivano proposte nuove dal forum, il resto aspetta il giro dopo.
    if (await step('proposte dal forum', syncPosts(app))) return;
    await step('reazioni', recheck(app));
    // Il resto si alterna, per restare nei limiti del piano gratuito.
    const turn = Math.floor(event.scheduledTime / 300000) % 2;
    if (turn) await step('diari Letterboxd', syncDueDiaries(app));
    else { await step('importazione', importStep(app, null, 6)); await step('schede film', fillDetails(app, 5)); }
  },
};
