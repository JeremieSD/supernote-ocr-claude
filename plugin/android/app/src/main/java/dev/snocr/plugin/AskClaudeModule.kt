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
        settingsThread.shutdown()
        requestThread.shutdown()
        super.invalidate()
    }

    @ReactMethod
    fun loadSettings(directory: String, promise: Promise) = settingsThread.run(promise) {
        describe(PluginSettings(File(directory)))
    }

    /** Changes only the fields that are present; an empty key removes the key. */
    @ReactMethod
    fun saveSettings(directory: String, changes: ReadableMap, promise: Promise) {
        val chosen = changes.getString("provider")
        val model = changes.getString("model")
        val key = changes.getString("key")
        settingsThread.run(promise) {
            val settings = PluginSettings(File(directory))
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
        @Suppress("DEPRECATION")
        val found = PluginSettings.findKeys(Environment.getExternalStorageDirectory())
        val settings = PluginSettings(File(directory))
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
            val config = PluginSettings(File(directory)).aiConfig(defaultModel)
            if (config == null) "No API key saved." else AiConversation.testApiKey(config)
        }

    /** Sends the picture and resolves to {text, stopReason, refusal}. */
    @ReactMethod
    fun ask(directory: String, imagePath: String, defaultModel: String, promise: Promise) =
        requestThread.run(promise) {
            val config = PluginSettings(File(directory)).aiConfig(defaultModel)
                ?: throw AiApiException("No API key saved.")
            val picture = readSelection(imagePath)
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

    /** Height in pixels of [text] wrapped to [width] at [fontSize] pixels. */
    @ReactMethod
    fun measureText(text: String, fontSize: Double, width: Double, promise: Promise) =
        settingsThread.run(promise) {
            val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = fontSize.toFloat() }
            StaticLayout.Builder.obtain(text, 0, text.length, paint, max(1, width.toInt()))
                .build().height
        }

    private fun describe(settings: PluginSettings): WritableMap = Arguments.createMap().apply {
        putString("provider", settings.provider.name)
        for (provider in AiProvider.values()) {
            putMap(provider.name, Arguments.createMap().apply {
                putBoolean("hasKey", settings.hasKey(provider))
                putString("model", settings.model(provider))
            })
        }
    }

    /**
     * Loads the lasso picture and puts it on white: ink on a transparent
     * background would reach the model as black on black.
     */
    private fun readSelection(path: String): ByteArray {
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
    }
}
