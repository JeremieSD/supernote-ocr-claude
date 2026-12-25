package dev.snocr.plugin

import dev.snocr.claudekit.AiProvider
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PluginSettingsTest {
    @TempDir
    lateinit var dir: File

    @Test
    fun `without a key there is nothing to send`() {
        assertNull(PluginSettings(listOf(dir)).aiConfig("default-model"))
    }

    @Test
    fun `settings survive a reload`() {
        PluginSettings(listOf(dir)).apply {
            provider = AiProvider.OPENROUTER
            setModel(AiProvider.OPENROUTER, " vendor/model ")
            setKey(AiProvider.OPENROUTER, " key=with:odd#chars\n")
            save()
        }
        val config = PluginSettings(listOf(dir)).aiConfig("default-model")!!
        assertEquals(AiProvider.OPENROUTER, config.provider)
        assertEquals("vendor/model", config.modelId)
        assertEquals("key=with:odd#chars", config.apiKey)
        assertEquals(listOf("ask-claude.properties"), dir.list()!!.toList())
    }

    @Test
    fun `the default model is used until one is chosen`() {
        val settings = PluginSettings(listOf(dir))
        settings.setKey(AiProvider.ANTHROPIC, "k")
        assertEquals("default-model", settings.aiConfig("default-model")!!.modelId)
        settings.setModel(AiProvider.ANTHROPIC, "  ")
        assertEquals("default-model", settings.aiConfig("default-model")!!.modelId)
    }

    @Test
    fun `the provider with a key is used until one is chosen`() {
        val settings = PluginSettings(listOf(dir))
        assertEquals(AiProvider.ANTHROPIC, settings.provider)
        settings.setKey(AiProvider.OPENROUTER, "k")
        assertEquals(AiProvider.OPENROUTER, settings.provider)
        settings.provider = AiProvider.ANTHROPIC
        assertEquals(AiProvider.ANTHROPIC, settings.provider)
    }

    @Test
    fun `a blank key removes the saved one`() {
        val settings = PluginSettings(listOf(dir))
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

    @Test
    fun `settings move out of the folder that an update empties`() {
        val lasting = File(dir, "lasting")
        val plugin = File(dir, "plugin").apply { mkdir() }
        PluginSettings(listOf(plugin)).apply { setKey(AiProvider.ANTHROPIC, "k") }.save()

        PluginSettings(listOf(lasting, plugin)).save()

        assertTrue(plugin.list()!!.isEmpty())
        assertTrue(PluginSettings(listOf(lasting, plugin)).hasKey(AiProvider.ANTHROPIC))
    }

    @Test
    fun `the next folder is used when one can't be written`() {
        val blocked = File(dir, "blocked").apply { writeText("a file, not a folder") }
        val plugin = File(dir, "plugin")
        PluginSettings(listOf(blocked, plugin)).apply { setKey(AiProvider.ANTHROPIC, "k") }.save()
        assertTrue(PluginSettings(listOf(blocked, plugin)).hasKey(AiProvider.ANTHROPIC))
        assertFailsWith<IOException> { PluginSettings(listOf(blocked)).save() }
    }

    @Test
    fun `folders are tidied and a blank one brings back the default`() {
        val settings = PluginSettings(listOf(dir))
        settings.vault = " /Note/My vault/ "
        assertEquals("Note/My vault", settings.vault)
        settings.vault = " / "
        assertEquals("Document/Obsidian", settings.vault)
    }
}
