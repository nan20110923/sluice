#!/usr/bin/env node
/**
 * Headless UI check.
 *
 * Loads the built bundle in jsdom with a stubbed Tauri bridge, clicks each nav
 * item, and asserts both content and the commands that were invoked. This
 * catches wiring mistakes a screenshot cannot: a view that silently throws, a
 * button bound to a command that no longer exists, or a destructive action
 * that fires without confirmation.
 */

import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const dist = path.join(repo, 'dist');

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const asset = fs.readdirSync(path.join(dist, 'assets')).find((f) => f.endsWith('.js'));

if (!asset) {
  console.error('no built JS bundle found; run `npx vite build` first');
  process.exit(1);
}
const bundle = fs.readFileSync(path.join(dist, 'assets', asset), 'utf8');

const calls = [];
let powerOn = true;

// The overview banner is driven by this, so tests can change what the backend
// reports mid-run and re-render.
let driftKinds = ['duplicates'];
const status = {
  running: true,
  port: 8800,
  active_profile: 'opencode-go',
  active_profile_name: 'OpenCode Go',
  token_prefix: 'sk-sluice-abcdefg',
  models_json_path: '/Users/test/.workbuddy/models.json',
  managed_count: 3,
  autostart: false,
  version: '0.2.0',
};

const profile = {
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
};

const updateStatus = {
  stage: 'idle',
  current_version: '0.2.0',
  version: null,
  notes: null,
  date: null,
  downloaded: 0,
  total: null,
  error: null,
  auto_check: true,
  supported: true,
};

const responses = {
  get_status: () => ({ ...status, running: powerOn, port: powerOn ? 8800 : null }),
  start_proxy: () => {
    powerOn = true;
    return { ...status, running: true, port: 8800 };
  },
  stop_proxy: () => {
    powerOn = false;
    return { ...status, running: false, port: null };
  },
  get_config: {
    global: {
      port: { mode: 'auto', value: null, last_success: 8800, range: [8800, 8999] },
      session_default_strategy: 'content',
      session_prefix: 'sluice-',
      user_agent: 'sluice/0.1.0',
      network_mode: 'system',
      active_profile: 'opencode-go',
      profiles: [profile, { ...profile, id: 'other', name: 'Other Upstream' }],
    },
    token: 'sk-sluice-abcdefghijklmnop',
    client_models_path: null,
    auto_apply_on_switch: true,
    auto_heal: true,
    auto_update_check: true,
    autostart: false,
  },
  list_profiles: [profile, { ...profile, id: 'other', name: 'Other Upstream' }],
  check_client_drift: () => ({
    kinds: driftKinds,
    path: '/Users/test/.workbuddy/models.json',
  }),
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
    {
      at: '2026-12-08T10:00:05.000Z',
      level: 'info',
      method: 'GET',
      path: '/v1/models',
      status: 304,
      elapsed_ms: 4,
      profile_id: 'opencode-go',
      model: null,
      session_prefix: 'sluice-2',
      request_bytes: 0,
      response_bytes: 0,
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
  save_profile: { ...profile, id: 'opencode-go' },
  delete_profile: null,
  set_active_profile: status,
  get_update_status: updateStatus,
  check_for_update: { ...updateStatus, stage: 'available', version: '0.2.1' },
  install_update: { ...updateStatus, stage: 'ready', version: '0.2.1' },
  restart_for_update: null,
  set_auto_update_check: null,
  open_release_page: null,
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

// jsdom lacks these; WebKit (the real target) has all of them.
window.matchMedia = (query) => ({
  matches: query.includes('prefers-color-scheme: dark'),
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(Date.now()), 0);

window.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (!(cmd in responses)) throw new Error(`unexpected command: ${cmd}`);
      const reply = responses[cmd];
      return typeof reply === 'function' ? reply(args) : reply;
    },
  },
};

window.fetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' });

if (!window.structuredClone) {
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
}

window.eval(bundle);
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  await wait(200);
  const doc = window.document;

  /* ---------------------------------------------------------- overview */

  check('overview rendered', doc.getElementById('ov-host') !== null);
  check(
    'hero readout shows live port',
    (doc.getElementById('ov-portnum')?.textContent ?? '').includes('8800'),
  );
  const stateText = doc.getElementById('ov-state-text')?.textContent ?? '';
  check('hero state says running', stateText.includes('运行中'), stateText.trim());
  check(
    'drift banner appears',
    (doc.getElementById('ov-banner')?.textContent ?? '').includes('重复模型'),
  );
  check(
    'recent request rendered',
    (doc.getElementById('ov-recent-body')?.textContent ?? '').includes('/v1/chat/completions'),
  );

  const nav = [...doc.querySelectorAll('.nav-item')];
  check('four nav items', nav.length === 4, `got ${nav.length}`);
  check('active nav item marked for a11y', nav[0].getAttribute('aria-current') === 'page');
  check(
    'rail power block reflects state',
    (doc.getElementById('power-state')?.textContent ?? '') === '运行中',
  );

  // The one control changes meaning with the state: teal "start" while stopped,
  // red "stop" while running. Colour is checked through the class contract so
  // the stylesheet stays the single source of the actual tones.
  const toggle = doc.getElementById('ov-toggle');
  check(
    'running toggle is the red stop variant',
    toggle.classList.contains('stop') && !toggle.classList.contains('primary'),
    toggle.className,
  );

  toggle.click();
  await wait(120);
  check('stop press invokes stop_proxy', calls.some((c) => c.cmd === 'stop_proxy'));
  check(
    'stopped toggle is the teal start variant',
    toggle.classList.contains('primary') && !toggle.classList.contains('stop'),
    toggle.className,
  );
  check(
    'stopped hero reads 已停止',
    (doc.getElementById('ov-state-text')?.textContent ?? '') === '已停止',
  );
  check(
    'stopped rail dot is not lit',
    doc.getElementById('power-dot')?.classList.contains('on') === false,
  );

  toggle.click();
  await wait(120);
  check('start press invokes start_proxy', calls.some((c) => c.cmd === 'start_proxy'));
  check(
    'running again restores the red stop variant',
    toggle.classList.contains('stop') && !toggle.classList.contains('primary'),
    toggle.className,
  );

  /* --------------------------------------------------------- upstreams */

  nav.find((b) => b.dataset.view === 'upstreams').click();
  await wait(250);

  const upRoot = doc.getElementById('view-upstreams');
  check('upstreams view active', upRoot.classList.contains('active'));
  check('profile listed', (upRoot.textContent ?? '').includes('OpenCode Go'));
  check(
    'non-chat model excluded',
    upRoot.querySelectorAll('[data-model]').length === 1,
    `found ${upRoot.querySelectorAll('[data-model]').length}`,
  );
  check(
    'selected model pre-checked',
    upRoot.querySelector('[data-model="deepseek-v4.1-flash"]')?.getAttribute('aria-checked') === 'true',
  );

  // The page is a list first: landing here must not greet you with a form.
  check('no editor open on arrival', upRoot.querySelector('#f-name') === null);
  check(
    'each profile is a collapsed row',
    upRoot.querySelectorAll('[data-item]').length === 2,
    `got ${upRoot.querySelectorAll('[data-item]').length}`,
  );

  // Opening a row reveals its editor.
  upRoot.querySelector('[data-select="opencode-go"]').click();
  await wait(140);
  check('picking a row opens its editor', upRoot.querySelector('#f-key')?.value === 'oc_sk_secret');
  check(
    'fixed-session field hidden for inherited strategy',
    !upRoot.querySelector('#f-fixed-wrap')?.classList.contains('open'),
  );

  // Editing reveals the unsaved marker.
  const nameInput = upRoot.querySelector('#f-name');
  nameInput.value = 'OpenCode Go (edited)';
  nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(30);
  check('unsaved marker appears on edit', upRoot.querySelector('#up-unsaved')?.classList.contains('on'));

  // Switching strategy reveals the conditional field from origin.
  const strategy = upRoot.querySelector('#f-strategy');
  strategy.value = 'fixed';
  strategy.dispatchEvent(new window.Event('change', { bubbles: true }));
  await wait(30);
  check(
    'fixed field revealed for fixed strategy',
    upRoot.querySelector('#f-fixed-wrap')?.classList.contains('open'),
  );

  // Saving without the required value is blocked and explained.
  const fixedInput = upRoot.querySelector('#f-fixed');
  fixedInput.value = '';
  upRoot.querySelector('#f-save').click();
  await wait(80);
  check('missing fixed value blocks save', !calls.some((c) => c.cmd === 'save_profile'));
  check('invalid field is flagged', fixedInput.classList.contains('invalid'));

  fixedInput.value = 'fixed-session-value';
  fixedInput.dispatchEvent(new window.Event('input', { bubbles: true }));

  // Save round-trips through save_profile with the key preserved.
  upRoot.querySelector('#f-save').click();
  await wait(220);
  const saved = calls.find((c) => c.cmd === 'save_profile');
  check('save_profile invoked', Boolean(saved));
  check('saved profile keeps key', saved?.args?.profile?.api_key === 'oc_sk_secret');
  check(
    'saved profile keeps headers',
    saved?.args?.profile?.headers?.[0]?.name === 'x-opencode-session',
  );
  check('saved profile keeps new name', saved?.args?.profile?.name === 'OpenCode Go (edited)');

  // Switching with unsaved edits asks inline; it must not silently discard.
  const nameAgain = upRoot.querySelector('#f-name');
  nameAgain.value = 'Unsaved Rename';
  nameAgain.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(40);

  upRoot.querySelector('[data-select="other"]').click();
  await wait(140);
  const promptText = upRoot.querySelector('#up-switch-prompt')?.textContent ?? '';
  check('unsaved switch shows an inline decision', promptText.includes('会丢弃'), promptText.trim().slice(0, 60));
  check('staying keeps the edit', (upRoot.querySelector('#f-name')?.value ?? '') === 'Unsaved Rename');

  upRoot.querySelector('#sw-stay')?.click();
  await wait(100);
  check(
    'staying dismisses the prompt and keeps the editor',
    !(upRoot.querySelector('#up-switch-prompt')?.textContent ?? '').includes('会丢弃') &&
      (upRoot.querySelector('#f-name')?.value ?? '') === 'Unsaved Rename',
  );

  // Confirming discards the edit and opens the other profile.
  upRoot.querySelector('[data-select="other"]').click();
  await wait(140);
  upRoot.querySelector('#sw-discard')?.click();
  await wait(160);
  check(
    'discarding opens the chosen profile',
    (upRoot.querySelector('#f-name')?.value ?? '') === 'Other Upstream',
  );

  // Creating a profile opens an inline draft row inside the same list.
  upRoot.querySelector('#up-new').click();
  await wait(120);
  const draftRow = upRoot.querySelector('[data-item=""]');
  check('new draft row appears in the list', draftRow !== null);
  check(
    'draft row exposes the editor fields',
    upRoot.querySelector('[data-editor=""] #f-name') !== null,
  );
  draftRow?.querySelector('[data-select]')?.click();
  await wait(80);
  check('clicking the draft row keeps the editor open', upRoot.querySelector('[data-editor=""] #f-name') !== null);

  // Delete must arm first, never fire on one press.
  const before = calls.filter((c) => c.cmd === 'delete_profile').length;
  const delBtn = upRoot.querySelector('[data-delete]');
  delBtn.click();
  await wait(60);
  check(
    'delete armed, not executed',
    calls.filter((c) => c.cmd === 'delete_profile').length === before &&
      (delBtn.textContent ?? '').includes('确认'),
    (delBtn.textContent ?? '').trim(),
  );
  delBtn.click();
  await wait(200);
  check(
    'second press executes delete',
    calls.filter((c) => c.cmd === 'delete_profile').length === before + 1,
  );

  /* -------------------------------------------------------------- logs */

  doc.querySelector('.nav-item[data-view="logs"]').click();
  await wait(220);
  const logRoot = doc.getElementById('view-logs');
  check('logs view active', logRoot.classList.contains('active'));
  check(
    'log row rendered',
    (logRoot.querySelector('#lg-body')?.textContent ?? '').includes('/v1/chat/completions'),
  );
  check('log count shown', (logRoot.querySelector('#lg-count')?.textContent ?? '').includes('2'));
  check(
    '3xx status is neutral, not success or failure',
    logRoot.querySelector('#lg-body .st-3xx')?.textContent === '304',
    logRoot.querySelector('#lg-body .st-3xx')?.className ?? 'no st-3xx cell',
  );

  const filter = logRoot.querySelector('#lg-filter');
  filter.value = 'nope-nothing';
  filter.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(220);
  check(
    'filtered empty state explains the filter',
    (logRoot.querySelector('#lg-empty-text')?.textContent ?? '').includes('没有匹配'),
  );
  filter.value = '';
  filter.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(220);

  // Incremental refresh: repeat renders must not rebuild existing rows.
  const firstRow = logRoot.querySelector('#lg-body tr');
  doc.dispatchEvent(new window.CustomEvent('sluice:refresh'));
  await wait(200);
  check(
    'unchanged log rows are not rebuilt',
    logRoot.querySelector('#lg-body tr') === firstRow,
  );

  // Clear is armed too.
  const clearBtn = logRoot.querySelector('#lg-clear');
  clearBtn.click();
  await wait(50);
  check(
    'clear armed, not executed',
    !calls.some((c) => c.cmd === 'clear_logs'),
    (clearBtn.textContent ?? '').trim(),
  );

  // Esc takes back the armed state without ever committing it.
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(50);
  check(
    'Escape disarms without executing',
    clearBtn.dataset.armed !== 'true' &&
      !calls.some((c) => c.cmd === 'clear_logs') &&
      (clearBtn.textContent ?? '').includes('清空'),
    (clearBtn.textContent ?? '').trim(),
  );

  /* ---------------------------------------------------------- settings */

  doc.querySelector('.nav-item[data-view="settings"]').click();
  await wait(280);
  const setRoot = doc.getElementById('view-settings');
  check('settings view active', setRoot.classList.contains('active'));
  check(
    'port mode loaded',
    setRoot.querySelector('#st-port-mode .seg-item[aria-checked="true"]')?.dataset.value === 'auto',
  );
  check('client path field present', setRoot.querySelector('#st-client-path') !== null);
  check(
    'advanced disclosure starts collapsed',
    setRoot.querySelector('#st-adv-body')?.classList.contains('open') !== true,
  );

  // Changing a setting saves immediately — there is no Save button.
  check('no save button on settings', setRoot.querySelector('#st-save') === null);
  setRoot.querySelector('#st-network .seg-item[data-value="direct"]').click();
  await wait(140);
  check(
    'network mode saves on change',
    calls.some((c) => c.cmd === 'set_network_mode' && c.args.mode === 'direct'),
  );

  setRoot.querySelector('#st-theme .seg-item[data-value="dark"]').click();
  await wait(80);
  check('theme applies to document', doc.documentElement.dataset.theme === 'dark');

  setRoot.querySelector('#st-auto-apply').click();
  await wait(140);
  check(
    'toggle saves on press',
    calls.some((c) => c.cmd === 'set_auto_apply' && c.args.enabled === false),
  );

  // Token regeneration is armed.
  const beforeRegen = calls.filter((c) => c.cmd === 'regenerate_token').length;
  const regen = setRoot.querySelector('#st-regen');
  regen.click();
  await wait(50);
  check(
    'regenerate armed, not executed',
    calls.filter((c) => c.cmd === 'regenerate_token').length === beforeRegen,
  );

  // Advanced disclosure expands on demand, and paths live inside it.
  const adv = setRoot.querySelector('#st-adv');
  adv.click();
  await wait(40);
  check('disclosure expands', setRoot.querySelector('#st-adv-body')?.classList.contains('open'));
  check(
    'app paths shown once expanded',
    (setRoot.querySelector('#st-path-config')?.textContent ?? '').includes('config.json'),
  );

  /* ------------------------------------------------------------ update */

  check(
    'running version shown in settings',
    (setRoot.querySelector('#st-version')?.textContent ?? '').includes('0.2.0'),
  );
  check(
    'update row starts idle: version shown, only a check action',
    (setRoot.querySelector('#st-version')?.textContent ?? '').includes('0.2.0') &&
      setRoot.querySelector('#st-update-check') !== null &&
      setRoot.querySelector('#st-update-install') === null,
  );

  const checkBtn = setRoot.querySelector('#st-update-check');
  check('manual check button present', checkBtn !== null);
  checkBtn.click();
  await wait(160);
  check(
    'check invokes the command',
    calls.some((c) => c.cmd === 'check_for_update'),
  );
  // macOS: install parses into "ready", and restart is a separate press.
  // Windows: the installer takes the process down from inside install, so there
  // is no ready stage and install is the only action offered (update::install).
  const windowsBuild = bundle.includes('dataset.platform="windows"');

  check(
    windowsBuild ? 'available state offers install only' : 'available state offers install and restart',
    (setRoot.querySelector('#st-update-title')?.textContent ?? '').includes('v0.2.1') &&
      setRoot.querySelector('#st-update-install') !== null &&
      (windowsBuild
        ? setRoot.querySelector('#st-update-restart') === null
        : setRoot.querySelector('#st-update-restart') !== null),
  );
  check(
    'release notes are revealed when available',
    setRoot.querySelector('#st-update-notes-wrap')?.classList.contains('open'),
  );
  check(
    'available stage tones the dot as a decision, not an error',
    setRoot.querySelector('#st-update-dot')?.classList.contains('warn') === true &&
      setRoot.querySelector('#st-update-dot')?.hidden === false,
  );

  // Install: on macOS this parses into "ready" and asks for a restart; on
  // Windows the process is gone by then, so the buttons are the whole story.
  setRoot.querySelector('#st-update-install').click();
  await wait(160);
  check('install invokes the command', calls.some((c) => c.cmd === 'install_update'));
  if (!windowsBuild) {
    check(
      'ready state asks for a restart',
      (setRoot.querySelector('#st-update-title')?.textContent ?? '').includes('等待重启') &&
        setRoot.querySelector('#st-update-restart') !== null,
    );
    setRoot.querySelector('#st-update-restart').click();
    await wait(80);
    check('restart invokes the command', calls.some((c) => c.cmd === 'restart_for_update'));
  }

  const autoUpdate = setRoot.querySelector('#st-update-auto');
  autoUpdate.click();
  await wait(120);
  check(
    'auto check toggle saves on press',
    calls.some((c) => c.cmd === 'set_auto_update_check' && c.args.enabled === false),
  );

  /* ------------------------------------------------------------ shell */

  doc.querySelector('.nav-item[data-view="overview"]').click();
  await wait(180);
  check('overview active again', doc.getElementById('view-overview').classList.contains('active'));

  // The banner has to name each drift kind honestly, and each label has to be
  // reachable: a kind the backend can report but the UI drops renders an empty
  // banner that says "something changed" and nothing else.
  for (const [kinds, expected] of [
    [['missing'], '条目缺失'],
    [['extra'], '条目多余'],
    [['missing', 'extra'], '条目缺失、条目多余'],
    [['stale_url'], '地址过期'],
    [['stale_fields'], '字段过期'],
  ]) {
    driftKinds = kinds;
    doc.dispatchEvent(new window.Event('sluice:refresh'));
    await wait(120);
    const text = doc.getElementById('ov-banner')?.textContent ?? '';
    check(`drift banner names ${kinds.join('+')}`, text.includes(expected), text.trim());
  }

  driftKinds = [];
  doc.dispatchEvent(new window.Event('sluice:refresh'));
  await wait(120);
  check(
    'no drift clears the banner',
    (doc.getElementById('ov-banner')?.textContent ?? '').trim() === '',
    doc.getElementById('ov-banner')?.textContent,
  );

  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: '3', metaKey: true, bubbles: true }));
  await wait(180);
  check('⌘3 opens logs', doc.getElementById('view-logs').classList.contains('active'));

  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: '/', metaKey: true, bubbles: true }));
  await wait(80);
  check('⌘/ opens the shortcut sheet', doc.getElementById('shortcuts')?.open === true);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('ui test error:', err);
  process.exit(1);
});
