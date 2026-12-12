import type { HttpOpts, HttpResult, Native } from '../native/types';
import type { RouterClient } from '../core/types';

export type Brand = 'openwrt' | 'mikrotik' | 'unifi' | 'asus' | 'fritz';
export interface Target { brand: Brand; host: string; port?: number; https: boolean; username: string; password: string; pin?: string; /** UniFi site name */ site?: string }
export interface RouterInfo { model?: string; firmware?: string; uptime?: number; cpuPct?: number; memPct?: number; wanIp?: string; wanUp?: boolean; notes?: string[] }
export interface Capabilities {
  /** What blocking does on this brand, in words the technician can repeat to the customer. */
  blockEffect: string;
  kick: boolean; reboot: boolean; logs: boolean; traffic: boolean; connectedTime: boolean;
}
export interface RouterSession {
  readonly brand: Brand;
  readonly caps: Capabilities;
  info(): Promise<RouterInfo>;
  clients(): Promise<RouterClient[]>;
  setBlocked(client: { mac: string; ip?: string; name?: string }, blocked: boolean): Promise<void>;
  kick?(mac: string): Promise<void>;
  reboot?(): Promise<void>;
  logs?(): Promise<string[]>;
  close(): Promise<void>;
}

export class RouterError extends Error {
  constructor(message: string, readonly hint?: string) { super(message); this.name = 'RouterError'; }
}
/** The router's certificate is self-signed or changed; the technician decides whether to trust it. */
export class CertificateError extends RouterError {
  constructor(readonly sha256: string, readonly changed: boolean) {
    super(changed ? 'The router\'s certificate has changed since you last connected' : 'The router uses a certificate this phone does not recognise', 'Most routers sign their own certificate, so this is expected the first time.');
    this.name = 'CertificateError';
  }
}

export class RouterHttp {
  cookies = new Map<string, string>();
  constructor(readonly native: Native, readonly target: Target, readonly defaultPort?: number) {}

  get base(): string {
    const { https, host, port = this.defaultPort } = this.target;
    return `${https ? 'https' : 'http'}://${host}${port ? `:${port}` : ''}`;
  }
  async send(path: string, o: Omit<HttpOpts, 'url'> = {}): Promise<HttpResult> {
    const headers = { ...o.headers };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let r: HttpResult;
    try {
      r = await this.native.http({ timeoutMs: 10000, ...o, headers, url: this.base + path, pin: this.target.pin });
    } catch (e) {
      throw new RouterError(`No answer from ${this.base}`, `Check the address${this.target.https ? ', or turn off HTTPS if this router only uses HTTP' : ''}. (${e instanceof Error ? e.message : e})`);
    }
    if (r.untrustedCert) throw new CertificateError(r.untrustedCert, !!this.target.pin);
    for (const c of r.cookies) {
      const m = /^\s*([^=;]+)=([^;]*)/.exec(c);
      if (m) this.cookies.set(m[1], m[2]);
    }
    return r;
  }
  async json<T = any>(path: string, o: Omit<HttpOpts, 'url'> = {}): Promise<T> {
    const r = await this.send(path, o);
    if (r.status === 401 || r.status === 403) throw new RouterError('The router refused that login', 'Check the admin user name and password. They are often on the router\'s label.');
    if (r.status >= 400) throw new RouterError(`The router answered with error ${r.status}`, r.body.slice(0, 200));
    try { return JSON.parse(r.body || 'null') as T; } catch { throw new RouterError('The router sent an answer this app does not understand', 'Check that you picked the right router brand.'); }
  }
}
