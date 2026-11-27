package app.dibe.android.ai

import app.dibe.android.data.jsTrim
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler
import java.io.File
import java.io.FilterInputStream
import java.io.FilterReader
import java.io.IOException
import java.io.InputStream
import java.io.Reader
import java.io.StringReader
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import javax.xml.parsers.SAXParserFactory

/*
 * The text of .docx and .pptx files, as desktop/src/lib/ai/attachments.ts reads it. Both are zips of
 * XML. The files are untrusted: the unpacked bytes and the collected text are bounded, and a part
 * with a document type declaration is refused, so no entity (external or expanding) is ever resolved.
 */

/** Far beyond any real document's text; a small file can be crafted to unpack to gigabytes. */
private const val MAX_UNPACKED_BYTES = 100L * 1024 * 1024

// ponytail: far beyond any model's context. Nested paragraphs repeat their text, and each one costs memory.
private const val MAX_TEXT_CHARS = 8_000_000
private const val PARAGRAPH_COST = 32

private const val WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
private const val DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
private val SLIDE = Regex("ppt/slides/slide(\\d+)\\.xml")

/** The body of word/document.xml: one line per paragraph, tables' cells included, in document order. */
internal fun docxText(file: File): String = ZipFile(file).use { zip ->
    val body = zip.getEntry("word/document.xml") ?: throw IOException("Not a Word document (.docx)")
    // Only inside a run: w:tab also names the tab stops in a paragraph's properties.
    Unpacker(zip).paragraphs(body, WORD_NS, wordRuns = true).joinToString("\n")
}

/** Each slide's lines under its number, in slide order. */
internal fun pptxText(file: File): String = ZipFile(file).use { zip ->
    val slides = zip.entries().asSequence()
        .mapNotNull { entry -> SLIDE.matchEntire(entry.name)?.groupValues?.get(1)?.toLongOrNull()?.let { it to entry } }
        .sortedBy { it.first }
        .toList()
    if (slides.isEmpty()) throw IOException("Not a presentation (.pptx)")
    val unpacker = Unpacker(zip)
    slides.joinToString("\n\n") { (number, entry) ->
        val lines = unpacker.paragraphs(entry, DRAWING_NS, wordRuns = false).filter { it.jsTrim().isNotEmpty() }
        (listOf("--- Slide $number ---") + lines).joinToString("\n")
    }
}

/** The limits are for the whole file: every part read through one [Unpacker] counts against them. */
private class Unpacker(private val zip: ZipFile) {
    private var bytes = 0L
    private var chars = 0L

    /** The text of each `p` element of [namespace], in the order they open. */
    fun paragraphs(entry: ZipEntry, namespace: String, wordRuns: Boolean): List<String> {
        val handler = Paragraphs(namespace, wordRuns)
        zip.getInputStream(entry).use { raw ->
            // A character stream: the declared encoding is ignored (UTF-8, as the desktop decodes), so the DTD check cannot be sidestepped.
            val reader = NoDtdReader(counted(raw).reader(Charsets.UTF_8))
            val factory = SAXParserFactory.newInstance().apply { isNamespaceAware = true }
            factory.newSAXParser().parse(InputSource(reader), handler)
        }
        return handler.all.map { it.toString() }
    }

    /** Counts what really comes out; the sizes a zip declares are the sender's word. */
    private fun counted(raw: InputStream): InputStream = object : FilterInputStream(raw) {
        override fun read(): Int = super.read().also { if (it >= 0) count(1) }

        override fun read(b: ByteArray, off: Int, len: Int): Int = super.read(b, off, len).also { if (it > 0) count(it) }

        private fun count(n: Int) {
            bytes += n
            if (bytes > MAX_UNPACKED_BYTES) throw IOException("The file is too large once unpacked")
        }
    }

    private fun spend(cost: Int) {
        chars += cost
        if (chars > MAX_TEXT_CHARS) throw IOException("The file holds too much text")
    }

    private inner class Paragraphs(private val namespace: String, private val wordRuns: Boolean) : DefaultHandler() {
        val all = mutableListOf<StringBuilder>()
        private val open = ArrayDeque<StringBuilder>()
        private val parents = ArrayDeque<String>()
        /** The depth of the `t` being read, or -1. */
        private var textDepth = -1

        override fun startElement(uri: String, localName: String, qName: String, attributes: Attributes) {
            val inRun = !wordRuns || parents.lastOrNull() == "r"
            if (uri == namespace) {
                when {
                    localName == "p" -> {
                        spend(PARAGRAPH_COST)
                        StringBuilder().also { all += it; open.addLast(it) }
                    }
                    localName == "t" && inRun && textDepth < 0 -> textDepth = parents.size
                    wordRuns && inRun && localName == "tab" -> add("\t")
                    wordRuns && inRun && localName == "br" -> add("\n")
                }
            }
            parents.addLast(localName)
        }

        override fun endElement(uri: String, localName: String, qName: String) {
            parents.removeLast()
            if (parents.size == textDepth) textDepth = -1
            if (uri == namespace && localName == "p") open.removeLast()
        }

        override fun characters(ch: CharArray, start: Int, length: Int) {
            if (textDepth >= 0) add(String(ch, start, length))
        }

        /** A paragraph inside another (a text box) is part of both, as on the desktop. */
        private fun add(text: String) {
            for (paragraph in open) {
                spend(text.length)
                paragraph.append(text)
            }
        }

        override fun resolveEntity(publicId: String?, systemId: String?) = InputSource(StringReader(""))
    }
}

/**
 * Fails before the parser sees a document type declaration, the only place entities are declared. No
 * Office part has one. Android's parser has no switch for this, so the check is on the text itself.
 */
private class NoDtdReader(source: Reader) : FilterReader(source) {
    private var matched = 0
    private var started = false

    override fun read(): Int {
        val one = CharArray(1)
        return if (read(one, 0, 1) < 0) -1 else one[0].code
    }

    override fun read(cbuf: CharArray, off: Int, len: Int): Int {
        var count = super.read(cbuf, off, len)
        if (count > 0 && !started) {
            started = true
            // A byte order mark is not part of a character stream's XML.
            if (cbuf[off] == '﻿') {
                cbuf.copyInto(cbuf, off, off + 1, off + count)
                count--
                if (count == 0) return read(cbuf, off, len)
            }
        }
        for (index in off until off + count) {
            val c = cbuf[index]
            // '<' appears once in the marker, so a mismatch can only restart at its beginning.
            matched = if (c == DOCTYPE[matched]) matched + 1 else if (c == DOCTYPE[0]) 1 else 0
            if (matched == DOCTYPE.length) throw IOException("A document type declaration is not allowed")
        }
        return count
    }

    private companion object {
        const val DOCTYPE = "<!DOCTYPE"
    }
}
