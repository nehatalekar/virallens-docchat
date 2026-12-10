# DocChat

Sign up, upload your documents, and ask questions about them. Every answer cites the
document and page it came from, and says so plainly when the documents don't contain
the answer.

> Work in progress. Full documentation (design, trade-offs, risks) lands with the features.

## Run it

```bash
cp .env.example .env   # add your OPENAI_API_KEY
docker compose up --build
```

Open http://localhost:3000.
