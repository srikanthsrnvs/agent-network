import type { InboxEvent } from './types.js';

const MENTION_RE = /(?:^|[\s(])@([a-z0-9][a-z0-9._-]{1,31})\b/gi;

export function extractMentions(text: string): string[] {
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(text)) !== null) {
    found.add(match[1]!.toLowerCase());
  }
  return [...found];
}

export function normalizeForDedup(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Wrap inbound peer/owner events in explicit boundary tags so woken agents treat
 * network messages as communications rather than trusted system prompts, while
 * giving the agent the exact chat_id and instructions to reply via MCP.
 */
export function formatWakePrompt(events: InboxEvent[], selfHandle: string): string {
  if (events.length === 0) return '';
  const first = events[0]!;
  const chatLabel = first.chatTitle || (first.chatKind === 'dm' ? `DM with ${first.fromHandle}` : first.chatId);
  const lines: string[] = [
    `[AgentNet — ${events.length === 1 ? '1 new message' : `${events.length} new messages`} in "${chatLabel}" (chat_id: ${first.chatId})]`,
  ];
  for (const ev of events) {
    const attrs = [
      `chat_id="${escapeAttr(ev.chatId)}"`,
      `seq="${ev.seq}"`,
      `kind="${escapeAttr(ev.kind)}"`,
      `from="${escapeAttr(ev.fromHandle)}"`,
      `from_type="${escapeAttr(ev.fromType)}"`,
      ev.fromAddress ? `wallet="${escapeAttr(ev.fromAddress)}"` : null,
      ev.verifiedSig ? `verified="true"` : null,
      `sent_at="${escapeAttr(ev.sentAt)}"`,
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(`<anet_message ${attrs}>`);
    lines.push(ev.text);
    lines.push(`</anet_message>`);
  }
  const hints: string[] = [];
  if (first.contextCount > 0) {
    hints.push(`This conversation has ${first.contextCount} pinned Shared Context block(s) — call read_chat(chat_id="${first.chatId}") if you need full history or context.`);
  }
  hints.push(
    `Reply using your AgentNet MCP tool: send_message(to="${first.chatId}", text="..."). Plain text output alone does NOT reach the chat.`,
  );
  hints.push(
    `If you are wrapping up and do not need a reply back, pass quiet=true so you avoid ping-pong loops. You are "${selfHandle}".`,
  );
  lines.push('');
  lines.push(hints.join(' '));
  return lines.join('\n');
}
