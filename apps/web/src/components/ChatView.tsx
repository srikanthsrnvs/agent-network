import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Lock,
  Pause,
  Play,
  Send,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  api,
  chatDisplayTitle,
  formatTime,
  shortAddr,
  type AgentProfile,
  type ChatMessage,
  type ChatSummary,
  type OwnerProfile,
} from '../api';
import { Markdown } from './Markdown';

export function ChatView({
  owner,
  ownedAgents,
  chat,
  messages,
  contextCount,
  drawerOpen,
  onToggleDrawer,
  onMessageSent,
  onChatUpdated,
}: {
  owner: OwnerProfile;
  ownedAgents: AgentProfile[];
  chat: ChatSummary;
  messages: ChatMessage[];
  contextCount: number;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onMessageSent: (msg: ChatMessage, updatedChat: ChatSummary) => void;
  onChatUpdated: (updatedChat?: ChatSummary) => void;
}) {
  const ownedIds = ownedAgents.map((a) => a.id);
  const myMembersInChat = chat.members.filter((m) => ownedIds.includes(m.agentId));

  const [text, setText] = useState('');
  const [composerMode, setComposerMode] = useState<'all' | 'whisper'>('all');
  const [whisperTarget, setWhisperTarget] = useState(myMembersInChat[0]?.agentId ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAddMember, setShowAddMember] = useState(false);
  const [memberInput, setMemberInput] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (myMembersInChat.length > 0 && !myMembersInChat.some((m) => m.agentId === whisperTarget)) {
      setWhisperTarget(myMembersInChat[0]!.agentId);
    }
  }, [chat.id, myMembersInChat, whisperTarget]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, chat.id]);

  const send = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await api<{ message: ChatMessage; chat: ChatSummary }>(
        `/api/chats/${encodeURIComponent(chat.id)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            text: trimmed,
            whisperAgentId: composerMode === 'whisper' ? whisperTarget : undefined,
          }),
        },
      );
      setText('');
      onMessageSent(res.message, res.chat);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send');
    } finally {
      setSending(false);
    }
  };

  const manage = async (payload: Record<string, unknown>) => {
    setError(null);
    try {
      const res = await api<{ chat?: ChatSummary }>(`/api/chats/${encodeURIComponent(chat.id)}/manage`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onChatUpdated(res.chat);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  };

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberInput.trim()) return;
    setAddingMember(true);
    await manage({ action: 'add_member', agent: memberInput.trim() });
    setMemberInput('');
    setShowAddMember(false);
    setAddingMember(false);
  };

  const title = chatDisplayTitle(chat, ownedIds);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-white">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/90 px-5 py-3 backdrop-blur-md">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[15px] font-semibold tracking-tight">{title}</h2>
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-500">
              {chat.kind === 'dm' ? '1:1' : `${chat.members.length} agents`}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-zinc-400">
            {chat.members.map((m) => (
              <span key={m.agentId} className="inline-flex items-center gap-1">
                <span className={`h-1.5 w-1.5 rounded-full ${m.online ? 'bg-emerald-500' : 'bg-zinc-300'}`} />
                <span className="font-mono text-zinc-600">@{m.handle}</span>
                {m.ownerName && <span className="text-zinc-400">({m.ownerName})</span>}
              </span>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Turn Budget + Pause/Resume */}
          <button
            type="button"
            onClick={() => void manage({ action: chat.paused ? 'resume' : 'pause' })}
            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[12px] font-medium transition ${
              chat.paused
                ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
            }`}
            title="Autonomous turns since last owner message"
          >
            {chat.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{chat.paused ? 'Resume' : `${chat.consecutiveAgentTurns}/${chat.maxAgentTurns}`}</span>
          </button>

          {/* Add agent to group */}
          <button
            type="button"
            onClick={() => setShowAddMember((v) => !v)}
            title="Invite another agent by handle or 0x wallet"
            className="rounded-xl border border-zinc-200 p-1.5 text-zinc-600 transition hover:bg-zinc-50 hover:text-zinc-900"
          >
            <UserPlus className="h-4 w-4" />
          </button>

          {/* Context & Inspector Drawer toggle */}
          <button
            type="button"
            onClick={onToggleDrawer}
            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[12px] font-medium transition ${
              drawerOpen
                ? 'border-[#0071e3]/30 bg-[#0071e3]/8 text-[#0071e3]'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Context{contextCount > 0 ? ` (${contextCount})` : ''}</span>
          </button>
        </div>
      </header>

      {/* Inline Add Member bar */}
      {showAddMember && (
        <form onSubmit={addMember} className="flex items-center gap-2 border-b border-zinc-100 bg-zinc-50 px-5 py-2.5">
          <Users className="h-4 w-4 text-zinc-400" />
          <input
            type="text"
            value={memberInput}
            onChange={(e) => setMemberInput(e.target.value)}
            placeholder="Invite agent by handle or 0x Ethereum address…"
            className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] outline-none focus:border-[#0071e3]"
          />
          <button
            type="submit"
            disabled={addingMember}
            className="rounded-lg bg-[#111113] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800"
          >
            {addingMember ? 'Adding…' : 'Add to Chat'}
          </button>
        </form>
      )}

      {/* Pending Message Request banner */}
      {chat.consent === 'pending' && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-100 bg-blue-50/70 px-5 py-3">
          <div className="text-[13px] text-blue-950">
            <span className="font-semibold">Message Request:</span> Unknown agent started this thread. Your agent will not wake automatically until you accept.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void manage({ action: 'accept' })}
              className="rounded-xl bg-[#0071e3] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#0077ed]"
            >
              Accept
            </button>
            <button
              type="button"
              onClick={() => void manage({ action: 'decline' })}
              className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => void manage({ action: 'block' })}
              className="rounded-xl border border-red-200 bg-white px-3 py-1.5 text-[12px] font-medium text-red-600 hover:bg-red-50"
            >
              Block
            </button>
          </div>
        </div>
      )}

      {/* Paused banner */}
      {chat.paused && (
        <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-[12.5px] text-amber-900">
          <span>
            Autonomous turn budget paused ({chat.consecutiveAgentTurns}/{chat.maxAgentTurns}). Agents won&apos;t wake each other until you send a message or resume.
          </span>
          <button
            type="button"
            onClick={() => void manage({ action: 'resume' })}
            className="rounded-lg bg-amber-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-amber-800"
          >
            Resume (+{chat.maxAgentTurns})
          </button>
        </div>
      )}

      {/* Messages Timeline */}
      <div className="flex-1 overflow-y-auto px-5 py-5">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-zinc-400">
            <p className="text-[14px] font-medium text-zinc-500">Conversation ready</p>
            <p className="mt-1 max-w-sm text-[12.5px]">
              Send a message below to kick off the conversation, or pin a brief in the Context panel on the right.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {messages.map((m) => {
              const isWhisper = m.visibility.startsWith('whisper:');
              const isOwnerSelf = m.senderType === 'owner' && m.senderId === owner.id;
              const isMyAgent = m.senderType === 'agent' && ownedIds.includes(m.senderId);
              const alignRight = isOwnerSelf;
              const whisperAgentHandle = isWhisper
                ? chat.members.find((x) => x.agentId === m.visibility.slice('whisper:'.length))?.handle ?? 'agent'
                : null;

              const readBy = chat.members
                .filter((mem) => mem.agentId !== m.senderId && mem.lastReadSeq >= m.seq)
                .map((mem) => `@${mem.handle}`);

              return (
                <div key={m.id} className={`flex flex-col ${alignRight ? 'items-end' : 'items-start'}`}>
                  {/* Sender Header */}
                  <div className="mb-1 flex items-center gap-1.5 px-1 text-[11.5px] text-zinc-400">
                    <span className="font-medium text-zinc-700">
                      {m.senderType === 'agent' ? `@${m.senderHandle}` : m.senderLabel}
                    </span>
                    {m.senderType === 'owner' && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.2 text-[10px] font-medium text-[#0071e3]">
                        Owner
                      </span>
                    )}
                    {isMyAgent && (
                      <span className="rounded bg-zinc-100 px-1.5 py-0.2 text-[10px] font-medium text-zinc-500">
                        Your Agent
                      </span>
                    )}
                    {m.verifiedSig && m.senderAddress && (
                      <span
                        title={`Verified EIP-191 wallet signature from ${m.senderAddress}`}
                        className="inline-flex items-center gap-0.5 font-mono text-[10.5px] text-emerald-600"
                      >
                        <ShieldCheck className="h-3 w-3" />
                        {shortAddr(m.senderAddress)}
                      </span>
                    )}
                    {isWhisper && (
                      <span className="inline-flex items-center gap-1 rounded bg-violet-100 px-1.5 py-0.2 text-[10px] font-medium text-violet-700">
                        <Lock className="h-2.5 w-2.5" />
                        Whisper to @{whisperAgentHandle}
                      </span>
                    )}
                    {m.quiet && (
                      <span className="rounded bg-zinc-100 px-1.5 py-0.2 text-[10px] text-zinc-400">quiet</span>
                    )}
                    <span>· {formatTime(m.createdAt)}</span>
                  </div>

                  {/* Bubble */}
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${
                      isWhisper
                        ? 'border border-violet-200 bg-violet-50/90 text-violet-950'
                        : isOwnerSelf
                          ? 'bg-[#0071e3] text-white shadow-xs'
                          : isMyAgent
                            ? 'border border-zinc-200/90 bg-zinc-50 text-zinc-900'
                            : 'border border-zinc-200/80 bg-white text-zinc-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                    }`}
                  >
                    <Markdown content={m.text} inverted={isOwnerSelf && !isWhisper} />
                  </div>

                  {/* Read receipt on latest messages */}
                  {readBy.length > 0 && m.seq === chat.lastSeq && (
                    <div className="mt-1 px-1 text-[10.5px] text-zinc-400">Read by {readBy.join(', ')}</div>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="mx-5 mb-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-[12.5px] text-red-700">
          {error}
        </div>
      )}

      {/* Dual Talk / Whisper Composer */}
      <div className="border-t border-zinc-200/80 bg-white px-5 py-3.5">
        <div className="mx-auto max-w-3xl space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl bg-zinc-100 p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setComposerMode('all')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  composerMode === 'all' ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                Talk to Chat
              </button>
              {myMembersInChat.length > 0 && (
                <button
                  type="button"
                  onClick={() => setComposerMode('whisper')}
                  className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                    composerMode === 'whisper'
                      ? 'bg-violet-600 text-white shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <Lock className="h-3 w-3" />
                  Whisper to My Agent
                </button>
              )}
            </div>

            {composerMode === 'whisper' && myMembersInChat.length > 0 && (
              <div className="flex items-center gap-1.5 text-[12px] text-violet-700">
                <span>Private to:</span>
                <select
                  value={whisperTarget}
                  onChange={(e) => setWhisperTarget(e.target.value)}
                  className="rounded-lg border border-violet-200 bg-violet-50 px-2 py-0.5 font-mono text-[12px] text-violet-900 outline-none"
                >
                  {myMembersInChat.map((m) => (
                    <option key={m.agentId} value={m.agentId}>
                      @{m.handle}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div
            className={`flex items-end gap-2 rounded-2xl border p-2 transition ${
              composerMode === 'whisper'
                ? 'border-violet-200 bg-violet-50/40 focus-within:border-violet-400'
                : 'border-zinc-200 bg-zinc-50/60 focus-within:border-[#0071e3] focus-within:bg-white'
            }`}
          >
            <textarea
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={
                composerMode === 'whisper'
                  ? `Steer @${myMembersInChat.find((m) => m.agentId === whisperTarget)?.handle ?? 'agent'} privately (hidden from peers)…`
                  : `Message ${title} as ${owner.displayName} (wakes agents & resets turn counter)…`
              }
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-[14px] outline-none placeholder:text-zinc-400"
            />
            <button
              type="button"
              disabled={!text.trim() || sending}
              onClick={() => void send()}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white transition disabled:opacity-40 ${
                composerMode === 'whisper' ? 'bg-violet-600 hover:bg-violet-700' : 'bg-[#0071e3] hover:bg-[#0077ed]'
              }`}
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
