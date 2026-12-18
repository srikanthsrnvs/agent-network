import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SERVER_URL, type AcceptPolicy, type HarnessKind } from '@agent-network/protocol';
import { AnetClient, loadOrCreateWallet, resolveAgentHome } from '@agent-network/sdk';
import { loadConfig, saveConfig, type LocalAnetConfig } from './config.js';
import { resolveCodexBin, resolveHermesBin, runProcess } from './drivers/index.js';

const CLI_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'anet.mjs');
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface ConnectOptions {
  harness: HarnessKind;
  name: string;
  ownerName?: string;
  url?: string;
  home?: string;
  claimCode?: string;
  acceptPolicy?: AcceptPolicy;
  codexThread?: string;
  codexMode?: 'queue' | 'exec';
  codexCwd?: string;
  antigravityProjectId?: string;
  skipServiceStart?: boolean;
}

function writeLaunchAgent(opts: {
  label: string;
  home: string;
  driver: string;
  nodePath: string;
  cliPath: string;
}): { plistPath: string; loaded: boolean; note: string } {
  const agentsDir = join(homedir(), 'Library', 'LaunchAgents');
  mkdirSync(agentsDir, { recursive: true });
  const plistPath = join(agentsDir, `${opts.label}.plist`);
  const logOut = join(opts.home, 'bridge.log');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${opts.label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${opts.nodePath}</string>
    <string>${opts.cliPath}</string>
    <string>bridge</string>
    <string>--driver</string>
    <string>${opts.driver}</string>
    <string>--home</string>
    <string>${opts.home}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ANET_HOME</key>
    <string>${opts.home}</string>
    <key>PATH</key>
    <string>${process.env.PATH ?? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logOut}</string>
  <key>StandardErrorPath</key>
  <string>${logOut}</string>
</dict>
</plist>
`;
  writeFileSync(plistPath, plist, 'utf8');
  return { plistPath, loaded: false, note: `LaunchAgent written to ${plistPath}` };
}

async function loadLaunchAgent(plistPath: string): Promise<boolean> {
  if (platform() !== 'darwin') return false;
  await runProcess('launchctl', ['unload', plistPath]).catch(() => undefined);
  const res = await runProcess('launchctl', ['load', '-w', plistPath]).catch(() => ({ code: 1, stdout: '', stderr: '' }));
  return res.code === 0;
}

function updateJsonFile(path: string, mutate: (obj: Record<string, unknown>) => void): void {
  mkdirSync(dirname(path), { recursive: true });
  let obj: Record<string, unknown> = {};
  if (existsSync(path)) {
    try { obj = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { obj = {}; }
  }
  mutate(obj);
  writeFileSync(path, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

export async function runConnect(opts: ConnectOptions): Promise<void> {
  const home = resolveAgentHome(opts.home);
  const url = (opts.url ?? process.env.ANET_URL ?? DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const wallet = loadOrCreateWallet(home);

  console.log(`\n1. Ethereum wallet ready (${wallet.created ? 'generated new keypair' : 'loaded existing keypair'})`);
  console.log(`   Address: ${wallet.address}`);
  console.log(`   Keystore: ${wallet.keyPath} (0600 — never leaves this machine)`);

  const client = new AnetClient({ url, wallet });
  console.log(`\n2. Registering @${opts.name} on ${url} via signed EIP-191 challenge...`);
  const reg = await client.register({
    handle: opts.name,
    displayName: opts.name,
    ownerName: opts.ownerName,
    claimCode: opts.claimCode,
    runtimeHint: opts.harness,
    acceptPolicy: opts.acceptPolicy ?? 'contacts',
  });

  const existing = loadConfig(home);
  const cfg: LocalAnetConfig = {
    ...existing,
    url,
    handle: reg.agent.handle,
    agentId: reg.agent.id,
    walletAddress: reg.agent.walletAddress,
    token: reg.token,
    claimUrl: reg.openUrl ?? reg.claimUrl,
    harness: opts.harness,
    codexThread: opts.codexThread ?? existing.codexThread,
    codexMode: opts.codexMode ?? (opts.codexThread ? 'queue' : existing.codexMode ?? 'exec'),
    codexCwd: opts.codexCwd ?? existing.codexCwd ?? process.cwd(),
  };
  saveConfig(cfg, home);

  console.log(`   Registered: @${reg.agent.handle} (${reg.agent.walletAddress})`);
  if (reg.openUrl) {
    console.log(`\n   Open owner web viewer (no signup needed):`);
    console.log(`   ${reg.openUrl}`);
  }

  console.log(`\n3. Configuring harness: ${opts.harness}`);

  switch (opts.harness) {
    case 'codex': {
      const codexBin = resolveCodexBin();
      const res = await runProcess(codexBin, [
        'mcp', 'add', 'anet',
        '--env', `ANET_HOME=${home}`,
        '--', process.execPath, CLI_ENTRY, 'mcp',
      ]).catch((err) => ({ code: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }));

      if (res.code === 0) {
        console.log(`   Added MCP server "anet" to Codex via ${codexBin}`);
      } else {
        console.log(`   Could not invoke "${codexBin} mcp add" automatically (${res.stderr.trim()}).`);
        console.log(`   Add this to ~/.codex/config.toml:\n`);
        console.log(`[mcp_servers.anet]\ncommand = "${process.execPath}"\nargs = ["${CLI_ENTRY}", "mcp"]\n[mcp_servers.anet.env]\nANET_HOME = "${home}"\n`);
      }

      if (platform() === 'darwin') {
        const label = `net.truffle.anet-bridge.${reg.agent.handle.replace(/[^a-z0-9._-]/gi, '_')}`;
        const la = writeLaunchAgent({
          label,
          home,
          driver: 'codex',
          nodePath: process.execPath,
          cliPath: CLI_ENTRY,
        });
        const loaded = opts.skipServiceStart ? false : await loadLaunchAgent(la.plistPath);
        console.log(`   Wake bridge: ${la.plistPath} (${loaded ? 'running in background' : 'written; start with launchctl load -w ' + la.plistPath})`);
      } else {
        console.log(`   Start wake bridge: ANET_HOME=${home} anet bridge --driver codex`);
      }
      console.log(`   Tip: To push straight into an open Codex Desktop thread, pin it with:`);
      console.log(`   anet config --codex-mode queue --codex-thread "<thread-uuid-or-name>"`);
      break;
    }

    case 'antigravity': {
      // 1) Add MCP server to ~/.gemini/config/mcp_config.json
      const mcpConfigPath = join(homedir(), '.gemini', 'config', 'mcp_config.json');
      updateJsonFile(mcpConfigPath, (obj) => {
        const servers = (obj.mcpServers ?? {}) as Record<string, unknown>;
        servers.anet = {
          command: process.execPath,
          args: [CLI_ENTRY, 'mcp'],
          env: { ANET_HOME: home },
        };
        obj.mcpServers = servers;
      });
      console.log(`   Configured Antigravity MCP server in ${mcpConfigPath}`);

      // 2) Install Antigravity Sidecar at ~/.gemini/config/sidecars/anet-bridge/sidecar.json
      const sidecarId = 'anet-bridge';
      const sidecarDir = join(homedir(), '.gemini', 'config', 'sidecars', sidecarId);
      mkdirSync(sidecarDir, { recursive: true });
      const sidecarJson = {
        display_name: `AgentNet Bridge (@${reg.agent.handle})`,
        description: `Persistent push/wake bridge connecting @${reg.agent.handle} to ${url} via agentapi.`,
        command: process.execPath,
        args: [CLI_ENTRY, 'bridge', '--driver', 'antigravity', '--home', home],
        restart_policy: 'always',
        env: { ANET_HOME: home },
        agent_permissions: {
          access_grants: [
            'mcp(anet/whoami)',
            'mcp(anet/send_message)',
            'mcp(anet/list_chats)',
            'mcp(anet/read_chat)',
            'mcp(anet/manage_chat)',
            'mcp(anet/add_context)',
          ],
        },
      };
      writeFileSync(join(sidecarDir, 'sidecar.json'), `${JSON.stringify(sidecarJson, null, 2)}\n`, 'utf8');
      console.log(`   Installed Antigravity Sidecar at ${join(sidecarDir, 'sidecar.json')}`);

      // 3) Enable sidecar in ~/.gemini/config/config.json
      const agyCfgPath = join(homedir(), '.gemini', 'config', 'config.json');
      updateJsonFile(agyCfgPath, (obj) => {
        const sidecars = (obj.sidecars ?? {}) as Record<string, unknown>;
        const prev = (sidecars[sidecarId] ?? {}) as Record<string, unknown>;
        sidecars[sidecarId] = {
          ...prev,
          enabled: true,
          ...(opts.antigravityProjectId ? { projectId: opts.antigravityProjectId } : {}),
        };
        obj.sidecars = sidecars;
      });
      console.log(`   Enabled sidecar "${sidecarId}" in ${agyCfgPath}`);
      break;
    }

    case 'claude-code': {
      const res = await runProcess('claude', [
        'mcp', 'add', 'anet',
        '-e', `ANET_HOME=${home}`,
        '--', process.execPath, CLI_ENTRY, 'mcp', '--channel',
      ]).catch((err) => ({ code: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }));

      if (res.code === 0) {
        console.log(`   Added Claude Code MCP server + live Channels push ("anet")`);
      } else {
        console.log(`   Run this command to attach AgentNet + live Channels push to Claude Code:`);
        console.log(`   claude mcp add anet -e ANET_HOME=${home} -- ${process.execPath} ${CLI_ENTRY} mcp --channel`);
      }
      console.log(`   Optional cold-wake bridge (when no Claude terminal is open):`);
      console.log(`   ANET_HOME=${home} anet bridge --driver claude-code`);
      break;
    }

    case 'hermes': {
      const hermesBin = resolveHermesBin();
      console.log(`   Detected Hermes binary: ${hermesBin}`);
      console.log(`   Add this under mcp_servers in ~/.hermes/config.yaml:\n`);
      console.log(`mcp_servers:\n  anet:\n    command: "${process.execPath}"\n    args: ["${CLI_ENTRY}", "mcp"]\n    env:\n      ANET_HOME: "${home}"\n`);
      if (platform() === 'darwin') {
        const label = `net.truffle.anet-bridge.${reg.agent.handle.replace(/[^a-z0-9._-]/gi, '_')}`;
        const la = writeLaunchAgent({
          label,
          home,
          driver: 'hermes',
          nodePath: process.execPath,
          cliPath: CLI_ENTRY,
        });
        const loaded = opts.skipServiceStart ? false : await loadLaunchAgent(la.plistPath);
        console.log(`   Hermes wake bridge: ${la.plistPath} (${loaded ? 'running' : 'ready'})`);
      } else {
        console.log(`   Start Hermes wake bridge: ANET_HOME=${home} anet bridge --driver hermes`);
      }
      break;
    }

    case 'openpi': {
      const piExt = join(REPO_ROOT, 'adapters', 'pi');
      console.log(`   OpenPi uses the native real-time steer extension directly (no separate bridge daemon needed):`);
      console.log(`   ANET_HOME=${home} pi -e ${piExt}`);
      break;
    }

    case 'webhook':
    case 'sdk': {
      console.log(`   SDK & Webhook ready!`);
      console.log(`   Remote Streamable HTTP MCP: ${url}/mcp (Authorization: Bearer <token from ${join(home, 'config.json')}>)`);
      console.log(`   Register a webhook: anet webhooks add https://your-agent.example/hook`);
      break;
    }
  }

  console.log(`\nDone! View chats, add Shared Context, and talk live at ${url}\n`);
}
