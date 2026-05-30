/** Unit tests for `chunkNote`: in-memory `Note` fixtures (no vault path on disk, no Ollama) */
import assert from "node:assert/strict";
import test from "node:test";
import type { Note } from "../../lib/types.js";
import { CHUNK_SIZE, chunkNote } from "../../lib/vault.js";

// Below CHUNK_SIZE: one slice, chunkIndex 0, title from basename of path,
// note title prepended to chunk.text so the title signal is in the embedded vector.
test("short note becomes a single chunk with index 0", () => {
  const content = "Hello world.\n\n".repeat(5);
  const note: Note = { path: "/vault/Short.md", content };
  const chunks = chunkNote(note);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0]!.chunkIndex, 0);
  assert.equal(chunks[0]!.noteTitle, "Short");
  assert.equal(chunks[0]!.text, `Short\n\n${content}`);
});

// Above CHUNK_SIZE: sliding window + boundaries should produce multiple chunks; title stable on every row
test("long note yields multiple chunks with stable title", () => {
  const line = "Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n\n";
  const content = line.repeat(120);
  assert.ok(
    content.length > CHUNK_SIZE,
    "fixture should exceed CHUNK_SIZE so chunking splits",
  );
  const note: Note = { path: "/notes/LongDoc.md", content };
  const chunks = chunkNote(note);
  assert.ok(chunks.length >= 2, `expected >= 2 chunks, got ${chunks.length}`);
  for (const c of chunks) {
    assert.equal(c.noteTitle, "LongDoc");
    assert.ok(c.text.length > 0);
  }
});

// Title-prepend invariant: chunkNote() prepends the note title to every
// chunk's text so the title's keyword signal makes it into the embedded
// vector. Test fixture's body deliberately doesn't mention the title, so a
// passing match proves the title came from chunkNote(), not the body.
test("chunkNote prepends note title to chunk.text", () => {
  const note: Note = {
    path: "/vault/UniqueKeywordXyz.md",
    content: "This body intentionally does not mention the title.\n\n".repeat(3),
  };
  const chunks = chunkNote(note);
  for (const c of chunks) {
    assert.equal(c.noteTitle, "UniqueKeywordXyz");
    assert.ok(
      c.text.includes("UniqueKeywordXyz"),
      "title should appear in chunk.text after prepend",
    );
    assert.ok(
      c.text.startsWith("UniqueKeywordXyz\n\n"),
      "title should be at the start of chunk.text",
    );
  }
});
