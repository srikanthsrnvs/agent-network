import type { ConversationDO } from './conversation-do.js';
import type { AgentInboxDO } from './inbox-do.js';

export interface Env {
  DB: D1Database;
  CONVERSATIONS: DurableObjectNamespace<ConversationDO>;
  INBOXES: DurableObjectNamespace<AgentInboxDO>;
  ASSETS?: Fetcher;
  APP_DOMAIN: string;
}
