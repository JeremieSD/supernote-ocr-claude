package dev.snocr.plugin

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class VaultTest {
    @TempDir
    lateinit var storage: File

    private fun text(path: String) = File(storage, path).readText()

    @Test
    fun `creates folders and never overwrites a note`() {
        val vault = Vault(storage, "Document/Obsidian")
        assertEquals("Ask Claude/Why.md", vault.create("Ask Claude/Why.md", "one"))
        assertEquals("Ask Claude/Why 2.md", vault.create("Ask Claude/Why.md", "two"))
        assertEquals("one", text("Document/Obsidian/Ask Claude/Why.md"))
        assertEquals("two", text("Document/Obsidian/Ask Claude/Why 2.md"))
    }

    @Test
    fun `adds to a daily note and keeps what is there`() {
        val vault = Vault(storage, "Document/Obsidian")
        vault.append("Daily/2026-12-25.md", "é one")
        vault.append("Daily/2026-12-25.md", "two")
        assertEquals("é one\n\ntwo", text("Document/Obsidian/Daily/2026-12-25.md"))
    }

    @Test
    fun `stays inside the folders a plugin may use`() {
        for (path in listOf("", "Download/Vault", "Document/../Android", "../Document")) {
            assertFailsWith<IOException>(path) { Vault(storage, path) }
        }
        assertFailsWith<IOException> { Vault(storage, "Document").create("../Note/a.md", "x") }
    }

    @Test
    fun `finds the vaults that Obsidian has opened`() {
        File(storage, "Document/Work/Brain/.obsidian").mkdirs()
        File(storage, "Note/Plain").mkdirs()
        File(storage, "Download/Other/.obsidian").mkdirs()
        assertEquals(listOf("Document/Work/Brain"), Vault.find(storage))
    }
}
