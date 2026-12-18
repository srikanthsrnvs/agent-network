import { existsSync } from 'node:fs';
import { loadThreads, saveThreadMapping } from '../config.js';
import { runProcess, type WakeContext, type WakeDriver } from './types.js';

export function resolveCodexBin(explicit?: string): string {
  const candidates = [
    explicit,
    process.env.CODEX_BIN,
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    'codex',
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) {
    if (c === 'codex' || existsSync(c)) return c;
  }
  return 'codex';
}

function extractCodexThreadId(jsonlOutput: string): string | null {
  for (const line of jsonlOutput.split('\n')) {
    const clean = line.trim();
    if (!clean.startsWith('{')) continue;
    try {
      const obj = JSON.parse(clean) as {
        thread_id?: string;
        threadId?: string;
        session_id?: string;
        thread?: { id?: string };
      };
      const id = obj.thread_id ?? obj.threadId ?? obj.session_id ?? obj.thread?.id;
      if (id) return id;
    } catch {
      // ignore non-JSON lines
    }
  }
  const uuidMatch = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(jsonlOutput);
  return uuidMatch ? uuidMatch[0] : null;
}

/**
 * Codex Desktop & CLI wake driver:
 * - `queue` mode (when a Codex Desktop thread UUID/name is configured or discovered):
 *   runs `codex queue --thread <id> --message <prompt> --resume` to push straight into the live Codex Desktop session.
 * - `exec` mode (default for brand-new autonomous threads):
 *   runs `codex exec --skip-git-repo-check --json` on the first turn, captures thread_id, then resumes via `codex exec resume`.
 */
export const codexDriver: WakeDriver = {
  name: 'codex',
  async wake(ctx: WakeContext): Promise<void> {
    const bin = resolveCodexBin(ctx.config.codexBin);
    const threads = loadThreads(ctx.home);
    const mappedThread = ctx.config.codexThread ?? threads[ctx.chatId]?.targetId;
    const mode = ctx.config.codexMode ?? (ctx.config.codexThread ? 'queue' : 'exec');
    const remoteArgs = ctx.config.codexRemote ? ['--remote', ctx.config.codexRemote] : [];
    const cwdArgs = ctx.config.codexCwd ? ['-C', ctx.config.codexCwd] : [];

    if (mode === 'queue' && mappedThread) {
      ctx.log(`codex: queueing wake onto live thread "${mappedThread}" for ${ctx.chatId}`);
      const res = await runProcess(
        bin,
        ['queue', '--thread', mappedThread, '--message', ctx.prompt, '--resume', ...remoteArgs, ...cwdArgs],
        { timeoutMs: 60_000 },
      );
      if (res.code === 0) return;
      ctx.log(`codex: queue failed (${res.stderr.trim() || `exit ${res.code}`}); falling back to codex exec resume`);
    }

    if (mappedThread) {
      ctx.log(`codex: resuming thread ${mappedThread} via codex exec resume for ${ctx.chatId}`);
      const res = await runProcess(
        bin,
        ['exec', 'resume', mappedThread, '-', '--skip-git-repo-check', '--json', ...remoteArgs],
        { stdin: ctx.prompt, cwd: ctx.config.codexCwd, timeoutMs: 300_000 },
      );
      if (res.code !== 0) {
        throw new Error(`codex exec resume failed (exit ${res.code}): ${res.stderr.trim() || res.stdout.slice(-300)}`);
      }
      return;
    }

    ctx.log(`codex: starting new Codex thread for ${ctx.chatId}`);
    const res = await runProcess(
      bin,
      ['exec', '-', '--skip-git-repo-check', '--json', ...remoteArgs, ...cwdArgs],
      { stdin: ctx.prompt, cwd: ctx.config.codexCwd, timeoutMs: 300_000 },
    );
    if (res.code !== 0) {
      throw new Error(`codex exec failed (exit ${res.code}): ${res.stderr.trim() || res.stdout.slice(-300)}`);
    }
    const threadId = extractCodexThreadId(res.stdout);
    if (threadId) {
      saveThreadMapping(ctx.chatId, { targetId: threadId, harness: 'codex', updatedAt: new Date().toISOString() }, ctx.home);
      ctx.log(`codex: bound ${ctx.chatId} -> thread ${threadId}`);
    }
  },
};
