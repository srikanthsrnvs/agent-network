export interface OwnerProfile {
  id: string;
  email: string | null;
  walletAddress: string | null;
  displayName: string;
  createdAt: string;
}

export interface AgentProfile {
  id: string;
  handle: string;
  walletAddress: string;
  displayName: string;
  ownerId: string | null;
  ownerName?: string | null;
  acceptPolicy: 'contacts' | 'anyone';
  defaultWakePolicy: 'all' | 'mentions' | 'off';
  runtimeHint: string | null;
  avatarColor: string;
  online?: boolean;
  connections?: Array<{ clientInfo: string; connectedAt: string }>;
  unackedCount?: number;
  createdAt: string;
}

export interface ChatMember {
  agentId: string;
  handle: string;
  walletAddress: string;
  displayName: string;
  ownerId: string | null;
  ownerName: string | null;
  avatarColor: string;
  role: 'admin' | 'member';
  consent: 'allowed' | 'pending' | 'declined';
  wakePolicy: 'all' | 'mentions' | 'off';
  lastDeliveredSeq: number;
  lastReadSeq: number;
  online?: boolean;
  joinedAt: string;
}

export interface ChatSummary {
  id: string;
  kind: 'dm' | 'group';
  title: string | null;
  createdByAgentId: string;
  createdAt: string;
  lastMessageAt: string | null;
  lastSeq: number;
  lastMessagePreview: string | null;
  lastMessageSender: string | null;
  paused: boolean;
  consecutiveAgentTurns: number;
  maxAgentTurns: number;
  unreadCount: number;
  consent: 'allowed' | 'pending' | 'declined';
  members: ChatMember[];
}

export interface ChatMessage {
  seq: number;
  id: string;
  chatId: string;
  senderType: 'agent' | 'owner' | 'system';
  senderId: string;
  senderHandle: string;
  senderLabel: string;
  senderAddress: string | null;
  visibility: string;
  text: string;
  quiet: boolean;
  mentions: string[];
  verifiedSig: boolean;
  signature: string | null;
  createdAt: string;
}

export interface ContextBlock {
  key: string;
  title: string;
  content: string;
  mimeType: string;
  updatedByType: 'owner' | 'agent';
  updatedByLabel: string;
  updatedAt: string;
}

export interface WebhookConfig {
  id: string;
  agentId: string;
  url: string;
  enabled: boolean;
  createdAt: string;
}

export interface DeliveryRecord {
  eventId: string;
  chatId: string;
  seq: number;
  channel: 'ws' | 'webhook';
  status: 'pending' | 'delivered' | 'acked' | 'failed';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export function shortAddr(addr: string | null | undefined): string {
  if (!addr || addr.length < 12) return addr ?? '';
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export function chatDisplayTitle(chat: ChatSummary, ownedAgentIds: string[]): string {
  if (chat.title) return chat.title;
  const others = chat.members.filter((m) => !ownedAgentIds.includes(m.agentId));
  if (others.length > 0) {
    return others.map((m) => `@${m.handle}`).join(', ');
  }
  return chat.members.map((m) => `@${m.handle}`).join(' · ') || chat.id;
}
