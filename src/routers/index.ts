import type { Native, NetInfo } from '../native/types';
import type { Device } from '../core/types';
import { sleep } from '../core/bytes';
import { normMac } from '../core/ip';
import { OpenWrt } from './openwrt';
import { MikroTik } from './mikrotik';
import { UniFi } from './unifi';
import { Asus } from './asus';
import { Fritz } from './fritz';
import { RouterError, RouterHttp, type Brand, type RouterSession, type Target } from './types';

export * from './types';

export const BRANDS: Record<Brand, { label: string; defaultUser: string; https: boolean; port?: { http?: number; https?: number }; needs: string }> = {
  openwrt: { label: 'OpenWrt / GL.iNet', defaultUser: 'root', https: false, needs: 'The LuCI web interface (installed by default) and its root password.' },
  mikrotik: { label: 'MikroTik', defaultUser: 'admin', https: true, needs: 'RouterOS 7.1 or later, with the www-ssl or www service on.' },
  unifi: { label: 'UniFi', defaultUser: 'admin', https: true, needs: 'A local admin account, not a Ubiquiti cloud login. Use port 8443 for a self-hosted controller.' },
  asus: { label: 'ASUS', defaultUser: 'admin', https: false, needs: 'The router admin login. Close the router\'s web page first: only one admin can be signed in.' },
  fritz: { label: 'FRITZ!Box', defaultUser: '', https: true, port: { http: 49000, https: 49443 }, needs: 'A FRITZ!Box user, and "Allow access for applications" turned on.' },
};

export function connect(native: Native, t: Target): Promise<RouterSession> {
  const http = new RouterHttp(native, t, BRANDS[t.brand].port?.[t.https ? 'https' : 'http']);
  switch (t.brand) {
    case 'openwrt': return OpenWrt.open(http);
    case 'mikrotik': return MikroTik.open(http);
    case 'unifi': return UniFi.open(http);
    case 'asus': return Asus.open(http);
    case 'fritz': return Fritz.open(http);
  }
}

/** Why a device must not be blocked, or undefined when it is safe to. */
export function blockRefusal(d: Pick<Device, 'ip' | 'mac' | 'isGateway' | 'isSelf' | 'type'>, net?: NetInfo): string | undefined {
  if (d.isGateway || (net?.gateway && d.ip === net.gateway)) return 'This is the router itself. Blocking it would take the whole network down.';
  if (d.isSelf || (net?.ip && d.ip === net.ip)) return 'This is the phone you are using. Blocking it would lock you out.';
  if (!normMac(d.mac)) return 'Its MAC address is not known yet. Connect to the router first.';
  return undefined;
}

/** Block or unblock, then read the router back: an accepted request is not proof that it took effect. */
export async function setBlocked(session: RouterSession, d: Pick<Device, 'ip' | 'mac' | 'name' | 'isGateway' | 'isSelf' | 'type'>, blocked: boolean, net?: NetInfo, waitMs = 1500): Promise<void> {
  const no = blocked ? blockRefusal(d, net) : undefined;
  if (no) throw new RouterError(no);
  const mac = normMac(d.mac)!;
  await session.setBlocked({ mac, ip: d.ip || undefined, name: d.name }, blocked);
  for (let i = 0; i < 4; i++) {
    await sleep(waitMs);
    const now = await session.clients().catch(() => undefined);
    if (now && !!now.find((c) => c.mac === mac)?.blocked === blocked) return;
  }
  throw new RouterError(`The router accepted the request, but does not show the device as ${blocked ? 'blocked' : 'unblocked'}`, 'Check in the router\'s own admin page before telling the customer it is done.');
}

/** Guess the brand from what the router shows without logging in. */
export async function detectBrand(native: Native, host: string): Promise<{ brand?: Brand; https?: boolean; port?: number; hint?: string }> {
  const get = (url: string) => native.http({ url, timeoutMs: 3000 }).catch(() => undefined);
  const [plain, tls, tr64, asus, ubus, unifi] = await Promise.all([
    get(`http://${host}/`), get(`https://${host}/`), get(`http://${host}:49000/tr64desc.xml`), get(`http://${host}/Main_Login.asp`),
    native.http({ url: `http://${host}/ubus`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"list","params":[]}', timeoutMs: 3000 }).catch(() => undefined),
    get(`https://${host}:8443/status`),
  ]);
  const page = `${plain?.body ?? ''} ${tls?.body ?? ''} ${plain?.headers.server ?? ''} ${plain?.headers.location ?? ''}`;
  const https = !!tls && (!plain || [301, 302, 307, 308].includes(plain.status));
  if (tr64?.status === 200 && /fritz/i.test(tr64.body)) return { brand: 'fritz', https: true };
  if (asus?.status === 200 && /asus/i.test(asus.body)) return { brand: 'asus', https };
  if (/jsonrpc/.test(ubus?.body ?? '') || /cgi-bin\/luci|openwrt|GL\.iNet/i.test(page)) return { brand: 'openwrt', https };
  if (/routeros|mikrotik|webfig/i.test(page)) return { brand: 'mikrotik', https };
  if (/unifi/i.test(page)) return { brand: 'unifi', https: true };
  if (unifi && (unifi.untrustedCert || /server_version/.test(unifi.body))) return { brand: 'unifi', https: true, port: 8443 };
  const title = /<title[^>]*>([^<]{1,80})/i.exec(page)?.[1].trim();
  return { hint: title };
}

/** For routers without a usable local API: where to go and what the setting is called. */
export const MANUAL_GUIDES: { brand: string; where: string; steps: string[] }[] = [
  { brand: 'Xfinity / Comcast gateway', where: 'Xfinity app', steps: ['Open the Xfinity app with the account holder signed in.', 'Go to WiFi, then the list of devices or people.', 'Pick the device and choose to pause or block it.'] },
  { brand: 'AT&T gateway', where: 'Smart Home Manager app, or http://192.168.1.254', steps: ['Open Smart Home Manager with the account holder.', 'Choose Network, then Connected devices.', 'Pick the device and block its internet access.'] },
  { brand: 'Verizon router', where: 'My Verizon app, or https://192.168.1.1', steps: ['Sign in with the admin password on the router label.', 'Open Devices.', 'Pick the device and block it, or use Parental Controls.'] },
  { brand: 'Spectrum router', where: 'My Spectrum app', steps: ['Open My Spectrum with the account holder.', 'Go to Services, Internet, then Manage Network.', 'Pick the device and pause it or remove it.'] },
  { brand: 'Huawei gateway or ONT', where: 'http://192.168.100.1 (fibre box) or http://192.168.3.1 (router)', steps: ['Sign in with the login on the label. The provider may hold the full admin login.', 'On a fibre box: Security > MAC filter (or WLAN MAC filter), turn it on in blacklist mode.', 'Add the device\'s MAC address. On a Huawei router, use the device list or Access Control instead.'] },
  { brand: 'TP-Link', where: 'Tether app, or http://tplinkwifi.net', steps: ['Sign in with the router password.', 'Open Network Map or Clients and find the device by MAC address.', 'Choose Block. On older models use Security > Access Control with a deny list.'] },
  { brand: 'NETGEAR', where: 'http://routerlogin.net', steps: ['Sign in as admin.', 'Go to Advanced > Security > Access Control and turn it on.', 'Select the device and choose Block.'] },
  { brand: 'Linksys', where: 'Linksys app, or http://192.168.1.1', steps: ['Sign in with the router password.', 'Open Device List and select the device.', 'Turn on Block internet access, or use Wi-Fi MAC filtering to keep it off Wi-Fi.'] },
  { brand: 'D-Link', where: 'http://192.168.0.1', steps: ['Sign in as admin.', 'Open the connected clients page and edit the device.', 'Use Parental Control or Network Filter to deny its MAC address.'] },
  { brand: 'eero', where: 'eero app', steps: ['Open the eero app with the owner.', 'On Home, pick the device.', 'Choose Block device.'] },
  { brand: 'Google / Nest Wifi', where: 'Google Home app', steps: ['Open Google Home with the owner.', 'Go to Wifi, then Devices, and pick the device.', 'Choose Pause. There is no permanent block, so change the Wi-Fi password to remove it for good.'] },
  { brand: 'Any other router', where: 'The address shown as the gateway in this app', steps: ['Open the router\'s admin page and sign in. The login is usually on the label.', 'Look for Access Control, MAC Filter or Parental Controls.', 'Add the device\'s MAC address from this app to the deny list.', 'If there is no such setting, change the Wi-Fi password and reconnect trusted devices.'] },
];
