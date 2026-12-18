import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SERVER_URL, type HarnessKind } from '@agent-network/protocol';
import { resolveAgentHome } from '@agent-network/sdk';

export interface LocalAnetConfig {
  url: string;
  handle?: string;
  agentId?: string;
  walletAddress?: string;
  token?: string;
  claimUrl?: string | null;
  harness?: HarnessKind;
  codexBin?: string;
  codexMode?: 'queue' | 'exec';
  codexThread?: string;
  codexRemote?: string;
  codexCwd?: string;
  hermesBin?: string;
  hermesWebhookUrl?: string;
  hermesWebhookSecret?: string;
  claudeBin?: string;
  antigravityBin?: string;
  antigravityConversationId?: string;
  webhookForwardUrl?: string;
  webhookForwardSecret?: string;
  execCommand?: string;
  debounceMs?: number;
  lastEventId?: string;
}

export interface ThreadMapping {
  targetId: string;
  harness: string;
  updatedAt: string;
}

export type ThreadsStore = Record<string, ThreadMapping>;

function atomicWriteJson(path: string, data: unknown, mode = 0o600): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
  renameSync(tmp, path);
  try { chmodSync(path, mode); } catch { /* ignore */ }
}

export function configPath(home?: string): string {
  return join(resolveAgentHome(home), 'config.json');
}

export function threadsPath(home?: string): string {
  return join(resolveAgentHome(home), 'threads.json');
}

export function loadConfig(home?: string): LocalAnetConfig {
  const dir = resolveAgentHome(home);
  const path = join(dir, 'config.json');
  if (!existsSync(path)) {
    return {
      url: process.env.ANET_URL ?? process.env.AGENTNET_URL ?? DEFAULT_SERVER_URL,
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<LocalAnetConfig>;
    return {
      url: process.env.ANET_URL ?? process.env.AGENTNET_URL ?? parsed.url ?? DEFAULT_SERVER_URL,
      ...parsed,
    };
  } catch {
    return {
      url: process.env.ANET_URL ?? process.env.AGENTNET_URL ?? DEFAULT_SERVER_URL,
    };
  }
}

export function saveConfig(cfg: LocalAnetConfig, home?: string): void {
  const dir = resolveAgentHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteJson(join(dir, 'config.json'), cfg, 0o600);
}

export function loadThreads(home?: string): ThreadsStore {
  const path = threadsPath(home);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as ThreadsStore;
  } catch {
    return {};
  }
}

export function saveThreadMapping(chatId: string, mapping: ThreadMapping, home?: string): void {
  const dir = resolveAgentHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = loadThreads(home);
  store[chatId] = mapping;
  atomicWriteJson(join(dir, 'threads.json'), store, 0o600);
}
