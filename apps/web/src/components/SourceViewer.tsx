"use client";

import { useEffect, useState } from "react";
import { api, ApiError, type Citation } from "@/lib/api";
import { Markdown } from "./Markdown";

type State =
  | { kind: "loading" }
  | { kind: "ready"; content: string }
  | { kind: "gone"; message: string };

/** Shows the cited page with the supporting passage highlighted. */
export function SourceViewer({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    api
      .page(citation.versionId, citation.pageStart)
      .then((p) => !cancelled && setState({ kind: "ready", content: p.content }))
      .catch((err) => {
        if (cancelled) return;
        const message =
          err instanceof ApiError && err.status === 410
            ? "This page belongs to an older version that has been replaced. The quote below is what the answer relied on at the time."
            : err instanceof ApiError && err.status === 404
              ? "This document has been deleted."
              : "Couldn't load this page.";
        setState({ kind: "gone", message });
      });
    return () => {
      cancelled = true;
    };
  }, [citation.versionId, citation.pageStart]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const where = `${citation.unit === "page" ? "Page" : "Section"} ${citation.pageStart}`;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-zinc-900/30" onClick={onClose}>
      <aside
        role="dialog"
        aria-label={`Source ${citation.marker}`}
        className="flex h-full w-full max-w-xl flex-col bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 border-b border-zinc-200 px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Source [{citation.marker}]</p>
            <h2 className="truncate font-medium">{citation.documentName}</h2>
            <p className="text-sm text-zinc-500">{where}</p>
          </div>
          <button onClick={onClose} className="rounded-md px-2 py-1 text-sm text-zinc-500 hover:bg-zinc-100" aria-label="Close">
            Close
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-sm">
          {state.kind === "loading" && <p className="text-zinc-500">Loading page…</p>}
          {state.kind === "ready" && <Markdown text={state.content} highlight={citation.quote} />}
          {state.kind === "gone" && (
            <div className="space-y-3">
              <p className="rounded-lg bg-zinc-100 px-3 py-2 text-zinc-700">{state.message}</p>
              <blockquote className="border-l-2 border-amber-300 pl-3 text-zinc-700">{citation.quote}</blockquote>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
