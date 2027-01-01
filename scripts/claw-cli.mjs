#!/usr/bin/env node
/**
 * Claw v4.0 Headless CLI (`claw-cli.mjs`)
 *
 * 零外部依赖 Node ESM CLI，直连 Claw 本机 `127.0.0.1:18789` Daemon HTTP API。
 *
 * 用法：
 *   node scripts/claw-cli.mjs health [--url http://127.0.0.1:18789]
 *   node scripts/claw-cli.mjs status [--token <bearer>] [--url <base>]
 *   node scripts/claw-cli.mjs missions [--token <bearer>] [--url <base>]
 *   node scripts/claw-cli.mjs run --title "..." --goal "..." [--token <bearer>] [--url <base>]
 *
 * 环境变量：
 *   CLAW_DAEMON_URL    默认 http://127.0.0.1:18789
 *   CLAW_DAEMON_TOKEN  Scoped Bearer Token（可被 --token 覆盖）
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:18789';

function printHelp() {
  const help = [
    'Claw v4.0 Local Daemon CLI',
    '',
    'Usage:',
    '  node scripts/claw-cli.mjs <command> [options]',
    '',
    'Commands:',
    '  health     Check daemon health (GET /v1/health, no token required)',
    '  status     Query daemon runtime status (GET /v1/status, requires read scope)',
    '  missions   List recent AGI missions (GET /v1/missions, requires read|mission scope)',
    '  run        Create a new AGI mission (POST /v1/missions, requires mission scope)',
    '',
    'Options:',
    '  --url <url>          Daemon base URL (default: $CLAW_DAEMON_URL or http://127.0.0.1:18789)',
    '  --token <token>      Bearer token (default: $CLAW_DAEMON_TOKEN)',
    '  --title <text>       Mission title (for `run`)',
    '  --goal <text>        Mission goal (for `run`)',
    '  --approval <mode>    Approval mode: plan_first | guard_risky | full_auto (for `run`)',
    '  --json               Print compact JSON output',
    '  -h, --help           Show help',
  ].join('\n');
  console.log(help);
}

/**
 * 解析 CLI 参数（无第三方依赖）。
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const flags = {
    url: process.env.CLAW_DAEMON_URL || DEFAULT_BASE_URL,
    token: process.env.CLAW_DAEMON_TOKEN || '',
    title: '',
    goal: '',
    approval: 'guard_risky',
    json: false,
    help: false,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--url' && argv[i + 1]) {
      flags.url = argv[++i];
    } else if (arg.startsWith('--url=')) {
      flags.url = arg.slice('--url='.length);
    } else if (arg === '--token' && argv[i + 1]) {
      flags.token = argv[++i];
    } else if (arg.startsWith('--token=')) {
      flags.token = arg.slice('--token='.length);
    } else if (arg === '--title' && argv[i + 1]) {
      flags.title = argv[++i];
    } else if (arg.startsWith('--title=')) {
      flags.title = arg.slice('--title='.length);
    } else if (arg === '--goal' && argv[i + 1]) {
      flags.goal = argv[++i];
    } else if (arg.startsWith('--goal=')) {
      flags.goal = arg.slice('--goal='.length);
    } else if (arg === '--approval' && argv[i + 1]) {
      flags.approval = argv[++i];
    } else if (arg.startsWith('--approval=')) {
      flags.approval = arg.slice('--approval='.length);
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  return { command: positional[0] || '', positional, flags };
}

/**
 * 校验 Daemon URL 严格指向本机回环地址，防止凭证外泄。
 * @param {string} rawUrl
 */
export function validateLoopbackBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid daemon URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    throw new Error(`Refusing to send Bearer token to non-loopback host: ${host}`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

async function requestDaemon({ baseUrl, path, method = 'GET', token, body }) {
  const safeBase = validateLoopbackBaseUrl(baseUrl);
  const headers = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${safeBase}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    const detail =
      data && typeof data === 'object' && 'error' in data
        ? String(data.error)
        : text || res.statusText;
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${detail}`);
  }
  return data;
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || !command) {
    printHelp();
    process.exit(flags.help ? 0 : 1);
  }

  try {
    let result;
    if (command === 'health') {
      result = await requestDaemon({
        baseUrl: flags.url,
        path: '/v1/health',
        method: 'GET',
      });
    } else if (command === 'status') {
      if (!flags.token) {
        throw new Error('Missing Bearer token. Pass --token <tok> or set CLAW_DAEMON_TOKEN.');
      }
      result = await requestDaemon({
        baseUrl: flags.url,
        path: '/v1/status',
        method: 'GET',
        token: flags.token,
      });
    } else if (command === 'missions') {
      if (!flags.token) {
        throw new Error('Missing Bearer token. Pass --token <tok> or set CLAW_DAEMON_TOKEN.');
      }
      result = await requestDaemon({
        baseUrl: flags.url,
        path: '/v1/missions',
        method: 'GET',
        token: flags.token,
      });
    } else if (command === 'run') {
      if (!flags.token) {
        throw new Error('Missing Bearer token. Pass --token <tok> or set CLAW_DAEMON_TOKEN.');
      }
      const goal = flags.goal || positional.slice(1).join(' ').trim();
      if (!goal) {
        throw new Error('Missing mission goal. Pass --goal "..." or a positional goal string.');
      }
      const title = flags.title || goal.slice(0, 48);
      result = await requestDaemon({
        baseUrl: flags.url,
        path: '/v1/missions',
        method: 'POST',
        token: flags.token,
        body: {
          title,
          goal,
          approvalMode: flags.approval,
        },
      });
    } else {
      throw new Error(`Unknown command "${command}". Supported: health, status, missions, run.`);
    }

    console.log(flags.json ? JSON.stringify(result) : JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[claw-cli] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));

if (isDirectRun) {
  void main();
}
