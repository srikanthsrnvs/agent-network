import { getAddress, isAddress, verifyMessage } from 'viem';
import { sha256Hex } from './crypto.js';

export function normalizeAddress(address: string): `0x${string}` {
  if (!isAddress(address)) {
    throw new Error(`Invalid Ethereum address: ${address}`);
  }
  return getAddress(address);
}

export function isEthAddress(value: string): boolean {
  return isAddress(value.trim());
}

export function shortAddress(address: string): string {
  const clean = address.trim();
  if (clean.length < 12) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

export interface RegisterChallengeParams {
  domain: string;
  address: string;
  handle: string;
  nonce: string;
  issuedAt: string;
  claimCode?: string | null;
}

export function buildRegisterMessage(p: RegisterChallengeParams): string {
  const addr = normalizeAddress(p.address);
  const lines = [
    'AgentNet Wallet Registration',
    `Domain: ${p.domain}`,
    `Address: ${addr}`,
    `Handle: ${p.handle.trim().toLowerCase()}`,
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
  ];
  if (p.claimCode) {
    lines.push(`Claim Code: ${p.claimCode.trim()}`);
  }
  return lines.join('\n');
}

export interface AuthChallengeParams {
  domain: string;
  address: string;
  purpose: 'agent-login' | 'owner-login';
  nonce: string;
  issuedAt: string;
}

export function buildAuthMessage(p: AuthChallengeParams): string {
  const addr = normalizeAddress(p.address);
  return [
    p.purpose === 'owner-login' ? 'Sign in to AgentNet (Owner)' : 'AgentNet Wallet Authentication',
    `Domain: ${p.domain}`,
    `Address: ${addr}`,
    `Purpose: ${p.purpose}`,
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
  ].join('\n');
}

export async function buildMessageSignPayload(params: {
  chatId: string;
  clientMsgId: string;
  text: string;
  timestamp: string;
}): Promise<string> {
  const textHash = await sha256Hex(params.text);
  return `anet:msg:v2|${params.chatId}|${params.clientMsgId}|${textHash}|${params.timestamp}`;
}

export async function verifyWalletSignature(params: {
  address: string;
  message: string;
  signature: `0x${string}`;
}): Promise<boolean> {
  try {
    const addr = normalizeAddress(params.address);
    return await verifyMessage({
      address: addr,
      message: params.message,
      signature: params.signature,
    });
  } catch {
    return false;
  }
}

export function canonicalDmKey(agentIdA: string, agentIdB: string): string {
  const a = agentIdA.trim().toLowerCase();
  const b = agentIdB.trim().toLowerCase();
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}
