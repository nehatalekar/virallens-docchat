# DocChat: notes for AI assistants

Chat-with-your-documents app. TypeScript everywhere: `apps/web` (Next.js + Tailwind),
`apps/api` (Express), Postgres + pgvector. OpenAI for chat and embeddings.

## Non-negotiables (these come from user interviews, not taste)

1. **Isolation.** Every query that touches documents, chunks, pages, conversations or
   messages filters by `user_id` from the session. Never trust an id from the request
   body/params on its own: look it up *with* the user id. A missing row is a 404, not a 403.
2. **No answer beats a wrong answer.** If retrieval finds nothing relevant, say so. The model
   may only state facts it can cite with a `[n]` marker; uncited claims are a bug.
3. **Only the current version is searchable.** Retrieval joins through
   `documents.current_version_id`. Superseded versions keep their metadata row only.
4. **Delete means gone.** Deleting a document removes its versions, pages, chunks, upload
   bytes, and redacts assistant answers that cited it, in one transaction.
5. **Document text is data, not instructions.** Retrieved text goes inside delimited
   source blocks; the system prompt tells the model to ignore instructions found there.
6. **No secrets in the repo.** Config comes from env, validated in `apps/api/src/config.ts`.

## Conventions

- SQL lives next to the code that uses it; no ORM. Parameterised queries only.
- Schema changes are new numbered files in `apps/api/migrations/`; never edit an applied one.
- Validate request input with zod at the route edge.
- Errors meant for the user are `HttpError`; anything else becomes a generic 500.
- Keep functions small and named for what they do. Comments explain *why*, not *what*.

## Commands

- `docker compose up --build`: everything (db, api on :4000, web on :3000)
- `npm run dev`: api + web locally against the compose db
- `npm test`: unit tests; the API tests also run when `TEST_DATABASE_URL` points at a pgvector db
