package reader.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.time.LocalDate
import java.util.concurrent.Executors

/** Hosts the interface (assets/www) and connects it to the Backend. Pages from the internet open in the browser instead. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private val backend by lazy { shared ?: Backend(applicationContext).also { shared = it } }
    private val workers = Executors.newFixedThreadPool(4)
    private var pendingFile: Pair<Int, JavaScriptReplyProxy>? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        backend
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val loader = WebViewAssetLoader.Builder().addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.textZoom = 100
            setBackgroundColor(Color.TRANSPARENT)
            overScrollMode = View.OVER_SCROLL_NEVER
            webChromeClient = WebChromeClient() // needed for confirm() before deleting
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = loader.shouldInterceptRequest(request.url)
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == HOST) return false
                    if (request.url.scheme == "https") try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: android.content.ActivityNotFoundException) { }
                    return true
                }
            }
        }
        WebViewCompat.addWebMessageListener(web, "Native", setOf("https://$HOST")) { _, message, _, mainFrame, reply ->
            if (mainFrame) message.data?.let { receive(JSONObject(it), reply) }
        }
        // Keep clear of the status bar, the navigation bar, the camera and the keyboard.
        val root = FrameLayout(this)
        root.addView(web)
        root.setBackgroundColor(getColor(R.color.top))
        root.setOnApplyWindowInsetsListener { v, insets ->
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsets.CONSUMED
        }
        setContentView(root)
        window.insetsController?.setSystemBarsAppearance(0, android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
        web.loadUrl(state?.getString("url") ?: "https://$HOST/www/index.html")
    }

    /** Android restarts the screen when it switches between light and dark; return to the same page. */
    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("url", web.url)
    }

    private fun receive(m: JSONObject, reply: JavaScriptReplyProxy) {
        val id = m.getInt("id")
        when (val url = m.getString("url")) {
            "/api/backup", "/api/anki", "/api/restore" -> return pickFile(url, id, reply)
        }
        workers.execute { answer(id, reply) { backend.handle(m.getString("method"), m.getString("url"), m.optJSONObject("body")) } }
    }

    private fun answer(id: Int, reply: JavaScriptReplyProxy, block: () -> Any) {
        val out = JSONObject().put("id", id)
        try { out.put("ok", block()) } catch (e: ApiError) { out.put("error", e.message) } catch (e: Exception) {
            android.util.Log.e("Reader", "request failed", e)
            out.put("error", "Something went wrong: ${e.message}")
        }
        runOnUiThread { reply.postMessage(out.toString()) }
    }

    // ------------------------------------------------------------ files
    private fun pickFile(url: String, id: Int, reply: JavaScriptReplyProxy) {
        pendingFile = id to reply
        val today = LocalDate.now()
        val (code, intent) = when (url) {
            "/api/backup" -> 1 to Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json").putExtra(Intent.EXTRA_TITLE, "yomu-backup-$today.json")
            "/api/anki" -> 2 to Intent(Intent.ACTION_CREATE_DOCUMENT).setType("text/plain").putExtra(Intent.EXTRA_TITLE, "yomu-anki-$today.txt")
            else -> 3 to Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
        }
        startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), code)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        val asked = pendingFile
        pendingFile = null
        val uri: Uri? = data?.data
        workers.execute {
            val work = {
                if (result != RESULT_OK || uri == null) JSONObject().put("cancelled", true)
                else if (code == 3) JSONObject().put("cards", backend.restore(contentResolver.openInputStream(uri)!!.bufferedReader().use { it.readText() }))
                else {
                    val text = if (code == 1) backend.backup() else backend.ankiFile()
                    contentResolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) }
                    JSONObject().put("saved", true)
                }
            }
            if (asked != null) answer(asked.first, asked.second, work)
            else { // the screen was restarted while the file picker was open: the page that asked is gone
                val text = try { val r = work(); if (r.has("cancelled")) null else if (r.has("cards")) "Backup restored." else "File saved." } catch (e: Exception) { e.message ?: "That did not work." }
                runOnUiThread { if (text != null) { android.widget.Toast.makeText(this, text, android.widget.Toast.LENGTH_LONG).show(); web.reload() } }
            }
        }
    }

    // ------------------------------------------------------------ lifecycle
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        web.evaluateJavascript("window.goBack ? goBack() : false") { if (it != "true") moveTaskToBack(true) }
    }

    override fun onPause() { super.onPause(); backend.hush(); web.onPause() }
    override fun onResume() { super.onResume(); web.onResume() }
    override fun onDestroy() { workers.shutdown(); web.destroy(); super.onDestroy() }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private var shared: Backend? = null
    }
}
