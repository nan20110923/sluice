import { api, type StatusSnapshot } from './api';
import { chord, isMac, isWindows, modLabel } from './platform';
import * as overview from './views/overview';
import * as upstreams from './views/upstreams';
import * as logs from './views/logs';
import * as settings from './views/settings';
import { toast, watchSystemTheme } from './ui';

type ViewName = 'overview' | 'upstreams' | 'logs' | 'settings';

const VIEWS: { name: ViewName; label: string; hint: string }[] = [
  { name: 'overview', label: '概览', hint: '运行状态与客户端同步' },
  { name: 'upstreams', label: '上游', hint: '地址、密钥、请求头与模型' },
  { name: 'logs', label: '日志', hint: '请求元数据流' },
  { name: 'settings', label: '设置', hint: '端口、自启与默认值' },
];
let current: ViewName = 'overview';
const mounted = new Set<ViewName>();

const roots: Record<ViewName, HTMLElement | null> = {
  overview: document.getElementById('view-overview'),
  upstreams: document.getElementById('view-upstreams'),
  logs: document.getElementById('view-logs'),
  settings: document.getElementById('view-settings'),
};

function show(name: ViewName): void {
  if (current === name && mounted.has(name)) {
    // Re-activating the current view is a no-op, but re-announce for focus.
    roots[name]?.querySelector<HTMLElement>('.page-head')?.scrollIntoView?.({ block: 'start' });
    return;
  }
  current = name;

  for (const btn of document.querySelectorAll<HTMLElement>('.nav-item')) {
    const isCurrent = btn.dataset.view === name;
    if (isCurrent) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }

  for (const view of document.querySelectorAll<HTMLElement>('.view')) {
    view.classList.toggle('active', view.id === `view-${name}`);
  }

  // Logs owns refresh timers; stop them when leaving.
  if (name !== 'logs') logs.unmount();

  const root = roots[name];
  if (root && !mounted.has(name)) {
    if (name === 'overview') overview.mount(root);
    if (name === 'upstreams') upstreams.mount(root);
    if (name === 'logs') logs.mount(root);
    if (name === 'settings') settings.mount(root);
    mounted.add(name);
  }

  const stage = document.getElementById('stage');
  if (typeof stage?.scrollTo === 'function') stage.scrollTo({ top: 0 });
  else if (stage) stage.scrollTop = 0;
  void refreshStatus();
}

/* ------------------------------------------------------------ status/power */

function paintPower(status: StatusSnapshot): void {
  const dot = document.getElementById('power-dot');
  const state = document.getElementById('power-state');
  const addr = document.getElementById('power-addr');

  dot?.classList.toggle('on', status.running);
  if (state) state.textContent = status.running ? '运行中' : '已停止';
  if (addr) addr.textContent = status.running && status.port ? `127.0.0.1:${status.port}` : '未监听';
}

async function refreshStatus(): Promise<void> {
  try {
    const status = await api.status();
    paintPower(status);
    if (current === 'overview') overview.apply(status);
  } catch {
    /* bridge not ready yet */
  }
}

/* ------------------------------------------------------------------ events */

for (const btn of document.querySelectorAll<HTMLElement>('.nav-item')) {
  btn.addEventListener('click', () => show(btn.dataset.view as ViewName));
}

window.addEventListener('sluice:status', () => void refreshStatus());

// Windows hides the window to the tray on close; explain it the first time.
window.addEventListener('close-hint', () => {
  toast('Sluice 仍在运行，代理未中断 · 点托盘图标可重新打开', { kind: 'info', ttl: 7000 });
});

// The tray can change state behind the window's back.
window.addEventListener('focus', () => void refreshStatus());

// Double-clicking a drag region zooms: Tauri's own drag script handles this via
// `internal_toggle_maximize`, so there is deliberately no custom dblclick
// handler here — adding one would toggle twice and cancel itself out.

/* --------------------------------------------------------------- shortcuts */

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: `${chord('1 — 4')}`, label: '切换 概览 / 上游 / 日志 / 设置' },
  { keys: chord('R'), label: '刷新当前页面数据' },
  { keys: chord('K'), label: '聚焦搜索 / 过滤器' },
  { keys: '/', label: '聚焦搜索（输入框外）' },
  { keys: chord('/'), label: '打开或关闭本表' },
  { keys: 'Esc', label: '关闭编辑器 / 取消待确认操作' },
];

function shortcutsDialog(): HTMLDialogElement | null {
  return document.getElementById('shortcuts') as HTMLDialogElement | null;
}

function mountShortcuts(): void {
  const body = document.getElementById('shortcuts-body');
  const dialog = shortcutsDialog();
  if (!body || !dialog) return;

  body.innerHTML = SHORTCUTS.map(
    (row) => `
      <div class="kbd-row">
        <span>${row.label}</span>
        <span>${row.keys
          .split(' ')
          .map((k) => (k === '—' || k === '/' || k === '1' || k === '4' ? `<span>${k}</span>` : `<kbd>${k}</kbd>`))
          .join(' ')}</span>
      </div>`,
  ).join('');

  document.getElementById('shortcuts-close')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function openShortcuts(): void {
  const dialog = shortcutsDialog();
  if (!dialog) return;
  if (dialog.open) {
    dialog.close();
    return;
  }
  // showModal is preferred (focus trap + Escape); fall back for older engines.
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

document.addEventListener('keydown', (event) => {
  const mod = event.metaKey || event.ctrlKey;
  const target = event.target as HTMLElement | null;
  const typing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target?.isContentEditable;

  if (mod && event.key >= '1' && event.key <= '4') {
    event.preventDefault();
    show(VIEWS[Number(event.key) - 1].name);
    return;
  }

  if (mod && event.key === '/') {
    event.preventDefault();
    openShortcuts();
    return;
  }

  if (event.key === 'Escape') {
    const dialog = shortcutsDialog();
    if (dialog?.open) {
      dialog.close();
      return;
    }
    // A single Esc must be enough to take back any armed destructive action.
    // Never synthesise a click here: on an armed control that would commit it.
    for (const armed of document.querySelectorAll<HTMLElement>('[data-armed="true"]')) {
      armed.dispatchEvent(new CustomEvent('sluice:disarm', { bubbles: false }));
    }
  }

  if (mod && event.key.toLowerCase() === 's') {
    // Let the active view decide; a view without a Save simply prevents.
    event.preventDefault();
    document.dispatchEvent(new CustomEvent('sluice:save'));
    return;
  }

  if (mod && event.key.toLowerCase() === 'r') {
    event.preventDefault();
    document.dispatchEvent(new CustomEvent('sluice:refresh'));
    void refreshStatus();
    return;
  }

  if (mod && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    document.querySelector<HTMLInputElement>('[data-search]')?.focus();
    return;
  }

  if (event.key === '/' && !typing) {
    const search = document.querySelector<HTMLInputElement>('[data-search]');
    if (search) {
      event.preventDefault();
      search.focus();
    }
  }
});

/* -------------------------------------------------------------------- boot */

/** Fill the shortcut badges and titles with this platform's modifier. */
function applyPlatformChrome(): void {
  document.documentElement.dataset.platform = isMac ? 'macos' : isWindows ? 'windows' : 'other';
  for (const el of document.querySelectorAll<HTMLElement>('.nav-key[data-key]')) {
    el.textContent = `${isMac ? modLabel : modLabel + ' '}${el.dataset.key}`;
  }
  for (const btn of document.querySelectorAll<HTMLElement>('.nav-item')) {
    const label = btn.querySelector('.nav-label')?.textContent?.trim();
    const key = btn.querySelector<HTMLElement>('.nav-key')?.dataset.key;
    if (label && key) btn.title = `${label} ${chord(key)}`;
  }
}

function boot(): void {
  applyPlatformChrome();
  mountShortcuts();
  watchSystemTheme();
  show('overview');
  void refreshStatus();

  const bridge = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  if (!bridge) {
    toast('未检测到 Tauri 桥接 · 请从桌面应用打开，浏览器中只显示静态界面', {
      kind: 'err',
      ttl: 9000,
    });
  }
}

// The bundle is a module: it may run before or after parsing finishes.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

export { refreshStatus };
