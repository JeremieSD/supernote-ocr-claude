package dev.snocr.plugin

import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * An Obsidian vault on the shared storage: a folder of Markdown files. Only
 * ever adds to it; nothing in the vault is rewritten or deleted.
 *
 * @param path relative to [storageRoot], such as "Document/Obsidian"
 */
class Vault(storageRoot: File, path: String) {
    private val root: File

    init {
        val parts = path.split('/').filter { it.isNotBlank() }
        if (parts.firstOrNull() !in SHARED_FOLDERS || ".." in parts) {
            throw IOException("The vault must be in one of these folders: ${SHARED_FOLDERS.joinToString()}.")
        }
        root = File(storageRoot, parts.joinToString("/"))
    }

    /** Creates a note and returns its path; a number is added when the name is taken. */
    fun create(note: String, text: String): String {
        val stem = note.removeSuffix(".md")
        val free = generateSequence(1) { it + 1 }
            .map { if (it == 1) "$stem.md" else "$stem $it.md" }
            .first { !inside(it).exists() }
        write(free, text.toByteArray(), append = false)
        return free
    }

    /** Adds to the end of a note, which is created when it doesn't exist. */
    fun append(note: String, text: String): String {
        val isNew = inside(note).length() == 0L
        write(note, (if (isNew) text else "\n\n$text").toByteArray(), append = true)
        return note
    }

    fun addPicture(name: String, png: ByteArray) = write(name, png, append = false)

    private fun write(name: String, bytes: ByteArray, append: Boolean) {
        val file = inside(name)
        val folder = file.parentFile!!
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("Couldn't create the folder $folder.")
        FileOutputStream(file, append).use { it.write(bytes) }
    }

    private fun inside(name: String): File {
        if (".." in name.split('/')) throw IOException("Not a usable name: $name")
        return File(root, name)
    }

    companion object {
        /** The only folders on the shared storage that Supernote lets plugins use. */
        val SHARED_FOLDERS = listOf("Document", "Note", "MyStyle", "EXPORT", "INBOX", "SCREENSHOT")
        private const val MAX_DEPTH = 4

        /** Folders that the Obsidian app has opened as a vault. */
        fun find(storageRoot: File): List<String> = SHARED_FOLDERS.flatMap { name ->
            File(storageRoot, name).walkTopDown()
                .maxDepth(MAX_DEPTH)
                .onEnter { !it.name.startsWith(".") }
                .filter { File(it, ".obsidian").isDirectory }
                .map { it.relativeTo(storageRoot).invariantSeparatorsPath }
        }
    }
}
