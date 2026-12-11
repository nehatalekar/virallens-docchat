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

## 4. Tuning a cutoff on too little data

After the first end-to-end run, the off-topic question "What is the parental leave policy?"
scored 0.257 against the expense policy, just above the 0.25 cutoff. The AI's fix was to
raise the cutoff to 0.30, which neatly separated the nine questions it had measured.

The next run showed the cost: "Can I keep a cat in the flat?" was refused, although the lease
says "Pets are not allowed without written permission". Its best chunk scored 0.29, because
that lease page covers parties, address, notice and pets in one chunk. Right and wrong
answers overlapped (0.28 vs 0.26), so *no* threshold could separate them; the AI had fitted
a number to a tiny sample.

**Caught:** by the end-to-end test, which asks questions whose answers are known to be in the
documents. **Fix:** the cutoff went down to 0.20 and now only drops obvious noise. Deciding
whether the sources answer the question is left to the model's NOT_FOUND rule plus the rule
that an uncited answer is never shown.
