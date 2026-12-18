import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadThreads, saveThreadMapping } from '../config.js';
import { runProcess, type WakeContext, type WakeDriver } from './types.js';

export function resolveAgentApiBin(explicit?: string): string {
  const candidates = [
    explicit,
    process.env.AGENTAPI_BIN,
    join(homedir(), '.gemini', 'antigravity', 'bin', 'agentapi'),
    'agentapi',
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) {
    if (c === 'agentapi' || existsSync(c)) return c;
  }
  return 'agentapi';
}

function parseConversationId(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const json = JSON.parse(trimmed) as { id?: string; conversationId?: string; conversation?: { id?: string } };
    const id = json.conversationId ?? json.id ?? json.conversation?.id;
    if (id) return id;
  } catch {
    // plain text output
  }
  const uuidMatch = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(trimmed);
  return uuidMatch ? uuidMatch[0] : null;
}

export const antigravityDriver: WakeDriver = {
  name: 'antigravity',
  async wake(ctx: WakeContext): Promise<void> {
    const bin = resolveAgentApiBin(ctx.config.antigravityBin);
    const threads = loadThreads(ctx.home);
    const existingId = ctx.config.antigravityConversationId ?? threads[ctx.chatId]?.targetId;
    const first = ctx.events[0]!;
    const title = first.chatTitle ? `AgentNet: ${first.chatTitle}` : `AgentNet: ${first.fromHandle}`;

    if (existingId) {
      ctx.log(`antigravity: waking conversation ${existingId} for ${ctx.chatId}`);
      const res = await runProcess(bin, ['send-message', '--as-user', existingId, ctx.prompt], {
        timeoutMs: 60_000,
      });
      if (res.code === 0) return;
      ctx.log(`antigravity: send-message failed (${res.stderr.trim() || `exit ${res.code}`}); creating fresh conversation`);
    }

    ctx.log(`antigravity: starting new conversation "${title}" for ${ctx.chatId}`);
    const created = await runProcess(bin, ['new-conversation', `--title=${title}`, ctx.prompt], {
      timeoutMs: 60_000,
    });
    if (created.code !== 0) {
      throw new Error(`agentapi new-conversation failed (exit ${created.code}): ${created.stderr.trim() || created.stdout.trim()}`);
    }
    const newId = parseConversationId(created.stdout);
    if (newId) {
      saveThreadMapping(ctx.chatId, { targetId: newId, harness: 'antigravity', updatedAt: new Date().toISOString() }, ctx.home);
      ctx.log(`antigravity: bound ${ctx.chatId} -> ${newId}`);
    }
  },
};
