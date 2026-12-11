// Every call goes through the same-origin proxy at /api, so the session
// cookie is first-party and there's no CORS to configure.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: init.body && !(init.body instanceof FormData) ? { "content-type": "application/json", ...init.headers } : init.headers,
    cache: "no-store",
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error ?? "Something went wrong");
  return body as T;
}

export type User = { id: string; email: string };

export type VersionStatus = "queued" | "processing" | "ready" | "failed" | "superseded";

export type DocumentRow = {
  id: string;
  name: string;
  updated_at: string;
  current_version_id: string | null;
  current_version: number | null;
  page_count: number | null;
  mime_type: string | null;
  latest_version_id: string;
  latest_version: number;
  latest_status: VersionStatus;
  latest_error: string | null;
};

export type Citation = {
  marker: number;
  versionId: string;
  documentName: string;
  unit: "page" | "section";
  pageStart: number;
  pageEnd: number;
  quote: string;
  /** The cited version was replaced by a newer upload, so its page text is gone. */
  stale: boolean;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
};

export type UploadResult = { documentId: string; version: number; duplicate: boolean };

export type Conversation = { id: string; title: string; updated_at: string };

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  login: (email: string, password: string) =>
    request<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  signup: (email: string, password: string) =>
    request<{ user: User }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),

  documents: () => request<{ documents: DocumentRow[] }>("/documents"),
  upload: async (file: File, documentId?: string) => {
    // Hosted, large files can't go through the web server's proxy, so the API
    // hands out a one-time ticket and the file goes to it directly. Locally
    // the API returns no URL and the proxy carries the upload as usual.
    const { url, ticket } = await request<{ url: string | null; ticket?: string }>("/documents/upload-ticket", {
      method: "POST",
      body: JSON.stringify({ documentId }),
    });
    const form = new FormData();
    form.append("file", file);
    if (!url) {
      if (documentId) form.append("documentId", documentId);
      return request<UploadResult>("/documents", { method: "POST", body: form });
    }
    const res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${ticket}` }, body: form });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, body?.error ?? "Upload failed");
    return body as UploadResult;
  },
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  page: (versionId: string, page: number) =>
    request<{ filename: string; page: number; content: string }>(`/documents/versions/${versionId}/pages/${page}`),

  conversations: () => request<{ conversations: Conversation[] }>("/conversations"),
  createConversation: () => request<{ conversation: Conversation }>("/conversations", { method: "POST" }),
  conversation: (id: string) => request<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, { method: "DELETE" }),
};

type StreamHandlers = {
  onToken: (text: string) => void;
  onDone: (message: Message) => void;
  onError: (error: string) => void;
};

/** Sends a question and reads the server-sent events of the answer as they arrive. */
export async function ask(conversationId: string, content: string, handlers: StreamHandlers, signal?: AbortSignal) {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null);
    handlers.onError(body?.error ?? "Something went wrong");
    return;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || data === undefined) continue;
      const payload = JSON.parse(data);
      if (event === "token") handlers.onToken(payload.text);
      else if (event === "done") handlers.onDone(payload.message);
      else if (event === "error") handlers.onError(payload.error);
    }
  }
}
