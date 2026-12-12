"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ChatView } from "@/components/ChatView";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { Sidebar } from "@/components/Sidebar";
import { api, ApiError, type Conversation, type User } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const toLogin = useCallback(() => router.replace("/login"), [router]);

  const loadConversations = useCallback(async () => {
    try {
      setConversations((await api.conversations()).conversations);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) toLogin();
    }
  }, [toLogin]);

  useEffect(() => {
    api
      .me()
      .then(({ user }) => {
        setUser(user);
        void loadConversations();
      })
      .catch(toLogin);
  }, [loadConversations, toLogin]);

  const ensureConversation = useCallback(async () => {
    const { conversation } = await api.createConversation();
    setConversations((cs) => [conversation, ...cs]);
    setActiveId(conversation.id);
    return conversation.id;
  }, []);

  async function deleteConversation(id: string) {
    await api.deleteConversation(id).catch(() => undefined);
    if (id === activeId) setActiveId(null);
    void loadConversations();
  }

  async function logout() {
    await api.logout().catch(() => undefined);
    toLogin();
  }

  if (!user) {
    return <main className="flex min-h-screen items-center justify-center text-sm text-zinc-500">Loading…</main>;
  }

  return (
    <main className="grid h-dvh grid-cols-[240px_1fr_300px] grid-rows-[minmax(0,1fr)] overflow-hidden">
      <aside className="min-h-0 border-r border-zinc-200 bg-zinc-50">
        <Sidebar
          conversations={conversations}
          activeId={activeId}
          email={user.email}
          onSelect={setActiveId}
          onDelete={(id) => void deleteConversation(id)}
          onLogout={() => void logout()}
        />
      </aside>
      <section className="min-h-0 min-w-0 bg-white">
        <ChatView
          conversationId={activeId}
          ensureConversation={ensureConversation}
          onActivity={() => void loadConversations()}
          onUnauthorized={toLogin}
        />
      </section>
      <aside className="min-h-0 border-l border-zinc-200 bg-zinc-50">
        <DocumentsPanel onUnauthorized={toLogin} />
      </aside>
    </main>
  );
}
