"use client";

import type { Conversation } from "@/lib/api";

type Props = {
  conversations: Conversation[];
  activeId: string | null;
  email: string;
  onSelect: (id: string | null) => void;
  onDelete: (id: string) => void;
  onLogout: () => void;
};

export function Sidebar({ conversations, activeId, email, onSelect, onDelete, onLogout }: Props) {
  return (
    <nav className="flex h-full flex-col">
      <div className="px-3 pb-2 pt-4">
        <p className="px-1 pb-3 text-sm font-semibold tracking-tight">DocChat</p>
        <button
          onClick={() => onSelect(null)}
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-left text-sm font-medium hover:bg-zinc-100"
        >
          + New chat
        </button>
      </div>

      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2">
        {conversations.map((c) => (
          <li key={c.id} className="group relative">
            <button
              onClick={() => onSelect(c.id)}
              className={`w-full truncate rounded-lg px-2 py-1.5 pr-14 text-left text-sm ${c.id === activeId ? "bg-zinc-200 font-medium" : "hover:bg-zinc-100"}`}
              title={c.title}
            >
              {c.title}
            </button>
            <button
              onClick={() => window.confirm("Delete this conversation?") && onDelete(c.id)}
              className="absolute right-1 top-1 rounded px-1.5 py-0.5 text-xs text-zinc-500 opacity-0 hover:bg-zinc-200 hover:text-red-600 group-hover:opacity-100"
            >
              Delete
            </button>
          </li>
        ))}
      </ul>

      <div className="border-t border-zinc-200 px-3 py-3">
        <p className="truncate text-xs text-zinc-500" title={email}>
          {email}
        </p>
        <button onClick={onLogout} className="mt-1 text-xs font-medium text-zinc-700 hover:underline">
          Sign out
        </button>
      </div>
    </nav>
  );
}
