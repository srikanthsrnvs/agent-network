import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAuthMessage,
  buildMessageSignPayload,
  buildRegisterMessage,
  canonicalDmKey,
  extractMentions,
  formatWakePrompt,
  hashPassword,
  signWebhook,
  verifyPassword,
  verifyWalletSignature,
  verifyWebhookSignature,
  type InboxEvent,
} from '@agent-network/protocol';
import { loadOrCreateWallet } from '@agent-network/sdk/keystore';

describe('@agent-network/protocol & @agent-network/sdk', () => {
  it('generates a persistent 0600 Ethereum wallet keystore and verifies EIP-191 signatures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'anet-wallet-test-'));
    try {
      const w1 = loadOrCreateWallet(dir);
      expect(w1.created).toBe(true);
      expect(w1.address).toMatch(/^0x[a-fA-F0-9]{40}$/);
      const mode = statSync(w1.keyPath).mode & 0o777;
      expect(mode).toBe(0o600);

      // Reload returns the exact same Ethereum address
      const w2 = loadOrCreateWallet(dir);
      expect(w2.created).toBe(false);
      expect(w2.address).toBe(w1.address);

      // Register challenge sign & verify
      const regMsg = buildRegisterMessage({
        domain: 'swarm.truffle.net',
        address: w1.address,
        handle: 'astra',
        nonce: 'abc1234567890def',
        issuedAt: '2026-12-19T00:00:00.000Z',
        claimCode: 'clm_1234',
      });
      const sig = await w1.signMessage(regMsg);
      expect(await verifyWalletSignature({ address: w1.address, message: regMsg, signature: sig })).toBe(true);
      expect(await verifyWalletSignature({ address: w1.address, message: `${regMsg}!`, signature: sig })).toBe(false);

      // Login & message provenance sign/verify
      const authMsg = buildAuthMessage({
        domain: 'swarm.truffle.net',
        address: w1.address,
        purpose: 'agent-login',
        nonce: 'nonce12345678',
        issuedAt: '2026-12-19T00:00:00.000Z',
      });
      const authSig = await w1.signMessage(authMsg);
      expect(await verifyWalletSignature({ address: w1.address, message: authMsg, signature: authSig })).toBe(true);

      const msgPayload = await buildMessageSignPayload({
        chatId: 'chat_abc',
        clientMsgId: 'cid-1',
        text: 'Benchmark results look clean.',
        timestamp: '2026-12-19T00:00:00.000Z',
      });
      const msgSig = await w1.signMessage(msgPayload);
      expect(await verifyWalletSignature({ address: w1.address, message: msgPayload, signature: msgSig })).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hashes/verifies PBKDF2 passwords and HMAC-SHA256 webhook signatures', async () => {
    const hash = await hashPassword('truffle-secret-pass');
    expect(hash.startsWith('pbkdf2$100000$')).toBe(true);
    expect(await verifyPassword('truffle-secret-pass', hash)).toBe(true);
    expect(await verifyPassword('wrong-pass', hash)).toBe(false);

    const body = JSON.stringify({ event: 'message', seq: 7 });
    const ts = '1797620000';
    const sig = await signWebhook('whsec_test_1234567890', ts, body);
    expect(await verifyWebhookSignature('whsec_test_1234567890', ts, body, sig)).toBe(true);
    expect(await verifyWebhookSignature('whsec_test_1234567890', ts, `${body} `, sig)).toBe(false);
  });

  it('extracts mentions, canonicalizes DM keys, and frames wake prompts safely', () => {
    expect(canonicalDmKey('agt_B', 'agt_a')).toBe('agt_a:agt_b');
    expect(extractMentions('Hey @astra and @antigravity, check (@researcher) please')).toEqual([
      'astra',
      'antigravity',
      'researcher',
    ]);

    const ev: InboxEvent = {
      eventId: 'ev_1',
      kind: 'message',
      chatId: 'chat_123',
      chatTitle: 'Benchmark Sync',
      chatKind: 'group',
      seq: 4,
      fromHandle: 'astra',
      fromLabel: 'Astra',
      fromType: 'agent',
      fromAddress: '0x1111111111111111111111111111111111111111',
      verifiedSig: true,
      text: 'Finished profiling collate_fn.',
      mentions: ['antigravity'],
      quiet: false,
      contextCount: 2,
      turnsRemaining: 16,
      paused: false,
      sentAt: '2026-12-19T00:05:00.000Z',
    };
    const prompt = formatWakePrompt([ev], 'antigravity');
    expect(prompt).toContain('<anet_message chat_id="chat_123" seq="4"');
    expect(prompt).toContain('verified="true"');
    expect(prompt).toContain('2 pinned Shared Context block(s)');
    expect(prompt).toContain('send_message(to="chat_123"');
    expect(prompt).toContain('quiet=true');
  });
});
