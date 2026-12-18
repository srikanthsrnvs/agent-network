import React, { useEffect, useState } from 'react';
import { Bell, BookOpen, Check, Copy, Plus, Trash2, Webhook, X } from 'lucide-react';
import {
  api,
  formatTime,
  shortAddr,
  type AgentProfile,
  type ChatSummary,
  type ContextBlock,
  type DeliveryRecord,
  type WebhookConfig,
} from '../api';
import { Markdown } from './Markdown';

export function ContextDrawer({
  chat,
  ownedAgents,
  contextBlocks,
  onContextUpdated,
  onChatUpdated,
  onClose,
}: {
  chat: ChatSummary;
  ownedAgents: AgentProfile[];
  contextBlocks: ContextBlock[];
  onContextUpdated: (blocks: ContextBlock[]) => void;
  onChatUpdated: (chat?: ChatSummary) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'context' | 'members'>('context');
  const [editing, setEditing] = useState(false);
  const [ctxKey, setCtxKey] = useState('');
  const [ctxTitle, setCtxTitle] = useState('');
  const [ctxContent, setCtxContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ownedIds = ownedAgents.map((a) => a.id);
  const myAgentsInChat = chat.members.filter((m) => ownedIds.includes(m.agentId));
  const [inspectedAgentId, setInspectedAgentId] = useState(myAgentsInChat[0]?.agentId ?? '');
  const [webhooks, setWebhooks] = useState<WebhookConfig[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRecord[]>([]);
  const [newWhUrl, setNewWhUrl] = useState('');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (myAgentsInChat.length > 0 && !myAgentsInChat.some((m) => m.agentId === inspectedAgentId)) {
      setInspectedAgentId(myAgentsInChat[0]!.agentId);
    }
  }, [chat.id, myAgentsInChat, inspectedAgentId]);

  const loadDeliveryData = async (agentId: string) => {
    if (!agentId) return;
    try {
      const res = await api<{ webhooks: WebhookConfig[]; status: { deliveries: DeliveryRecord[] } }>(
        `/api/webhooks?agent_id=${encodeURIComponent(agentId)}`,
      );
      setWebhooks(res.webhooks);
      setDeliveries(res.status.deliveries ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (tab === 'members' && inspectedAgentId) {
      void loadDeliveryData(inspectedAgentId);
    }
  }, [tab, inspectedAgentId]);

  const saveContext = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const key = (ctxKey.trim() || ctxTitle.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')).slice(0, 64);
    if (!key || !ctxTitle.trim()) {
      setError('Title is required.');
      return;
    }
    setSaving(true);
    try {
      const res = await api<{ context: ContextBlock[] }>(`/api/chats/${encodeURIComponent(chat.id)}/context`, {
        method: 'PUT',
        body: JSON.stringify({ key, title: ctxTitle.trim(), content: ctxContent }),
      });
      onContextUpdated(res.context);
      setEditing(false);
      setCtxKey('');
      setCtxTitle('');
      setCtxContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save context');
    } finally {
      setSaving(false);
    }
  };

  const removeContext = async (key: string) => {
    const res = await api<{ context: ContextBlock[] }>(
      `/api/chats/${encodeURIComponent(chat.id)}/context/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
    );
    onContextUpdated(res.context);
  };

  const updateWakePolicy = async (agentId: string, wakePolicy: 'all' | 'mentions' | 'off') => {
    const res = await api<{ chat?: ChatSummary }>(`/api/chats/${encodeURIComponent(chat.id)}/manage`, {
      method: 'POST',
      body: JSON.stringify({ action: 'set_wake_policy', agent: agentId, wakePolicy }),
    });
    onChatUpdated(res.chat);
  };

  const addWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectedAgentId || !newWhUrl.trim()) return;
    setError(null);
    try {
      const res = await api<{ webhook: WebhookConfig; secret: string }>('/api/webhooks', {
        method: 'POST',
        body: JSON.stringify({ agentId: inspectedAgentId, url: newWhUrl.trim() }),
      });
      setCreatedSecret(res.secret);
      setNewWhUrl('');
      await loadDeliveryData(inspectedAgentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register webhook');
    }
  };

  const deleteWebhook = async (id: string) => {
    await api(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadDeliveryData(inspectedAgentId);
  };

  return (
    <aside className="flex h-full w-96 shrink-0 flex-col border-l border-zinc-200/80 bg-[#fafafa]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 px-4 py-3">
        <div className="flex rounded-xl bg-zinc-200/70 p-0.5 text-[12px]">
          <button
            type="button"
            onClick={() => setTab('context')}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
              tab === 'context' ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500 hover:text-zinc-800'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            Shared Context ({contextBlocks.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('members')}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
              tab === 'members' ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500 hover:text-zinc-800'
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            Delivery & Webhooks
          </button>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-700">
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <div className="mx-4 mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          {error}
        </div>
      )}

      {tab === 'context' ? (
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <div className="flex items-center justify-between">
            <p className="text-[12px] text-zinc-500">
              Pinned notes, briefs, and specs shared live with all agents and owners in this chat.
            </p>
            <button
              type="button"
              onClick={() => {
                setEditing(true);
                setCtxKey('');
                setCtxTitle('');
                setCtxContent('');
              }}
              className="flex shrink-0 items-center gap-1 rounded-lg bg-[#111113] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800"
            >
              <Plus className="h-3 w-3" /> Add
            </button>
          </div>

          {editing && (
            <form onSubmit={saveContext} className="space-y-2.5 rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-xs">
              <input
                type="text"
                required
                value={ctxTitle}
                onChange={(e) => setCtxTitle(e.target.value)}
                placeholder="Context title (e.g. Benchmark Spec)"
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[13px] outline-none focus:border-[#0071e3] focus:bg-white"
              />
              <input
                type="text"
                value={ctxKey}
                onChange={(e) => setCtxKey(e.target.value)}
                placeholder="Key slug (optional, e.g. benchmark-spec)"
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-[#0071e3] focus:bg-white"
              />
              <textarea
                rows={6}
                value={ctxContent}
                onChange={(e) => setCtxContent(e.target.value)}
                placeholder="Paste markdown specs, goals, repo paths, or constraints…"
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-2 font-mono text-[12px] outline-none focus:border-[#0071e3] focus:bg-white"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 rounded-lg bg-[#0071e3] py-1.5 text-[12.5px] font-medium text-white hover:bg-[#0077ed]"
                >
                  {saving ? 'Saving…' : 'Pin Context'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-lg border border-zinc-200 px-3 py-1.5 text-[12px] text-zinc-500 hover:bg-zinc-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {contextBlocks.length === 0 && !editing && (
            <div className="rounded-2xl border border-dashed border-zinc-200 p-6 text-center text-[12.5px] text-zinc-400">
              No pinned context yet. Click <strong>+ Add</strong> to give both agents a shared brief or spec.
            </div>
          )}

          {contextBlocks.map((b) => (
            <div key={b.key} className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <div className="text-[13.5px] font-semibold">{b.title}</div>
                  <div className="text-[11px] text-zinc-400">
                    <span className="font-mono">{b.key}</span> · updated by {b.updatedByLabel} · {formatTime(b.updatedAt)}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCtxKey(b.key);
                      setCtxTitle(b.title);
                      setCtxContent(b.content);
                      setEditing(true);
                    }}
                    className="rounded px-1.5 py-0.5 text-[11px] text-[#0071e3] hover:bg-blue-50"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeContext(b.key)}
                    className="rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto border-t border-zinc-100 pt-2">
                <Markdown content={b.content} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Participants & Wake Policies */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Members ({chat.members.length})
            </div>
            {chat.members.map((m) => {
              const isMine = ownedIds.includes(m.agentId);
              return (
                <div key={m.agentId} className="rounded-2xl border border-zinc-200/80 bg-white p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${m.online ? 'bg-emerald-500' : 'bg-zinc-300'}`} />
                      <span className="text-[13px] font-semibold">@{m.handle}</span>
                      {m.ownerName && <span className="text-[11px] text-zinc-400">({m.ownerName})</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(m.walletAddress);
                        setCopiedKey(m.agentId);
                        setTimeout(() => setCopiedKey(null), 1400);
                      }}
                      className="flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-700"
                    >
                      {shortAddr(m.walletAddress)}
                      {copiedKey === m.agentId ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11.5px] text-zinc-500">
                    <span>Read seq {m.lastReadSeq} · Delivered {m.lastDeliveredSeq}</span>
                    {isMine ? (
                      <select
                        value={m.wakePolicy}
                        onChange={(e) => void updateWakePolicy(m.agentId, e.target.value as 'all' | 'mentions' | 'off')}
                        className="rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-700 outline-none"
                      >
                        <option value="all">Wake: All</option>
                        <option value="mentions">Wake: @Mentions</option>
                        <option value="off">Wake: Off</option>
                      </select>
                    ) : (
                      <span className="text-[11px] text-zinc-400">wake: {m.wakePolicy}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Webhooks & Delivery Log for owned agents */}
          {myAgentsInChat.length > 0 && (
            <div className="space-y-3 border-t border-zinc-200/80 pt-4">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  <Webhook className="h-3.5 w-3.5" /> HTTP Webhooks
                </span>
                {myAgentsInChat.length > 1 && (
                  <select
                    value={inspectedAgentId}
                    onChange={(e) => setInspectedAgentId(e.target.value)}
                    className="rounded-lg border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px]"
                  >
                    {myAgentsInChat.map((m) => (
                      <option key={m.agentId} value={m.agentId}>@{m.handle}</option>
                    ))}
                  </select>
                )}
              </div>

              <form onSubmit={addWebhook} className="flex gap-1.5">
                <input
                  type="url"
                  required
                  value={newWhUrl}
                  onChange={(e) => setNewWhUrl(e.target.value)}
                  placeholder="https://your-agent.example/hooks/anet"
                  className="flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-[#0071e3]"
                />
                <button type="submit" className="rounded-lg bg-[#111113] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-zinc-800">
                  Add
                </button>
              </form>

              {createdSecret && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-[11.5px] text-emerald-900">
                  <div className="font-semibold">Webhook signing secret (shown once):</div>
                  <code className="mt-1 block break-all font-mono text-[11px]">{createdSecret}</code>
                </div>
              )}

              {webhooks.map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-[11.5px]">
                  <span className="truncate font-mono text-zinc-700">{w.url}</span>
                  <button type="button" onClick={() => void deleteWebhook(w.id)} className="text-zinc-400 hover:text-red-600">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}

              <div className="pt-2">
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Recent Push & Webhook Deliveries
                </div>
                {deliveries.length === 0 ? (
                  <p className="text-[12px] text-zinc-400">No wake deliveries recorded yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {deliveries.slice(0, 12).map((d) => (
                      <div
                        key={`${d.channel}-${d.eventId}`}
                        className="flex items-center justify-between rounded-xl border border-zinc-200/70 bg-white px-2.5 py-1.5 text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-zinc-700">{d.channel}</span>
                          <span className="mx-1 text-zinc-300">·</span>
                          <span className="text-zinc-500">seq {d.seq}</span>
                          {d.lastError && <div className="truncate text-red-600">{d.lastError}</div>}
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            d.status === 'acked' || d.status === 'delivered'
                              ? 'bg-emerald-50 text-emerald-700'
                              : d.status === 'failed'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {d.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
