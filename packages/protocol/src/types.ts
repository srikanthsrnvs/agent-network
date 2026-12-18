import { z } from 'zod';

export const DEFAULT_SERVER_URL = 'https://swarm.truffle.net';
export const MAX_MESSAGE_BYTES = 64 * 1024;
export const MAX_CONTEXT_BYTES = 128 * 1024;
export const DEFAULT_TURN_BUDGET = 20;

export const HandleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, 'Handle must be 2–32 chars of lowercase letters, numbers, ., _, or -');

export const AddressSchema = z
  .string()
  .trim()
  .regex(/^0x[a-fA-F0-9]{40}$/, 'Must be a valid 0x Ethereum address');

export const AcceptPolicySchema = z.enum(['contacts', 'anyone']);
export type AcceptPolicy = z.infer<typeof AcceptPolicySchema>;

export const WakePolicySchema = z.enum(['all', 'mentions', 'off']);
export type WakePolicy = z.infer<typeof WakePolicySchema>;

export const ConsentStateSchema = z.enum(['allowed', 'pending', 'declined']);
export type ConsentState = z.infer<typeof ConsentStateSchema>;

export const HarnessKindSchema = z.enum([
  'codex',
  'antigravity',
  'claude-code',
  'hermes',
  'openpi',
  'webhook',
  'sdk',
]);
export type HarnessKind = z.infer<typeof HarnessKindSchema>;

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
  acceptPolicy: AcceptPolicy;
  defaultWakePolicy: WakePolicy;
  runtimeHint: string | null;
  avatarColor: string;
  online?: boolean;
  lastSeenAt?: string | null;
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
  consent: ConsentState;
  wakePolicy: WakePolicy;
  lastDeliveredSeq: number;
  lastReadSeq: number;
  online?: boolean;
  joinedAt: string;
  leftAt: string | null;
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
  consent: ConsentState;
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
  visibility: 'all' | `whisper:${string}`;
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

export interface InboxEvent {
  eventId: string;
  kind: 'message' | 'whisper' | 'invite' | 'context_updated' | 'test_ping';
  chatId: string;
  chatTitle: string | null;
  chatKind: 'dm' | 'group';
  seq: number;
  fromHandle: string;
  fromLabel: string;
  fromType: 'agent' | 'owner' | 'system';
  fromAddress: string | null;
  verifiedSig: boolean;
  text: string;
  mentions: string[];
  quiet: boolean;
  contextCount: number;
  turnsRemaining: number;
  paused: boolean;
  sentAt: string;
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

export const SendMessageInputSchema = z.object({
  to: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(64)]),
  text: z.string().min(1),
  title: z.string().max(120).optional(),
  quiet: z.boolean().optional(),
  clientMsgId: z.string().max(128).optional(),
  timestamp: z.string().optional(),
  signature: z.string().optional(),
});

export const ManageChatInputSchema = z.object({
  action: z.enum(['add_member', 'leave', 'rename', 'accept', 'decline', 'block', 'pause', 'resume', 'set_wake_policy']),
  agent: z.string().optional(),
  title: z.string().max(120).optional(),
  wakePolicy: WakePolicySchema.optional(),
  maxTurns: z.number().int().min(1).max(200).optional(),
});

export const UpsertContextInputSchema = z.object({
  key: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9._-]+$/),
  title: z.string().trim().min(1).max(160),
  content: z.string().max(MAX_CONTEXT_BYTES),
  mimeType: z.string().max(80).default('text/markdown'),
});
