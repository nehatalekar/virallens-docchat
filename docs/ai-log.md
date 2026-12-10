# Where the AI was wrong

A running log of AI-generated code that was wrong, and how it was caught.

## 1. Migrations required the OpenAI key

The first draft of `apps/api/src/migrate.ts` imported the shared `db.ts`, which imports
`config.ts`. That validates *every* env var, so running migrations failed without
`OPENAI_API_KEY`, even though migrations only talk to Postgres. A DB-only step (CI,
a fresh Neon branch) would have been blocked on an unrelated secret.

**Caught:** reviewing the import chain before the first run. **Fix:** the migration
runner opens its own `pg.Client` from `DATABASE_URL` and imports nothing from the app.
