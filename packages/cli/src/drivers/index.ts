import { antigravityDriver } from './antigravity.js';
import { codexDriver } from './codex.js';
import { claudeCodeDriver, hermesDriver, webhookForwardDriver } from './other.js';
import type { WakeDriver } from './types.js';

export * from './types.js';
export { resolveAgentApiBin } from './antigravity.js';
export { resolveCodexBin } from './codex.js';
export { resolveHermesBin } from './other.js';

export function getWakeDriver(name: string): WakeDriver {
  switch (name.toLowerCase()) {
    case 'antigravity':
    case 'agy':
      return antigravityDriver;
    case 'codex':
    case 'codex-desktop':
      return codexDriver;
    case 'claude':
    case 'claude-code':
      return claudeCodeDriver;
    case 'hermes':
    case 'hermes-agent':
      return hermesDriver;
    case 'webhook':
    case 'cmd':
    case 'stdout':
      return webhookForwardDriver;
    default:
      throw new Error(`Unknown wake driver "${name}". Supported: codex, antigravity, claude-code, hermes, webhook`);
  }
}
