package io.github.netmatrixscan

import android.net.ConnectivityManager
import android.net.Uri
import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebView
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.Base64
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeLayerTest {
    private val activity = Robolectric.buildActivity(MainActivity::class.java).setup().get()
    private val tools = NetTools(activity)

    // Binding to an Android Network needs the device's own resolver, so these tests use unbound sockets.
    init { shadowOf(activity.getSystemService(ConnectivityManager::class.java)).run { clearAllNetworks(); setActiveNetworkInfo(null) } }

    private fun call(method: String, vararg p: Pair<String, Any>) = tools.call(method, JSONObject(mapOf(*p))) {}
    private val local = InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0)

    private fun serve(tls: HeldCertificate? = null, reply: (RecordedRequest) -> MockResponse) = MockWebServer().apply {
        dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = reply(request) }
        tls?.let { useHttps(HandshakeCertificates.Builder().heldCertificate(it).build().sslSocketFactory(), false) }
        start(InetAddress.getByName("127.0.0.1"), 0)
    }

    private fun findWeb(v: android.view.View): WebView? = v as? WebView ?: (v as? android.view.ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { findWeb(g.getChildAt(it)) } }
    private fun request(url: String) = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = true
        override fun isRedirect() = false
        override fun hasGesture() = false
        override fun getMethod() = "GET"
        override fun getRequestHeaders() = emptyMap<String, String>()
    }

    @Test fun `starts and serves only bundled files`() {
        val web = findWeb(activity.window.decorView)!!
        assertEquals("https://appassets.androidplatform.net/index.html", shadowOf(web).lastLoadedUrl)
        val client = shadowOf(web).webViewClient
        val page = client.shouldInterceptRequest(web, request("https://appassets.androidplatform.net/index.html"))!!
        assertEquals("text/html", page.mimeType)
        val html = page.data.reader().readText()
        assertTrue(html.contains("Content-Security-Policy"))
        val script = Regex("src=\"\\./(assets/[^\"]+\\.js)\"").find(html)!!.groupValues[1]
        assertTrue(client.shouldInterceptRequest(web, request("https://appassets.androidplatform.net/$script"))!!.mimeType.endsWith("javascript"))
        assertEquals(404, client.shouldInterceptRequest(web, request("https://example.com/"))!!.statusCode)
        assertTrue(client.shouldOverrideUrlLoading(web, request("https://example.com/")))
    }

    @Test fun `plain http keeps method, body, headers, cookies and error bodies`() {
        val server = serve { r -> MockResponse().setResponseCode(if (r.path == "/err") 404 else 200).addHeader("Set-Cookie", "a=1; path=/").addHeader("Set-Cookie", "b=2").setBody("${r.method} ${r.getHeader("Cookie")} ${r.body.readUtf8()}") }
        val base = "http://127.0.0.1:${server.port}"
        val r = call("http", "url" to "$base/x", "method" to "PUT", "body" to "hi", "headers" to mapOf("Cookie" to "t=9")) as JSONObject
        assertEquals("PUT t=9 hi", r.getString("body")); assertEquals(2, r.getJSONArray("cookies").length())
        val e = call("http", "url" to "$base/err", "method" to "DELETE") as JSONObject
        assertEquals(404, e.getInt("status")); assertTrue(e.getString("body").startsWith("DELETE"))
        assertTrue((call("tcp", "host" to "127.0.0.1", "port" to server.port) as JSONObject).getBoolean("open"))
        server.shutdown()
        assertFalse((call("tcp", "host" to "127.0.0.1", "port" to server.port) as JSONObject).getBoolean("open"))
    }

    @Test fun `a login is never sent to an unpinned certificate`() {
        val server = serve(HeldCertificate.Builder().commonName("router").build()) { MockResponse().setBody("ok") }
        val url = "https://127.0.0.1:${server.port}/login"
        val first = call("http", "url" to url, "method" to "POST", "body" to "secret") as JSONObject
        val seen = first.getString("untrustedCert")
        assertEquals(64, seen.length); assertEquals(0, server.requestCount)
        val wrong = call("http", "url" to url, "method" to "POST", "body" to "secret", "pin" to "0".repeat(64)) as JSONObject
        assertEquals(seen, wrong.getString("untrustedCert")); assertEquals(0, server.requestCount)
        assertEquals("ok", (call("http", "url" to url, "method" to "POST", "body" to "secret", "pin" to seen) as JSONObject).getString("body"))
        assertEquals(1, server.requestCount)
        val cert = (call("tcp", "host" to "127.0.0.1", "port" to server.port, "tls" to true, "timeoutMs" to 3000) as JSONObject).getJSONObject("cert")
        assertEquals(seen, cert.getString("sha256"))
        server.shutdown()
    }

    @Test fun `udp returns replies and gives up on silence`() {
        val echo = DatagramSocket(local)
        thread(isDaemon = true) { runCatching { val p = DatagramPacket(ByteArray(64), 64); echo.receive(p); echo.send(DatagramPacket(p.data, p.length, p.socketAddress)) } }
        val data = Base64.getEncoder().encodeToString("ping".toByteArray())
        val r = call("udp", "host" to "127.0.0.1", "port" to echo.localPort, "data" to data, "timeoutMs" to 2000) as JSONArray
        assertEquals(data, r.getJSONObject(0).getString("data"))
        assertEquals(0, (call("udp", "host" to "127.0.0.1", "port" to echo.localPort, "data" to data, "timeoutMs" to 200) as JSONArray).length())
        echo.close()
    }

    @Test fun `transfer measures both directions`() {
        val block = ByteArray(1 shl 20)
        val server = serve { MockResponse().setBody(Buffer().write(block)) }
        server.bodyLimit = 0 // otherwise the mock keeps every uploaded byte in memory
        for (d in listOf("down", "up")) {
            val r = call("transfer", "url" to "http://127.0.0.1:${server.port}/", "direction" to d, "seconds" to 1, "streams" to 2) as JSONObject
            assertTrue("$d $r", r.getLong("bytes") > block.size); assertFalse(r.toString(), r.has("error"))
        }
        runCatching { server.shutdown() }
    }

    @Test fun `netInfo and share work without a network`() {
        assertTrue((call("netInfo") as JSONObject).has("connected"))
        // FileProvider rejects Windows paths on a desktop JVM; what matters here is that the name cannot leave the folder.
        runCatching { call("share", "filename" to "../../a b.csv", "mime" to "text/csv", "content" to "x") }
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("..-..-a-b.csv", File(activity.cacheDir, "share").list()!!.single())
    }
}
