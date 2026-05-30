# Decision log

Purpose: capture **context, choice, and tradeoff** for decisions that are not obvious from the code alone. Useful for **future me** (“why did I do that?”) and for **anyone really** who's curious beyond “it works on my machine.”

---

## 2026-05-12: first pass architecture

### TypeScript instead of Python

Python plus a notebook would have been the fastest path for one-off experiments. I chose **TypeScript on Node** with ESM and `tsx` because I wanted the same language I use in product work, with types that travel cleanly across “load a note,” “chunk,” “embedded row,” and CLI entrypoints. The cost is more boilerplate than a notebook. If a future step needs heavy numeric work, I would still keep a thin boundary: stable JSON for the index and env for config, and only the experimental slice in another runtime.

### Ollama for both embeddings and the answer model

**Embeddings** here means: send text to a model, get back a fixed-length list of numbers (a vector). Similar questions and similar note passages tend to land as vectors pointing roughly the same direction in that high-dimensional space. **Generation** is the separate step where `ask.ts` streams an answer from the LLM using retrieved text as context.

I use **Ollama** for both steps so nothing in the default setup phones home to a hosted API. That is great for personal notes and cheap iteration; the tradeoff is you are not on the cutting edge of model quality compared to a frontier hosted chat API. Model names live in env (`EMBEDDING_MODEL`, `GENERATE_MODEL` in `config.ts`) so I can swap deliberately. One thing the code does **not** automatically enforce: if you change the embedding model, you must **rebuild the index** (`embed-vault`). Otherwise you are comparing vectors from different spaces and the scores are meaningless. A stricter version of this project would write the embed model name into each row in `embeddings.json` and refuse to query if it does not match.

### How big each text slice is (chunking)

Models that produce embeddings expect bounded input, so we chop each markdown file into chunks. I landed on about **1000 characters** with **100 characters of overlap** between consecutive windows so a sentence that straddles a boundary is not lost entirely. The splitter tries to cut on nicer boundaries first (paragraph break, then sentence-ish, then line, then space) instead of blind fixed-width slices that split mid-word. That logic lives in `src/lib/vault.ts`.

This is a **heuristic**, not a tokenizer-perfect match to the embedding model’s token limit. For a learning repo and normal-sized notes it has been fine. I would revisit if I switched to a model with a hard small context window or if I saw systematic truncation weirdness in the vectors.

### Cosine similarity and the 0.55 cutoff

Once the question and each note chunk are vectors, retrieval is “score every chunk, sort, take the top few.” **Cosine similarity** compares the *direction* of two vectors (after normalizing length), not raw dot product. Practically: you do not want a longer chunk to win just because its vector has bigger numbers if the *meaning* match is the same.

The **0.55** number is not sacred. I picked it after eyeballing scores: real hits in my vault tended to land higher, and “no good answer in the corpus” queries topped out lower. Any fixed threshold is sensitive to your notes, your questions, and especially **which embedding model** you use. If any of those change, I would re-tune using `query.ts` or the manual eval script, not copy the old constant over by reflex.

### Why the index is a JSON file, not a vector database

For my vault size (on the order of hundreds of chunks, not millions), loading `embeddings.json` into memory and doing a linear scan plus sort is simple, easy to inspect with `jq` or a text editor, and fast enough. A proper **vector database** (or approximate nearest neighbor index) buys you sublinear search and nicer operational features when data gets big or you serve multiple users. I would add one when cold start RAM, latency, or incremental updates become real problems

### Relative paths inside the index

Storing **absolute** file paths in `embeddings.json` would leak machine layout and break the moment you move the vault to a different folder. At index time we store paths **relative to** `VAULT_PATH` (`embed-vault.ts`). As long as you point `VAULT_PATH` at the same tree of files, retrieval still lines up with your disk. If this ever grew into multi-vault or “ship an index as an artifact” territory, I would probably add an explicit vault id per row instead of implying it from env alone.

### How I check quality: eval script vs unit tests

**Unit tests** (`npm test`, under `src/tests/unit/`) answer: did we break pure logic (cosine math, chunking invariants)? They do not talk to Ollama and they do not need my private notes.

**`src/checks/eval.ts`** is different: it is a small, hand-maintained list of questions and “I expect at least one of these note titles to appear in the top K.” That measures whether *this* index and *this* model behave on *my* vault. It is valuable for tuning; it is a poor fit for a public CI gate unless someone checks in a tiny fake vault and matching expectations.

---

## 2026-05-30: prepend note title to chunk text

Single-word entity queries (a brand name, a person, a project) underperform with pure dense retrieval — the chunk's embedding points in the direction of its dominant semantic content, and a rare keyword mention barely moves the vector. Cosine has no separate "lexical match" dimension to weight that keyword. The README scope section calls this out as a known limit; this is the first structural fix.

### What changed

`chunkNote()` (in `src/lib/vault.ts`) now prepends the note title to every chunk's `text` before that text is embedded. Format is bare: `` `${noteTitle}\n\n${body}` ``. No `Title:` label, no markdown `#` header — `nomic-embed-text` is trained on general web text where titles appear as plain leading lines, and added label tokens just contribute noise to every vector without clear upside. If retrieval still misses on entity queries with the bare form, a labeled variant is a small follow-up.

Because chunking is the producer of `EmbeddedChunk.text`, the title is in every downstream consumer for free: in the embedded vector, in the chunks `ask.ts` shows the LLM, in the `query.ts` previews. One transformation, one mental model: a chunk's text **is** title plus body. The unit test in `src/tests/unit/vault-chunk.test.ts` was previously pinning the opposite invariant (title-only-in-metadata) and is now flipped to assert title-in-text — so if this change ever gets accidentally undone, the test catches it.

**Required:** rebuild `embeddings.json` via `npx tsx src/embed-vault.ts`. Vectors from the old chunker and the new chunker aren't comparable, same way `EMBEDDING_MODEL` swaps require a rebuild.

### Why this is only a partial fix

Title-prepend rescues notes where the keyword is **in the title but not the body** — the title's signal now reaches the embedded vector. It does not help the inverse case: notes where the keyword is in the body but not the title. For those, the body's semantic direction still dominates the vector and a single body mention isn't enough to win.

On my vault the visible production behavior improved: top retrieval score for a single-word entity query jumped noticeably and several chunks crossed the threshold for the first time, so `query.ts` went from "no chunks above 0.55" to returning genuinely relevant ones. But some notes whose titles contain the keyword and whose bodies are semantically generic still don't rank into top K. That case needs a lexical-match layer (BM25 fused with cosine via Reciprocal Rank Fusion). Tracked separately in `ROADMAP.md` as **Hybrid retrieval**.

### When I'd revisit

- If hybrid retrieval ships, the title-prepend signal becomes partly redundant on the BM25 side (titles are part of the chunk text BM25 searches anyway). Worth checking whether title-prepend still pulls weight on the cosine side, or whether it can be dropped for vector hygiene.
- If a smarter title strategy is needed (parent folder name, frontmatter aliases, wikilink references), this is the entry to revisit.
- If the embedding model changes to one with a much shorter context, the title overhead becomes non-trivial (currently negligible vs ~1000-char chunks).

