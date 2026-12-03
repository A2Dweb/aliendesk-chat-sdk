// When to ask the product's page for the user's next tool token. The same rules as the widget
// (the widget's own tool-token rules); this package can't import from the widget, so they are repeated here.

/** Ask for the next token this long before the current one expires. */
export const TOKEN_REFRESH_EARLY_MS = 60_000;
/** The timer never asks sooner than this after a token was stored (a short-lived or already expired token would otherwise be asked for every few seconds). */
export const TOKEN_REFRESH_MIN_MS = 60_000;
/** When the server asks for a token (`ai.token_request`), the page is asked at most this often. */
export const TOKEN_ASK_MIN_MS = 5_000;

/** `toolTokenExpiresAt` as the page gives it (an ISO date, or Unix seconds or milliseconds), in milliseconds. */
export function expiryMs(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : NaN;
  const t = Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/** How long to wait before asking for the next token. Null: the expiry is not known, so no timer is set. */
export function refreshDelay(expiresAt: unknown, now: number): number | null {
  const at = expiryMs(expiresAt);
  return at === null ? null : Math.max(TOKEN_REFRESH_MIN_MS, at - now - TOKEN_REFRESH_EARLY_MS);
}
