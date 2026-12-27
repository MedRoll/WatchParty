import { usable } from './util.js';

/** Chiamata al bot Telegram. */
export async function tg(app, method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${app.env.TELEGRAM_TOKEN.trim()}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) {
    const e = new Error(`Telegram (${method}): ${d.description || r.status}`);
    e.migrate = d.parameters?.migrate_to_chat_id; e.code = r.status;
    throw e;
  }
  return d.result;
}

/** Scarica un file mandato al bot. */
export async function tgFile(app, id) {
  const f = await tg(app, 'getFile', { file_id: id });
  const r = await fetch(`https://api.telegram.org/file/bot${app.env.TELEGRAM_TOKEN.trim()}/${f.file_path}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Telegram (file): ${r.status}`);
  return r.arrayBuffer();
}

/** Chiamata all'API Discord, con un solo nuovo tentativo se chiede di aspettare. */
export async function dc(app, method, path, body, retry = true) {
  const r = await fetch(`https://discord.com/api/v10${path}`, {
    method, headers: {
      authorization: `Bot ${app.env.DISCORD_TOKEN.trim()}`, 'user-agent': 'DiscordBot (watch-party, 1.0)',
      ...(body ? { 'content-type': 'application/json' } : {}),
    }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000),
  });
  if (r.status === 204) return null;
  const d = await r.json().catch(() => ({}));
  if (r.status === 429 && retry && (d.retry_after || 9) < 5) {
    await new Promise((ok) => setTimeout(ok, d.retry_after * 1000 + 100));
    return dc(app, method, path, body, false);
  }
  if (!r.ok) throw new Error(`Discord (${path.split('/')[1]}): ${d.message || r.status}${d.errors ? ' ' + JSON.stringify(d.errors).slice(0, 150) : ''}`);
  return d;
}

export const hasTg = (app) => usable(app.env.TELEGRAM_TOKEN) && !!app.cfg.tg_chat;
/** Di base su Discord si pubblicano solo i post: niente menzioni, promemoria, eventi o altri messaggi. Si cambia da /setup. */
export const dcAlerts = (app) => app.cfg.dc_alerts === '1';
export const hasDc = (app) => usable(app.env.DISCORD_TOKEN) && !!app.cfg.dc_channel;
