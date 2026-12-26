/** Errore il cui testo va mostrato alla persona così com'è. */
export class UserError extends Error {}

export const html = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const md = (s) => String(s ?? '').replace(/([\\*_~`|>[\]])/g, '\\$1');
export const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const randomHex = (n = 20) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ (y[i % (y.length || 1)] ?? 0);
  return d === 0;
}
export const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
export const usable = (t) => !!t && t.trim().toLowerCase() !== 'no';
