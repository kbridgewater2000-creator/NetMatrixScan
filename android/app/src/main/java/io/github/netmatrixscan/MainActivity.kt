package io.github.netmatrixscan

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Hosts the web interface bundled in assets and connects it to [NetTools]. No remote page is ever loaded. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var tools: NetTools
    private val workers = ThreadPoolExecutor(96, 96, 20, TimeUnit.SECONDS, LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }
    private var permissionResult: CompletableFuture<Boolean>? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tools = NetTools(this)
        val loader = WebViewAssetLoader.Builder().addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web = WebView(this).apply {
            setBackgroundColor(Color.rgb(0x1d, 0x20, 0x23))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    // Anything that is not a bundled file gets an empty 404, so the page cannot reach the network by itself.
                    loader.shouldInterceptRequest(request.url) ?: WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.hasGesture()) openUrl(request.url.toString())
                    return true
                }
            }
            addJavascriptInterface(Bridge(), "NmsNative")
        }
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(0x1d, 0x20, 0x23))
            addView(web, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v: View, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        web.loadUrl("https://${WebViewAssetLoader.DEFAULT_DOMAIN}/index.html")
    }

    override fun onDestroy() {
        workers.shutdownNow()
        tools.close()
        web.destroy()
        super.onDestroy()
    }

    /** Let the page close a dialog or go up a level first. */
    @Deprecated("Deprecated in Java")
    @SuppressLint("GestureBackNavigation")
    override fun onBackPressed() {
        web.evaluateJavascript("!!(window.__nmsBack && window.__nmsBack())") { if (it != "true") finish() }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permissionResult?.complete(grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED })
    }

    fun askForLocation(): Boolean {
        if (tools.hasLocation()) return true
        val f = CompletableFuture<Boolean>()
        runOnUiThread {
            permissionResult = f
            requestPermissions(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION), 1)
        }
        return runCatching { f.get(2, TimeUnit.MINUTES) }.getOrDefault(false)
    }

    fun openUrl(url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "http" && uri.scheme != "https") return
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    private fun js(fn: String, id: String, payload: String) = runOnUiThread {
        if (!isDestroyed) web.evaluateJavascript("window.__nms&&window.__nms.$fn(${JSONObject.quote(id)},${JSONObject.quote(payload)})", null)
    }

    private inner class Bridge {
        @JavascriptInterface
        fun call(id: String, method: String, params: String) {
            workers.execute {
                try {
                    val result = tools.call(method, JSONObject(params)) { event -> js("event", id, event.toString()) }
                    js("done", id, result?.toString() ?: "null")
                } catch (e: Throwable) {
                    js("fail", id, e.message ?: e.javaClass.simpleName)
                }
            }
        }
    }
}
