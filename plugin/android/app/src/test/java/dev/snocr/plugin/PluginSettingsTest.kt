package dev.snocr.plugin

import dev.snocr.claudekit.AiProvider
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PluginSettingsTest {
    @TempDir
    lateinit var dir: File

    @Test
    fun `without a key there is nothing to send`() {
        assertNull(PluginSettings(dir).aiConfig("default-model"))
    }

    @Test
    fun `settings survive a reload`() {
        PluginSettings(dir).apply {
            provider = AiProvider.OPENROUTER
            setModel(AiProvider.OPENROUTER, " vendor/model ")
            setKey(AiProvider.OPENROUTER, " key=with:odd#chars\n")
            save()
        }
        val config = PluginSettings(dir).aiConfig("default-model")!!
        assertEquals(AiProvider.OPENROUTER, config.provider)
        assertEquals("vendor/model", config.modelId)
        assertEquals("key=with:odd#chars", config.apiKey)
        assertEquals(listOf("ask-claude.properties"), dir.list()!!.toList())
    }

    @Test
    fun `the default model is used until one is chosen`() {
        val settings = PluginSettings(dir)
        settings.setKey(AiProvider.ANTHROPIC, "k")
        assertEquals("default-model", settings.aiConfig("default-model")!!.modelId)
        settings.setModel(AiProvider.ANTHROPIC, "  ")
        assertEquals("default-model", settings.aiConfig("default-model")!!.modelId)
    }

    @Test
    fun `the provider with a key is used until one is chosen`() {
        val settings = PluginSettings(dir)
        assertEquals(AiProvider.ANTHROPIC, settings.provider)
        settings.setKey(AiProvider.OPENROUTER, "k")
        assertEquals(AiProvider.OPENROUTER, settings.provider)
        settings.provider = AiProvider.ANTHROPIC
        assertEquals(AiProvider.ANTHROPIC, settings.provider)
    }

    @Test
    fun `a blank key removes the saved one`() {
        val settings = PluginSettings(dir)
        settings.setKey(AiProvider.ANTHROPIC, "k")
        assertTrue(settings.hasKey(AiProvider.ANTHROPIC))
        settings.setKey(AiProvider.ANTHROPIC, " ")
        assertFalse(settings.hasKey(AiProvider.ANTHROPIC))
    }

    @Test
    fun `key files are found in the shared folders`() {
        File(dir, "MyStyle").mkdir()
        File(dir, "Document").mkdir()
        File(dir, "MyStyle/openrouter_api_key.txt").writeText("\uFEFFabc\r\n")
        File(dir, "Document/claude_api_key.txt").writeText("  \n")
        assertEquals(mapOf(AiProvider.OPENROUTER to "abc"), PluginSettings.findKeys(dir))
    }
}
