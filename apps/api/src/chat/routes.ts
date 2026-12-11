import { Router, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { z } from "zod";
import { requireUser, userIdOf } from "../auth/sessions.js";
import { config } from "../config.js";
import { pool, tx } from "../db.js";
import { HttpError } from "../http.js";
import { openai } from "../openai.js";
import { formatSources, NOT_FOUND_ANSWER, NOT_FOUND_TOKEN, resolveCitations, SYSTEM_PROMPT } from "./prompt.js";
import { retrieve, type Source } from "./retrieve.js";

const TOP_K = 8;
const HISTORY_MESSAGES = 6;
// Chunks below this cosine similarity are dropped before the model sees them.
// It only filters obvious noise: measured with text-embedding-3-small on the
// test documents, a correct answer scored as low as 0.28 ("Are pets allowed?"
// against a lease page covering several topics) while an off-topic question
// scored 0.26. The ranges overlap, so no threshold can decide relevance. That
// decision is the model's NOT_FOUND rule plus the requirement to cite.
const MIN_SIMILARITY = 0.2;

const uuid = z.string().uuid("Not found");
const newMessage = z.object({ content: z.string().trim().min(1, "Type a question").max(4000) });

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: (req) => req.userId ?? "anonymous",
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "You're sending questions too quickly. Wait a moment and try again" },
});

export const chatRouter = Router();
chatRouter.use(requireUser);

chatRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    "select id, title, updated_at from conversations where user_id = $1 order by updated_at desc limit 100",
    [userIdOf(req)],
  );
  res.json({ conversations: rows });
});

chatRouter.post("/", async (req, res) => {
  const { rows } = await pool.query("insert into conversations (user_id) values ($1) returning id, title, updated_at", [
    userIdOf(req),
  ]);
  res.status(201).json({ conversation: rows[0] });
});

chatRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.parse(req.params.id);
  const { rows: conv } = await pool.query("select id, title from conversations where id = $1 and user_id = $2", [
    id,
    userId,
  ]);
  if (!conv[0]) throw new HttpError(404, "Not found");

  const { rows: messages } = await pool.query(
    `select m.id, m.role, m.content, m.created_at,
            coalesce(json_agg(json_build_object(
              'marker', c.marker, 'versionId', c.version_id, 'documentName', d.name,
              'unit', case when v.mime_type = 'application/pdf' then 'page' else 'section' end,
              'pageStart', c.page_start, 'pageEnd', c.page_end, 'quote', c.quote,
              'stale', v.status <> 'ready'
            ) order by c.marker) filter (where c.marker is not null), '[]') as citations
       from messages m
       left join message_citations c on c.message_id = m.id
       left join document_versions v on v.id = c.version_id
       left join documents d on d.id = v.document_id
      where m.conversation_id = $1 and m.user_id = $2
      group by m.id
      order by m.created_at`,
    [id, userId],
  );
  res.json({ conversation: conv[0], messages });
});

chatRouter.delete("/:id", async (req, res) => {
  const { rowCount } = await pool.query("delete from conversations where id = $1 and user_id = $2", [
    uuid.parse(req.params.id),
    userIdOf(req),
  ]);
  if (!rowCount) throw new HttpError(404, "Not found");
  res.status(204).end();
});

chatRouter.post("/:id/messages", chatLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const conversationId = uuid.parse(req.params.id);
  const { content } = newMessage.parse(req.body);

  const { rows: conv } = await pool.query("select title from conversations where id = $1 and user_id = $2", [
    conversationId,
    userId,
  ]);
  if (!conv[0]) throw new HttpError(404, "Not found");

  const { rows: history } = await pool.query<{ role: "user" | "assistant"; content: string }>(
    `select role, content from (
       select role, content, created_at from messages
        where conversation_id = $1 order by created_at desc limit $2) h
     order by created_at`,
    [conversationId, HISTORY_MESSAGES],
  );
  await pool.query(
    `with m as (insert into messages (conversation_id, user_id, role, content) values ($1, $2, 'user', $3))
     update conversations set updated_at = now(),
            title = case when title = 'New chat' then left($3, 80) else title end
      where id = $1`,
    [conversationId, userId, content],
  );

  // From here on the response is a stream; errors become an "error" event.
  const stream = openStream(res);
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    const query = history.length > 0 ? await standaloneQuestion(history, content, abort.signal) : content;
    const sources = (await retrieve(userId, query, TOP_K)).filter(
      (s) => s.similarity >= MIN_SIMILARITY || s.keywordMatch,
    );

    let answer = NOT_FOUND_ANSWER;
    let citations: ReturnType<typeof resolveCitations>["citations"] = [];
    if (sources.length > 0) {
      const raw = await streamAnswer(history, content, sources, stream, abort.signal);
      const resolved = resolveCitations(raw, sources);
      // An answer that cites nothing can't be checked, so it isn't given.
      if (!raw.trim().startsWith(NOT_FOUND_TOKEN) && resolved.citations.length > 0) {
        answer = resolved.text;
        citations = resolved.citations;
      }
    }

    const messageId = await saveAnswer(conversationId, userId, answer, citations);
    stream.send("done", {
      message: {
        id: messageId,
        role: "assistant",
        content: answer,
        citations: citations.map((c) => ({
          marker: c.marker,
          versionId: c.source.versionId,
          documentName: c.source.documentName,
          unit: c.source.unit,
          pageStart: c.source.pageStart,
          pageEnd: c.source.pageEnd,
          quote: c.quote,
          stale: false,
        })),
      },
    });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error("chat failed", err);
      stream.send("error", { error: "Something went wrong while answering. Please try again" });
    }
  } finally {
    stream.end();
  }
});

function openStream(res: Response) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  return {
    send(event: string, data: unknown) {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      if (!res.writableEnded) res.end();
    },
  };
}

type History = { role: "user" | "assistant"; content: string }[];

const historyMessages = (history: History): ChatCompletionMessageParam[] =>
  history.map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));

/** "What about the second one?" can't be searched; rewrite it using the chat so far. */
async function standaloneQuestion(history: History, question: string, signal: AbortSignal): Promise<string> {
  const res = await openai.chat.completions.create(
    {
      model: config.OPENAI_CHAT_MODEL,
      temperature: 0,
      max_tokens: 200,
      messages: [
        {
          role: "system",
          content:
            "Rewrite the user's last message as a standalone search query, resolving references to earlier messages. Output only the query.",
        },
        ...historyMessages(history),
        { role: "user", content: question },
      ],
    },
    { signal },
  );
  return res.choices[0]?.message.content?.trim() || question;
}

/**
 * Streams the model's answer to the client. The first few characters are held
 * back until it's clear the reply isn't the NOT_FOUND signal, so the user
 * never sees the raw token flash up.
 */
async function streamAnswer(
  history: History,
  question: string,
  sources: Source[],
  stream: ReturnType<typeof openStream>,
  signal: AbortSignal,
): Promise<string> {
  const completion = await openai.chat.completions.create(
    {
      model: config.OPENAI_CHAT_MODEL,
      temperature: 0.1,
      stream: true,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...historyMessages(history),
        { role: "user", content: `<sources>\n${formatSources(sources)}\n</sources>\n\nQuestion: ${question}` },
      ],
    },
    { signal },
  );

  let full = "";
  let released = false;
  for await (const part of completion) {
    const delta = part.choices[0]?.delta?.content ?? "";
    if (!delta) continue;
    full += delta;
    if (released) {
      stream.send("token", { text: delta });
    } else if (full.trimStart().length >= NOT_FOUND_TOKEN.length) {
      if (full.trimStart().startsWith(NOT_FOUND_TOKEN)) break;
      released = true;
      stream.send("token", { text: full });
    }
  }
  return full;
}

async function saveAnswer(
  conversationId: string,
  userId: string,
  content: string,
  citations: ReturnType<typeof resolveCitations>["citations"],
): Promise<string> {
  return tx(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into messages (conversation_id, user_id, role, content) values ($1, $2, 'assistant', $3) returning id`,
      [conversationId, userId, content],
    );
    const messageId = rows[0]!.id;
    for (const c of citations) {
      // The version may have been deleted while we were answering; then the
      // insert finds no row and the citation is simply dropped.
      await db.query(
        `insert into message_citations (message_id, marker, version_id, chunk_id, page_start, page_end, quote)
         select $1, $2, v.id, c.id, $5, $6, $7
           from document_versions v
           left join chunks c on c.id = $4
          where v.id = $3 and v.user_id = $8`,
        [messageId, c.marker, c.source.versionId, c.source.chunkId, c.source.pageStart, c.source.pageEnd, c.quote, userId],
      );
    }
    await db.query("update conversations set updated_at = now() where id = $1", [conversationId]);
    return messageId;
  });
}
