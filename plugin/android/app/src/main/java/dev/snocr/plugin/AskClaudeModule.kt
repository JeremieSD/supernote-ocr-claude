package dev.snocr.plugin

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Environment
import android.text.StaticLayout
import android.text.TextPaint
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import dev.snocr.claudekit.AiApiException
import dev.snocr.claudekit.AiConversation
import dev.snocr.claudekit.AiProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The parts of the plugin that JavaScript can't do: storing settings, sending
 * the selection to the model, and measuring text. API keys go in but never
 * come back out to JavaScript.
 */
class AskClaudeModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val settingsThread = Executors.newSingleThreadExecutor()
    private val requestThread = Executors.newSingleThreadExecutor()

    @Volatile
    private var conversation: AiConversation? = null

    override fun getName() = "AskClaude"

    override fun invalidate() {
        conversation?.cancel()
        PenLock.set(locked = false)
        settingsThread.shutdown()
        requestThread.shutdown()
        super.invalidate()
    }

    @ReactMethod
    fun loadSettings(directory: String, promise: Promise) = settingsThread.run(promise) {
        describe(settingsIn(directory))
    }

    /** Changes only the fields that are present; an empty key removes the key. */
    @ReactMethod
    fun saveSettings(directory: String, changes: ReadableMap, promise: Promise) {
        val chosen = changes.getString("provider")
        val model = changes.getString("model")
        val key = changes.getString("key")
        settingsThread.run(promise) {
            val settings = settingsIn(directory)
            if (chosen != null) settings.provider = AiProvider.valueOf(chosen)
            if (model != null) settings.setModel(settings.provider, model)
            if (key != null) settings.setKey(settings.provider, key)
            settings.save()
            describe(settings)
        }
    }

    /** Copies keys from text files on the shared storage. Needs FILE:READ. */
    @ReactMethod
    fun importKeys(directory: String, promise: Promise) = settingsThread.run(promise) {
        val found = PluginSettings.findKeys(storage())
        val settings = settingsIn(directory)
        found.forEach { (provider, key) -> settings.setKey(provider, key) }
        if (found.size == 1) settings.provider = found.keys.first()
        if (found.isNotEmpty()) settings.save()
        describe(settings).apply {
            putArray("imported", Arguments.fromList(found.keys.map { it.name }))
        }
    }

    /** Resolves to null when the key works, otherwise to a readable problem. */
    @ReactMethod
    fun testKey(directory: String, defaultModel: String, promise: Promise) =
        requestThread.run(promise) {
            val config = settingsIn(directory).aiConfig(defaultModel)
            if (config == null) "No API key saved." else AiConversation.testApiKey(config)
        }

    /**
     * Sends the picture and resolves to {text, stopReason, refusal}. The text
     * starts with the question in a <question> tag.
     */
    @ReactMethod
    fun ask(directory: String, imagePath: String, defaultModel: String, promise: Promise) =
        requestThread.run(promise) {
            val config = settingsIn(directory).aiConfig(defaultModel)
                ?: throw AiApiException("No API key saved.")
            val picture = File(imagePath).readBytes()
            val request = AiConversation.create(config, systemPrompt = PagePrompts.SYSTEM)
            conversation = request
            try {
                val result = request.ask(PagePrompts.INSTRUCTION, questionImage = picture)
                Arguments.createMap().apply {
                    putString("text", result.text)
                    putString("stopReason", result.stopReason)
                    putString("refusal", result.refusalExplanation)
                }
            } finally {
                conversation = null
            }
        }

    @ReactMethod
    fun cancel() {
        conversation?.cancel()
    }

    /** Number of lines [text] takes when wrapped to [width] at [fontSize] pixels. */
    @ReactMethod
    fun countLines(text: String, fontSize: Double, width: Double, promise: Promise) =
        settingsThread.run(promise) {
            val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = fontSize.toFloat() }
            StaticLayout.Builder.obtain(text, 0, text.length, paint, max(1, width.toInt()))
                .build().lineCount
        }

    /**
     * Puts the lasso picture on white, in place. Its background can be
     * transparent, which the model and Obsidian's dark theme show as black.
     */
    @ReactMethod
    fun putOnWhite(imagePath: String, promise: Promise) = settingsThread.run(promise) {
        val picture = readOnWhite(imagePath)
        File(imagePath).writeBytes(picture)
        null
    }

    /** A private folder that outlives updates of the plugin, or null. */
    @ReactMethod
    fun lastingFolder(promise: Promise) = settingsThread.run(promise) {
        lastingFolders().firstOrNull { it.isDirectory || it.mkdirs() }?.path
    }

    /** Stops the pen from writing on the notebook behind the plugin's screen. */
    @ReactMethod
    fun lockPen(locked: Boolean) {
        PenLock.set(locked)
    }

    /**
     * The plugin runs inside Supernote's plugin app. That app's own folders
     * outlive an update of the plugin; the plugin's own folder doesn't.
     */
    private fun lastingFolders(): List<File> =
        listOf(reactApplicationContext.filesDir, reactApplicationContext.cacheDir)
            .map { File(it, OWN_FOLDER) }

    private fun settingsIn(pluginDirectory: String) =
        PluginSettings(lastingFolders() + File(pluginDirectory))

    @Suppress("DEPRECATION")
    private fun storage(): File = Environment.getExternalStorageDirectory()

    private fun describe(settings: PluginSettings): WritableMap = Arguments.createMap().apply {
        putString("provider", settings.provider.name)
        for (provider in AiProvider.values()) {
            putMap(provider.name, Arguments.createMap().apply {
                putBoolean("hasKey", settings.hasKey(provider))
                putString("model", settings.model(provider))
            })
        }
    }

    private fun readOnWhite(path: String): ByteArray {
        val source = BitmapFactory.decodeFile(path)
            ?: throw IOException("Couldn't read the picture of the selection.")
        val scale = minOf(1f, MAX_IMAGE_SIDE.toFloat() / max(source.width, source.height))
        val width = max(1, (source.width * scale).roundToInt())
        val height = max(1, (source.height * scale).roundToInt())
        val flat = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(flat).apply {
            drawColor(Color.WHITE)
            drawBitmap(source, null, android.graphics.Rect(0, 0, width, height), Paint(Paint.FILTER_BITMAP_FLAG))
        }
        source.recycle()
        val bytes = ByteArrayOutputStream()
        flat.compress(Bitmap.CompressFormat.PNG, 100, bytes)
        flat.recycle()
        return bytes.toByteArray()
    }

    private fun java.util.concurrent.Executor.run(promise: Promise, work: () -> Any?) = execute {
        try {
            promise.resolve(work())
        } catch (e: AiApiException) {
            promise.reject("api", e.message, e)
        } catch (e: IOException) {
            promise.reject("io", e.message ?: "Network error", e)
        } catch (e: Throwable) {
            // Includes linkage errors, in case PluginHost loads another version
            // of a library. The class name makes such a report useful.
            promise.reject("internal", "${e.javaClass.simpleName}: ${e.message}", e)
        }
    }

    private companion object {
        const val MAX_IMAGE_SIDE = 1568
        const val OWN_FOLDER = "ask-claude"
    }
}
