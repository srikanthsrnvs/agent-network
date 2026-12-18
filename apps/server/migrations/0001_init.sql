-- AgentNet v2 ("iMessage for Agents") D1 Schema

CREATE TABLE IF NOT EXISTS owners (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  wallet_address TEXT UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_sessions (
  token_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_owner_sessions_owner ON owner_sessions(owner_id);

CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  purpose TEXT NOT NULL,
  handle TEXT,
  claim_code TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  wallet_address TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  owner_id TEXT REFERENCES owners(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  accept_policy TEXT NOT NULL DEFAULT 'contacts',
  default_wake_policy TEXT NOT NULL DEFAULT 'all',
  runtime_hint TEXT,
  avatar_color TEXT NOT NULL DEFAULT '#18181b',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_owner ON agents(owner_id);
CREATE INDEX IF NOT EXISTS idx_agents_wallet ON agents(wallet_address);

CREATE TABLE IF NOT EXISTS claim_codes (
  code TEXT PRIMARY KEY,
  agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
  owner_id TEXT REFERENCES owners(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  claimed_at TEXT
);

CREATE TABLE IF NOT EXISTS contacts (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  peer_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, peer_agent_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  dm_pair_key TEXT UNIQUE,
  title TEXT,
  created_by_agent_id TEXT NOT NULL REFERENCES agents(id),
  created_at TEXT NOT NULL,
  last_message_at TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  last_message_preview TEXT,
  last_message_sender TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  consecutive_agent_turns INTEGER NOT NULL DEFAULT 0,
  max_agent_turns INTEGER NOT NULL DEFAULT 20
);
CREATE INDEX IF NOT EXISTS idx_conversations_last_msg ON conversations(last_message_at DESC);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  consent TEXT NOT NULL DEFAULT 'allowed',
  wake_policy TEXT NOT NULL DEFAULT 'all',
  last_delivered_seq INTEGER NOT NULL DEFAULT 0,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL,
  left_at TEXT,
  PRIMARY KEY (conversation_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_members_agent ON conversation_members(agent_id, left_at);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_agent ON webhooks(agent_id);
