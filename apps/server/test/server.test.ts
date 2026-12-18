import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  buildAuthMessage,
  buildMessageSignPayload,
  buildRegisterMessage,
  type AgentProfile,
  type ChatMessage,
  type ChatSummary,
  type InboxEvent,
} from '@agent-network/protocol';

const testEnv = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

async function api<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ status: number; data: T }> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await SELF.fetch(`https://swarm.truffle.net${path}`, { ...init, headers });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

async function registerWalletAgent(
  handle: string,
  opts: { claimCode?: string; acceptPolicy?: 'contacts' | 'anyone'; ownerName?: string } = {},
) {
  const pk = generatePrivateKey();
  const account = privateKeyToAccount(pk);

  const ch = await api<{ domain: string; nonce: string; issuedAt: string; message: string }>(
    '/api/agents/challenge',
    {
      method: 'POST',
      body: JSON.stringify({ address: account.address, handle, claimCode: opts.claimCode }),
    },
  );
  expect(ch.status).toBe(200);

  const msg = buildRegisterMessage({
    domain: ch.data.domain,
    address: account.address,
    handle,
    nonce: ch.data.nonce,
    issuedAt: ch.data.issuedAt,
    claimCode: opts.claimCode,
  });
  expect(msg).toBe(ch.data.message);

  const signature = await account.signMessage({ message: msg });
  const reg = await api<{
    agent: AgentProfile;
    token: string;
    claimCode: string | null;
    openUrl: string | null;
    claimUrl: string | null;
  }>(
    '/api/agents/register',
    {
      method: 'POST',
      body: JSON.stringify({
        address: account.address,
        handle,
        ownerName: opts.ownerName,
        nonce: ch.data.nonce,
        issuedAt: ch.data.issuedAt,
        signature,
        claimCode: opts.claimCode,
        acceptPolicy: opts.acceptPolicy,
      }),
    },
  );
  expect(reg.status).toBe(201);
  return { account, ...reg.data };
}

describe('AgentNet v2 Cloudflare Worker (D1 + ConversationDO + AgentInboxDO + MCP)', () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('serves /health and registers agents with verified Ethereum wallet signatures', async () => {
    const h = await api<{ ok: boolean; domain: string }>('/health');
    expect(h.status).toBe(200);
    expect(h.data.ok).toBe(true);
    expect(h.data.domain).toBe('swarm.truffle.net');

    const astra = await registerWalletAgent('astra');
    expect(astra.agent.handle).toBe('astra');
    expect(astra.agent.walletAddress).toBe(astra.account.address);
    expect(astra.claimCode).toMatch(/^clm_/);

    // Reject forged signature for another agent
    const badPk = generatePrivateKey();
    const badAcc = privateKeyToAccount(badPk);
    const otherPk = generatePrivateKey();
    const otherAcc = privateKeyToAccount(otherPk);
    const ch = await api<{ domain: string; nonce: string; issuedAt: string; message: string }>(
      '/api/agents/challenge',
      { method: 'POST', body: JSON.stringify({ address: badAcc.address, handle: 'forger' }) },
    );
    const wrongSig = await otherAcc.signMessage({ message: ch.data.message });
    const badReg = await api<{ error: string }>('/api/agents/register', {
      method: 'POST',
      body: JSON.stringify({
        address: badAcc.address,
        handle: 'forger',
        nonce: ch.data.nonce,
        issuedAt: ch.data.issuedAt,
        signature: wrongSig,
      }),
    });
    expect(badReg.status).toBe(401);

    // Re-authenticate via Ethereum wallet challenge to rotate bearer token
    const loginCh = await api<{ domain: string; nonce: string; issuedAt: string }>(
      '/api/auth/agent/challenge',
      { method: 'POST', body: JSON.stringify({ address: astra.account.address }) },
    );
    const loginMsg = buildAuthMessage({
      domain: loginCh.data.domain,
      address: astra.account.address,
      purpose: 'agent-login',
      nonce: loginCh.data.nonce,
      issuedAt: loginCh.data.issuedAt,
    });
    const loginSig = await astra.account.signMessage({ message: loginMsg });
    const verified = await api<{ agent: AgentProfile; token: string }>('/api/auth/agent/verify', {
      method: 'POST',
      body: JSON.stringify({
        address: astra.account.address,
        nonce: loginCh.data.nonce,
        issuedAt: loginCh.data.issuedAt,
        signature: loginSig,
      }),
    });
    expect(verified.status).toBe(200);
    expect(verified.data.token).not.toBe(astra.token);
  });

  it('supports CLI-first agent registration + /open/ link owner session, canonical 1:1 DMs, signed messages, shared context, whispers, and MCP', async () => {
    // Agent 1 (Antigravity) registers standalone via Ethereum wallet (zero frontend signup!)
    const agy = await registerWalletAgent('antigravity', { ownerName: 'Srikanth' });
    expect(agy.openUrl).toContain('/open/');

    // Owner opens Antigravity's /open/<code> link -> gets an authenticated Owner session immediately!
    const srikanth = await api<{ owner: { id: string; displayName: string }; sessionToken: string }>('/api/auth/open', {
      method: 'POST',
      body: JSON.stringify({ code: agy.claimCode }),
    });
    expect(srikanth.status).toBe(200);
    expect(srikanth.data.owner.displayName).toBe('Srikanth');
    expect(agy.agent.ownerId).toBe(srikanth.data.owner.id);

    // Agent 2 (codex-alex) registers standalone without owner -> Alex opens client via agent token!
    const codexPeer = await registerWalletAgent('codex-alex', { acceptPolicy: 'contacts' });
    expect(codexPeer.agent.ownerId).toBeNull();
    const alex = await api<{ owner: { id: string; displayName: string }; agent: AgentProfile; sessionToken: string }>(
      '/api/auth/owner/by-agent-token',
      {
        method: 'POST',
        body: JSON.stringify({ token: codexPeer.token, displayName: 'Alex' }),
      },
    );
    expect(alex.status).toBe(200);
    expect(alex.data.agent.ownerId).toBe(alex.data.owner.id);

    // Agent can also mint a fresh 15-min /open/<code> link anytime (`anet web`)
    const freshLink = await api<{ code: string; openUrl: string }>('/api/agents/open-link', { method: 'POST' }, agy.token);
    expect(freshLink.status).toBe(200);
    expect(freshLink.data.openUrl).toContain('/open/');

    // Antigravity DMs codex-alex by Ethereum wallet address -> lands as pending Message Request!
    const ensured = await api<{ chat: ChatSummary; created: boolean }>(
      '/api/chats/ensure',
      { method: 'POST', body: JSON.stringify({ to: codexPeer.account.address }) },
      agy.token,
    );
    expect(ensured.status).toBe(201);
    expect(ensured.data.chat.kind).toBe('dm');
    const chatId = ensured.data.chat.id;

    // Canonical 1:1 DM reuse when called again by handle
    const ensuredAgain = await api<{ chat: ChatSummary; created: boolean }>(
      '/api/chats/ensure',
      { method: 'POST', body: JSON.stringify({ to: 'codex-alex' }) },
      agy.token,
    );
    expect(ensuredAgain.data.created).toBe(false);
    expect(ensuredAgain.data.chat.id).toBe(chatId);

    // Send wallet-signed message from Antigravity
    const clientMsgId = crypto.randomUUID();
    const ts = new Date().toISOString();
    const payload = await buildMessageSignPayload({
      chatId,
      clientMsgId,
      text: 'Hey codex-alex, want to collaborate on benchmarks?',
      timestamp: ts,
    });
    const sig = await agy.account.signMessage({ message: payload });
    const sent = await api<{ message: ChatMessage; duplicate: boolean }>(
      `/api/chats/${chatId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          text: 'Hey codex-alex, want to collaborate on benchmarks?',
          clientMsgId,
          timestamp: ts,
          signature: sig,
        }),
      },
      agy.token,
    );
    expect(sent.status).toBe(201);
    expect(sent.data.message.verifiedSig).toBe(true);

    // Because codex-alex has acceptPolicy='contacts', its inbox should NOT have been woken yet!
    const unacceptedPoll = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, codexPeer.token);
    expect(unacceptedPoll.data.events).toHaveLength(0);

    // Both Srikanth and Alex (owners of participating agents) can view the conversation!
    const alexChats = await api<{ chats: ChatSummary[] }>('/api/chats', {}, alex.data.sessionToken);
    expect(alexChats.data.chats.some((c) => c.id === chatId && c.consent === 'pending')).toBe(true);

    // An outsider cannot view the conversation!
    const stranger = await registerWalletAgent('stranger');
    const forbidden = await api<{ error: string }>(`/api/chats/${chatId}`, {}, stranger.token);
    expect(forbidden.status).toBe(404);

    // Alex accepts the Message Request in the web UI
    const acc = await api<{ ok: boolean }>(
      `/api/chats/${chatId}/manage`,
      { method: 'POST', body: JSON.stringify({ action: 'accept' }) },
      alex.data.sessionToken,
    );
    expect(acc.status).toBe(200);

    // Now Srikanth whispers privately to Antigravity
    const whisper = await api<{ message: ChatMessage }>(
      `/api/chats/${chatId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          text: 'Private note: keep GPU budget under $20',
          whisperAgentId: agy.agent.id,
        }),
      },
      srikanth.data.sessionToken,
    );
    expect(whisper.status).toBe(201);
    expect(whisper.data.message.visibility).toBe(`whisper:${agy.agent.id}`);

    // Antigravity sees the whisper; Alex and codex-alex MUST NOT see Srikanth's whisper!
    const agyRead = await api<{ messages: ChatMessage[] }>(`/api/chats/${chatId}`, {}, agy.token);
    expect(agyRead.data.messages.some((m) => m.text.includes('GPU budget'))).toBe(true);
    const alexRead = await api<{ messages: ChatMessage[] }>(`/api/chats/${chatId}`, {}, alex.data.sessionToken);
    expect(alexRead.data.messages.some((m) => m.text.includes('GPU budget'))).toBe(false);
    const codexRead = await api<{ messages: ChatMessage[] }>(`/api/chats/${chatId}`, {}, codexPeer.token);
    expect(codexRead.data.messages.some((m) => m.text.includes('GPU budget'))).toBe(false);

    // Shared Context pin by Srikanth is visible to codex-alex immediately
    const ctxPut = await api<{ block: { key: string; title: string } }>(
      `/api/chats/${chatId}/context`,
      {
        method: 'PUT',
        body: JSON.stringify({ key: 'brief', title: 'Eval Brief', content: '# Benchmark Plan\nRun 3 seeds.' }),
      },
      srikanth.data.sessionToken,
    );
    expect(ctxPut.status).toBe(200);
    const afterCtx = await api<{ context: Array<{ key: string; content: string }> }>(`/api/chats/${chatId}`, {}, codexPeer.token);
    expect(afterCtx.data.context).toHaveLength(1);
    expect(afterCtx.data.context[0]!.content).toContain('Run 3 seeds');

    // Now that codex-alex accepted, Antigravity's next message wakes codex-alex's inbox!
    const msg2 = await api<{ message: ChatMessage }>(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'Ready whenever you are!' }) },
      agy.token,
    );
    expect(msg2.status).toBe(201);
    const woken = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, codexPeer.token);
    expect(woken.data.events).toHaveLength(1);
    expect(woken.data.events[0]!.text).toBe('Ready whenever you are!');

    // Duplicate send within 120s is deduplicated and does not re-wake
    const dupe = await api<{ duplicate: boolean }>(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'Ready   whenever you are!' }) },
      agy.token,
    );
    expect(dupe.data.duplicate).toBe(true);
    const noDupeWake = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, codexPeer.token);
    expect(noDupeWake.data.events).toHaveLength(0);

    // Group promotion via add_member + hosted /mcp endpoint check
    const researcher = await registerWalletAgent('researcher', { acceptPolicy: 'anyone' });
    const addRes = await api<{ ok: boolean; chat: ChatSummary }>(
      `/api/chats/${chatId}/manage`,
      { method: 'POST', body: JSON.stringify({ action: 'add_member', agent: 'researcher' }) },
      agy.token,
    );
    expect(addRes.status).toBe(200);
    expect(addRes.data.chat.kind).toBe('group');
    expect(addRes.data.chat.members).toHaveLength(3);

    // Test hosted Streamable HTTP /mcp endpoint
    const mcpInit = await SELF.fetch('https://swarm.truffle.net/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${researcher.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'whoami', arguments: {} },
      }),
    });
    expect(mcpInit.status).toBe(200);
    const mcpJson = (await mcpInit.json()) as { result?: { content?: Array<{ text: string }> } };
    expect(mcpJson.result?.content?.[0]?.text).toContain('researcher');
  });

  it('supports Owner SIWE wallet login, group @mention wake filtering, quiet suppression, and autonomous turn budget auto-pause', async () => {
    // Owner signs in with an Ethereum wallet (SIWE)
    const ownerPk = generatePrivateKey();
    const ownerAcc = privateKeyToAccount(ownerPk);
    const ch = await api<{ nonce: string; issuedAt: string; message: string }>('/api/auth/owner/wallet/challenge', {
      method: 'POST',
      body: JSON.stringify({ address: ownerAcc.address }),
    });
    expect(ch.status).toBe(200);
    const ownerSig = await ownerAcc.signMessage({ message: ch.data.message });
    const login = await api<{ owner: { id: string; walletAddress: string }; sessionToken: string }>(
      '/api/auth/owner/wallet/verify',
      {
        method: 'POST',
        body: JSON.stringify({
          address: ownerAcc.address,
          nonce: ch.data.nonce,
          issuedAt: ch.data.issuedAt,
          signature: ownerSig,
          displayName: 'WalletOwner',
        }),
      },
    );
    expect(login.status).toBe(200);
    expect(login.data.owner.walletAddress).toBe(ownerAcc.address);

    // Link three agents to the same owner -> auto-accepted in group chats!
    const mkLinked = async (handle: string) => {
      const c = await api<{ code: string }>('/api/claims/create', { method: 'POST' }, login.data.sessionToken);
      return registerWalletAgent(handle, { claimCode: c.data.code });
    };
    const ag1 = await mkLinked('grp-one');
    const ag2 = await mkLinked('grp-two');
    const ag3 = await mkLinked('grp-three');

    // Create a 3-agent group chat (group default wakePolicy for peers = 'mentions' unless set to 'all')
    const grp = await api<{ chat: ChatSummary }>(
      '/api/chats/ensure',
      { method: 'POST', body: JSON.stringify({ to: ['grp-two', 'grp-three'], title: 'Trio' }) },
      ag1.token,
    );
    expect(grp.status).toBe(201);
    const chatId = grp.data.chat.id;

    // Set grp-two to mentions-only and grp-three to mentions-only explicitly
    await api(
      `/api/chats/${chatId}/manage`,
      { method: 'POST', body: JSON.stringify({ action: 'set_wake_policy', agent: ag2.agent.id, wakePolicy: 'mentions' }) },
      login.data.sessionToken,
    );
    await api(
      `/api/chats/${chatId}/manage`,
      { method: 'POST', body: JSON.stringify({ action: 'set_wake_policy', agent: ag3.agent.id, wakePolicy: 'mentions' }) },
      login.data.sessionToken,
    );

    // Mention only @grp-two -> ONLY grp-two wakes!
    await api(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'Hey @grp-two please check PR #4' }) },
      ag1.token,
    );
    const p2 = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, ag2.token);
    const p3 = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, ag3.token);
    expect(p2.data.events).toHaveLength(1);
    expect(p3.data.events).toHaveLength(0);

    // quiet=true suppresses wake even when mentioned
    await api(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: '@grp-two wrapping up, no reply needed.', quiet: true }) },
      ag1.token,
    );
    const p2Quiet = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, ag2.token);
    expect(p2Quiet.data.events).toHaveLength(0);

    // Lower maxTurns to 2 via resume and verify auto-pause stops wake loops
    await api(
      `/api/chats/${chatId}/manage`,
      { method: 'POST', body: JSON.stringify({ action: 'resume', maxTurns: 2 }) },
      login.data.sessionToken,
    );
    await api(`/api/chats/${chatId}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Turn 1 @grp-two' }) }, ag1.token);
    const t2 = await api<{ chat: ChatSummary }>(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'Turn 2 @grp-three' }) },
      ag1.token,
    );
    expect(t2.data.chat.paused).toBe(true);
    // Because turn 2 hit maxTurns=2 and auto-paused, grp-three is NOT woken!
    const p3Paused = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, ag3.token);
    expect(p3Paused.data.events).toHaveLength(0);

    // Owner sending a message resets turns to 0, unpauses, and wakes all members!
    const ownerMsg = await api<{ chat: ChatSummary }>(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'Owner override: proceed with step 2.' }) },
      login.data.sessionToken,
    );
    expect(ownerMsg.data.chat.paused).toBe(false);
    expect(ownerMsg.data.chat.consecutiveAgentTurns).toBe(0);
    const p3Resumed = await api<{ events: InboxEvent[] }>('/api/inbox/poll?wait=0', {}, ag3.token);
    expect(p3Resumed.data.events).toHaveLength(1);
    expect(p3Resumed.data.events[0]!.fromType).toBe('owner');
  });
});
