// Node implementation of the Native interface, for running the app on a desktop against a real network
// during development. Served only by the Vite dev server; never part of a build.
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const win = process.platform === 'win32';
const HOST = /^[A-Za-z0-9.:_-]{1,253}$/;
const secrets = new Map();
const checkHost = (h) => { if (!HOST.test(h) || h.startsWith('-')) throw new Error('Invalid host'); return h; };

let cached;
const gatewayAndDns = () => {
  if (!cached || Date.now() - cached.at > 15000) cached = { at: Date.now(), value: readGatewayAndDns() };
  return cached.value;
};
async function readGatewayAndDns() {
  if (!win) {
    const { stdout } = await run('sh', ['-c', 'ip route show default; cat /etc/resolv.conf']);
    return { gateway: /default via ([\d.]+)/.exec(stdout)?.[1], dns: [...stdout.matchAll(/nameserver ([\d.]+)/g)].map((m) => m[1]) };
  }
  const { stdout } = await run('powershell', ['-NoProfile', '-Command', '$c=Get-NetIPConfiguration|?{$_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up"}|select -First 1; @{g=$c.IPv4DefaultGateway.NextHop;i=$c.IPv4Address[0].IPAddress;p=$c.IPv4Address[0].PrefixLength;w=[string]$c.NetAdapter.PhysicalMediaType;d=@($c.DNSServer|?{$_.AddressFamily -eq 2}|%{$_.ServerAddresses})}|ConvertTo-Json']);
  const j = JSON.parse(stdout);
  return { gateway: j.g, ip: j.i, prefix: j.p, dns: [j.d].flat().filter(Boolean), transport: /802\.11/.test(j.w) ? 'wifi' : 'ethernet' };
}
async function netsh() {
  if (!win) return {};
  const { stdout } = await run('netsh', ['wlan', 'show', 'interfaces']).catch(() => ({ stdout: '' }));
  const f = (n) => new RegExp(`^\\s*${n}\\s*:\\s*(.+?)\\s*$`, 'mi').exec(stdout)?.[1];
  const ch = Number(f('Channel')), pct = parseInt(f('Signal'), 10);
  if (!ch) return {};
  return { ssid: f('SSID'), bssid: f('(?:AP )?BSSID'), linkSpeed: Number(f('Receive rate \\(Mbps\\)')) || undefined, rssi: Number(f('Rssi')) || Math.round(pct / 2 - 100), freq: freqOf(ch, f('Band')) };
}
const freqOf = (ch, band = '') => (/6/.test(band) ? 5950 + ch * 5 : ch > 14 ? 5000 + ch * 5 : ch === 14 ? 2484 : 2407 + ch * 5);

export const methods = {
  async netInfo() {
    const g = await gatewayAndDns();
    const all = Object.values(os.networkInterfaces()).flat().filter((a) => !a.internal);
    const v4 = all.find((a) => a.address === g.ip) ?? all.find((a) => a.family === 'IPv4');
    const w = g.transport === 'ethernet' ? {} : await netsh();
    return { connected: !!v4, transport: g.transport ?? 'other', ip: g.ip ?? v4?.address, prefix: g.prefix ?? Number(v4?.cidr?.split('/')[1]), gateway: g.gateway, dns: g.dns, ipv6: all.filter((a) => a.family === 'IPv6').map((a) => a.address), ...w };
  },
  async wifiScan() {
    if (!win) return [];
    const { stdout } = await run('netsh', ['wlan', 'show', 'networks', 'mode=bssid']).catch(() => ({ stdout: '' }));
    const out = [];
    let ssid = '', auth = '', cur;
    for (const line of stdout.split(/\r?\n/)) {
      const m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
      if (!m) continue;
      const [, k, v] = m;
      if (/^SSID/.test(k)) ssid = v;
      else if (/^Authentication/.test(k)) auth = /WPA3/.test(v) ? 'WPA3' : /WPA2/.test(v) ? 'WPA2' : /Open/.test(v) ? 'Open' : v;
      else if (/^BSSID/.test(k)) out.push((cur = { ssid, bssid: v, security: auth, rssi: -100, freq: 2412 }));
      else if (cur && /^Signal/.test(k)) cur.rssi = Math.round(parseInt(v, 10) / 2 - 100);
      else if (cur && /^Band/.test(k)) cur.band = v;
      else if (cur && /^Channel$/.test(k)) cur.freq = freqOf(Number(v), cur.band);
    }
    return out;
  },
  async arp() {
    const { stdout } = await run(win ? 'arp' : 'ip', win ? ['-a'] : ['neigh']).catch(() => ({ stdout: '' }));
    return [...stdout.matchAll(/(\d+\.\d+\.\d+\.\d+)\D.*?((?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2})/gi)].map((m) => ({ ip: m[1], mac: m[2] }));
  },
  async ping({ host, timeoutMs = 1000, ttl, size = 32, dontFragment }) {
    checkHost(host);
    const args = win ? ['-n', '1', '-w', String(timeoutMs), '-l', String(size), ...(ttl ? ['-i', String(ttl)] : []), ...(dontFragment ? ['-f'] : []), host]
      : ['-n', '-c', '1', '-W', String(Math.ceil(timeoutMs / 1000)), '-s', String(size), ...(ttl ? ['-t', String(ttl)] : []), ...(dontFragment ? ['-M', 'do'] : []), host];
    const t0 = performance.now();
    const { stdout } = await run('ping', args, { timeout: timeoutMs + 4000 }).catch((e) => ({ stdout: e.stdout ?? '' }));
    const wall = performance.now() - t0;
    if (/TTL expired|Time to live exceeded/i.test(stdout)) return { ok: false, ttlExceeded: true, from: /from ([\d.]+)/i.exec(stdout)?.[1], ms: wall };
    if (/needs to be fragmented|Message too long|Frag needed/i.test(stdout)) return { ok: false, tooBig: true };
    const m = /time[=<]([\d.]+) ?ms/i.exec(stdout);
    return m && /ttl=/i.test(stdout) ? { ok: true, ms: Number(m[1]), ttl: Number(/ttl=(\d+)/i.exec(stdout)[1]), from: /from ([\d.]+)/i.exec(stdout)?.[1] } : { ok: false, error: 'timeout' };
  },
  tcp({ host, port, timeoutMs = 1000, send, readMs = 0, tls: secure }) {
    checkHost(host);
    return new Promise((resolve) => {
      const t0 = performance.now();
      const s = secure ? tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
      const chunks = [];
      let ms;
      const end = (r) => { s.destroy(); resolve({ ms: ms ?? performance.now() - t0, data: chunks.length ? Buffer.concat(chunks).toString('base64') : undefined, ...r }); };
      const timer = setTimeout(() => end({ open: false, error: 'timeout' }), timeoutMs);
      s.on('error', (e) => { clearTimeout(timer); end({ open: ms !== undefined, refused: e.code === 'ECONNREFUSED' || undefined, error: e.code ?? e.message }); });
      s.on('data', (d) => chunks.push(d));
      s.on(secure ? 'secureConnect' : 'connect', () => {
        clearTimeout(timer);
        ms = performance.now() - t0;
        const c = secure && s.getPeerCertificate();
        const cert = c?.fingerprint256 ? { subject: `CN=${c.subject?.CN ?? ''}`, issuer: `CN=${c.issuer?.CN ?? ''}`, notAfter: Date.parse(c.valid_to), sha256: c.fingerprint256.replace(/:/g, '').toLowerCase(), protocol: s.getProtocol() } : undefined;
        if (send) s.write(Buffer.from(send, 'base64'));
        setTimeout(() => end({ open: true, cert }), readMs);
      });
    });
  },
  async udp({ host, port, data, timeoutMs = 1000, multi, broadcast }) {
    checkHost(host);
    const local = multi ? (await gatewayAndDns().catch(() => ({}))).ip : undefined;
    return new Promise((resolve) => {
      const s = dgram.createSocket('udp4'), out = [], t0 = performance.now();
      let over = false;
      const end = () => { if (over) return; over = true; clearTimeout(timer); try { s.close(); } catch { /* closed */ } resolve(out); };
      const timer = setTimeout(end, timeoutMs);
      s.on('error', end);
      s.on('message', (m, r) => { out.push({ from: r.address, port: r.port, data: m.toString('base64'), ms: performance.now() - t0 }); if (!multi) end(); });
      s.bind(0, () => { if (over) return; if (broadcast) s.setBroadcast(true); if (local) { try { s.setMulticastInterface(local); } catch { /* default route */ } } s.send(Buffer.from(data, 'base64'), port, host, (e) => e && end()); });
    });
  },
  http({ url, method = 'GET', headers = {}, body, timeoutMs = 8000, pin }) {
    return new Promise((resolve, reject) => {
      const u = new URL(url), secure = u.protocol === 'https:', t0 = performance.now();
      const payload = body === undefined ? undefined : Buffer.from(body);
      const go = () => {
        const req = (secure ? https : http).request(u, { method, headers: { ...headers, ...(payload && { 'Content-Length': payload.length }) }, timeout: timeoutMs, rejectUnauthorized: !pin }, (res) => {
          const chunks = []; let n = 0;
          res.on('data', (c) => { if ((n += c.length) < 8e6) chunks.push(c); });
          res.on('end', () => resolve({ status: res.statusCode, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), cookies: res.headers['set-cookie'] ?? [], body: Buffer.concat(chunks).toString('utf8'), ms: performance.now() - t0 }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
        req.end(payload);
      };
      if (!secure) return go();
      // Look at the certificate before sending anything, so a login never goes to an untrusted router.
      const s = tls.connect({ host: u.hostname, port: Number(u.port) || 443, rejectUnauthorized: false, servername: net.isIP(u.hostname) ? undefined : u.hostname, timeout: timeoutMs }, () => {
        const sha = s.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase(), trusted = s.authorized || (pin && pin === sha);
        s.destroy();
        if (trusted) go(); else resolve({ status: 0, headers: {}, cookies: [], body: '', ms: performance.now() - t0, untrustedCert: sha });
      });
      s.on('timeout', () => s.destroy(new Error('timeout')));
      s.on('error', reject);
    });
  },
  async transfer({ url, direction, seconds, streams }, emit) {
    const t0 = performance.now(), stop = new AbortController();
    let bytes = 0, error;
    const timer = setTimeout(() => stop.abort(), seconds * 1000), tick = setInterval(() => emit({ bytes, ms: performance.now() - t0 }), 250);
    const block = Buffer.alloc(256 * 1024, 120);
    await Promise.all(Array.from({ length: streams }, async () => {
      while (!stop.signal.aborted && !error) {
        try {
          if (direction === 'down') {
            const r = await fetch(url, { signal: stop.signal });
            if (!r.ok) throw new Error(`Speed server answered ${r.status}`);
            for await (const c of r.body) bytes += c.length;
          } else {
            const r = await fetch(url, { method: 'POST', body: block, signal: stop.signal });
            if (!r.ok) throw new Error(`Speed server answered ${r.status}`);
            await r.arrayBuffer(); bytes += block.length;
          }
        } catch (e) { if (!stop.signal.aborted) error = e.message; }
      }
    }));
    clearTimeout(timer); clearInterval(tick);
    return { bytes, ms: performance.now() - t0, error };
  },
  async requestPermissions() { return { granted: true }; },
  async secretGet({ key }) { return secrets.get(key) ?? null; },
  async secretSet({ key, value }) { secrets.set(key, value); return null; },
  async secretDelete({ key }) { secrets.delete(key); return null; },
  async keepAwake() { return null; },
};

/** Vite plugin. Uses the dev server's own WebSocket, which Vite binds to this machine and guards with a token. */
export const nativeBridge = () => ({
  name: 'nms-native-bridge', apply: 'serve',
  configureServer(server) {
    server.ws.on('nms:call', async ({ id, method, params }, client) => {
      const reply = (o) => client.send('nms:reply', { id, ...o });
      try {
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method ${method}`);
        reply({ result: (await methods[method](params, (event) => reply({ event }))) ?? null });
      } catch (e) { reply({ error: e.message || String(e) }); }
    });
  },
});
