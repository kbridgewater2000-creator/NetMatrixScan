# NetMatrixScan

An open-source Android app for technicians. Join the customer's Wi-Fi, see every device on it, find the fault, and block devices that should not be there.

- **[Try the demo in a browser](https://kbridgewater2000-creator.github.io/NetMatrixScan/)**. It uses a simulated network, because a web page cannot scan a real one.
- **[Download the Android app](https://github.com/kbridgewater2000-creator/NetMatrixScan/releases)** (Android 8 or later)

<img src="docs/devices.jpg" width="260" alt="Device list with a map of the subnet"> <img src="docs/diagnose.jpg" width="260" alt="Health check results">

## Status: beta

Read this before taking it to a job.

- The app builds, is signed, and passes its automated tests. **It has not been run on a physical phone yet.** Ping, traceroute, Wi-Fi signal readings and saved passwords rely on the phone and need that check most.
- The router integrations were written from published client and firmware source code and tested against mock routers. **They have not been tried on real routers.** After each block the app reads the router again to confirm it took effect, and says so if it did not.

Reports from real phones and routers are the most useful contribution right now.

## What it does

**Devices.** Name, IP address, maker, device type and when each was first seen. Signing in to the router adds MAC address, connected time, signal, traffic and blocking. Label known devices, and see what joined or left since the last visit.

**Diagnose.** A one-tap health check works outward from Wi-Fi to router to internet and names the faulty part. Step-by-step guides cover slow internet, no internet, dropouts, weak rooms, unknown devices, devices that will not join, offline printers, console lag, failing sites and broken video calls.

**Tools.** Speed test with bufferbloat grade, Wi-Fi survey and channel advice, outage monitor, ping, traceroute with MTU, DNS comparison, port scan, UPnP port mappings, web and certificate check, SNMP counters, Wake-on-LAN and a subnet calculator.

**Job.** Each customer has a separate job with notes, a work log and a report to print or share.

## Routers it can manage

| Router | Block | Connected time | Traffic per device | Disconnect now | Reboot | Logs |
|---|---|---|---|---|---|---|
| OpenWrt, GL.iNet | Yes | Wi-Fi devices | Yes | Yes | Yes | Yes |
| MikroTik (RouterOS 7) | Yes | Wi-Fi devices | Yes | Yes | Yes | Yes |
| UniFi | Yes | Yes | Yes | Yes | Yes | Yes |
| ASUS | Yes | Yes | No | No | Yes | No |
| FRITZ!Box | Yes | No | No | No | Yes | Yes |

For other makes, including most provider gateways, the app still scans and diagnoses, and shows the manual steps for blocking.

Two limits to know:

- **Android 10 and later hide other devices' MAC addresses from apps.** Without a router login you see names and IP addresses, but not MACs or connected time.
- **Blocking goes by MAC address.** Phones can change theirs. To remove someone for good, change the Wi-Fi password.

## Safety and privacy

- Use it only on networks you are authorised to work on. Each job asks you to confirm the customer's permission.
- It will not block the router, your own phone, or a device whose MAC address is unknown.
- Jobs stay on the phone. There is no account, analytics or server. Router passwords are kept only if you ask, encrypted with the Android Keystore.
- If a router uses its own certificate, the app shows the fingerprint and waits for your approval before it sends the password. Over plain HTTP, the password crosses the local network unencrypted.
- The health check contacts public DNS servers and Google's connectivity check. The speed test uses Cloudflare.

## Install

1. Download the `.apk` from [Releases](https://github.com/kbridgewater2000-creator/NetMatrixScan/releases) on the phone.
2. Open it and allow installs from your browser when Android asks.
3. Allow location if you want Wi-Fi names and signal. Android requires it for that; the app does not store your position.

There is no iPhone version.

## Build it

You need Node 22 or later, JDK 17 and the Android SDK (platform 36).

```sh
npm ci
npm run dev              # add ?demo to the address for the simulated network
npm test
npm run android:assets   # builds the web part and copies it into the Android project
cd android && ./gradlew assembleDebug testDebugUnitTest
```

`npm run dev` scans your real network through your computer. It listens on localhost only.

For a signed release, create `android/keystore.properties` with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`, then run `./gradlew assembleRelease`. Git ignores that file.

| Folder | Contents |
|---|---|
| `src/core` | Scanning, identification, diagnosis, reports |
| `src/proto` | DNS, NetBIOS, SNMP, UPnP, Wake-on-LAN |
| `src/routers` | One file per router make |
| `src/native` | Phone, development and demo backends |
| `src/ui` | Screens |
| `android` | Kotlin shell: sockets, ping, Wi-Fi, Keystore |

See [CONTRIBUTING.md](CONTRIBUTING.md) to add a router.

## Licence

[MIT](LICENSE). Bundled third-party work is listed in [THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).
