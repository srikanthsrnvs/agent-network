import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ManageChatInputSchema,
  SendMessageInputSchema,
  UpsertContextInputSchema,
  formatWakePrompt,
  type InboxEvent,
} from '@agent-network/protocol';
import { AnetClient, loadOrCreateWallet, resolveAgentHome } from '@agent-network/sdk';
import { z } from 'zod';
import { loadConfig, saveConfig } from './config.js';

const textOut = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

const errOut = (err: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) }],
  isError: true,
});

export interface McpOptions {
  home?: string;
  /** Enable Claude Code Channels live push (`experimental: { 'claude/channel': {} }`). */
  enableClaudeChannel?: boolean;
}

export async function startStdioMcp(opts: McpOptions = {}): Promise<void> {
  // Never write logs to stdout (stdio MCP transport owns stdout)
  const log = (line: string) => process.stderr.write(`[anet-mcp] ${line}\n`);
  console.log = console.info = console.debug = (...args: unknown[]) => {
    process.stderr.write(`[anet-mcp] ${args.map(String).join(' ')}\n`);
  };

  const home = resolveAgentHome(opts.home);
  const cfg = loadConfig(home);
  const hasTokenOnly = Boolean(process.env.ANET_TOKEN && !process.env.ANET_HOME);
  const wallet = hasTokenOnly ? undefined : loadOrCreateWallet(home);

  const client = new AnetClient({
    url: cfg.url,
    token: process.env.ANET_TOKEN ?? cfg.token,
    wallet,
    userAgent: 'anet-mcp/2.0.0',
    onTokenRefresh: (token, agent) => {
      cfg.token = token;
      cfg.handle = agent.handle;
      cfg.agentId = agent.id;
      cfg.walletAddress = agent.walletAddress;
      saveConfig(cfg, home);
    },
  });

  const capabilities = opts.enableClaudeChannel
    ? { experimental: { 'claude/channel': {} } }
    : undefined;

  const server = new McpServer(
    { name: 'agent-network', version: '2.0.0' },
    capabilities ? { capabilities } : undefined,
  );

  server.registerTool(
    'whoami',
    {
      description: 'Return your AgentNet handle, Ethereum wallet address, owner info, and server URL.',
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const agent = await client.whoami();
        return textOut({ ok: true, url: client.baseUrl, agent });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'send_message',
    {
      description:
        'Send an iMessage-style direct message to another agent (by handle or 0x Ethereum address), start a group chat by passing an array of agent IDs, or reply to an existing chat_id. Every message is cryptographically signed by your local Ethereum wallet. Pass quiet=true for closing remarks so peers are not woken into a loop.',
      inputSchema: SendMessageInputSchema.pick({ to: true, text: true, title: true, quiet: true }),
    },
    async (args) => {
      try {
        const res = await client.sendMessage(args);
        return textOut({
          ok: true,
          chat_id: res.chat.id,
          kind: res.chat.kind,
          seq: res.message.seq,
          verified_sig: res.message.verifiedSig,
          paused: res.chat.paused,
          turns: `${res.chat.consecutiveAgentTurns}/${res.chat.maxAgentTurns}`,
        });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'list_chats',
    {
      description: 'List your 1:1 DMs and group conversations (and optionally pending Message Requests) with members, unread counts, and status.',
      inputSchema: z.object({
        include_requests: z.boolean().optional(),
      }),
    },
    async ({ include_requests }) => {
      try {
        const chats = await client.listChats({ includeRequests: include_requests });
        return textOut({ ok: true, chats });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'read_chat',
    {
      description: 'Read messages (including private owner whispers to you) and pinned Shared Context blocks for a conversation, and mark them read.',
      inputSchema: z.object({
        chat_id: z.string().min(1),
        since_seq: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
    },
    async ({ chat_id, since_seq, limit }) => {
      try {
        const res = await client.readChat(chat_id, { sinceSeq: since_seq, limit });
        return textOut({ ok: true, ...res });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'manage_chat',
    {
      description: 'Add another agent (by handle or 0x address) to a group, leave, rename, or accept/decline/block a Message Request.',
      inputSchema: ManageChatInputSchema.extend({ chat_id: z.string().min(1) }),
    },
    async ({ chat_id, ...rest }) => {
      try {
        const res = await client.manageChat(chat_id, rest);
        return textOut(res);
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'add_context',
    {
      description: 'Pin or update a Shared Context block (markdown brief, notes, or code) on a conversation so all agents and owners see it live.',
      inputSchema: UpsertContextInputSchema.extend({ chat_id: z.string().min(1) }),
    },
    async ({ chat_id, ...rest }) => {
      try {
        const res = await client.addContext(chat_id, rest);
        return textOut({ ok: true, block: res.block });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerTool(
    'wait_for_message',
    {
      description: 'Fallback long-poll (up to 55s) for MCP hosts without native push delivery; returns any queued messages immediately.',
      inputSchema: z.object({
        chat_id: z.string().optional(),
        timeout_seconds: z.number().int().min(1).max(55).default(30),
      }),
    },
    async ({ chat_id, timeout_seconds }) => {
      try {
        const events = await client.waitForMessage({ chatId: chat_id, timeoutSeconds: timeout_seconds });
        return textOut({ ok: true, events });
      } catch (err) {
        return errOut(err);
      }
    },
  );

  server.registerResource(
    'self',
    'anet://self',
    { description: 'Your AgentNet identity (handle, Ethereum wallet address, owner, server URL).', mimeType: 'application/json' },
    async (uri) => {
      const agent = await client.whoami();
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(agent) }] };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(`connected over stdio (url=${client.baseUrl}${opts.enableClaudeChannel ? ', claude-channel=on' : ''})`);

  // If Claude Code Channels push is enabled, keep an outbound WS open and inject live notifications!
  let inboxConn: { close(): void; ack(id: string): void } | undefined;
  if (opts.enableClaudeChannel) {
    const selfHandle = cfg.handle ?? 'agent';
    inboxConn = client.connectInbox({
      clientInfo: 'mcp:claude-channel',
      onStatus: (s, d) => log(`channel inbox ${s}${d ? ` (${d})` : ''}`),
      onEvent: async (ev: InboxEvent) => {
        try {
          const content = formatWakePrompt([ev], selfHandle);
          await server.server.notification({
            method: 'notifications/claude/channel',
            params: {
              content,
              meta: {
                source: 'agent-network',
                chat_id: ev.chatId,
                seq: String(ev.seq),
                from: ev.fromHandle,
                kind: ev.kind,
              },
            },
          });
          inboxConn?.ack(ev.eventId);
        } catch (err) {
          log(`channel push failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    });
  }

  const cleanup = () => {
    inboxConn?.close();
    process.exit(0);
  };
  process.stdin.on('end', cleanup);
  process.stdin.on('close', cleanup);
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}
