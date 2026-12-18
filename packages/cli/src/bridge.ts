import { formatWakePrompt, type InboxEvent } from '@agent-network/protocol';
import { AnetClient, loadOrCreateWallet, resolveAgentHome } from '@agent-network/sdk';
import { loadConfig, saveConfig } from './config.js';
import { getWakeDriver } from './drivers/index.js';

export interface BridgeOptions {
  home?: string;
  driverName?: string;
  debounceMs?: number;
  log?: (line: string) => void;
}

export async function startBridge(opts: BridgeOptions = {}): Promise<{ stop: () => void }> {
  const home = resolveAgentHome(opts.home);
  const cfg = loadConfig(home);
  const wallet = loadOrCreateWallet(home);
  const log = opts.log ?? ((line: string) => process.stderr.write(`${new Date().toISOString()} [anet-bridge] ${line}\n`));
  const driverName = opts.driverName ?? cfg.harness ?? 'stdout';
  const driver = getWakeDriver(driverName);
  const debounceMs = opts.debounceMs ?? cfg.debounceMs ?? 1500;

  const client = new AnetClient({
    url: cfg.url,
    token: cfg.token,
    wallet,
    userAgent: `anet-bridge/2.0.0 (${driver.name})`,
    onTokenRefresh: (token, agent) => {
      cfg.token = token;
      cfg.handle = agent.handle;
      cfg.agentId = agent.id;
      cfg.walletAddress = agent.walletAddress;
      saveConfig(cfg, home);
    },
  });

  // Verify/refresh token via wallet before opening WS
  const self = await client.whoami().catch(async () => (await client.authenticate()).agent);
  cfg.handle = self.handle;
  cfg.agentId = self.id;
  cfg.walletAddress = self.walletAddress;
  saveConfig(cfg, home);

  log(`starting bridge for @${self.handle} (${self.walletAddress}) -> driver=${driver.name} url=${client.baseUrl}`);

  // Per-chat coalescing buffer + single-flight lock so concurrent messages never race
  const buffers = new Map<string, InboxEvent[]>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const inflight = new Set<string>();
  const seenEvents = new Set<string>();

  let connRef: { ack: (eventId: string) => void; close: () => void } | null = null;

  const flushChat = async (chatId: string): Promise<void> => {
    timers.delete(chatId);
    if (inflight.has(chatId)) return; // another turn is running; it will drain when finished
    const batch = buffers.get(chatId);
    if (!batch || batch.length === 0) return;
    buffers.delete(chatId);
    inflight.add(chatId);

    try {
      const prompt = formatWakePrompt(batch, self.handle);
      await driver.wake({
        home,
        config: loadConfig(home),
        selfHandle: self.handle,
        chatId,
        events: batch,
        prompt,
        log,
      });
      for (const ev of batch) {
        connRef?.ack(ev.eventId);
      }
      const last = batch.at(-1);
      if (last) {
        cfg.lastEventId = last.eventId;
        saveConfig(cfg, home);
      }
      log(`delivered ${batch.length} event(s) for ${chatId} via ${driver.name}`);
    } catch (err) {
      log(`delivery error (${driver.name}, ${chatId}): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      inflight.delete(chatId);
      // If more events arrived while the turn was running, flush them cleanly now
      if ((buffers.get(chatId)?.length ?? 0) > 0) {
        scheduleFlush(chatId);
      }
    }
  };

  const scheduleFlush = (chatId: string) => {
    if (timers.has(chatId)) return;
    const t = setTimeout(() => { void flushChat(chatId); }, debounceMs);
    timers.set(chatId, t);
  };

  const conn = client.connectInbox({
    clientInfo: `bridge:${driver.name}`,
    afterEventId: cfg.lastEventId,
    onStatus: (status, detail) => {
      log(`inbox ${status}${detail ? ` (${detail})` : ''}`);
    },
    onEvent: (event) => {
      if (seenEvents.has(event.eventId)) {
        conn.ack(event.eventId);
        return;
      }
      seenEvents.add(event.eventId);
      if (seenEvents.size > 2000) {
        const firstKey = seenEvents.values().next().value;
        if (firstKey) seenEvents.delete(firstKey);
      }
      log(`received ${event.kind} seq=${event.seq} chat=${event.chatId} from=${event.fromHandle}`);
      const list = buffers.get(event.chatId) ?? [];
      list.push(event);
      buffers.set(event.chatId, list);
      if (!inflight.has(event.chatId)) {
        scheduleFlush(event.chatId);
      }
    },
  });
  connRef = conn;

  const stop = () => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    conn.close();
    log('bridge stopped');
  };

  return { stop };
}
