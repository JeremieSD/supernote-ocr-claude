package dev.snocr.plugin

import dev.snocr.claudekit.AiConfig
import dev.snocr.claudekit.AiProvider
import java.io.File
import java.io.IOException
import java.util.Properties

/**
 * Provider, model and API keys, kept in a file in the plugin's private
 * directory (the only place a plugin may write without a permission).
 */
class PluginSettings(directory: File) {
    private val file = File(directory, FILE_NAME)
    private val values = Properties()

    init {
        if (file.isFile) file.inputStream().use { values.load(it) }
    }

    var provider: AiProvider
        get() = values.getProperty(PROVIDER)
            ?.let { name -> AiProvider.values().firstOrNull { it.name == name } }
            // Nothing chosen yet: use the provider that has a key.
            ?: AiProvider.values().firstOrNull { hasKey(it) }
            ?: AiProvider.ANTHROPIC
        set(value) {
            values.setProperty(PROVIDER, value.name)
        }

    /** The chosen model, or null when the default should be used. */
    fun model(provider: AiProvider): String? = values.getProperty(MODEL + provider.name)

    fun setModel(provider: AiProvider, id: String) {
        values.setProperty(MODEL + provider.name, id.trim())
    }

    fun hasKey(provider: AiProvider): Boolean = key(provider) != null

    /** Stores the key; a blank one removes it. */
    fun setKey(provider: AiProvider, key: String) {
        val trimmed = key.trim()
        if (trimmed.isEmpty()) values.remove(KEY + provider.name)
        else values.setProperty(KEY + provider.name, trimmed)
    }

    /** Request settings for the current provider, or null when it has no key. */
    fun aiConfig(defaultModel: String): AiConfig? {
        val current = provider
        val key = key(current) ?: return null
        return AiConfig(
            provider = current,
            apiKey = key,
            modelId = model(current)?.takeIf { it.isNotEmpty() } ?: defaultModel,
            maxTokens = MAX_TOKENS,
        )
    }

    /** Replaces the file in one step, so an interrupted save can't lose the keys. */
    fun save() {
        val temporary = File(file.parentFile, "$FILE_NAME.tmp")
        temporary.outputStream().use { values.store(it, null) }
        if (!temporary.renameTo(file)) throw IOException("Couldn't save the settings.")
    }

    private fun key(provider: AiProvider): String? = values.getProperty(KEY + provider.name)

    companion object {
        private const val FILE_NAME = "ask-claude.properties"
        private const val PROVIDER = "provider"
        private const val MODEL = "model."
        private const val KEY = "key."

        // Page answers are short, but the model's thinking counts too.
        private const val MAX_TOKENS = 16_000

        /** Same file names as the standalone app. */
        val KEY_FILES = mapOf(
            AiProvider.ANTHROPIC to "claude_api_key.txt",
            AiProvider.OPENROUTER to "openrouter_api_key.txt",
        )

        /** Folders on the shared storage that a plugin can be allowed to read. */
        private val KEY_FOLDERS = listOf("MyStyle", "Document", "INBOX", "EXPORT")

        /** Finds API key files the user copied over USB. */
        fun findKeys(storageRoot: File): Map<AiProvider, String> =
            KEY_FILES.mapNotNull { (provider, name) ->
                KEY_FOLDERS.map { File(File(storageRoot, it), name) }
                    .firstOrNull { it.isFile }
                    ?.readText()?.removePrefix("\uFEFF")?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?.let { provider to it }
            }.toMap()
    }
}
