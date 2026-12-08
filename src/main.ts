import { api, type StatusSnapshot } from './api';
import * as overview from './views/overview';
import * as upstreams from './views/upstreams';
import * as logs from './views/logs';
import * as settings from './views/settings';
import { toast, toastError, watchSystemTheme } from './ui';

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
  const power = document.getElementById('power');

  dot?.classList.toggle('on', status.running);
  if (state) state.textContent = status.running ? '运行中' : '已停止';
  if (addr) addr.textContent = status.running && status.port ? `127.0.0.1:${status.port}` : '未监听';
  power?.setAttribute('aria-label', status.running ? '代理运行中，点击停止' : '代理已停止，点击启动');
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

async function togglePower(btn?: HTMLButtonElement): Promise<void> {
  if (btn) btn.disabled = true;
  try {
    const status = await api.status();
    const next = status.running ? await api.stopProxy() : await api.startProxy();
    paintPower(next);
    if (current === 'overview') overview.apply(next);
    toast(next.running ? `已启动 · 127.0.0.1:${next.port}` : '已停止', {
      kind: 'ok',
      ttl: 3200,
    });
    window.dispatchEvent(new CustomEvent('sluice:status'));
  } catch (err) {
    toastError(err, '代理状态未改变');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ events */

for (const btn of document.querySelectorAll<HTMLElement>('.nav-item')) {
  btn.addEventListener('click', () => show(btn.dataset.view as ViewName));
}

document.getElementById('power')?.addEventListener('click', () => void togglePower());

window.addEventListener('sluice:status', () => void refreshStatus());

// The tray can change state behind the window's back.
window.addEventListener('focus', () => void refreshStatus());

// Tauri drag region: double-clicking the rail drag strip zooms, like a title bar.
document.querySelector('.rail-drag')?.addEventListener('dblclick', () => {
  const w = window as unknown as { __TAURI__?: { window?: { getCurrentWindow?: () => { toggleMaximize: () => void } } } };
  w.__TAURI__?.window?.getCurrentWindow?.().toggleMaximize();
});

/* --------------------------------------------------------------- shortcuts */

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: '⌘ 1 — 4', label: '切换 概览 / 上游 / 日志 / 设置' },
  { keys: '⌘ S', label: '保存当前编辑器' },
  { keys: '⌘ R', label: '刷新当前页面数据' },
  { keys: '⌘ K', label: '聚焦搜索 / 过滤器' },
  { keys: '/', label: '聚焦搜索（输入框外）' },
  { keys: '⌘ /', label: '打开或关闭本表' },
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

document.addEventListener('DOMContentLoaded', () => {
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
});

export { refreshStatus, togglePower };
