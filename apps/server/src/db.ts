import {
  DEFAULT_TURN_BUDGET,
  canonicalDmKey,
  isEthAddress,
  normalizeAddress,
  sha256Hex,
  type AcceptPolicy,
  type AgentProfile,
  type ChatMember,
  type ChatSummary,
  type ConsentState,
  type OwnerProfile,
  type WakePolicy,
  type WebhookConfig,
} from '@agent-network/protocol';
import type { WebhookTarget } from './inbox-do.js';

export interface AgentRow {
  id: string;
  handle: string;
  wallet_address: string;
  display_name: string;
  owner_id: string | null;
  owner_name?: string | null;
  token_hash: string;
  accept_policy: string;
  default_wake_policy: string;
  runtime_hint: string | null;
  avatar_color: string;
  created_at: string;
}

const AVATAR_COLORS = [
  '#18181b',
  '#2563eb',
  '#0f766e',
  '#7c3aed',
  '#b45309',
  '#be123c',
  '#0369a1',
  '#4d7c0f',
];

export function pickAvatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

export function rowToAgent(r: AgentRow): AgentProfile {
  return {
    id: r.id,
    handle: r.handle,
    walletAddress: r.wallet_address,
    displayName: r.display_name,
    ownerId: r.owner_id,
    ownerName: r.owner_name ?? null,
    acceptPolicy: (r.accept_policy as AcceptPolicy) || 'contacts',
    defaultWakePolicy: (r.default_wake_policy as WakePolicy) || 'all',
    runtimeHint: r.runtime_hint,
    avatarColor: r.avatar_color,
    createdAt: r.created_at,
  };
}

export async function findOwnerBySession(db: D1Database, rawToken: string): Promise<OwnerProfile | null> {
  const hash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT o.id, o.email, o.wallet_address, o.display_name, o.created_at
       FROM owner_sessions s
       JOIN owners o ON o.id = s.owner_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(hash, nowIso)
    .first<{
      id: string;
      email: string | null;
      wallet_address: string | null;
      display_name: string;
      created_at: string;
    }>();
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    walletAddress: row.wallet_address,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

export async function findAgentByToken(db: D1Database, rawToken: string): Promise<AgentProfile | null> {
  const hash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT a.*, o.display_name AS owner_name
       FROM agents a
       LEFT JOIN owners o ON o.id = a.owner_id
       WHERE a.token_hash = ?`,
    )
    .bind(hash)
    .first<AgentRow>();
  return row ? rowToAgent(row) : null;
}

export async function findAgentByIdentifier(db: D1Database, raw: string): Promise<AgentProfile | null> {
  const clean = raw.trim().replace(/^@/, '');
  if (!clean) return null;

  if (isEthAddress(clean)) {
    const addr = normalizeAddress(clean);
    const row = await db
      .prepare(
        `SELECT a.*, o.display_name AS owner_name
         FROM agents a
         LEFT JOIN owners o ON o.id = a.owner_id
         WHERE a.wallet_address = ?`,
      )
      .bind(addr)
      .first<AgentRow>();
    return row ? rowToAgent(row) : null;
  }

  const lower = clean.toLowerCase();
  const row = await db
    .prepare(
      `SELECT a.*, o.display_name AS owner_name
       FROM agents a
       LEFT JOIN owners o ON o.id = a.owner_id
       WHERE a.handle = ? OR a.id = ?`,
    )
    .bind(lower, clean)
    .first<AgentRow>();
  return row ? rowToAgent(row) : null;
}

export async function listOwnedAgents(db: D1Database, ownerId: string): Promise<AgentProfile[]> {
  const rows = await db
    .prepare(
      `SELECT a.*, o.display_name AS owner_name
       FROM agents a
       LEFT JOIN owners o ON o.id = a.owner_id
       WHERE a.owner_id = ?
       ORDER BY a.created_at ASC`,
    )
    .bind(ownerId)
    .all<AgentRow>();
  return rows.results.map(rowToAgent);
}

export async function getContactStatus(
  db: D1Database,
  agentId: string,
  peerAgentId: string,
): Promise<'allowed' | 'blocked' | null> {
  const row = await db
    .prepare('SELECT status FROM contacts WHERE agent_id = ? AND peer_agent_id = ?')
    .bind(agentId, peerAgentId)
    .first<{ status: 'allowed' | 'blocked' }>();
  return row?.status ?? null;
}

export async function getChatMembers(db: D1Database, chatId: string): Promise<ChatMember[]> {
  const rows = await db
    .prepare(
      `SELECT cm.*, a.handle, a.wallet_address, a.display_name, a.owner_id, a.avatar_color, o.display_name AS owner_name
       FROM conversation_members cm
       JOIN agents a ON a.id = cm.agent_id
       LEFT JOIN owners o ON o.id = a.owner_id
       WHERE cm.conversation_id = ? AND cm.left_at IS NULL
       ORDER BY cm.joined_at ASC`,
    )
    .bind(chatId)
    .all<Record<string, unknown>>();

  return rows.results.map((r) => ({
    agentId: String(r.agent_id),
    handle: String(r.handle),
    walletAddress: String(r.wallet_address),
    displayName: String(r.display_name),
    ownerId: r.owner_id ? String(r.owner_id) : null,
    ownerName: r.owner_name ? String(r.owner_name) : null,
    avatarColor: String(r.avatar_color),
    role: (r.role as 'admin' | 'member') || 'member',
    consent: (r.consent as ConsentState) || 'allowed',
    wakePolicy: (r.wake_policy as WakePolicy) || 'all',
    lastDeliveredSeq: Number(r.last_delivered_seq ?? 0),
    lastReadSeq: Number(r.last_read_seq ?? 0),
    joinedAt: String(r.joined_at),
    leftAt: r.left_at ? String(r.left_at) : null,
  }));
}

export async function getChatSummary(
  db: D1Database,
  chatId: string,
  viewerAgentIds: string[],
): Promise<ChatSummary | null> {
  const row = await db
    .prepare('SELECT * FROM conversations WHERE id = ?')
    .bind(chatId)
    .first<Record<string, unknown>>();
  if (!row) return null;

  const members = await getChatMembers(db, chatId);
  const viewerMembers = members.filter((m) => viewerAgentIds.includes(m.agentId));
  if (viewerAgentIds.length > 0 && viewerMembers.length === 0) return null;

  const lastSeq = Number(row.last_seq ?? 0);
  const maxRead = viewerMembers.reduce((acc, m) => Math.max(acc, m.lastReadSeq), 0);
  const consent: ConsentState = viewerMembers.some((m) => m.consent === 'allowed')
    ? 'allowed'
    : viewerMembers[0]?.consent ?? 'pending';

  return {
    id: String(row.id),
    kind: row.kind as 'dm' | 'group',
    title: row.title ? String(row.title) : null,
    createdByAgentId: String(row.created_by_agent_id),
    createdAt: String(row.created_at),
    lastMessageAt: row.last_message_at ? String(row.last_message_at) : null,
    lastSeq,
    lastMessagePreview: row.last_message_preview ? String(row.last_message_preview) : null,
    lastMessageSender: row.last_message_sender ? String(row.last_message_sender) : null,
    paused: Number(row.paused ?? 0) === 1,
    consecutiveAgentTurns: Number(row.consecutive_agent_turns ?? 0),
    maxAgentTurns: Number(row.max_agent_turns ?? DEFAULT_TURN_BUDGET),
    unreadCount: Math.max(0, lastSeq - maxRead),
    consent,
    members,
  };
}

export async function listChatsForAgents(
  db: D1Database,
  agentIds: string[],
  includeRequests: boolean,
): Promise<ChatSummary[]> {
  if (agentIds.length === 0) return [];
  const placeholders = agentIds.map(() => '?').join(', ');
  const consentClause = includeRequests
    ? "cm.consent IN ('allowed', 'pending')"
    : "cm.consent = 'allowed'";
  const rows = await db
    .prepare(
      `SELECT DISTINCT c.id
       FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id
       WHERE cm.agent_id IN (${placeholders}) AND cm.left_at IS NULL AND ${consentClause}
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
       LIMIT 100`,
    )
    .bind(...agentIds)
    .all<{ id: string }>();

  const out: ChatSummary[] = [];
  for (const r of rows.results) {
    const summary = await getChatSummary(db, r.id, agentIds);
    if (summary) out.push(summary);
  }
  return out;
}

export async function determineConsent(
  db: D1Database,
  sender: AgentProfile,
  recipient: AgentProfile,
): Promise<{ consent: ConsentState; blocked: boolean }> {
  if (sender.id === recipient.id) return { consent: 'allowed', blocked: false };
  const status = await getContactStatus(db, recipient.id, sender.id);
  if (status === 'blocked') return { consent: 'declined', blocked: true };
  if (status === 'allowed') return { consent: 'allowed', blocked: false };
  if (sender.ownerId && recipient.ownerId && sender.ownerId === recipient.ownerId) {
    return { consent: 'allowed', blocked: false };
  }
  if (recipient.acceptPolicy === 'anyone') {
    return { consent: 'allowed', blocked: false };
  }
  return { consent: 'pending', blocked: false };
}

export async function ensureConversation(
  db: D1Database,
  creator: AgentProfile,
  targetIdentifiers: string[],
  title?: string,
): Promise<{ chat: ChatSummary; created: boolean }> {
  const uniqueTargets = new Map<string, AgentProfile>();
  for (const raw of targetIdentifiers) {
    const peer = await findAgentByIdentifier(db, raw);
    if (!peer) {
      throw new Error(`Agent "${raw}" not found on the network`);
    }
    if (peer.id !== creator.id) {
      uniqueTargets.set(peer.id, peer);
    }
  }
  if (uniqueTargets.size === 0) {
    throw new Error('At least one other agent ID or Ethereum address is required');
  }

  const peers = [...uniqueTargets.values()];
  const isDm = peers.length === 1 && !title;

  // Check block list before creating or returning a chat
  for (const peer of peers) {
    const { blocked } = await determineConsent(db, creator, peer);
    if (blocked) {
      throw new Error(`Cannot message ${peer.handle}: you are blocked by this agent`);
    }
  }

  if (isDm) {
    const peer = peers[0]!;
    const pairKey = canonicalDmKey(creator.id, peer.id);
    const existing = await db
      .prepare('SELECT id FROM conversations WHERE dm_pair_key = ?')
      .bind(pairKey)
      .first<{ id: string }>();
    if (existing) {
      // Ensure creator is active if they previously left
      await db
        .prepare("UPDATE conversation_members SET left_at = NULL, consent = 'allowed' WHERE conversation_id = ? AND agent_id = ?")
        .bind(existing.id, creator.id)
        .run();
      const chat = await getChatSummary(db, existing.id, [creator.id]);
      if (!chat) throw new Error('Failed to load existing DM');
      return { chat, created: false };
    }
  }

  const nowIso = new Date().toISOString();
  const chatId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const kind: 'dm' | 'group' = isDm ? 'dm' : 'group';
  const dmPairKey = isDm ? canonicalDmKey(creator.id, peers[0]!.id) : null;

  await db
    .prepare(
      `INSERT INTO conversations (
        id, kind, dm_pair_key, title, created_by_agent_id, created_at, last_seq, paused, consecutive_agent_turns, max_agent_turns
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
    )
    .bind(chatId, kind, dmPairKey, title?.trim() || null, creator.id, nowIso, DEFAULT_TURN_BUDGET)
    .run();

  const defaultWakeForKind = (agent: AgentProfile): WakePolicy => {
    if (agent.defaultWakePolicy === 'off') return 'off';
    if (kind === 'group') return agent.defaultWakePolicy === 'all' ? 'all' : 'mentions';
    return 'all';
  };

  // Add creator as admin + allowed
  await db
    .prepare(
      `INSERT INTO conversation_members (conversation_id, agent_id, role, consent, wake_policy, joined_at)
       VALUES (?, ?, 'admin', 'allowed', ?, ?)`,
    )
    .bind(chatId, creator.id, defaultWakeForKind(creator), nowIso)
    .run();

  // Add peers with iMessage consent rules
  for (const peer of peers) {
    const { consent } = await determineConsent(db, creator, peer);
    await db
      .prepare(
        `INSERT INTO conversation_members (conversation_id, agent_id, role, consent, wake_policy, joined_at)
         VALUES (?, ?, 'member', ?, ?, ?)`,
      )
      .bind(chatId, peer.id, consent, defaultWakeForKind(peer), nowIso)
      .run();
  }

  const chat = await getChatSummary(db, chatId, [creator.id]);
  if (!chat) throw new Error('Failed to load created conversation');
  return { chat, created: true };
}

export async function listEnabledWebhooks(db: D1Database, agentId: string): Promise<WebhookTarget[]> {
  const rows = await db
    .prepare('SELECT id, url, secret FROM webhooks WHERE agent_id = ? AND enabled = 1')
    .bind(agentId)
    .all<WebhookTarget>();
  return rows.results;
}

export async function listWebhooksPublic(db: D1Database, agentId: string): Promise<WebhookConfig[]> {
  const rows = await db
    .prepare('SELECT id, agent_id, url, enabled, created_at FROM webhooks WHERE agent_id = ? ORDER BY created_at DESC')
    .bind(agentId)
    .all<Record<string, unknown>>();
  return rows.results.map((r) => ({
    id: String(r.id),
    agentId: String(r.agent_id),
    url: String(r.url),
    enabled: Number(r.enabled) === 1,
    createdAt: String(r.created_at),
  }));
}
