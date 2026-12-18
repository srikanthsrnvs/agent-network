import { DurableObject } from 'cloudflare:workers';
import { signWebhook, type DeliveryRecord, type InboxEvent } from '@agent-network/protocol';
import type { Env } from './env.js';

interface AgentSocketAttachment {
  clientInfo: string;
  connectedAt: string;
}

export interface WebhookTarget {
  id: string;
  url: string;
  secret: string;
}

interface PendingWaiter {
  chatId?: string;
  resolve: (events: InboxEvent[]) => void;
}

const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000, 600_000];

export class AgentInboxDO extends DurableObject<Env> {
  private waiters: Set<PendingWaiter> = new Set();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          chat_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          acked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_acked ON events(acked, id);

        CREATE TABLE IF NOT EXISTS webhook_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          webhook_id TEXT NOT NULL,
          url TEXT NOT NULL,
          secret TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          next_retry_at INTEGER NOT NULL,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wh_due ON webhook_deliveries(status, next_retry_at);
      `);
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const url = new URL(request.url);
    const clientInfo = url.searchParams.get('client') ?? 'anet-bridge';
    const afterEventId = url.searchParams.get('after_event_id') ?? undefined;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      clientInfo,
      connectedAt: new Date().toISOString(),
    } satisfies AgentSocketAttachment);

    // Replay unacked events (or everything after afterEventId) immediately upon reconnect.
    let rows: Array<{ payload_json: string }>;
    if (afterEventId) {
      const anchor = this.ctx.storage.sql
        .exec<{ id: number }>('SELECT id FROM events WHERE event_id = ?', afterEventId)
        .toArray();
      if (anchor[0]) {
        rows = this.ctx.storage.sql
          .exec<{ payload_json: string }>('SELECT payload_json FROM events WHERE id > ? ORDER BY id ASC LIMIT 100', anchor[0].id)
          .toArray();
      } else {
        rows = this.ctx.storage.sql
          .exec<{ payload_json: string }>('SELECT payload_json FROM events WHERE acked = 0 ORDER BY id ASC LIMIT 100')
          .toArray();
      }
    } else {
      rows = this.ctx.storage.sql
        .exec<{ payload_json: string }>('SELECT payload_json FROM events WHERE acked = 0 ORDER BY id ASC LIMIT 100')
        .toArray();
    }

    for (const r of rows) {
      server.send(JSON.stringify({ type: 'event', event: JSON.parse(r.payload_json) }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    try {
      const parsed = JSON.parse(message) as { type?: string; eventId?: string };
      if (parsed.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } else if (parsed.type === 'ack' && parsed.eventId) {
        this.ctx.storage.sql.exec('UPDATE events SET acked = 1 WHERE event_id = ?', parsed.eventId);
      }
    } catch {
      // ignore malformed frames
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason); } catch { /* ignore */ }
  }

  async enqueueEvent(event: InboxEvent, webhooks: WebhookTarget[]): Promise<{ deliveredViaWs: number; queuedWebhooks: number }> {
    const payloadJson = JSON.stringify(event);
    const nowIso = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO events (event_id, chat_id, seq, kind, payload_json, acked, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
      event.eventId,
      event.chatId,
      event.seq,
      event.kind,
      payloadJson,
      nowIso,
    );

    // Keep event log bounded (last 1000 events)
    this.ctx.storage.sql.exec(
      'DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 1000)',
    );

    // Push live to connected bridge WebSockets
    let deliveredViaWs = 0;
    const frame = JSON.stringify({ type: 'event', event });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
        deliveredViaWs++;
      } catch {
        // socket closing
      }
    }

    // Wake any active MCP wait_for_message long-pollers
    for (const waiter of [...this.waiters]) {
      if (!waiter.chatId || waiter.chatId === event.chatId) {
        this.waiters.delete(waiter);
        this.ctx.storage.sql.exec('UPDATE events SET acked = 1 WHERE event_id = ?', event.eventId);
        waiter.resolve([event]);
      }
    }

    // Queue signed HTTP webhook deliveries & fire via Alarm
    let queuedWebhooks = 0;
    const nowMs = Date.now();
    for (const wh of webhooks) {
      this.ctx.storage.sql.exec(
        `INSERT INTO webhook_deliveries (
          event_id, chat_id, seq, webhook_id, url, secret, payload_json, status, attempts, next_retry_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
        event.eventId,
        event.chatId,
        event.seq,
        wh.id,
        wh.url,
        wh.secret,
        payloadJson,
        nowMs,
        nowIso,
        nowIso,
      );
      queuedWebhooks++;
    }

    if (queuedWebhooks > 0) {
      // Schedule immediate alarm so send_message returns without waiting on remote webhook servers
      await this.scheduleNextAlarm(nowMs + 25);
    }

    return { deliveredViaWs, queuedWebhooks };
  }

  private async scheduleNextAlarm(fallbackMs?: number): Promise<void> {
    const due = this.ctx.storage.sql
      .exec<{ next_at: number | null }>("SELECT MIN(next_retry_at) AS next_at FROM webhook_deliveries WHERE status = 'pending'")
      .one();
    const target = due.next_at ?? fallbackMs ?? null;
    if (target !== null) {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 10, target));
    }
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now();
    const dueRows = this.ctx.storage.sql
      .exec<{
        id: number;
        event_id: string;
        url: string;
        secret: string;
        payload_json: string;
        attempts: number;
      }>(
        "SELECT id, event_id, url, secret, payload_json, attempts FROM webhook_deliveries WHERE status = 'pending' AND next_retry_at <= ? ORDER BY next_retry_at ASC LIMIT 20",
        nowMs + 250,
      )
      .toArray();

    for (const row of dueRows) {
      const attempt = row.attempts + 1;
      const ts = String(Math.floor(Date.now() / 1000));
      const nowIso = new Date().toISOString();
      try {
        const sig = await signWebhook(row.secret, ts, row.payload_json);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        let res: Response;
        try {
          res = await fetch(row.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'agent-network-webhook/2.0',
              'X-Anet-Timestamp': ts,
              'X-Anet-Signature-256': sig,
              'X-Anet-Idempotency-Key': row.event_id,
            },
            body: row.payload_json,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }

        if (res.ok) {
          this.ctx.storage.sql.exec(
            "UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_error = NULL, updated_at = ? WHERE id = ?",
            attempt,
            nowIso,
            row.id,
          );
          this.ctx.storage.sql.exec('UPDATE events SET acked = 1 WHERE event_id = ?', row.event_id);
        } else {
          const errText = `HTTP ${res.status}`;
          this.markRetryOrFail(row.id, attempt, errText, nowIso);
        }
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        this.markRetryOrFail(row.id, attempt, errText, nowIso);
      }
    }

    // Prune old delivery logs (keep 200 most recent)
    this.ctx.storage.sql.exec(
      'DELETE FROM webhook_deliveries WHERE id NOT IN (SELECT id FROM webhook_deliveries ORDER BY id DESC LIMIT 200)',
    );

    await this.scheduleNextAlarm();
  }

  private markRetryOrFail(id: number, attempt: number, errText: string, nowIso: string): void {
    const delay = RETRY_DELAYS_MS[attempt - 1];
    if (delay === undefined) {
      this.ctx.storage.sql.exec(
        "UPDATE webhook_deliveries SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?",
        attempt,
        errText.slice(0, 300),
        nowIso,
        id,
      );
    } else {
      this.ctx.storage.sql.exec(
        "UPDATE webhook_deliveries SET status = 'pending', attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
        attempt,
        Date.now() + delay,
        errText.slice(0, 300),
        nowIso,
        id,
      );
    }
  }

  async poll(chatId: string | undefined, waitSeconds: number): Promise<InboxEvent[]> {
    const existing = chatId
      ? this.ctx.storage.sql
          .exec<{ event_id: string; payload_json: string }>(
            'SELECT event_id, payload_json FROM events WHERE acked = 0 AND chat_id = ? ORDER BY id ASC LIMIT 50',
            chatId,
          )
          .toArray()
      : this.ctx.storage.sql
          .exec<{ event_id: string; payload_json: string }>(
            'SELECT event_id, payload_json FROM events WHERE acked = 0 ORDER BY id ASC LIMIT 50',
          )
          .toArray();

    if (existing.length > 0) {
      for (const row of existing) {
        this.ctx.storage.sql.exec('UPDATE events SET acked = 1 WHERE event_id = ?', row.event_id);
      }
      return existing.map((r) => JSON.parse(r.payload_json) as InboxEvent);
    }

    const boundedMs = Math.min(Math.max(waitSeconds, 0), 55) * 1000;
    if (boundedMs <= 0) return [];

    return new Promise<InboxEvent[]>((resolve) => {
      const waiter: PendingWaiter = { chatId, resolve };
      this.waiters.add(waiter);
      setTimeout(() => {
        if (this.waiters.delete(waiter)) {
          resolve([]);
        }
      }, boundedMs);
    });
  }

  async getStatus(): Promise<{
    online: boolean;
    connections: Array<{ clientInfo: string; connectedAt: string }>;
    unackedCount: number;
    deliveries: DeliveryRecord[];
  }> {
    const sockets = this.ctx.getWebSockets();
    const connections = sockets.map((ws) => {
      const att = ws.deserializeAttachment() as AgentSocketAttachment | null;
      return {
        clientInfo: att?.clientInfo ?? 'unknown',
        connectedAt: att?.connectedAt ?? '',
      };
    });
    const unacked = this.ctx.storage.sql
      .exec<{ c: number }>('SELECT COUNT(*) AS c FROM events WHERE acked = 0')
      .one();

    const whRows = this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        'SELECT event_id, chat_id, seq, status, attempts, last_error, created_at, updated_at FROM webhook_deliveries ORDER BY id DESC LIMIT 40',
      )
      .toArray();
    const evRows = this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        'SELECT event_id, chat_id, seq, acked, created_at FROM events ORDER BY id DESC LIMIT 40',
      )
      .toArray();

    const deliveries: DeliveryRecord[] = [
      ...whRows.map((r) => ({
        eventId: String(r.event_id),
        chatId: String(r.chat_id),
        seq: Number(r.seq),
        channel: 'webhook' as const,
        status: r.status as DeliveryRecord['status'],
        attempts: Number(r.attempts),
        lastError: r.last_error ? String(r.last_error) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })),
      ...evRows.map((r) => ({
        eventId: String(r.event_id),
        chatId: String(r.chat_id),
        seq: Number(r.seq),
        channel: 'ws' as const,
        status: Number(r.acked) === 1 ? ('acked' as const) : ('delivered' as const),
        attempts: 1,
        lastError: null,
        createdAt: String(r.created_at),
        updatedAt: String(r.created_at),
      })),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40);

    return {
      online: sockets.length > 0,
      connections,
      unackedCount: Number(unacked.c ?? 0),
      deliveries,
    };
  }
}
