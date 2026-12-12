"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type DocumentRow } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";

export function DocumentsPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [docs, setDocs] = useState<DocumentRow[] | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setDocs((await api.documents()).documents);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll only while something is still being processed.
  const busy = docs?.some((d) => d.latest_status === "queued" || d.latest_status === "processing");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [busy, refresh]);

  async function uploadFiles(files: File[], documentId?: string) {
    if (files.length === 0) return;
    setNotice(null);
    setUploading((n) => n + files.length);
    for (const file of files) {
      try {
        const res = await api.upload(file, documentId);
        if (res.duplicate) setNotice({ tone: "info", text: `“${file.name}” is identical to the version you already have.` });
        else if (res.version > 1) setNotice({ tone: "info", text: `Uploaded version ${res.version} of “${file.name}”. It replaces the old one once processed.` });
      } catch (err) {
        setNotice({ tone: "error", text: `${file.name}: ${err instanceof ApiError ? err.message : "upload failed"}` });
      } finally {
        setUploading((n) => n - 1);
      }
    }
    void refresh();
  }

  async function remove(doc: DocumentRow) {
    const ok = window.confirm(
      `Delete “${doc.name}”?\n\nAll its versions are removed for good, and any answers that used it will be replaced with a note saying so.`,
    );
    if (!ok) return;
    try {
      await api.deleteDocument(doc.id);
      setNotice({ tone: "info", text: `Deleted “${doc.name}”.` });
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof ApiError ? err.message : "Delete failed" });
    }
    void refresh();
  }

  return (
    <section
      className={`flex h-full flex-col ${dragging ? "bg-zinc-100" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void uploadFiles([...e.dataTransfer.files]);
      }}
    >
      <header className="flex items-center justify-between px-4 pb-3 pt-4">
        <h2 className="text-sm font-semibold">Documents</h2>
        <button
          onClick={() => {
            versionTarget.current = null;
            fileInput.current?.click();
          }}
          className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
        >
          Upload
        </button>
      </header>

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void uploadFiles(versionTarget.current ? files.slice(0, 1) : files, versionTarget.current ?? undefined);
        }}
      />

      {notice && (
        <p
          className={`mx-4 mb-3 rounded-lg px-3 py-2 text-xs ${notice.tone === "error" ? "bg-red-50 text-red-700" : "bg-zinc-100 text-zinc-700"}`}
        >
          {notice.text}
        </p>
      )}
      {uploading > 0 && <p className="mx-4 mb-3 text-xs text-zinc-500">Uploading {uploading} file(s)…</p>}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {docs === null && <p className="px-2 text-sm text-zinc-500">Loading…</p>}
        {docs?.length === 0 && (
          <div className="mx-2 rounded-lg border border-dashed border-zinc-300 p-4 text-center text-sm text-zinc-500">
            Drop PDF, Word, text or Markdown files here, or use Upload.
          </div>
        )}
        <ul className="space-y-1">
          {docs?.map((d) => (
            <li key={d.id} className="group rounded-lg px-2 py-2 hover:bg-zinc-100">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-medium" title={d.name}>
                  {d.name}
                </p>
                <div className="flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                  <button
                    onClick={() => {
                      versionTarget.current = d.id;
                      fileInput.current?.click();
                    }}
                    className="rounded px-1.5 py-0.5 text-xs text-zinc-600 hover:bg-zinc-200"
                    title="Upload a newer version of this document"
                  >
                    New version
                  </button>
                  <button onClick={() => void remove(d)} className="rounded px-1.5 py-0.5 text-xs text-red-600 hover:bg-red-50">
                    Delete
                  </button>
                </div>
              </div>
              <Status doc={d} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Status({ doc }: { doc: DocumentRow }) {
  const unit = doc.mime_type === "application/pdf" ? "page" : "section";
  const current =
    doc.current_version !== null
      ? `v${doc.current_version} · ${doc.page_count} ${unit}${doc.page_count === 1 ? "" : "s"}`
      : null;

  if (doc.latest_status === "queued" || doc.latest_status === "processing") {
    return (
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-amber-700">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        Processing v{doc.latest_version}
        {current && <span className="text-zinc-500">· answers use {current.split(" · ")[0]} until it's ready</span>}
      </p>
    );
  }
  if (doc.latest_status === "failed") {
    return (
      <p className="mt-0.5 text-xs text-red-700">
        v{doc.latest_version} failed: {doc.latest_error}
        {current && <span className="text-zinc-500"> · still answering from {current.split(" · ")[0]}</span>}
      </p>
    );
  }
  return <p className="mt-0.5 text-xs text-zinc-500">{current}</p>;
}
