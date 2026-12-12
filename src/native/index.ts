import type { Native } from './types';
import { DemoNative, webPrint, webShare } from './demo';

declare global {
  interface Window {
    /** Injected by MainActivity.kt. */
    NmsNative?: { call(id: string, method: string, params: string): void };
    __nmsBack?: () => boolean;
    __nms?: { done(id: string, json: string): void; fail(id: string, message: string): void; event(id: string, json: string): void };
  }
}
type Call = <T>(method: string, params?: unknown, onEvent?: (e: any) => void) => Promise<T>;

function androidCall(): Call {
  const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; onEvent?: (e: any) => void }>();
  let next = 0;
  window.__nms = {
    done: (id, json) => { pending.get(id)?.resolve(JSON.parse(json)); pending.delete(id); },
    fail: (id, message) => { pending.get(id)?.reject(new Error(message)); pending.delete(id); },
    event: (id, json) => pending.get(id)?.onEvent?.(JSON.parse(json)),
  };
  return (method, params = {}, onEvent) => new Promise((resolve, reject) => {
    const id = String(++next);
    pending.set(id, { resolve, reject, onEvent });
    window.NmsNative!.call(id, method, JSON.stringify(params));
  });
}

/** Desktop development: real sockets through the Vite dev server (tools/native-node.mjs). */
function bridgeCall(): Call {
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; onEvent?: (e: any) => void }>();
  let next = 0;
  import.meta.hot!.on('nms:reply', (m: { id: number; event?: unknown; error?: string; result?: unknown }) => {
    const p = pending.get(m.id);
    if ('event' in m) { p?.onEvent?.(m.event); return; }
    pending.delete(m.id);
    if (m.error) p?.reject(new Error(m.error)); else p?.resolve(m.result);
  });
  return (method, params = {}, onEvent) => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject, onEvent });
    import.meta.hot!.send('nms:call', { id, method, params });
  });
}

function wrap(kind: 'android' | 'bridge', call: Call): Native {
  return {
    kind,
    netInfo: () => call('netInfo'), wifiScan: () => call('wifiScan'), arp: () => call('arp'),
    ping: (o) => call('ping', o), tcp: (o) => call('tcp', o), udp: (o) => call('udp', o), http: (o) => call('http', o),
    transfer: (o, onProgress) => call('transfer', o, onProgress),
    requestPermissions: () => call('requestPermissions'),
    secretGet: (key) => call('secretGet', { key }), secretSet: (key, value) => call('secretSet', { key, value }), secretDelete: (key) => call('secretDelete', { key }),
    share: kind === 'android' ? (o) => call('share', o) : webShare,
    printHtml: kind === 'android' ? (o) => call('printHtml', o) : webPrint,
    openUrl: kind === 'android' ? (url) => call('openUrl', { url }) : async (url) => { window.open(url, '_blank', 'noopener'); },
    keepAwake: (on) => call('keepAwake', { on }),
  };
}

export function createNative(): Native {
  if (window.NmsNative) return wrap('android', androidCall());
  if (import.meta.env.DEV && !new URLSearchParams(location.search).has('demo')) return wrap('bridge', bridgeCall());
  return new DemoNative();
}
