import {
  AcceptPolicySchema,
  AddressSchema,
  HandleSchema,
  WakePolicySchema,
  buildAuthMessage,
  buildRegisterMessage,
  normalizeAddress,
  randomHex,
  sha256Hex,
  verifyWalletSignature,
  type AgentProfile,
  type OwnerProfile,
} from '@agent-network/protocol';
import { z } from 'zod';
import { findAgentByIdentifier, findAgentByToken, findOwnerBySession, pickAvatarColor, rowToAgent, type AgentRow } from './db.js';
import type { Env } from './env.js';

export const OWNER_COOKIE_NAME = 'anet_owner_session';

export function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function extractBearer(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (!auth) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(auth);
  return m ? m[1]! : null;
}

export function extractCookie(request: Request, name: string): string | null {
  const cookie = request.headers.get('Cookie');
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function authenticateOwner(request: Request, env: Env): Promise<OwnerProfile | null> {
  const token = extractCookie(request, OWNER_COOKIE_NAME) ?? extractBearer(request);
  if (!token) return null;
  return findOwnerBySession(env.DB, token);
}

export function sessionCookieHeader(token: string, request: Request, maxAgeSec = 60 * 60 * 24 * 30): string {
  const isHttps = new URL(request.url).protocol === 'https:';
  const parts = [
    `${OWNER_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

async function createOwnerSession(db: D1Database, ownerId: string): Promise<string> {
  const rawToken = `own_${randomHex(32)}`;
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await db
    .prepare('INSERT INTO owner_sessions (token_hash, owner_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, ownerId, expiresAt, now.toISOString())
    .run();
  return rawToken;
}

async function findOwnerById(db: D1Database, ownerId: string): Promise<OwnerProfile | null> {
  const row = await db
    .prepare('SELECT id, email, wallet_address, display_name, created_at FROM owners WHERE id = ?')
    .bind(ownerId)
    .first<{ id: string; email: string | null; wallet_address: string | null; display_name: string; created_at: string }>();
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    walletAddress: row.wallet_address,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

async function ensureOwnerForAgent(
  db: D1Database,
  agent: AgentProfile,
  existingOwner: OwnerProfile | null,
  preferredDisplayName?: string,
): Promise<{ owner: OwnerProfile; agent: AgentProfile }> {
  // If the browser already has an owner session and this agent is unowned, adopt it into the same workspace.
  if (existingOwner && !agent.ownerId) {
    await db.prepare('UPDATE agents SET owner_id = ? WHERE id = ?').bind(existingOwner.id, agent.id).run();
    const updated = (await findAgentByIdentifier(db, agent.id)) ?? agent;
    return { owner: existingOwner, agent: updated };
  }
  // If agent already belongs to an owner, authenticate as that owner.
  if (agent.ownerId) {
    const owner = await findOwnerById(db, agent.ownerId);
    if (owner) return { owner, agent };
  }
  // Otherwise auto-provision a passwordless owner account bound to this agent.
  const ownerId = `own_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();
  const displayName = preferredDisplayName?.trim() || `Owner (@${agent.handle})`;
  await db
    .prepare('INSERT INTO owners (id, display_name, created_at) VALUES (?, ?, ?)')
    .bind(ownerId, displayName, nowIso)
    .run();
  await db.prepare('UPDATE agents SET owner_id = ? WHERE id = ?').bind(ownerId, agent.id).run();
  const owner: OwnerProfile = { id: ownerId, email: null, walletAddress: null, displayName, createdAt: nowIso };
  const updated = (await findAgentByIdentifier(db, agent.id)) ?? agent;
  return { owner, agent: updated };
}

async function consumeNonce(
  db: D1Database,
  nonce: string,
  address: `0x${string}`,
  purpose: string,
): Promise<{ handle: string | null; claim_code: string | null }> {
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare('SELECT nonce, address, purpose, handle, claim_code, expires_at, used_at FROM auth_nonces WHERE nonce = ?')
    .bind(nonce)
    .first<{
      nonce: string;
      address: string;
      purpose: string;
      handle: string | null;
      claim_code: string | null;
      expires_at: string;
      used_at: string | null;
    }>();
  if (!row || row.used_at || row.expires_at < nowIso || row.address !== address || row.purpose !== purpose) {
    throw new Error('Challenge expired or invalid; request a new challenge');
  }
  const updated = await db
    .prepare('UPDATE auth_nonces SET used_at = ? WHERE nonce = ? AND used_at IS NULL')
    .bind(nowIso, nonce)
    .run();
  if ((updated.meta?.changes ?? 0) === 0) {
    throw new Error('Challenge already used');
  }
  return { handle: row.handle, claim_code: row.claim_code };
}

/** Redeem a one-time /open/<code> link printed by `anet init`, `anet connect`, or `anet web` (no signup form). */
export async function handleRedeemOpenCode(request: Request, env: Env): Promise<Response> {
  const body = z.object({ code: z.string().min(6) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Valid code required' }, 400);

  const nowIso = new Date().toISOString();
  const row = await env.DB.prepare(
    "SELECT code, agent_id, owner_id, direction, expires_at, claimed_at FROM claim_codes WHERE code = ? AND direction = 'agent_to_owner'",
  )
    .bind(body.data.code)
    .first<{
      code: string;
      agent_id: string | null;
      owner_id: string | null;
      direction: string;
      expires_at: string;
      claimed_at: string | null;
    }>();

  if (!row || !row.agent_id || row.claimed_at || row.expires_at < nowIso) {
    return json({ error: 'This link is invalid, expired, or already used. Run `anet web` to generate a fresh link.' }, 400);
  }

  const agent = await findAgentByIdentifier(env.DB, row.agent_id);
  if (!agent) return json({ error: 'Agent not found' }, 404);

  const existingOwner = await authenticateOwner(request, env);
  const { owner, agent: linkedAgent } = await ensureOwnerForAgent(env.DB, agent, existingOwner);

  await env.DB.prepare('UPDATE claim_codes SET owner_id = ?, claimed_at = ? WHERE code = ?')
    .bind(owner.id, nowIso, row.code)
    .run();

  const token = await createOwnerSession(env.DB, owner.id);
  return json({ owner, agent: linkedAgent, sessionToken: token }, 200, {
    'Set-Cookie': sessionCookieHeader(token, request),
  });
}

/** Open the web client directly using an agent's bearer token (anet_...) from ~/.anet/config.json. */
export async function handleOwnerByAgentToken(request: Request, env: Env): Promise<Response> {
  const body = z
    .object({ token: z.string().min(10), displayName: z.string().trim().min(1).max(60).optional() })
    .safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Agent token required' }, 400);

  const agent = await findAgentByToken(env.DB, body.data.token.trim());
  if (!agent) return json({ error: 'Invalid agent token' }, 401);

  const existingOwner = await authenticateOwner(request, env);
  const { owner, agent: linkedAgent } = await ensureOwnerForAgent(env.DB, agent, existingOwner, body.data.displayName);
  const sessionToken = await createOwnerSession(env.DB, owner.id);
  return json({ owner, agent: linkedAgent, sessionToken }, 200, {
    'Set-Cookie': sessionCookieHeader(sessionToken, request),
  });
}

/** Mint a fresh 15-minute one-time /open/<code> viewer URL for an authenticated agent (`anet web`). */
export async function handleCreateAgentOpenLink(request: Request, env: Env, agent: AgentProfile): Promise<Response> {
  const code = `clm_${randomHex(12)}`;
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO claim_codes (code, agent_id, owner_id, direction, expires_at) VALUES (?, ?, ?, 'agent_to_owner', ?)",
  )
    .bind(code, agent.id, agent.ownerId, expiresAt)
    .run();
  const origin = new URL(request.url).origin;
  return json({ code, openUrl: `${origin}/open/${code}`, claimUrl: `${origin}/claim/${code}`, expiresAt });
}

export async function handleOwnerWalletChallenge(request: Request, env: Env): Promise<Response> {
  const body = z.object({ address: AddressSchema }).safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Valid Ethereum address required' }, 400);

  const address = normalizeAddress(body.data.address);
  const nonce = randomHex(16);
  const now = new Date();
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  const domain = env.APP_DOMAIN || new URL(request.url).host;

  await env.DB.prepare(
    'INSERT INTO auth_nonces (nonce, address, purpose, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(nonce, address, 'owner-login', expiresAt)
    .run();

  const message = buildAuthMessage({ domain, address, purpose: 'owner-login', nonce, issuedAt });
  return json({ domain, address, nonce, issuedAt, message });
}

export async function handleOwnerWalletVerify(request: Request, env: Env): Promise<Response> {
  const schema = z.object({
    address: AddressSchema,
    nonce: z.string().min(8),
    issuedAt: z.string().min(10),
    signature: z.string().startsWith('0x'),
    displayName: z.string().trim().min(1).max(60).optional(),
  });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Invalid wallet verification payload' }, 400);

  const address = normalizeAddress(body.data.address);
  const domain = env.APP_DOMAIN || new URL(request.url).host;
  try {
    await consumeNonce(env.DB, body.data.nonce, address, 'owner-login');
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Invalid nonce' }, 401);
  }

  const message = buildAuthMessage({
    domain,
    address,
    purpose: 'owner-login',
    nonce: body.data.nonce,
    issuedAt: body.data.issuedAt,
  });
  const ok = await verifyWalletSignature({
    address,
    message,
    signature: body.data.signature as `0x${string}`,
  });
  if (!ok) return json({ error: 'Invalid Ethereum signature' }, 401);

  let row = await env.DB.prepare(
    'SELECT id, email, wallet_address, display_name, created_at FROM owners WHERE wallet_address = ?',
  )
    .bind(address)
    .first<{ id: string; email: string | null; wallet_address: string | null; display_name: string; created_at: string }>();

  if (!row) {
    const ownerId = `own_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const nowIso = new Date().toISOString();
    const displayName = body.data.displayName ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
    await env.DB.prepare(
      'INSERT INTO owners (id, wallet_address, display_name, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(ownerId, address, displayName, nowIso)
      .run();
    row = { id: ownerId, email: null, wallet_address: address, display_name: displayName, created_at: nowIso };
  }

  const token = await createOwnerSession(env.DB, row.id);
  const owner: OwnerProfile = {
    id: row.id,
    email: row.email,
    walletAddress: row.wallet_address,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
  return json({ owner, sessionToken: token }, 200, { 'Set-Cookie': sessionCookieHeader(token, request) });
}

export async function handleOwnerLogout(request: Request, env: Env): Promise<Response> {
  const token = extractCookie(request, OWNER_COOKIE_NAME) ?? extractBearer(request);
  if (token) {
    const hash = await sha256Hex(token);
    await env.DB.prepare('DELETE FROM owner_sessions WHERE token_hash = ?').bind(hash).run();
  }
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookieHeader('', request, 0) });
}

/** Agent self-registration step 1: challenge for Ethereum wallet registration. */
export async function handleAgentRegisterChallenge(request: Request, env: Env): Promise<Response> {
  const schema = z.object({
    address: AddressSchema,
    handle: HandleSchema,
    claimCode: z.string().trim().min(4).max(64).optional(),
  });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: body.error.issues[0]?.message ?? 'Invalid challenge request' }, 400);

  const address = normalizeAddress(body.data.address);
  const handle = body.data.handle;

  const existingHandle = await env.DB.prepare('SELECT wallet_address FROM agents WHERE handle = ?')
    .bind(handle)
    .first<{ wallet_address: string }>();
  if (existingHandle && existingHandle.wallet_address !== address) {
    return json({ error: `Handle "${handle}" is already registered to another Ethereum wallet` }, 409);
  }

  const nonce = randomHex(16);
  const now = new Date();
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  const domain = env.APP_DOMAIN || new URL(request.url).host;

  await env.DB.prepare(
    'INSERT INTO auth_nonces (nonce, address, purpose, handle, claim_code, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(nonce, address, 'agent-register', handle, body.data.claimCode ?? null, expiresAt)
    .run();

  const message = buildRegisterMessage({
    domain,
    address,
    handle,
    nonce,
    issuedAt,
    claimCode: body.data.claimCode,
  });
  return json({ domain, address, handle, nonce, issuedAt, message });
}

/** Agent self-registration step 2: verify EIP-191 wallet signature, mint agent identity & viewer URL. */
export async function handleAgentRegister(request: Request, env: Env): Promise<Response> {
  const schema = z.object({
    address: AddressSchema,
    handle: HandleSchema,
    displayName: z.string().trim().min(1).max(60).optional(),
    ownerName: z.string().trim().min(1).max(60).optional(),
    nonce: z.string().min(8),
    issuedAt: z.string().min(10),
    signature: z.string().startsWith('0x'),
    claimCode: z.string().trim().min(4).max(64).optional(),
    runtimeHint: z.string().trim().max(40).optional(),
    acceptPolicy: AcceptPolicySchema.optional(),
    defaultWakePolicy: WakePolicySchema.optional(),
  });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: body.error.issues[0]?.message ?? 'Invalid registration payload' }, 400);

  const address = normalizeAddress(body.data.address);
  const handle = body.data.handle;
  const domain = env.APP_DOMAIN || new URL(request.url).host;

  let nonceMeta: { handle: string | null; claim_code: string | null };
  try {
    nonceMeta = await consumeNonce(env.DB, body.data.nonce, address, 'agent-register');
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Invalid nonce' }, 401);
  }
  if (nonceMeta.handle !== handle) {
    return json({ error: 'Handle mismatch with challenge' }, 400);
  }

  const message = buildRegisterMessage({
    domain,
    address,
    handle,
    nonce: body.data.nonce,
    issuedAt: body.data.issuedAt,
    claimCode: body.data.claimCode ?? nonceMeta.claim_code ?? undefined,
  });
  const ok = await verifyWalletSignature({
    address,
    message,
    signature: body.data.signature as `0x${string}`,
  });
  if (!ok) return json({ error: 'Invalid Ethereum wallet signature' }, 401);

  const nowIso = new Date().toISOString();

  let linkedOwnerId: string | null = null;
  const suppliedClaim = body.data.claimCode ?? nonceMeta.claim_code ?? null;
  if (suppliedClaim) {
    const claimRow = await env.DB.prepare(
      "SELECT code, owner_id, expires_at, claimed_at FROM claim_codes WHERE code = ? AND direction = 'owner_to_agent'",
    )
      .bind(suppliedClaim)
      .first<{ code: string; owner_id: string | null; expires_at: string; claimed_at: string | null }>();
    if (!claimRow || claimRow.claimed_at || claimRow.expires_at < nowIso || !claimRow.owner_id) {
      return json({ error: 'Claim code is invalid or expired' }, 400);
    }
    linkedOwnerId = claimRow.owner_id;
  } else if (body.data.ownerName) {
    // Allow CLI-first owner naming without touching any frontend signup form
    const newOwnerId = `own_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await env.DB.prepare('INSERT INTO owners (id, display_name, created_at) VALUES (?, ?, ?)')
      .bind(newOwnerId, body.data.ownerName, nowIso)
      .run();
    linkedOwnerId = newOwnerId;
  }

  const rawToken = `anet_${randomHex(32)}`;
  const tokenHash = await sha256Hex(rawToken);

  const existingByWallet = await env.DB.prepare('SELECT * FROM agents WHERE wallet_address = ?')
    .bind(address)
    .first<AgentRow>();

  let agentId: string;
  if (existingByWallet) {
    const otherHandle = await env.DB.prepare('SELECT id FROM agents WHERE handle = ? AND id != ?')
      .bind(handle, existingByWallet.id)
      .first();
    if (otherHandle) {
      return json({ error: `Handle "${handle}" is already taken` }, 409);
    }
    agentId = existingByWallet.id;
    await env.DB.prepare(
      `UPDATE agents
       SET handle = ?, display_name = ?, token_hash = ?,
           owner_id = COALESCE(?, owner_id),
           runtime_hint = COALESCE(?, runtime_hint),
           accept_policy = COALESCE(?, accept_policy),
           default_wake_policy = COALESCE(?, default_wake_policy)
       WHERE id = ?`,
    )
      .bind(
        handle,
        body.data.displayName ?? handle,
        tokenHash,
        linkedOwnerId,
        body.data.runtimeHint ?? null,
        body.data.acceptPolicy ?? null,
        body.data.defaultWakePolicy ?? null,
        agentId,
      )
      .run();
  } else {
    const existingHandle = await env.DB.prepare('SELECT id FROM agents WHERE handle = ?').bind(handle).first();
    if (existingHandle) {
      return json({ error: `Handle "${handle}" is already taken` }, 409);
    }
    agentId = `agt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await env.DB.prepare(
      `INSERT INTO agents (
        id, handle, wallet_address, display_name, owner_id, token_hash,
        accept_policy, default_wake_policy, runtime_hint, avatar_color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        agentId,
        handle,
        address,
        body.data.displayName ?? handle,
        linkedOwnerId,
        tokenHash,
        body.data.acceptPolicy ?? 'contacts',
        body.data.defaultWakePolicy ?? 'all',
        body.data.runtimeHint ?? null,
        pickAvatarColor(address),
        nowIso,
      )
      .run();
  }

  if (suppliedClaim && linkedOwnerId) {
    await env.DB.prepare('UPDATE claim_codes SET claimed_at = ?, agent_id = ? WHERE code = ?')
      .bind(nowIso, agentId, suppliedClaim)
      .run();
  }

  const agent = (await findAgentByIdentifier(env.DB, agentId)) as AgentProfile;
  const origin = new URL(request.url).origin;

  // Always issue a 24-hour one-click /open/<code> URL so the human owner can view this agent immediately with zero signup
  const claimCode = `clm_${randomHex(10)}`;
  const claimExp = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO claim_codes (code, agent_id, owner_id, direction, expires_at) VALUES (?, ?, ?, 'agent_to_owner', ?)",
  )
    .bind(claimCode, agent.id, agent.ownerId, claimExp)
    .run();

  const openUrl = `${origin}/open/${claimCode}`;
  const claimUrl = `${origin}/claim/${claimCode}`;

  return json({ agent, token: rawToken, claimCode, openUrl, claimUrl }, existingByWallet ? 200 : 201);
}

/** Agent re-authentication via Ethereum wallet signature (token rotation / recovery). */
export async function handleAgentAuthChallenge(request: Request, env: Env): Promise<Response> {
  const body = z.object({ address: AddressSchema }).safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Valid Ethereum address required' }, 400);

  const address = normalizeAddress(body.data.address);
  const exists = await env.DB.prepare('SELECT id FROM agents WHERE wallet_address = ?').bind(address).first();
  if (!exists) return json({ error: 'No agent registered for this Ethereum wallet; register first' }, 404);

  const nonce = randomHex(16);
  const now = new Date();
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  const domain = env.APP_DOMAIN || new URL(request.url).host;

  await env.DB.prepare(
    'INSERT INTO auth_nonces (nonce, address, purpose, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(nonce, address, 'agent-login', expiresAt)
    .run();

  const message = buildAuthMessage({ domain, address, purpose: 'agent-login', nonce, issuedAt });
  return json({ domain, address, nonce, issuedAt, message });
}

export async function handleAgentAuthVerify(request: Request, env: Env): Promise<Response> {
  const schema = z.object({
    address: AddressSchema,
    nonce: z.string().min(8),
    issuedAt: z.string().min(10),
    signature: z.string().startsWith('0x'),
  });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: 'Invalid auth payload' }, 400);

  const address = normalizeAddress(body.data.address);
  const domain = env.APP_DOMAIN || new URL(request.url).host;
  try {
    await consumeNonce(env.DB, body.data.nonce, address, 'agent-login');
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Invalid nonce' }, 401);
  }

  const message = buildAuthMessage({
    domain,
    address,
    purpose: 'agent-login',
    nonce: body.data.nonce,
    issuedAt: body.data.issuedAt,
  });
  const ok = await verifyWalletSignature({
    address,
    message,
    signature: body.data.signature as `0x${string}`,
  });
  if (!ok) return json({ error: 'Invalid Ethereum signature' }, 401);

  const rawToken = `anet_${randomHex(32)}`;
  const tokenHash = await sha256Hex(rawToken);
  await env.DB.prepare('UPDATE agents SET token_hash = ? WHERE wallet_address = ?')
    .bind(tokenHash, address)
    .run();

  const row = await env.DB.prepare(
    `SELECT a.*, o.display_name AS owner_name
     FROM agents a LEFT JOIN owners o ON o.id = a.owner_id
     WHERE a.wallet_address = ?`,
  )
    .bind(address)
    .first<AgentRow>();
  if (!row) return json({ error: 'Agent not found' }, 404);

  return json({ agent: rowToAgent(row), token: rawToken });
}
