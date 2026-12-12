package io.github.netmatrixscan

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.ScanResult
import android.net.wifi.WifiManager
import android.os.Build
import android.print.PrintAttributes
import android.print.PrintManager
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.util.Base64
import android.view.WindowManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlin.concurrent.thread

/** Android side of src/native/types.ts. Every method runs on a worker thread and may block. */
@SuppressLint("MissingPermission")
class NetTools(private val activity: MainActivity) {
    private val cm = activity.getSystemService(ConnectivityManager::class.java)
    private val wifi = activity.applicationContext.getSystemService(WifiManager::class.java)
    private val secrets by lazy { Secrets(activity) }
    private val pingSeq = AtomicInteger()

    fun close() {}

    fun call(method: String, p: JSONObject, emit: (JSONObject) -> Unit): Any? = when (method) {
        "netInfo" -> netInfo()
        "wifiScan" -> wifiScan()
        "arp" -> arp()
        "ping" -> ping(p)
        "tcp" -> tcp(p)
        "udp" -> udp(p)
        "http" -> http(p)
        "transfer" -> transfer(p, emit)
        "requestPermissions" -> JSONObject().put("granted", activity.askForLocation())
        "secretGet" -> secrets.get(p.getString("key"))?.let { JSONObject.quote(it) }
        "secretSet" -> { secrets.set(p.getString("key"), p.getString("value")); null }
        "secretDelete" -> { secrets.delete(p.getString("key")); null }
        "share" -> { share(p); null }
        "printHtml" -> { print(p); null }
        "openUrl" -> { activity.openUrl(p.getString("url")); null }
        "keepAwake" -> {
            val on = p.getBoolean("on")
            activity.runOnUiThread { activity.window.run { if (on) addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) } }
            null
        }
        else -> throw IllegalArgumentException("Unknown method $method")
    }

    // ---- Network selection ----

    /**
     * The customer's network: Wi-Fi or Ethernet even when Android prefers mobile data because that network has no
     * internet. Every socket is bound to it, otherwise a dead line would look healthy over the phone's own data plan.
     */
    @Suppress("DEPRECATION")
    private fun lan(): Network? {
        val local = cm.allNetworks.filter { n ->
            val c = cm.getNetworkCapabilities(n)
            c != null && !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) &&
                cm.getLinkProperties(n)?.linkAddresses?.any { it.address is Inet4Address } == true
        }
        return local.firstOrNull { it == cm.activeNetwork } ?: local.firstOrNull() ?: cm.activeNetwork
    }

    fun hasLocation() = activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    private fun locationOn() = activity.getSystemService(LocationManager::class.java).let { if (Build.VERSION.SDK_INT >= 28) it.isLocationEnabled else true }

    @Suppress("DEPRECATION")
    private fun netInfo(): JSONObject {
        val net = lan()
        val caps = net?.let(cm::getNetworkCapabilities)
        val link: LinkProperties? = net?.let(cm::getLinkProperties)
        val out = JSONObject().put("dns", JSONArray()).put("ipv6", JSONArray())
        if (caps == null || link == null) return out.put("connected", false).put("transport", "none")
        val transport = when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
            else -> "other"
        }
        val v4 = link.linkAddresses.firstOrNull { it.address is Inet4Address }
        val gateway = link.routes.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address && !it.gateway!!.isAnyLocalAddress }?.gateway
        out.put("connected", true).put("transport", transport)
            .putOpt("ip", v4?.address?.hostAddress).putOpt("prefix", v4?.prefixLength).putOpt("gateway", gateway?.hostAddress)
            .put("dns", JSONArray(link.dnsServers.mapNotNull { it.hostAddress }))
            .put("ipv6", JSONArray(link.linkAddresses.filter { it.address is Inet6Address }.mapNotNull { it.address.hostAddress }))
            .put("vpnActive", cm.activeNetwork?.let(cm::getNetworkCapabilities)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true)
        if (Build.VERSION.SDK_INT >= 28) out.putOpt("privateDns", link.privateDnsServerName)
        if (transport == "wifi") {
            val w = wifi.connectionInfo
            if (w != null && w.rssi > -127) {
                out.put("rssi", w.rssi)
                if (w.linkSpeed > 0) out.put("linkSpeed", w.linkSpeed)
                if (w.frequency > 0) out.put("freq", w.frequency)
            }
            val visible = hasLocation() && locationOn()
            out.put("needsLocation", !visible)
            if (visible && w != null) {
                w.ssid?.takeIf { it != WifiManager.UNKNOWN_SSID }?.let { out.put("ssid", it.removeSurrounding("\"")) }
                w.bssid?.takeIf { it != "02:00:00:00:00:00" }?.let { out.put("bssid", it) }
            }
        }
        return out
    }

    @Suppress("DEPRECATION")
    private fun wifiScan(): JSONArray {
        if (!activity.askForLocation()) throw IllegalStateException("Android needs location permission to list Wi-Fi networks")
        if (!locationOn()) throw IllegalStateException("Turn on location. Android needs it to list Wi-Fi networks")
        val ready = CountDownLatch(1)
        val receiver = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) = ready.countDown() }
        ContextCompat.registerReceiver(activity, receiver, IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION), ContextCompat.RECEIVER_EXPORTED)
        try {
            // Android throttles scans; when it refuses, the last results are still useful.
            if (wifi.startScan()) ready.await(8, TimeUnit.SECONDS)
        } finally { activity.unregisterReceiver(receiver) }
        return JSONArray(wifi.scanResults.map { r ->
            val width = when (r.channelWidth) {
                ScanResult.CHANNEL_WIDTH_40MHZ -> 40
                ScanResult.CHANNEL_WIDTH_80MHZ, ScanResult.CHANNEL_WIDTH_80MHZ_PLUS_MHZ -> 80
                ScanResult.CHANNEL_WIDTH_160MHZ -> 160
                ScanResult.CHANNEL_WIDTH_320MHZ -> 320
                else -> 20
            }
            val c = r.capabilities.orEmpty()
            val security = when {
                "SAE" in c && "PSK" in c -> "WPA2/WPA3"
                "SAE" in c -> "WPA3"
                "OWE" in c -> "Enhanced Open"
                "RSN" in c || "WPA2" in c -> if ("EAP" in c) "WPA2 Enterprise" else "WPA2"
                "WPA" in c -> "WPA"
                "WEP" in c -> "WEP"
                else -> "Open"
            }
            JSONObject().put("ssid", r.SSID.orEmpty()).put("bssid", r.BSSID).put("rssi", r.level).put("freq", r.frequency).put("width", width).put("security", security)
        })
    }

    /** Readable only up to Android 9. Later versions hide it, and the router supplies MACs instead. */
    private fun arp(): JSONArray {
        val out = JSONArray()
        if (Build.VERSION.SDK_INT < 29) runCatching {
            File("/proc/net/arp").readLines().drop(1).map { it.trim().split(Regex("\\s+")) }.filter { it.size >= 4 && it[2] != "0x0" }
                .forEach { out.put(JSONObject().put("ip", it[0]).put("mac", it[3])) }
        }
        return out
    }

    // ---- Probes ----

    private fun resolve(host: String, net: Network?): InetAddress {
        val all = net?.getAllByName(host) ?: InetAddress.getAllByName(host)
        return all.firstOrNull { it is Inet4Address } ?: all.first()
    }

    private fun ping(p: JSONObject): JSONObject {
        val net = lan()
        val target = runCatching { resolve(p.getString("host"), net) }.getOrElse { return JSONObject().put("ok", false).put("error", "Name not found") }
        val timeout = p.optInt("timeoutMs", 1000)
        val plain = !p.has("ttl") && !p.optBoolean("dontFragment")
        if (plain && target is Inet4Address) icmp(target, net, timeout)?.let { return it }
        return pingBinary(target, net, timeout, p)
    }

    /** ICMP echo over an unprivileged datagram socket. Much lighter than starting a process for each address. */
    private fun icmp(target: Inet4Address, net: Network?, timeout: Int): JSONObject? {
        val fd = runCatching { Os.socket(OsConstants.AF_INET, OsConstants.SOCK_DGRAM, OsConstants.IPPROTO_ICMP) }.getOrNull() ?: return null
        try {
            net?.bindSocket(fd)
            val seq = pingSeq.incrementAndGet() and 0xffff
            val packet = ByteArray(40).also { it[0] = 8; it[6] = (seq shr 8).toByte(); it[7] = seq.toByte() }
            val sum = (0 until packet.size step 2).sumOf { ((packet[it].toInt() and 255) shl 8) or (packet[it + 1].toInt() and 255) }.let { s -> var x = s; while (x shr 16 != 0) x = (x and 0xffff) + (x shr 16); x.inv() and 0xffff }
            packet[2] = (sum shr 8).toByte(); packet[3] = sum.toByte()
            val start = System.nanoTime()
            Os.sendto(fd, packet, 0, packet.size, 0, target, 0)
            val buf = ByteArray(256)
            while (true) {
                val left = timeout - ((System.nanoTime() - start) / 1_000_000).toInt()
                if (left <= 0) break
                val poll = StructPollfd().also { it.fd = fd; it.events = OsConstants.POLLIN.toShort() }
                if (Os.poll(arrayOf(poll), left) == 0) break
                val n = Os.recvfrom(fd, buf, 0, buf.size, 0, InetSocketAddress(0))
                val ms = (System.nanoTime() - start) / 1e6
                if (n >= 8 && buf[0].toInt() == 0 && (((buf[6].toInt() and 255) shl 8) or (buf[7].toInt() and 255)) == seq) return JSONObject().put("ok", true).put("ms", ms).put("from", target.hostAddress)
            }
            return JSONObject().put("ok", false).put("error", "timeout")
        } catch (e: Exception) {
            return JSONObject().put("ok", false).put("error", e.message ?: "unreachable")
        } finally { runCatching { Os.close(fd) } }
    }

    private fun pingBinary(target: InetAddress, net: Network?, timeout: Int, p: JSONObject): JSONObject {
        val v6 = target is Inet6Address
        val cmd = mutableListOf(if (v6) "/system/bin/ping6" else "/system/bin/ping", "-n", "-c", "1", "-W", ((timeout + 999) / 1000).toString())
        if (p.has("size")) cmd += listOf("-s", p.getInt("size").toString())
        if (p.has("ttl")) cmd += listOf("-t", p.getInt("ttl").toString())
        if (p.optBoolean("dontFragment")) cmd += listOf("-M", "do")
        // A child process does not inherit the socket binding, so name the interface when Android would route elsewhere.
        if (net != null && net != cm.activeNetwork) cm.getLinkProperties(net)?.interfaceName?.let { cmd += listOf("-I", it) }
        cmd += target.hostAddress!!
        val start = System.nanoTime()
        val proc = ProcessBuilder(cmd).redirectErrorStream(true).start()
        try {
            val killer = thread(isDaemon = true) { runCatching { if (!proc.waitFor(timeout + 1500L, TimeUnit.MILLISECONDS)) proc.destroy() } }
            val text = proc.inputStream.bufferedReader().readText()
            killer.interrupt()
            val wall = (System.nanoTime() - start) / 1e6
            if (Regex("Time to live exceeded|ttl exceeded", RegexOption.IGNORE_CASE).containsMatchIn(text))
                return JSONObject().put("ok", false).put("ttlExceeded", true).putOpt("from", Regex("From ([\\d.]+)", RegexOption.IGNORE_CASE).find(text)?.groupValues?.get(1)).put("ms", wall)
            if (Regex("too long|Frag needed", RegexOption.IGNORE_CASE).containsMatchIn(text)) return JSONObject().put("ok", false).put("tooBig", true)
            val ms = Regex("time=([\\d.]+)").find(text)?.groupValues?.get(1)?.toDouble() ?: return JSONObject().put("ok", false).put("error", "timeout")
            return JSONObject().put("ok", true).put("ms", ms).put("from", target.hostAddress).putOpt("ttl", Regex("ttl=(\\d+)").find(text)?.groupValues?.get(1)?.toInt())
        } finally { proc.destroy() }
    }

    private fun tcp(p: JSONObject): JSONObject {
        val net = lan()
        val timeout = p.optInt("timeoutMs", 1000)
        val start = System.nanoTime()
        fun ms() = (System.nanoTime() - start) / 1e6
        var socket: Socket? = null
        try {
            val host = p.getString("host")
            val address = resolve(host, net)
            socket = net?.socketFactory?.createSocket() ?: Socket()
            socket.connect(InetSocketAddress(address, p.getInt("port")), timeout)
            val out = JSONObject().put("open", true).put("ms", ms())
            socket.soTimeout = maxOf(1, p.optInt("readMs", 0))
            if (p.optBoolean("tls")) {
                socket.soTimeout = timeout
                // Inspection only: the certificate is reported and nothing is sent over this connection.
                val trust = CapturingTrust(null, acceptAll = true)
                val ssl = trust.context().socketFactory.createSocket(socket, host, p.getInt("port"), true) as SSLSocket
                if (host.any { it.isLetter() } && ':' !in host) ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(host)) }
                ssl.startHandshake()
                trust.leaf?.let { c -> out.put("cert", JSONObject().put("subject", c.subjectX500Principal.name).put("issuer", c.issuerX500Principal.name).put("notAfter", c.notAfter.time).put("sha256", sha256(c.encoded)).put("protocol", ssl.session.protocol)) }
                ssl.close()
                return out
            }
            if (p.has("send")) socket.getOutputStream().run { write(Base64.decode(p.getString("send"), Base64.NO_WRAP)); flush() }
            if (p.optInt("readMs", 0) > 0) {
                val buf = ByteArray(4096)
                val n = try { socket.getInputStream().read(buf) } catch (_: SocketTimeoutException) { 0 }
                if (n > 0) out.put("data", Base64.encodeToString(buf.copyOf(n), Base64.NO_WRAP))
            }
            return out
        } catch (e: Exception) {
            val refused = e is ConnectException && e.message?.contains("ECONNREFUSED") == true
            return JSONObject().put("open", false).put("ms", ms()).put("error", e.message ?: "failed").apply { if (refused) put("refused", true) }
        } finally { runCatching { socket?.close() } }
    }

    private fun udp(p: JSONObject): JSONArray {
        val net = lan()
        val multi = p.optBoolean("multi")
        val timeout = p.optInt("timeoutMs", 1000)
        val data = Base64.decode(p.getString("data"), Base64.NO_WRAP)
        val out = JSONArray()
        val target = resolve(p.getString("host"), net)
        val lock = if (multi) wifi.createMulticastLock("nms").apply { setReferenceCounted(false); acquire() } else null
        val socket: DatagramSocket = if (target.isMulticastAddress) MulticastSocket(0) else DatagramSocket()
        try {
            net?.bindSocket(socket)
            if (socket is MulticastSocket) net?.let(cm::getLinkProperties)?.interfaceName?.let(NetworkInterface::getByName)?.let { socket.networkInterface = it; socket.timeToLive = 4 }
            socket.broadcast = p.optBoolean("broadcast")
            val start = System.nanoTime()
            socket.send(DatagramPacket(data, data.size, target, p.getInt("port")))
            val buf = ByteArray(65535)
            while (true) {
                val left = timeout - ((System.nanoTime() - start) / 1_000_000).toInt()
                if (left <= 0) break
                socket.soTimeout = left
                val packet = DatagramPacket(buf, buf.size)
                try { socket.receive(packet) } catch (_: SocketTimeoutException) { break }
                out.put(JSONObject().put("from", packet.address.hostAddress).put("port", packet.port).put("data", Base64.encodeToString(buf, 0, packet.length, Base64.NO_WRAP)).put("ms", (System.nanoTime() - start) / 1e6))
                if (!multi) break
            }
        } catch (_: java.io.IOException) { /* port unreachable or network gone: report what arrived */ } finally {
            socket.close()
            lock?.release()
        }
        return out
    }

    // ---- HTTP ----

    /**
     * Accepts a certificate the system trusts, or the exact one the technician pinned. Anything else fails the
     * handshake before a request is sent, so a router password never goes to an unverified host.
     */
    @SuppressLint("CustomX509TrustManager")
    private class CapturingTrust(private val pin: String?, private val acceptAll: Boolean = false) : X509TrustManager {
        var leaf: X509Certificate? = null
        val pinned get() = pin != null && leaf?.let { sha256(it.encoded) } == pin
        private val system = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(null as KeyStore?) }.trustManagers.first { it is X509TrustManager } as X509TrustManager
        override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("Not a server")
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            leaf = chain.firstOrNull()
            if (!acceptAll && !pinned) system.checkServerTrusted(chain, authType)
        }
        fun context(): SSLContext = SSLContext.getInstance("TLS").also { it.init(null, arrayOf(this), null) }
    }

    private fun http(p: JSONObject): JSONObject {
        val url = URL(p.getString("url"))
        require(url.protocol == "http" || url.protocol == "https") { "Only http and https are supported" }
        val start = System.nanoTime()
        fun ms() = (System.nanoTime() - start) / 1e6
        val timeout = p.optInt("timeoutMs", 8000)
        val conn = (lan()?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
        val trust = if (conn is HttpsURLConnection) CapturingTrust(p.optString("pin").ifEmpty { null }) else null
        if (conn is HttpsURLConnection && trust != null) {
            conn.sslSocketFactory = trust.context().socketFactory
            val normal = HttpsURLConnection.getDefaultHostnameVerifier()
            conn.setHostnameVerifier { host, session -> trust.pinned || normal.verify(host, session) }
        }
        try {
            conn.connectTimeout = timeout
            conn.readTimeout = timeout
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.requestMethod = p.optString("method", "GET")
            conn.setRequestProperty("Connection", "close")
            p.optJSONObject("headers")?.let { h -> h.keys().forEach { conn.setRequestProperty(it, h.getString(it)) } }
            if (p.has("body")) { conn.doOutput = true; conn.outputStream.use { it.write(p.getString("body").toByteArray()) } }
            val status = conn.responseCode
            val body = (if (status >= 400) conn.errorStream else runCatching { conn.inputStream }.getOrNull())?.use { readLimited(it, 8 shl 20) } ?: ""
            val headers = JSONObject()
            val cookies = JSONArray()
            conn.headerFields.forEach { (k, v) -> if (k != null) { if (k.equals("Set-Cookie", true)) v.forEach(cookies::put) else headers.put(k.lowercase(), v.joinToString(", ")) } }
            return JSONObject().put("status", status).put("headers", headers).put("cookies", cookies).put("body", body).put("ms", ms())
        } catch (e: javax.net.ssl.SSLException) {
            val leaf = trust?.leaf ?: throw e
            if (trust.pinned) throw e
            return JSONObject().put("status", 0).put("headers", JSONObject()).put("cookies", JSONArray()).put("body", "").put("ms", ms()).put("untrustedCert", sha256(leaf.encoded))
        } finally { conn.disconnect() }
    }

    private fun readLimited(s: InputStream, max: Int): String {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16384)
        while (out.size() < max) { val n = s.read(buf); if (n < 0) break; out.write(buf, 0, n) }
        return out.toString("UTF-8")
    }

    private fun transfer(p: JSONObject, emit: (JSONObject) -> Unit): JSONObject {
        val net = lan()
        val url = URL(p.getString("url"))
        val down = p.getString("direction") == "down"
        val bytes = AtomicLong()
        val start = System.nanoTime()
        val end = start + p.getInt("seconds") * 1_000_000_000L
        var error: String? = null
        fun report() = JSONObject().put("bytes", bytes.get()).put("ms", (System.nanoTime() - start) / 1e6)
        val open = java.util.Collections.synchronizedSet(mutableSetOf<HttpURLConnection>())
        val streams = List(p.getInt("streams")) {
            thread {
                val buf = ByteArray(65536)
                while (System.nanoTime() < end && error == null) {
                    var conn: HttpURLConnection? = null
                    try {
                        conn = (net?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
                        open += conn
                        conn.connectTimeout = 5000
                        conn.readTimeout = 5000
                        if (down) {
                            if (conn.responseCode != 200) throw IllegalStateException("Speed server answered ${conn.responseCode}")
                            conn.inputStream.use { s -> while (System.nanoTime() < end) { val n = s.read(buf); if (n < 0) break; bytes.addAndGet(n.toLong()) } }
                        } else {
                            val size = 4 shl 20
                            conn.requestMethod = "POST"
                            conn.doOutput = true
                            conn.setFixedLengthStreamingMode(size)
                            conn.outputStream.use { o -> var left = size; while (left > 0 && System.nanoTime() < end) { val n = minOf(left, 16384); o.write(buf, 0, n); left -= n; bytes.addAndGet(n.toLong()) } }
                            if (System.nanoTime() < end && conn.responseCode != 200) throw IllegalStateException("Speed server answered ${conn.responseCode}")
                        }
                    } catch (e: Exception) { if (System.nanoTime() < end) error = e.message ?: "Transfer failed" } finally { conn?.let { open -= it; it.disconnect() } }
                }
            }
        }
        while (System.nanoTime() < end && streams.any { it.isAlive }) { Thread.sleep(250); emit(report()) }
        val result = report().putOpt("error", error)
        synchronized(open) { open.toList() }.forEach { runCatching { it.disconnect() } }
        return result
    }

    // ---- Files ----

    private fun share(p: JSONObject) {
        val dir = File(activity.cacheDir, "share").apply { deleteRecursively(); mkdirs() }
        val file = File(dir, p.getString("filename").replace(Regex("[^\\w.-]"), "-")).apply { writeText(p.getString("content")) }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).setType(p.getString("mime")).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_SUBJECT, file.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = android.content.ClipData.newRawUri(file.name, uri)
        activity.runOnUiThread { activity.startActivity(Intent.createChooser(send, null)) }
    }

    private var printView: WebView? = null
    private fun print(p: JSONObject) = activity.runOnUiThread {
        val title = p.getString("title")
        printView = WebView(activity).apply {
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    activity.getSystemService(PrintManager::class.java).print(title, view.createPrintDocumentAdapter(title), PrintAttributes.Builder().build())
                }
            }
            loadDataWithBaseURL(null, p.getString("html"), "text/html", "utf-8", null)
        }
    }

    private companion object {
        fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    }
}
