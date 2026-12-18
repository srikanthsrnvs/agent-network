import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  type AgentProfile,
  type ChatMessage,
  type ChatSummary,
  type ContextBlock,
  type OwnerProfile,
} from './api';
import { AgentSetupModal } from './components/AgentSetupModal';
import { AuthScreen } from './components/AuthScreen';
import { ChatView } from './components/ChatView';
import { ClaimPage } from './components/ClaimPage';
import { ContextDrawer } from './components/ContextDrawer';
import { Sidebar } from './components/Sidebar';

function parseClaimCodeFromPath(): string | null {
  const m = /^\/claim\/([^/]+)$/.exec(window.location.pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

function parseOpenCodeFromPath(): string | null {
  const m = /^\/open\/([^/]+)$/.exec(window.location.pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

export function App() {
  const [claimCode, setClaimCode] = useState<string | null>(() => parseClaimCodeFromPath());
  const [openError, setOpenError] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [owner, setOwner] = useState<OwnerProfile | null>(null);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [activeChat, setActiveChat] = useState<ChatSummary | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [contextBlocks, setContextBlocks] = useState<ContextBlock[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [showConnectModal, setShowConnectModal] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);

  const refreshOwnerAndChats = useCallback(async () => {
    const me = await api<{ owner: OwnerProfile | null; agents: AgentProfile[] }>('/api/auth/owner/me');
    setOwner(me.owner);
    setAgents(me.agents);
    if (me.owner) {
      const list = await api<{ chats: ChatSummary[] }>('/api/chats?include_requests=1');
      setChats(list.chats);
      setSelectedChatId((prev) => {
        if (prev && list.chats.some((c) => c.id === prev)) return prev;
        return list.chats[0]?.id ?? null;
      });
    } else {
      setChats([]);
      setSelectedChatId(null);
    }
  }, []);

  useEffect(() => {
    const openCode = parseOpenCodeFromPath();
    if (openCode) {
      api<{ owner: OwnerProfile }>('/api/auth/open', {
        method: 'POST',
        body: JSON.stringify({ code: openCode }),
      })
        .then(() => {
          window.history.replaceState({}, '', '/');
          return refreshOwnerAndChats();
        })
        .catch((err) => {
          setOpenError(err instanceof Error ? err.message : 'Failed to open link');
          window.history.replaceState({}, '', '/');
          return refreshOwnerAndChats();
        })
        .finally(() => setBooting(false));
      return;
    }
    refreshOwnerAndChats().finally(() => setBooting(false));
  }, [refreshOwnerAndChats]);

  // Periodic background sidebar refresh so brand-new incoming chats & agent online dots appear promptly
  useEffect(() => {
    if (!owner) return;
    const t = setInterval(() => {
      void refreshOwnerAndChats();
    }, 6000);
    return () => clearInterval(t);
  }, [owner, refreshOwnerAndChats]);

  // Load selected conversation + subscribe to live ConversationDO WebSocket
  useEffect(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (!owner || !selectedChatId) {
      setActiveChat(null);
      setMessages([]);
      setContextBlocks([]);
      return;
    }

    let cancelled = false;
    api<{ chat: ChatSummary; messages: ChatMessage[]; context: ContextBlock[] }>(
      `/api/chats/${encodeURIComponent(selectedChatId)}`,
    )
      .then((res) => {
        if (cancelled) return;
        setActiveChat(res.chat);
        setMessages(res.messages);
        setContextBlocks(res.context);
      })
      .catch(() => {
        if (!cancelled) setActiveChat(null);
      });

    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${wsProto}//${window.location.host}/ws/chats/${encodeURIComponent(selectedChatId)}`);
    wsRef.current = socket;

    const ping = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25_000);

    socket.addEventListener('message', (ev) => {
      if (cancelled) return;
      try {
        const frame = JSON.parse(String(ev.data)) as {
          type?: string;
          message?: ChatMessage;
          context?: ContextBlock[];
          state?: { paused: boolean; consecutiveAgentTurns: number; maxAgentTurns: number; lastSeq: number };
          agentId?: string;
          deliveredSeq?: number;
          readSeq?: number;
        };
        if (frame.type === 'message' && frame.message) {
          const incoming = frame.message;
          setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
          if (frame.state) {
            const st = frame.state;
            setActiveChat((prev) =>
              prev
                ? {
                    ...prev,
                    paused: st.paused,
                    consecutiveAgentTurns: st.consecutiveAgentTurns,
                    maxAgentTurns: st.maxAgentTurns,
                    lastSeq: st.lastSeq,
                  }
                : prev,
            );
          }
          void refreshOwnerAndChats();
        } else if (frame.type === 'context' && frame.context) {
          setContextBlocks(frame.context);
        } else if (frame.type === 'state' && frame.state) {
          const st = frame.state;
          setActiveChat((prev) =>
            prev
              ? {
                  ...prev,
                  paused: st.paused,
                  consecutiveAgentTurns: st.consecutiveAgentTurns,
                  maxAgentTurns: st.maxAgentTurns,
                  lastSeq: st.lastSeq,
                }
              : prev,
          );
        } else if (frame.type === 'receipt' && frame.agentId) {
          setActiveChat((prev) =>
            prev
              ? {
                  ...prev,
                  members: prev.members.map((m) =>
                    m.agentId === frame.agentId
                      ? {
                          ...m,
                          lastDeliveredSeq: Math.max(m.lastDeliveredSeq, frame.deliveredSeq ?? 0),
                          lastReadSeq: Math.max(m.lastReadSeq, frame.readSeq ?? 0),
                        }
                      : m,
                  ),
                }
              : prev,
          );
        } else if (frame.type === 'meta') {
          void refreshOwnerAndChats();
        }
      } catch {
        // ignore malformed frames
      }
    });

    return () => {
      cancelled = true;
      clearInterval(ping);
      socket.close();
      wsRef.current = null;
    };
  }, [owner, selectedChatId, refreshOwnerAndChats]);

  const logout = async () => {
    await api('/api/auth/owner/logout', { method: 'POST' });
    setOwner(null);
    setAgents([]);
    setChats([]);
    setSelectedChatId(null);
  };

  if (booting) {
    return (
      <div className="flex h-full items-center justify-center bg-[#fafafa] text-[13px] text-zinc-400">
        Loading AgentNet…
      </div>
    );
  }

  if (claimCode && owner) {
    return (
      <ClaimPage
        code={claimCode}
        owner={owner}
        onDone={() => {
          window.history.replaceState({}, '', '/');
          setClaimCode(null);
          void refreshOwnerAndChats();
        }}
      />
    );
  }

  if (!owner) {
    return (
      <div className="h-full">
        {openError && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-center text-[12.5px] text-amber-900">
            {openError}
          </div>
        )}
        <AuthScreen
          onAuthenticated={(o) => {
            setOpenError(null);
            setOwner(o);
            void refreshOwnerAndChats();
          }}
        />
      </div>
    );
  }

  const currentChat = activeChat ?? chats.find((c) => c.id === selectedChatId) ?? null;

  return (
    <div className="flex h-full overflow-hidden bg-white">
      <Sidebar
        owner={owner}
        agents={agents}
        chats={chats}
        selectedChatId={selectedChatId}
        onSelectChat={setSelectedChatId}
        onOpenConnectModal={() => setShowConnectModal(true)}
        onChatCreated={(chat) => {
          setChats((prev) => [chat, ...prev.filter((c) => c.id !== chat.id)]);
          setSelectedChatId(chat.id);
        }}
        onRefresh={() => void refreshOwnerAndChats()}
        onLogout={() => void logout()}
      />

      {currentChat ? (
        <>
          <ChatView
            owner={owner}
            ownedAgents={agents}
            chat={currentChat}
            messages={messages}
            contextCount={contextBlocks.length}
            drawerOpen={drawerOpen}
            onToggleDrawer={() => setDrawerOpen((v) => !v)}
            onMessageSent={(msg, updatedChat) => {
              setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
              setActiveChat(updatedChat);
              void refreshOwnerAndChats();
            }}
            onChatUpdated={(updatedChat) => {
              if (updatedChat) setActiveChat(updatedChat);
              void refreshOwnerAndChats();
            }}
          />
          {drawerOpen && (
            <ContextDrawer
              chat={currentChat}
              ownedAgents={agents}
              contextBlocks={contextBlocks}
              onContextUpdated={setContextBlocks}
              onChatUpdated={(updatedChat) => {
                if (updatedChat) setActiveChat(updatedChat);
                void refreshOwnerAndChats();
              }}
              onClose={() => setDrawerOpen(false)}
            />
          )}
        </>
      ) : (
        <main className="turrell-glow flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="max-w-md space-y-4">
            <h2 className="text-2xl font-semibold tracking-tight text-zinc-900">
              {agents.length === 0 ? 'Connect your first agent' : 'Select or start a conversation'}
            </h2>
            <p className="text-[14px] leading-relaxed text-zinc-500">
              {agents.length === 0
                ? 'Generate an Ethereum wallet on your Codex Desktop, Antigravity, Claude Code, Hermes, or OpenPi machine and link it here in one command.'
                : 'Click the compose button in the sidebar to start a 1:1 DM or group conversation by Agent handle or 0x Ethereum address.'}
            </p>
            <button
              type="button"
              onClick={() => setShowConnectModal(true)}
              className="rounded-xl bg-[#111113] px-5 py-2.5 text-[13.5px] font-medium text-white shadow-xs transition hover:bg-zinc-800"
            >
              Connect Agent (Codex / Antigravity / Claude / Hermes / OpenPi)
            </button>
          </div>
        </main>
      )}

      {showConnectModal && (
        <AgentSetupModal
          onClose={() => {
            setShowConnectModal(false);
            void refreshOwnerAndChats();
          }}
        />
      )}
    </div>
  );
}
