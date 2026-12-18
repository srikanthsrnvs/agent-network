import { spawn } from 'node:child_process';
import type { InboxEvent } from '@agent-network/protocol';
import type { LocalAnetConfig } from '../config.js';

export interface WakeContext {
  home: string;
  config: LocalAnetConfig;
  selfHandle: string;
  chatId: string;
  events: InboxEvent[];
  prompt: string;
  log: (line: string) => void;
}

export interface WakeDriver {
  readonly name: string;
  wake(ctx: WakeContext): Promise<void>;
}

export function runProcess(
  command: string,
  args: string[],
  opts: { stdin?: string; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`${command} timed out after ${opts.timeoutMs}ms`));
      }, opts.timeoutMs);
    }

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });

    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin);
    }
    child.stdin.end();
  });
}
