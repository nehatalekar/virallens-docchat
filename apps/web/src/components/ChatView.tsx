"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, ask, type Citation, type Message } from "@/lib/api";
import { Markdown } from "./Markdown";
import { SourceViewer } from "./SourceViewer";

type Props = {
  conversationId: string | null;
  /** Creates a conversation for the first question when none is selected. */
  ensureConversation: () => Promise<string>;
  onActivity: () => void;
  onUnauthorized: () => void;
};

type Pending = { question: string; answer: string };

export function ChatView({ conversationId, ensureConversation, onActivity, onUnauthorized }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<Citation | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  // Set while the first question of a brand-new chat is being sent, so the
  // effect below doesn't wipe the message that's streaming in.
  const justCreated = useRef<string | null>(null);

  useEffect(() => {
    // The chat we just created for the question that's streaming: keep it.
    if (conversationId && justCreated.current === conversationId) return;
    abort.current?.abort();
    setPending(null);
    setError(null);
    if (!conversationId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    api
      .conversation(conversationId)
      .then((r) => !cancelled && setMessages(r.messages))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else if (!cancelled) setError("Couldn't load this conversation.");
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, onUnauthorized]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, pending?.answer]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const question = input.trim();
    if (!question || pending) return;
    setInput("");
    setError(null);
    setPending({ question, answer: "" });

    let id = conversationId;
    try {
      if (!id) {
        id = await ensureConversation();
        justCreated.current = id;
      }
    } catch {
      setPending(null);
      setError("Couldn't start a conversation. Try again.");
      return;
    }

    const controller = new AbortController();
    abort.current = controller;
    const userMessage: Message = { id: `local-${Date.now()}`, role: "user", content: question, citations: [] };
    await ask(
      id,
      question,
      {
        onToken: (text) => setPending((p) => (p ? { ...p, answer: p.answer + text } : p)),
        onDone: (message) => {
          setMessages((m) => [...m, userMessage, message]);
          setPending(null);
          onActivity();
        },
        onError: (msg) => {
          setMessages((m) => [...m, userMessage]);
          setPending(null);
          setError(msg);
        },
      },
      controller.signal,
    ).catch(() => {
      if (!controller.signal.aborted) {
        setPending(null);
        setError("The connection dropped while answering. Try again.");
      }
    });
    justCreated.current = null;
  }

  const empty = messages.length === 0 && !pending;
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-6 px-6 py-8">
          {empty && (
            <div className="pt-16 text-center">
              <h2 className="text-lg font-medium">Ask about your documents</h2>
              <p className="mt-2 text-sm text-zinc-500">
                Answers come only from the files you upload, with a numbered source for every fact. If the answer
                isn't in them, you'll be told so.
              </p>
            </div>
          )}

          {messages.map((m) =>
            m.role === "user" ? <UserBubble key={m.id} text={m.content} /> : <Answer key={m.id} message={m} onOpen={setSource} />,
          )}

          {pending && (
            <>
              <UserBubble text={pending.question} />
              <div className="text-sm">
                {pending.answer ? (
                  <Markdown text={pending.answer} />
                ) : (
                  <p className="text-zinc-500">Searching your documents…</p>
                )}
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={send} className="border-t border-zinc-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-2xl gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder="Ask a question about your documents…"
            className="max-h-40 flex-1 resize-none rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
          <button
            type="submit"
            disabled={!input.trim() || !!pending}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40"
          >
            Ask
          </button>
        </div>
      </form>

      {source && <SourceViewer citation={source} onClose={() => setSource(null)} />}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-zinc-900 px-4 py-2 text-sm text-white">{text}</p>
    </div>
  );
}

function Answer({ message, onOpen }: { message: Message; onOpen: (c: Citation) => void }) {
  const byMarker = new Map(message.citations.map((c) => [c.marker, c]));
  const unsupported = message.citations.length === 0;

  return (
    <div className="text-sm">
      <div className={unsupported ? "text-zinc-500" : ""}>
        <Markdown
          text={message.content}
          renderMarker={(n) => {
            const c = byMarker.get(n);
            if (!c) return null;
            return (
              <button
                onClick={() => onOpen(c)}
                className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-0.5 items-center justify-center rounded bg-zinc-200 px-1 text-[10px] font-semibold text-zinc-700 hover:bg-zinc-900 hover:text-white"
                title={`${c.documentName}, ${c.unit} ${c.pageStart}`}
              >
                {n}
              </button>
            );
          }}
        />
      </div>

      {message.citations.length > 0 && (
        <ol className="mt-3 space-y-1.5 border-t border-zinc-200 pt-3">
          {message.citations.map((c) => (
            <li key={c.marker}>
              <button onClick={() => onOpen(c)} className="group flex w-full gap-2 text-left">
                <span className="mt-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded bg-zinc-200 px-1 text-[10px] font-semibold text-zinc-700">
                  {c.marker}
                </span>
                <span className="min-w-0">
                  <span className="font-medium group-hover:underline">{c.documentName}</span>
                  <span className="text-zinc-500">
                    {" "}
                    · {c.unit} {c.pageStart}
                    {c.stale && " · older version"}
                  </span>
                  <span className="block truncate text-xs text-zinc-500">“{readableQuote(c.quote)}”</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** A quoted table row reads better as "Parking space P12 · 120 · 1st". */
function readableQuote(quote: string) {
  return quote.includes("|") ? quote.replace(/^\s*\||\|\s*$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(" · ") : quote;
}
