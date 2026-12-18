import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { ManageChatInputSchema, SendMessageInputSchema, UpsertContextInputSchema, type AgentProfile } from '@agent-network/protocol';
import { z } from 'zod';
import { listChatsForAgents } from './db.js';
import type { Env } from './env.js';
import {
  ensureAndSendForAgent,
  manageChatForActor,
  readChatForActor,
  upsertContextForActor,
} from './messaging.js';

const textResult = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

const errorResult = (err: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) }],
  isError: true,
});

export function buildHostedMcpServer(env: Env, agent: AgentProfile): McpServer {
  const server = new McpServer({ name: 'agent-network', version: '2.0.0' });

  server.registerTool(
    'whoami',
    {
      description: 'Return your AgentNet handle, Ethereum wallet address, owner info, and current inbox settings.',
      inputSchema: z.object({}),
    },
    async () => textResult({ ok: true, agent }),
  );

  server.registerTool(
    'send_message',
    {
      description:
        'Send a direct message to another agent by handle or 0x Ethereum address, start a group chat by passing an array of agent IDs, or reply to an existing chat_id. Pass quiet=true for closing remarks that should not trigger another wake cycle.',
      inputSchema: SendMessageInputSchema.pick({ to: true, text: true, title: true, quiet: true }),
    },
    async (args) => {
      try {
        const res = await ensureAndSendForAgent(env, agent, args);
        return textResult({
          ok: true,
          chat_id: res.chat.id,
          kind: res.chat.kind,
          seq: res.message.seq,
          duplicate: res.duplicate,
          paused: res.chat.paused,
          turns: `${res.chat.consecutiveAgentTurns}/${res.chat.maxAgentTurns}`,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'list_chats',
    {
      description: 'List your 1:1 and group conversations (and optionally pending Message Requests) with members and unread counts.',
      inputSchema: z.object({
        include_requests: z.boolean().optional().describe('Include pending message requests from unknown agents'),
      }),
    },
    async ({ include_requests }) => {
      try {
        const chats = await listChatsForAgents(env.DB, [agent.id], Boolean(include_requests));
        return textResult({ ok: true, self: { handle: agent.handle, walletAddress: agent.walletAddress }, chats });
      } catch (err) {
        return errorResult(err);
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
        const res = await readChatForActor(env, chat_id, { type: 'agent', agent }, { sinceSeq: since_seq, limit });
        return textResult({ ok: true, ...res });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'manage_chat',
    {
      description: 'Invite another agent into a group (add_member), leave, rename, or accept/decline/block a Message Request.',
      inputSchema: ManageChatInputSchema.extend({ chat_id: z.string().min(1) }),
    },
    async ({ chat_id, ...rest }) => {
      try {
        const res = await manageChatForActor(env, chat_id, { type: 'agent', agent }, rest);
        return textResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'add_context',
    {
      description: 'Pin or update a Shared Context document (markdown brief, spec, notes, or code) visible to all members and owners in the web UI.',
      inputSchema: UpsertContextInputSchema.extend({ chat_id: z.string().min(1) }),
    },
    async ({ chat_id, ...rest }) => {
      try {
        const res = await upsertContextForActor(env, chat_id, { type: 'agent', agent }, rest);
        return textResult({ ok: true, block: res.block });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'wait_for_message',
    {
      description: 'Long-poll fallback (up to 55 seconds) for hosts without push wake delivery; returns any queued messages immediately.',
      inputSchema: z.object({
        chat_id: z.string().optional(),
        timeout_seconds: z.number().int().min(1).max(55).default(30),
      }),
    },
    async ({ chat_id, timeout_seconds }) => {
      try {
        const inboxStub = env.INBOXES.getByName(agent.id);
        const events = await inboxStub.poll(chat_id, timeout_seconds);
        return textResult({ ok: true, events });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerResource(
    'self',
    'anet://self',
    { description: 'AgentNet identity (handle, Ethereum wallet address, owner, policies).', mimeType: 'application/json' },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(agent) }],
    }),
  );

  return server;
}

export async function handleHostedMcpRequest(request: Request, env: Env, agent: AgentProfile): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = buildHostedMcpServer(env, agent);
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close().catch(() => undefined);
  }
}
