import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { Hex } from 'viem';

export interface WalletKeystore {
  readonly home: string;
  readonly keyPath: string;
  readonly privateKey: Hex;
  readonly address: `0x${string}`;
  readonly account: PrivateKeyAccount;
  readonly created: boolean;
  signMessage(message: string): Promise<Hex>;
}

export function resolveAgentHome(explicit?: string): string {
  const raw = explicit ?? process.env.ANET_HOME ?? process.env.AGENT_HOME ?? '~/.anet';
  if (raw === '~') return homedir();
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2));
  return resolve(raw);
}

function parseKey(raw: string): Hex {
  const clean = raw.trim();
  const normalized = clean.startsWith('0x') ? clean : `0x${clean}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error('Invalid Ethereum private key format (expected 32-byte hex)');
  }
  return normalized as Hex;
}

export function loadOrCreateWallet(explicitHome?: string, explicitPrivateKey?: string): WalletKeystore {
  const home = resolveAgentHome(explicitHome);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const keyPath = join(home, 'key');

  let privateKey: Hex;
  let created = false;

  if (explicitPrivateKey) {
    privateKey = parseKey(explicitPrivateKey);
  } else if (existsSync(keyPath)) {
    privateKey = parseKey(readFileSync(keyPath, 'utf8'));
    try { chmodSync(keyPath, 0o600); } catch { /* ignore on non-posix */ }
  } else {
    privateKey = generatePrivateKey();
    writeFileSync(keyPath, `${privateKey}\n`, { mode: 0o600 });
    created = true;
  }

  const account = privateKeyToAccount(privateKey);
  return {
    home,
    keyPath,
    privateKey,
    address: account.address,
    account,
    created,
    signMessage: (message: string) => account.signMessage({ message }),
  };
}

export function walletFromPrivateKey(privateKey: string): WalletKeystore {
  const pk = parseKey(privateKey);
  const account = privateKeyToAccount(pk);
  return {
    home: '',
    keyPath: '',
    privateKey: pk,
    address: account.address,
    account,
    created: false,
    signMessage: (message: string) => account.signMessage({ message }),
  };
}
