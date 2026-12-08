import { api } from './api';
import * as overview from './views/overview';
import * as upstreams from './views/upstreams';
import * as logs from './views/logs';
import * as settings from './views/settings';
import { toast } from './ui';

type ViewName = 'overview' | 'upstreams' | 'logs' | 'settings';
let current: ViewName = 'overview';
let mounted = new Set<ViewName>();

const roots: Record<ViewName, HTMLElement | null> = {
  overview: document.getElementById('view-overview'),
  upstreams: document.getElementById('view-upstreams'),
  logs: document.getElementById('view-logs'),
  settings: document.getElementById('view-settings'),
};

function show(name: ViewName): void {
  current = name;

  document.querySelectorAll<HTMLElement>('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll<HTMLElement>('.view').forEach((view) => {
    view.classList.toggle('active', view.id === `view-${name}`);
  });

  // Logs owns a refresh timer; stop it when leaving.
  if (name !== 'logs') logs.unmount();

  const root = roots[name];
  if (!root) return;

  if (!mounted.has(name)) {
    if (name === 'overview') overview.mount(root);
    if (name === 'upstreams') upstreams.mount(root);
    if (name === 'logs') logs.mount(root);
    if (name === 'settings') settings.mount(root);
    mounted.add(name);
  }
}

async function refreshStatus(): Promise<void> {
  try {
    const status = await api.status();
    if (current === 'overview') overview.apply(status);
    else {
      // Keep the sidebar indicator live on every page.
      document.getElementById('side-dot')?.classList.toggle('on', status.running);
      const side = document.getElementById('side-status');
      if (side) side.textContent = status.running ? `运行中 · ${status.port}` : '已停止';
    }
  } catch {
    /* bridge not ready yet */
  }
}

document.querySelectorAll<HTMLElement>('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => show(btn.dataset.view as ViewName));
});

window.addEventListener('sluice:status', () => void refreshStatus());

// The tray can change state behind the window's back.
window.addEventListener('focus', () => void refreshStatus());

document.addEventListener('DOMContentLoaded', () => {
  show('overview');
  void refreshStatus();

  const bridge = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  if (!bridge) {
    toast('未检测到 Tauri 桥接，请从桌面应用打开', 'err', 9000);
  }
});
