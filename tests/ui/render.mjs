#!/usr/bin/env node
/**
 * Headless UI check.
 *
 * Loads the built bundle in jsdom with a stubbed Tauri bridge, clicks each nav
 * item, and asserts the expected content and that the right commands were
 * invoked. This catches wiring mistakes that a screenshot cannot: a view that
 * silently throws, or a button bound to a command that no longer exists.
 */

import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const dist = path.join(repo, 'dist');

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const asset = fs
  .readdirSync(path.join(dist, 'assets'))
  .find((f) => f.endsWith('.js'));

if (!asset) {
  console.error('no built JS bundle found; run `npx vite build` first');
  process.exit(1);
}
const bundle = fs.readFileSync(path.join(dist, 'assets', asset), 'utf8');

const calls = [];
const status = {
  running: true,
  port: 8800,
  active_profile: 'opencode-go',
  active_profile_name: 'OpenCode Go',
  token_prefix: 'sk-sluice-abcdefg',
  models_json_path: '/Users/test/.workbuddy/models.json',
  managed_count: 3,
  autostart: false,
};

const responses = {
  get_status: status,
  get_config: {
    global: {
      port: { mode: 'auto', value: null, last_success: 8800, range: [8800, 8999] },
      session_default_strategy: 'content',
      session_prefix: 'sluice-',
      user_agent: 'sluice/0.1.0',
      network_mode: 'system',
      active_profile: 'opencode-go',
      profiles: [
        {
          id: 'opencode-go',
          name: 'OpenCode Go',
          upstream_base: 'https://opencode.ai/inference/go',
          client_url: 'http://127.0.0.1:{port}/v1/chat/completions',
          api_key: 'oc_sk_secret',
          headers: [{ name: 'x-opencode-session', value: '{{session}}' }],
          session_strategy: null,
          fixed_session: null,
          user_agent: null,
          network_mode: null,
          selected_models: ['deepseek-v4.1-flash'],
        },
      ],
    },
    token: 'sk-sluice-abcdefghijklmnop',
    client_models_path: null,
    auto_apply_on_switch: true,
    auto_heal: true,
    autostart: false,
  },
  list_profiles: [
    {
      id: 'opencode-go',
      name: 'OpenCode Go',
      upstream_base: 'https://opencode.ai/inference/go',
      client_url: 'http://127.0.0.1:{port}/v1/chat/completions',
      api_key: 'oc_sk_secret',
      headers: [{ name: 'x-opencode-session', value: '{{session}}' }],
      session_strategy: null,
      fixed_session: null,
      user_agent: null,
      network_mode: null,
      selected_models: ['deepseek-v4.1-flash'],
    },
  ],
  check_client_drift: { kinds: ['duplicates'], path: '/Users/test/.workbuddy/models.json' },
  load_cached_models: [
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      description: 'test',
      kind: 'chat',
      context_limit: 1000000,
      output_limit: 384000,
      supports_tool_call: true,
      supports_images: true,
      supports_reasoning: true,
      reasoning_efforts: ['low', 'high'],
      is_beta: false,
      chat_capable: true,
    },
    {
      id: 'jev-1.14',
      name: 'Jev',
      description: null,
      kind: 'decision',
      context_limit: 1000,
      output_limit: 100,
      supports_tool_call: false,
      supports_images: false,
      supports_reasoning: false,
      reasoning_efforts: [],
      is_beta: true,
      chat_capable: false,
    },
  ],
  get_logs: [
    {
      at: '2026-12-08T10:00:00.000Z',
      level: 'info',
      method: 'POST',
      path: '/v1/chat/completions',
      status: 200,
      elapsed_ms: 123,
      profile_id: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      session_prefix: 'sluice-1',
      request_bytes: 100,
      response_bytes: 200,
      error: null,
    },
  ],
  get_autostart_status: {
    enabled: false,
    plist_path: '/Users/test/Library/LaunchAgents/com.longpp.sluice.plist',
    executable: '/Applications/Sluice.app/Contents/MacOS/Sluice',
    executable_exists: true,
  },
  get_app_paths: {
    config: '/Users/test/Library/Application Support/Sluice/config.json',
    logs: '/Users/test/Library/Application Support/Sluice/logs',
    backups: '/Users/test/Library/Application Support/Sluice/backups',
  },
  get_client_path: '/Users/test/.workbuddy/models.json',
  set_port_config: status,
  set_session_defaults: null,
  set_network_mode: null,
  set_user_agent: null,
  set_client_path: null,
  set_auto_apply: null,
  set_auto_heal: null,
  set_selected_models: null,
  save_profile: { id: 'opencode-go' },
  sync_client_models: {
    added: 1,
    updated: 0,
    removed: 0,
    preserved: 2,
    unchanged: false,
    duplicateIds: [{ id: 'deepseek-v4.1-flash', vendors: ['OpenCode Go', 'Sluice'] }],
  },
};

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const { window } = dom;

window.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (!(cmd in responses)) throw new Error(`unexpected command: ${cmd}`);
      return responses[cmd];
    },
  },
};

window.fetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' });

// jsdom lacks structuredClone; WebKit (the real target) has it.
if (!window.structuredClone) {
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
}

// Run the bundle inside the jsdom window.
window.eval(bundle);
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  await wait(120);

  const doc = window.document;

  check('overview rendered', doc.getElementById('ov-state') !== null);
  check(
    'status shows running',
    (doc.getElementById('ov-state')?.textContent ?? '').includes('运行中'),
  );
  check(
    'duplicate banner shown',
    (doc.getElementById('ov-banner')?.textContent ?? '').includes('重复模型'),
  );

  const nav = [...doc.querySelectorAll('.nav-item')];
  check('four nav items', nav.length === 4, `got ${nav.length}`);

  // ---- upstreams ----
  nav.find((b) => b.dataset.view === 'upstreams').click();
  await wait(300);

  const upRoot = doc.getElementById('view-upstreams');
  check('upstreams view active', upRoot.classList.contains('active'));
  check(
    'profile listed',
    (upRoot.textContent ?? '').includes('OpenCode Go'),
  );
  check(
    'models rendered, non-chat excluded',
    upRoot.querySelectorAll('input[data-model]').length === 1,
    `checkboxes=${upRoot.querySelectorAll('input[data-model]').length}`,
  );
  check(
    'selected model pre-checked',
    upRoot.querySelector('input[data-model="deepseek-v4.1-flash"]')?.checked === true,
  );

  // open the editor and confirm the API key is loaded into the form
  upRoot.querySelector('[data-edit="opencode-go"]').click();
  await wait(120);
  const keyInput = upRoot.querySelector('#f-key');
  check('editor shows stored key', keyInput?.value === 'oc_sk_secret');

  // save it back; must round-trip through save_profile
  upRoot.querySelector('#f-save').click();
  await wait(120);
  check('save_profile invoked', calls.some((c) => c.cmd === 'save_profile'));
  const saved = calls.find((c) => c.cmd === 'save_profile');
  check('saved profile keeps key', saved?.args?.profile?.api_key === 'oc_sk_secret');
  check(
    'saved profile keeps headers',
    saved?.args?.profile?.headers?.[0]?.name === 'x-opencode-session',
  );

  // ---- logs ----
  nav.find((b) => b.dataset.view === 'logs').click();
  await wait(150);
  const logRoot = doc.getElementById('view-logs');
  check('logs view active', logRoot.classList.contains('active'));
  check(
    'log row rendered',
    (logRoot.querySelector('#lg-body')?.textContent ?? '').includes('/v1/chat/completions'),
  );
  check(
    'log count shown',
    (logRoot.querySelector('#lg-count')?.textContent ?? '').includes('1'),
  );

  // ---- settings ----
  nav.find((b) => b.dataset.view === 'settings').click();
  await wait(150);
  const setRoot = doc.getElementById('view-settings');
  check('settings view active', setRoot.classList.contains('active'));
  check(
    'port mode loaded',
    setRoot.querySelector('#st-port-mode')?.value === 'auto',
  );
  check(
    'client path field present',
    setRoot.querySelector('#st-client-path') !== null,
  );
  check(
    'app paths shown',
    (setRoot.querySelector('#st-path-config')?.textContent ?? '').includes('config.json'),
  );

  // saving settings must hit the individual setters
  setRoot.querySelector('#st-save').click();
  await wait(200);
  for (const cmd of ['set_port_config', 'set_session_defaults', 'set_network_mode', 'set_user_agent']) {
    check(`${cmd} invoked`, calls.some((c) => c.cmd === cmd));
  }

  // back to overview, timer should not leak
  nav.find((b) => b.dataset.view === 'overview').click();
  await wait(120);
  check('overview active again', doc.getElementById('view-overview').classList.contains('active'));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('ui test error:', err);
  process.exit(1);
});
