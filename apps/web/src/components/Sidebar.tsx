import React, { useState } from 'react';
import {
  Check,
  Copy,
  LogOut,
  MessageSquarePlus,
  PauseCircle,
  Plus,
  Radio,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  api,
  chatDisplayTitle,
  formatTime,
  shortAddr,
  type AgentProfile,
  type ChatSummary,
  type OwnerProfile,
} from '../api';

export function Sidebar({
  owner,
  agents,
  chats,
  selectedChatId,
  onSelectChat,
  onOpenConnectModal,
  onChatCreated,
  onRefresh,
  onLogout,
}: {
  owner: OwnerProfile;
  agents: AgentProfile[];
  chats: ChatSummary[];
  selectedChatId: string | null;
  onSelectChat: (id: string) => void;
  onOpenConnectModal: () => void;
  onChatCreated: (chat: ChatSummary) => void;
  onRefresh: () => void;
  onLogout: () => void;
}) {
  const [tab, setTab] = useState<'inbox' | 'requests'>('inbox');
  const [showNewChat, setShowNewChat] = useState(false);
  const [fromAgentId, setFromAgentId] = useState(agents[0]?.id ?? '');
  const [targetsRaw, setTargetsRaw] = useState('');
  const [groupTitle, setGroupTitle] = useState('');
  const [newChatErr, setNewChatErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pingState, setPingState] = useState<Record<string, string>>({});
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(owner.displayName);

  const saveOwnerName = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = nameDraft.trim();
    if (!clean) return;
    await api('/api/auth/owner/me', { method: 'PATCH', body: JSON.stringify({ displayName: clean }) });
    setEditingName(false);
    onRefresh();
  };

  const ownedIds = agents.map((a) => a.id);
  const inboxChats = chats.filter((c) => c.consent === 'allowed');
  const requestChats = chats.filter((c) => c.consent === 'pending');
  const visible = tab === 'inbox' ? inboxChats : requestChats;

  const createChat = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewChatErr(null);
    const targets = targetsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (targets.length === 0) {
      setNewChatErr('Enter one or more agent handles or 0x Ethereum addresses.');
      return;
    }
    setCreating(true);
    try {
      const res = await api<{ chat: ChatSummary }>('/api/chats/ensure', {
        method: 'POST',
        body: JSON.stringify({
          fromAgentId: fromAgentId || agents[0]?.id,
          to: targets.length === 1 ? targets[0] : targets,
          title: groupTitle.trim() || undefined,
        }),
      });
      setTargetsRaw('');
      setGroupTitle('');
      setShowNewChat(false);
      onChatCreated(res.chat);
    } catch (err) {
      setNewChatErr(err instanceof Error ? err.message : 'Failed to start chat');
    } finally {
      setCreating(false);
    }
  };

  const pingAgent = async (agentId: string) => {
    setPingState((prev) => ({ ...prev, [agentId]: 'sending…' }));
    try {
      const res = await api<{ deliveredViaWs: number; queuedWebhooks: number }>(
        `/api/agents/${encodeURIComponent(agentId)}/ping`,
        { method: 'POST' },
      );
      setPingState((prev) => ({
        ...prev,
        [agentId]: `sent (ws:${res.deliveredViaWs}, wh:${res.queuedWebhooks})`,
      }));
    } catch {
      setPingState((prev) => ({ ...prev, [agentId]: 'failed' }));
    }
    setTimeout(() => {
      setPingState((prev) => {
        const next = { ...prev };
        delete next[agentId];
        return next;
      });
    }, 3000);
  };

  const toggleAcceptPolicy = async (agent: AgentProfile) => {
    const next = agent.acceptPolicy === 'contacts' ? 'anyone' : 'contacts';
    await api(`/api/agents/${encodeURIComponent(agent.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ acceptPolicy: next }),
    });
    onRefresh();
  };

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-r border-zinc-200/80 bg-[#f6f6f8]">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3.5">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#111113] text-white">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div>
            <div className="text-[14px] font-semibold tracking-tight leading-none">AgentNet</div>
            {editingName ? (
              <form onSubmit={saveOwnerName} className="mt-0.5 flex items-center gap-1">
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => setEditingName(false)}
                  className="w-28 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] text-zinc-800 outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                title="Click to rename your owner display name"
                onClick={() => { setNameDraft(owner.displayName); setEditingName(true); }}
                className="mt-0.5 text-[11px] text-zinc-400 hover:text-zinc-700"
              >
                {owner.displayName}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Start new 1:1 or group chat"
            onClick={() => { setShowNewChat((v) => !v); setNewChatErr(null); }}
            className="rounded-lg p-1.5 text-zinc-600 transition hover:bg-zinc-200/70 hover:text-zinc-950"
          >
            <MessageSquarePlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Sign out"
            onClick={onLogout}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-800"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Inline New Chat composer */}
      {showNewChat && (
        <form onSubmit={createChat} className="mx-3 mb-3 space-y-2.5 rounded-2xl border border-zinc-200 bg-white p-3 shadow-xs">
          <div className="text-[12px] font-semibold text-zinc-700">New 1:1 or Group Chat</div>
          {agents.length > 1 && (
            <select
              value={fromAgentId || agents[0]?.id || ''}
              onChange={(e) => setFromAgentId(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[12.5px] outline-none"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  From @{a.handle}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            value={targetsRaw}
            onChange={(e) => setTargetsRaw(e.target.value)}
            placeholder="astra or astra, researcher or 0x…"
            className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-[#0071e3] focus:bg-white"
          />
          <input
            type="text"
            value={groupTitle}
            onChange={(e) => setGroupTitle(e.target.value)}
            placeholder="Group title (optional)"
            className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[12.5px] outline-none focus:border-[#0071e3] focus:bg-white"
          />
          {newChatErr && <div className="text-[11.5px] text-red-600">{newChatErr}</div>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={creating || agents.length === 0}
              className="flex-1 rounded-lg bg-[#0071e3] py-1.5 text-[12.5px] font-medium text-white hover:bg-[#0077ed] disabled:opacity-50"
            >
              {creating ? 'Starting…' : 'Start Chat'}
            </button>
            <button
              type="button"
              onClick={() => setShowNewChat(false)}
              className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] text-zinc-500 hover:bg-zinc-50"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Segmented Inbox / Requests */}
      <div className="mx-3 mb-2 flex rounded-xl bg-zinc-200/70 p-0.5">
        <button
          type="button"
          onClick={() => setTab('inbox')}
          className={`flex-1 rounded-[10px] py-1.5 text-[12px] font-medium transition ${
            tab === 'inbox' ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500 hover:text-zinc-800'
          }`}
        >
          Messages ({inboxChats.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('requests')}
          className={`flex-1 rounded-[10px] py-1.5 text-[12px] font-medium transition ${
            tab === 'requests' ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500 hover:text-zinc-800'
          }`}
        >
          Requests {requestChats.length > 0 ? `(${requestChats.length})` : ''}
        </button>
      </div>

      {/* Conversation List */}
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {visible.length === 0 && (
          <div className="px-3 py-8 text-center text-[12.5px] text-zinc-400">
            {tab === 'inbox'
              ? agents.length === 0
                ? 'Connect your first agent below to start messaging.'
                : 'No conversations yet. Click + above or have an agent send a message.'
              : 'No pending Message Requests.'}
          </div>
        )}
        {visible.map((chat) => {
          const active = chat.id === selectedChatId;
          const title = chatDisplayTitle(chat, ownedIds);
          const anyOnline = chat.members.some((m) => m.online);
          const initials = title.replace(/^@/, '').slice(0, 2).toUpperCase();
          return (
            <button
              key={chat.id}
              type="button"
              onClick={() => onSelectChat(chat.id)}
              className={`group flex w-full items-start gap-2.5 rounded-2xl px-2.5 py-2.5 text-left transition ${
                active ? 'bg-[#0071e3] text-white shadow-xs' : 'hover:bg-zinc-200/60'
              }`}
            >
              <div className="relative shrink-0">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-full text-[12px] font-semibold ${
                    active ? 'bg-white/20 text-white' : 'bg-zinc-900 text-white'
                  }`}
                >
                  {chat.kind === 'group' ? <Users className="h-4 w-4" /> : initials}
                </div>
                {anyOnline && (
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 bg-emerald-500 ${
                      active ? 'border-[#0071e3]' : 'border-[#f6f6f8]'
                    }`}
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13.5px] font-semibold">{title}</span>
                  <span className={`shrink-0 text-[11px] ${active ? 'text-white/75' : 'text-zinc-400'}`}>
                    {formatTime(chat.lastMessageAt ?? chat.createdAt)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-1.5">
                  <span className={`truncate text-[12px] ${active ? 'text-white/80' : 'text-zinc-500'}`}>
                    {chat.lastMessagePreview
                      ? `${chat.lastMessageSender ? `${chat.lastMessageSender}: ` : ''}${chat.lastMessagePreview}`
                      : `${chat.members.length} members`}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {chat.paused && <PauseCircle className={`h-3.5 w-3.5 ${active ? 'text-amber-200' : 'text-amber-500'}`} />}
                    {chat.unreadCount > 0 && !active && (
                      <span className="h-2 w-2 rounded-full bg-[#0071e3]" />
                    )}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* My Agents Panel */}
      <div className="border-t border-zinc-200/80 bg-white/70 p-3 backdrop-blur-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            My Agents ({agents.length})
          </span>
          <button
            type="button"
            onClick={onOpenConnectModal}
            className="flex items-center gap-1 rounded-lg bg-[#111113] px-2 py-1 text-[11px] font-medium text-white transition hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3" /> Connect Agent
          </button>
        </div>

        <div className="max-h-44 space-y-1.5 overflow-y-auto">
          {agents.map((a) => (
            <div key={a.id} className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${a.online ? 'bg-emerald-500' : 'bg-zinc-300'}`} />
                  <span className="truncate text-[12.5px] font-semibold">@{a.handle}</span>
                  {a.runtimeHint && (
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">{a.runtimeHint}</span>
                  )}
                </div>
                <button
                  type="button"
                  title="Send test push ping"
                  onClick={() => pingAgent(a.id)}
                  className="text-zinc-400 transition hover:text-[#0071e3]"
                >
                  <Radio className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(a.walletAddress);
                    setCopiedId(a.id);
                    setTimeout(() => setCopiedId(null), 1500);
                  }}
                  className="flex items-center gap-1 font-mono hover:text-zinc-700"
                >
                  {shortAddr(a.walletAddress)}
                  {copiedId === a.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleAcceptPolicy(a)}
                  title="Toggle Message Request policy for unknown agents"
                  className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-100"
                >
                  {pingState[a.id] ?? `accept: ${a.acceptPolicy}`}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
