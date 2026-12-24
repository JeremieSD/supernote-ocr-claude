package dev.snocr.claudekit

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals

class ModelsTest {

    @Test
    fun `removed OpenRouter ids and a missing id resolve to the default`() {
        val saved = listOf(
            null,
            "google/gemini-2.0-flash-001",
            "google/gemini-2.5-flash",
            "anthropic/claude-3.5-sonnet",
        )
        saved.forEach { assertEquals("anthropic/claude-haiku-5.5", Models.resolveOpenRouterId(it), "saved: $it") }
    }

    @Test
    fun `offered and custom OpenRouter ids are kept`() {
        val kept = Models.OPENROUTER.map { it.id } + listOf("mistralai/some-model", "google/gemini-2.5-flash:custom")
        kept.forEach { assertEquals(it, Models.resolveOpenRouterId(it)) }
    }
}
