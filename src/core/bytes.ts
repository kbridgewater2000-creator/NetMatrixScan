export const toB64 = (b: Uint8Array): string => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
export const toAscii = (b: Uint8Array): string => Array.from(b, (x) => String.fromCharCode(x)).join('');
export const b64Utf8 = (s: string): string => toB64(new TextEncoder().encode(s));
export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Run `fn` over `items`, at most `limit` at once. Stops handing out work once aborted. */
export async function pool<T>(items: T[], limit: number, fn: (t: T, i: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !signal?.aborted) { const k = i++; await fn(items[k], k); }
  }));
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
