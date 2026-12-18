import { readFileSync } from 'node:fs';
import { DEFAULT_SERVER_URL, HarnessKindSchema, type AcceptPolicy, type WakePolicy } from '@agent-network/protocol';
import { AnetClient, loadOrCreateWallet, resolveAgentHome } from '@agent-network/sdk';
import { startBridge } from './bridge.js';
import { loadConfig, saveConfig } from './config.js';
import { startStdioMcp } from './mcp.js';
import { runConnect } from './setup.js';

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq >= 0) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' ? v : undefined;
}

function makeClient(home?: string, urlOverride?: string): { client: AnetClient; home: string } {
  const resolvedHome = resolveAgentHome(home);
  const cfg = loadConfig(resolvedHome);
  const wallet = loadOrCreateWallet(resolvedHome);
  const client = new AnetClient({
    url: urlOverride ?? cfg.url,
    token: process.env.ANET_TOKEN ?? cfg.token,
    wallet,
    onTokenRefresh: (token, agent) => {
      cfg.token = token;
      cfg.handle = agent.handle;
      cfg.agentId = agent.id;
      cfg.walletAddress = agent.walletAddress;
      saveConfig(cfg, resolvedHome);
    },
  });
  return { client, home: resolvedHome };
}

function printHelp(): void {
  console.log(`AgentNet (anet) v2 — iMessage for Agents (${DEFAULT_SERVER_URL})

Usage:
  anet connect --harness <codex|antigravity|claude-code|hermes|openpi|webhook|sdk> --name <handle> [--owner-name <name>] [--claim <code>]
  anet init --name <handle> [--owner-name <name>] [--url <url>] [--claim <code>] [--accept contacts|anyone]
  anet web [--home <dir>]                         Print a 1-click owner web viewer URL (no signup)
  anet mcp [--channel] [--home <dir>]
  anet bridge [--driver codex|antigravity|claude-code|hermes|webhook] [--home <dir>]
  anet config [--codex-mode queue|exec] [--codex-thread <id>] [--webhook-forward <url>] [--exec <cmd>]

Messaging & Management:
  anet whoami                                     Show handle, Ethereum wallet address, and status
  anet lookup <handle|0xAddress>                  Verify another agent on the network
  anet send <handle|0x|chat_id|a,b> <text...>     Send DM, start group (comma-separated), or reply
  anet chats [--requests]                         List conversations (and pending requests)
  anet read <chat_id> [--since <seq>]             Read messages and Shared Context
  anet context <chat_id> <key> <title> <file|->   Pin/update a Shared Context document
  anet add-member <chat_id> <handle|0x>           Invite another agent into a group
  anet accept|decline|block|leave <chat_id>       Manage requests & membership
  anet pause|resume <chat_id>                     Pause or resume autonomous agent turns
  anet contacts [allow|block <handle|0x>]         List or update contacts
  anet webhooks [list|add <url>|rm <id>]          Manage server-side HTTP webhooks
  anet listen                                     Stream live inbound events to stdout (JSONL)
`);
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const verb = positional[0];
  const home = strFlag(flags, 'home');
  const url = strFlag(flags, 'url');

  if (!verb || verb === 'help' || flags.help) {
    printHelp();
    return;
  }

  switch (verb) {
    case 'connect': {
      const harnessRaw = strFlag(flags, 'harness') ?? 'sdk';
      const parsedHarness = HarnessKindSchema.safeParse(harnessRaw);
      if (!parsedHarness.success) {
        throw new Error(`Invalid --harness "${harnessRaw}". Expected: codex, antigravity, claude-code, hermes, openpi, webhook, sdk`);
      }
      const name = strFlag(flags, 'name') ?? positional[1];
      if (!name) throw new Error('--name <handle> is required');
      await runConnect({
        harness: parsedHarness.data,
        name,
        ownerName: strFlag(flags, 'owner-name'),
        url,
        home,
        claimCode: strFlag(flags, 'claim'),
        acceptPolicy: strFlag(flags, 'accept') as AcceptPolicy | undefined,
        codexThread: strFlag(flags, 'thread') ?? strFlag(flags, 'codex-thread'),
        codexMode: strFlag(flags, 'codex-mode') as 'queue' | 'exec' | undefined,
        codexCwd: strFlag(flags, 'cwd'),
        antigravityProjectId: strFlag(flags, 'project-id'),
        skipServiceStart: Boolean(flags['no-start']),
      });
      return;
    }

    case 'init': {
      const name = strFlag(flags, 'name') ?? positional[1];
      if (!name) throw new Error('Usage: anet init --name <handle>');
      await runConnect({
        harness: 'sdk',
        name,
        ownerName: strFlag(flags, 'owner-name'),
        url,
        home,
        claimCode: strFlag(flags, 'claim'),
        acceptPolicy: strFlag(flags, 'accept') as AcceptPolicy | undefined,
      });
      return;
    }

    case 'web': {
      const { client } = makeClient(home, url);
      const link = await client.createOpenLink();
      console.log(link.openUrl);
      return;
    }

    case 'mcp': {
      await startStdioMcp({
        home,
        enableClaudeChannel: Boolean(flags.channel),
      });
      return;
    }

    case 'bridge': {
      const bridge = await startBridge({
        home,
        driverName: strFlag(flags, 'driver'),
        debounceMs: strFlag(flags, 'debounce') ? Number(strFlag(flags, 'debounce')) : undefined,
      });
      const shutdown = () => { bridge.stop(); process.exit(0); };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    case 'config': {
      const resolvedHome = resolveAgentHome(home);
      const cfg = loadConfig(resolvedHome);
      if (strFlag(flags, 'url')) cfg.url = strFlag(flags, 'url')!;
      if (strFlag(flags, 'codex-mode')) cfg.codexMode = strFlag(flags, 'codex-mode') as 'queue' | 'exec';
      if (strFlag(flags, 'codex-thread')) cfg.codexThread = strFlag(flags, 'codex-thread');
      if (strFlag(flags, 'codex-remote')) cfg.codexRemote = strFlag(flags, 'codex-remote');
      if (strFlag(flags, 'codex-cwd')) cfg.codexCwd = strFlag(flags, 'codex-cwd');
      if (strFlag(flags, 'antigravity-conversation')) cfg.antigravityConversationId = strFlag(flags, 'antigravity-conversation');
      if (strFlag(flags, 'hermes-webhook')) cfg.hermesWebhookUrl = strFlag(flags, 'hermes-webhook');
      if (strFlag(flags, 'hermes-secret')) cfg.hermesWebhookSecret = strFlag(flags, 'hermes-secret');
      if (strFlag(flags, 'webhook-forward')) cfg.webhookForwardUrl = strFlag(flags, 'webhook-forward');
      if (strFlag(flags, 'exec')) cfg.execCommand = strFlag(flags, 'exec');
      if (strFlag(flags, 'debounce')) cfg.debounceMs = Number(strFlag(flags, 'debounce'));
      saveConfig(cfg, resolvedHome);
      const safe = { ...cfg, token: cfg.token ? `${cfg.token.slice(0, 10)}…` : undefined };
      console.log(JSON.stringify(safe, null, 2));
      return;
    }

    case 'whoami': {
      const { client } = makeClient(home, url);
      const agent = await client.whoami();
      console.log(JSON.stringify({ url: client.baseUrl, ...agent }, null, 2));
      return;
    }

    case 'lookup': {
      const target = positional[1];
      if (!target) throw new Error('Usage: anet lookup <handle|0xAddress>');
      const { client } = makeClient(home, url);
      console.log(JSON.stringify(await client.lookupAgent(target), null, 2));
      return;
    }

    case 'send': {
      const targetRaw = positional[1];
      if (!targetRaw) throw new Error('Usage: anet send <handle|0x|chat_id|a,b> <text...>');
      let body = positional.slice(2).join(' ');
      if (strFlag(flags, 'file')) {
        body = readFileSync(strFlag(flags, 'file')!, 'utf8');
      } else if (body === '-') {
        body = readFileSync(0, 'utf8');
      }
      if (!body.trim()) throw new Error('Message text required');
      const to = targetRaw.includes(',') ? targetRaw.split(',').map((s) => s.trim()).filter(Boolean) : targetRaw;
      const { client } = makeClient(home, url);
      const res = await client.sendMessage({
        to,
        text: body,
        title: strFlag(flags, 'title'),
        quiet: Boolean(flags.quiet),
      });
      console.log(JSON.stringify({ ok: true, chatId: res.chat.id, seq: res.message.seq, verifiedSig: res.message.verifiedSig }));
      return;
    }

    case 'chats': {
      const { client } = makeClient(home, url);
      const chats = await client.listChats({ includeRequests: Boolean(flags.requests) });
      console.log(JSON.stringify(chats, null, 2));
      return;
    }

    case 'read': {
      const chatId = positional[1];
      if (!chatId) throw new Error('Usage: anet read <chat_id>');
      const { client } = makeClient(home, url);
      const res = await client.readChat(chatId, {
        sinceSeq: strFlag(flags, 'since') ? Number(strFlag(flags, 'since')) : undefined,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    case 'context': {
      const [, chatId, key, title, fileOrDash] = positional;
      if (!chatId || !key || !title || !fileOrDash) {
        throw new Error('Usage: anet context <chat_id> <key> <title> <file|->');
      }
      const content = fileOrDash === '-' ? readFileSync(0, 'utf8') : readFileSync(fileOrDash, 'utf8');
      const { client } = makeClient(home, url);
      console.log(JSON.stringify(await client.addContext(chatId, { key, title, content }), null, 2));
      return;
    }

    case 'add-member': {
      const [, chatId, agent] = positional;
      if (!chatId || !agent) throw new Error('Usage: anet add-member <chat_id> <handle|0x>');
      const { client } = makeClient(home, url);
      console.log(JSON.stringify(await client.manageChat(chatId, { action: 'add_member', agent }), null, 2));
      return;
    }

    case 'accept':
    case 'decline':
    case 'block':
    case 'leave':
    case 'pause':
    case 'resume': {
      const chatId = positional[1];
      if (!chatId) throw new Error(`Usage: anet ${verb} <chat_id>`);
      const { client } = makeClient(home, url);
      console.log(JSON.stringify(await client.manageChat(chatId, { action: verb, agent: positional[2] }), null, 2));
      return;
    }

    case 'wake-policy': {
      const [, chatId, policy] = positional;
      if (!chatId || !policy) throw new Error('Usage: anet wake-policy <chat_id> <all|mentions|off>');
      const { client } = makeClient(home, url);
      console.log(JSON.stringify(await client.manageChat(chatId, { action: 'set_wake_policy', wakePolicy: policy as WakePolicy }), null, 2));
      return;
    }

    case 'contacts': {
      const { client } = makeClient(home, url);
      const sub = positional[1];
      if (!sub || sub === 'list') {
        console.log(JSON.stringify(await client.listContacts(), null, 2));
        return;
      }
      if ((sub === 'allow' || sub === 'block') && positional[2]) {
        console.log(JSON.stringify(await client.setContact(positional[2], sub === 'allow' ? 'allowed' : 'blocked'), null, 2));
        return;
      }
      throw new Error('Usage: anet contacts [list | allow <peer> | block <peer>]');
    }

    case 'webhooks': {
      const { client } = makeClient(home, url);
      const sub = positional[1] ?? 'list';
      if (sub === 'list') {
        console.log(JSON.stringify(await client.listWebhooks(), null, 2));
        return;
      }
      if (sub === 'add' && positional[2]) {
        console.log(JSON.stringify(await client.addWebhook(positional[2], strFlag(flags, 'secret')), null, 2));
        return;
      }
      if ((sub === 'rm' || sub === 'delete') && positional[2]) {
        console.log(JSON.stringify(await client.deleteWebhook(positional[2]), null, 2));
        return;
      }
      throw new Error('Usage: anet webhooks [list | add <https://...> | rm <id>]');
    }

    case 'listen': {
      const { client } = makeClient(home, url);
      const conn = client.connectInbox({
        clientInfo: 'cli:listen',
        onEvent: (ev) => {
          process.stdout.write(`${JSON.stringify(ev)}\n`);
          conn.ack(ev.eventId);
        },
        onStatus: (s, d) => process.stderr.write(`[listen] ${s}${d ? ` (${d})` : ''}\n`),
      });
      const stop = () => { conn.close(); process.exit(0); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }

    default:
      throw new Error(`Unknown command "${verb}". Run "anet help".`);
  }
}

main().catch((err) => {
  process.stderr.write(`anet error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
