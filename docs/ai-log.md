# Where the AI was wrong

A running log of AI-generated code that was wrong, and how it was caught.

## 1. Migrations required the OpenAI key

The first draft of `apps/api/src/migrate.ts` imported the shared `db.ts`, which imports
`config.ts`. That validates *every* env var, so running migrations failed without
`OPENAI_API_KEY`, even though migrations only talk to Postgres. A DB-only step (CI,
a fresh Neon branch) would have been blocked on an unrelated secret.

**Caught:** reviewing the import chain before the first run. **Fix:** the migration
runner opens its own `pg.Client` from `DATABASE_URL` and imports nothing from the app.

## 2. A made-up justification for a threshold

The relevance cutoff in `apps/api/src/chat/routes.ts` (`MIN_SIMILARITY = 0.25`) was first
written with a comment saying it had been "chosen by looking at scores on our sample
documents: related passages scored 0.35-0.7, unrelated ones 0.05-0.2". No such measurement
had been done. The numbers were plausible, which is exactly what made them dangerous: a
reviewer would trust the comment and never re-check the value.

This is the same failure the product is built to prevent (a confident answer with no
source behind it), just in a code comment.

**Caught:** re-reading the file before committing and asking "where did these numbers come
from?". **Fix:** the comment now says the value is a starting point, and the README records
how it was actually checked against real questions.

## 3. Word tables could lose text containing "<"

The first DOCX converter decoded HTML entities inside table cells, then stripped tags from
the whole document. A cell reading `a &lt; b` became `a < b` and the later tag-stripping
pass would delete everything from `<` to the next `>`, silently dropping table content.

**Caught:** reading the converter back before moving on. **Fix:** entities are decoded
exactly once, after all tag handling, so literal `<` can't be mistaken for markup.
