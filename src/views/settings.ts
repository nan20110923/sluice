import { api, type AppConfig, type NetworkMode, type SessionStrategy, type UpdateStatus } from '../api';
import {
  applyTheme,
  errorText,
  getThemeChoice,
  icon,
  nextFrame,
  prefersReducedMotion,
  readFlag,
  segmented,
  setSegment,
  switchControl,
  toast,
  toastError,
  writeFlag,
  type ThemeChoice,
} from '../ui';


/** Saves as you go; flashes a check next to the thing you changed. */
function ack(scope: string): void {
  const el = document.querySelector<HTMLElement>(`[data-ack="${scope}"]`);
  if (!el) return;
  el.classList.remove('on');
  void el.offsetWidth;
  el.classList.add('on');
  window.setTimeout(() => el.classList.remove('on'), 1800);
}

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div>
          <h1>设置</h1>
        </div>
        <div class="page-actions">
          <span class="hint">更改立即生效 · 自动保存</span>
        </div>
      </header>

      <div class="section">
        <span class="label">外观</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">主题</div>
              <div class="row-hint">跟随系统会随 macOS 外观自动切换</div>
            </div>
            <div id="st-theme"></div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">减少动态效果</div>
              <div class="row-hint">系统开启「减弱动态效果」时自动生效；这里可单独覆盖</div>
            </div>
            <div class="inline-actions">
              <span class="saved-flag" data-ack="motion">${icon('check')}已保存</span>
              <div id="st-motion"></div>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">端口</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">监听端口</div>
              <div class="row-hint" id="st-port-hint">自动模式优先复用上次成功的端口</div>
            </div>
            <div class="inline-actions">
              <span class="saved-flag" data-ack="port">${icon('check')}已保存</span>
              <div id="st-port-mode"></div>
            </div>
          </div>
          <div class="reveal" id="st-port-fixed-wrap">
            <div>
              <div class="row">
                <span class="row-label">固定端口</span>
                <input class="field mono" id="st-port-value" style="width:120px; text-align:right;" inputmode="numeric" placeholder="8800" />
              </div>
            </div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">端口范围</div>
              <div class="row-hint">自动模式在这个区间内挑选空闲端口</div>
            </div>
            <span class="row-value" id="st-range">—</span>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">上次成功端口</div>
            </div>
            <span class="row-value strong" id="st-last">—</span>
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">启动</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">开机自启</div>
              <div class="row-hint">写入 LaunchAgent，登录时隐藏启动；崩溃后自动拉起</div>
            </div>
            <div id="st-autostart"></div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">LaunchAgent 文件</div>
              <div class="hint mono truncate" id="st-plist">—</div>
            </div>
            <span class="row-value" id="st-plist-exists">—</span>
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">客户端</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">models.json 路径</div>
              <div class="hint mono truncate" id="st-client-now" title="">留空则自动探测</div>
            </div>
          </div>
          <div style="padding: 4px 0 12px;">
            <div class="input-wrap">
              <input class="field mono" id="st-client-path" placeholder="留空自动探测 · ~/.workbuddy/models.json" autocomplete="off" spellcheck="false" />
              <button class="icon-btn" id="st-client-clear" title="清除自定义路径" aria-label="清除自定义路径">${icon('err', 14)}</button>
            </div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">切换上游时自动写入</div>
              <div class="row-hint">切换后立刻把模型列表同步给客户端</div>
            </div>
            <div id="st-auto-apply"></div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">检测到漂移时自动修复</div>
              <div class="row-hint">托管条目被外部修改时自动补回，有写回上限</div>
            </div>
            <div id="st-auto-heal"></div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">本地令牌</div>
              <div class="hint mono" id="st-token">—</div>
            </div>
            <button class="btn danger" id="st-regen">${icon('restart')}<span>重新生成</span></button>
          </div>
          <div class="reveal" id="st-regen-warn">
            <div>
              <div class="banner info" style="margin-top:10px; margin-bottom:12px;">
                ${icon('info')}
                <span class="banner-body">重新生成会立刻重写所有托管条目；已连接的客户端需要换成新令牌，否则会收到 401。</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">会话与网络</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">默认会话策略</div>
              <div class="row-hint" id="st-strategy-hint">上游未单独配置时使用</div>
            </div>
            <div class="select-wrap" style="width:150px;">
              <select class="field" id="st-strategy">
                <option value="content">内容哈希</option>
                <option value="fixed">固定值</option>
                <option value="passthrough">透传客户端</option>
              </select>
            </div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">会话前缀</div>
              <div class="row-hint">派生出的会话值会带上这个前缀</div>
            </div>
            <input class="field mono" id="st-prefix" style="width:150px; text-align:right;" placeholder="sluice-" autocomplete="off" />
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">网络模式</div>
              <div class="row-hint">跟随系统会读取 macOS 代理与 HTTP(S)_PROXY</div>
            </div>
            <div id="st-network"></div>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">User-Agent</div>
              <div class="row-hint">默认如实透传客户端 UA，避免上游按 UA 限流</div>
            </div>
          </div>
          <div style="padding-bottom: 4px;">
            <input class="field mono" id="st-ua" autocomplete="off" spellcheck="false" />
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">关于与更新</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">当前版本</div>
              <div class="row-hint">更新包由 GitHub Releases 分发，并在安装前校验签名</div>
            </div>
            <span class="row-value strong" id="st-version">—</span>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">启动时检查更新</div>
              <div class="row-hint">启动几秒后静默检查一次；失败不会打扰你</div>
            </div>
            <div id="st-update-auto"></div>
          </div>
          <div class="row" id="st-update-row">
            <div class="row-stack">
              <div class="row-label" id="st-update-title">检查更新</div>
              <div class="row-hint" id="st-update-hint">手动检查会立即联网并明确报告结果</div>
            </div>
            <div class="inline-actions" id="st-update-actions">
              <button class="btn ghost" id="st-update-check">${icon('restart')}<span>检查</span></button>
            </div>
          </div>
          <div class="reveal" id="st-update-progress-wrap">
            <div>
              <div class="progress-row">
                <div class="progress-track"><div class="progress-fill" id="st-update-fill"></div></div>
                <span class="progress-label" id="st-update-pct"></span>
              </div>
            </div>
          </div>
          <div class="reveal" id="st-update-notes-wrap">
            <div>
              <div class="update-notes" id="st-update-notes"></div>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="card flush">
          <div style="padding: 0 18px;">
            <button class="disclosure-trigger" id="st-adv" aria-expanded="false" aria-controls="st-adv-body">
              ${icon('chevron', 13)}
              <span>诊断与路径</span>
            </button>
            <div class="disclosure-body" id="st-adv-body">
              <div>
                <div class="row">
                  <span class="row-label">配置</span>
                  <span class="row-value" id="st-path-config">—</span>
                </div>
                <div class="row">
                  <span class="row-label">日志</span>
                  <span class="row-value" id="st-path-logs">—</span>
                </div>
                <div class="row" style="border-bottom:none;">
                  <span class="row-label">备份</span>
                  <span class="row-value" id="st-path-backups">—</span>
                </div>
                <div style="height:12px;"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  void boot(root);
  wire(root);
  // The view is mounted once for the life of the window; the listener stays
  // attached and only paints while this page is the active one.
  if (!listeningForUpdates) {
    listeningForUpdates = true;
    attachUpdateListener(root);
  }
}

let listeningForUpdates = false;

/* -------------------------------------------------------------------- boot */

async function boot(root: HTMLElement): Promise<void> {
  try {
    const [config, autostart, appPaths, update] = await Promise.all([
      api.config(),
      api.autostartStatus(),
      api.appPaths(),
      api.updateStatus(),
    ]);
    fill(root, config, autostart.enabled, autostart.plist_path, autostart.executable_exists, appPaths);
    renderUpdate(root, update);
  } catch (err) {
    toastError(err, '设置未能加载');
  }
}

function fill(
  root: HTMLElement,
  config: AppConfig,
  autostartEnabled: boolean,
  plistPath: string,
  executableExists: boolean,
  appPaths: { config: string; logs: string; backups: string },
): void {
  /* ---- theme ---- */
  const themeHost = root.querySelector<HTMLElement>('#st-theme')!;
  const choice = getThemeChoice();
  const themeSeg = segmented(
    [
      { value: 'system', label: '跟随系统' },
      { value: 'light', label: '浅色' },
      { value: 'dark', label: '深色' },
    ],
    choice,
    (value) => {
      applyTheme(value as ThemeChoice);
      setSegment(themeSeg, value);
      ack('theme');
    },
    '主题外观',
    'st-theme',
  );
  themeHost.replaceWith(themeSeg);

  /* ---- reduced motion (informational override) ---- */
  const motionHost = root.querySelector<HTMLElement>('#st-motion')!;
  const osReduce = prefersReducedMotion();
  const storedReduce = readFlag('sluice.reduceMotion');
  const motionOn = storedReduce === null ? osReduce : storedReduce === 'true';
  const motionSwitch = switchControl(motionOn, (next) => {
    writeFlag('sluice.reduceMotion', String(next));
    document.documentElement.classList.toggle('force-reduce', next);
    ack('motion');
    return next;
  });
  motionSwitch.id = 'st-motion';
  motionHost.replaceWith(motionSwitch);

  /* ---- port ---- */
  const port = config.global.port;
  const fixedWrap = root.querySelector<HTMLElement>('#st-port-fixed-wrap')!;
  const portHint = root.querySelector<HTMLElement>('#st-port-hint')!;
  const portValue = root.querySelector<HTMLInputElement>('#st-port-value')!;
  portValue.value = port.value?.toString() ?? '';

  const syncPortMode = (mode: 'auto' | 'fixed') => {
    fixedWrap.classList.toggle('open', mode === 'fixed');
    portHint.textContent =
      mode === 'fixed'
        ? '固定端口被占用时启动会失败，并给出占用提示'
        : '自动模式优先复用上次成功的端口';
  };
  syncPortMode(port.mode);

  const portHost = root.querySelector<HTMLElement>('#st-port-mode')!;
  const portSeg = segmented(
    [
      { value: 'auto', label: '自动' },
      { value: 'fixed', label: '固定' },
    ],
    port.mode,
    async (value) => {
      const mode = value as 'auto' | 'fixed';
      setSegment(portSeg, value);
      syncPortMode(mode);
      if (mode === 'fixed' && !portValue.value.trim()) {
        portValue.focus();
        return;
      }
      await savePort(mode, mode === 'fixed' ? Number(portValue.value) : null);
    },
    '端口模式',
    'st-port-mode',
  );
  portHost.replaceWith(portSeg);

  portValue.addEventListener('change', () => {
    const n = Number(portValue.value);
    if (!Number.isFinite(n) || n <= 0) {
      portValue.classList.add('invalid');
      return;
    }
    portValue.classList.remove('invalid');
    if (portSeg.querySelector('[aria-checked="true"]')?.getAttribute('data-value') === 'fixed') {
      void savePort('fixed', n);
    }
  });

  /* ---- autostart ---- */
  const autostartHost = root.querySelector<HTMLElement>('#st-autostart')!;
  const autostartSwitch = switchControl(autostartEnabled, async (next) => {
      const status = await api.setAutostart(next);
      const plist = root.querySelector<HTMLElement>('#st-plist');
      if (plist) plist.textContent = status.plist_path;
      const exists = root.querySelector<HTMLElement>('#st-plist-exists');
      if (exists) exists.textContent = status.executable_exists ? '可执行文件存在' : '可执行文件缺失';
      toast(status.enabled ? '已启用开机自启' : '已关闭开机自启', { kind: 'ok', ttl: 2800 });
      return status.enabled;
    });
  autostartSwitch.id = 'st-autostart';
  autostartHost.replaceWith(autostartSwitch);

  /* ---- client ---- */
  const pathInput = root.querySelector<HTMLInputElement>('#st-client-path')!;
  pathInput.value = config.client_models_path ?? '';
  root.querySelector<HTMLButtonElement>('#st-client-clear')!.addEventListener('click', async () => {
    pathInput.value = '';
    await api.setClientPath('');
    toast('已恢复自动探测', { kind: 'ok', ttl: 2400 });
    void boot(root);
  });
  pathInput.addEventListener('change', async () => {
    try {
      await api.setClientPath(pathInput.value.trim());
      toast('已更新客户端路径', { kind: 'ok', ttl: 2400 });
      void boot(root);
    } catch (err) {
      toastError(err, '路径未保存');
    }
  });

  const autoApply = switchControl(config.auto_apply_on_switch, async (next) => {
    await api.setAutoApply(next);
    return next;
  });
  autoApply.id = 'st-auto-apply';
  root.querySelector<HTMLElement>('#st-auto-apply')!.replaceWith(autoApply);

  const autoHeal = switchControl(config.auto_heal, async (next) => {
    await api.setAutoHeal(next);
    return next;
  });
  autoHeal.id = 'st-auto-heal';
  root.querySelector<HTMLElement>('#st-auto-heal')!.replaceWith(autoHeal);

  const regen = root.querySelector<HTMLButtonElement>('#st-regen')!;
  const regenWarn = root.querySelector<HTMLElement>('#st-regen-warn')!;

  // Arming shows the consequence where the user is looking, then retracts.
  const disarmRegen = () => {
    regen.dataset.armed = 'false';
    regen.classList.remove('armed');
    if (regen.isConnected) regen.innerHTML = `${icon('restart')}<span>重新生成</span>`;
    regenWarn.classList.remove('open');
    regen.removeEventListener('sluice:disarm', disarmRegen);
  };
  regen.addEventListener('sluice:disarm', disarmRegen);

  regen.addEventListener('click', async () => {
    if (regen.dataset.armed !== 'true') {
      regen.dataset.armed = 'true';
      regen.classList.add('armed');
      regen.innerHTML = `${icon('warn')}<span>确认重新生成</span>`;
      regenWarn.classList.add('open');
      regen.addEventListener('sluice:disarm', disarmRegen);
      window.setTimeout(() => {
        if (regen.dataset.armed === 'true') disarmRegen();
      }, 4000);
      return;
    }
    disarmRegen();
    regen.disabled = true;
    try {
      const token = await api.regenerateToken();
      const el = root.querySelector<HTMLElement>('#st-token');
      if (el) el.textContent = `${token.slice(0, 18)}…`;
      toast('已生成新令牌并重写托管条目', { kind: 'ok', ttl: 5200 });
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      toastError(err, '令牌未改变');
    } finally {
      regen.disabled = false;
      regen.innerHTML = `${icon('restart')}<span>重新生成</span>`;
    }
  });

  /* ---- session / network ---- */
  const strategy = root.querySelector<HTMLSelectElement>('#st-strategy')!;
  strategy.value = config.global.session_default_strategy;
  strategy.addEventListener('change', async () => {
    try {
      await api.setSessionDefaults(
        strategy.value as SessionStrategy,
        root.querySelector<HTMLInputElement>('#st-prefix')!.value.trim() || undefined,
      );
    } catch (err) {
      toastError(err, '会话策略未保存');
    }
  });

  const prefix = root.querySelector<HTMLInputElement>('#st-prefix')!;
  prefix.value = config.global.session_prefix;
  prefix.addEventListener('change', async () => {
    try {
      await api.setSessionDefaults(strategy.value as SessionStrategy, prefix.value.trim() || undefined);
      toast('已保存会话前缀', { kind: 'ok', ttl: 2200 });
    } catch (err) {
      toastError(err, '前缀未保存');
    }
  });

  const netHost = root.querySelector<HTMLElement>('#st-network')!;
  const netSeg = segmented(
    [
      { value: 'system', label: '跟随系统' },
      { value: 'direct', label: '直连' },
      { value: 'custom', label: '自定义' },
    ],
    config.global.network_mode,
    async (value) => {
      setSegment(netSeg, value);
      try {
        await api.setNetworkMode(value as NetworkMode);
        if (value === 'custom') {
          toast('自定义代理地址暂未开放，当前等同直连', { kind: 'info', ttl: 5000 });
        }
      } catch (err) {
        toastError(err, '网络模式未保存');
      }
    },
    '网络模式',
    'st-network',
  );
  netHost.replaceWith(netSeg);

  const ua = root.querySelector<HTMLInputElement>('#st-ua')!;
  ua.value = config.global.user_agent;
  ua.addEventListener('change', async () => {
    try {
      await api.setUserAgent(ua.value.trim());
      toast('已保存 User-Agent', { kind: 'ok', ttl: 2200 });
    } catch (err) {
      toastError(err, 'User-Agent 未保存');
    }
  });

  /* ---- text fills ---- */
  setText(root, '#st-range', `${port.range[0]}–${port.range[1]}`);
  setText(root, '#st-last', port.last_success?.toString() ?? '—');
  setText(root, '#st-plist', plistPath);
  setText(root, '#st-plist-exists', executableExists ? '可执行文件存在' : '可执行文件缺失');
  setText(root, '#st-client-now', config.client_models_path || '自动探测中');
  setText(root, '#st-token', `${config.token.slice(0, 18)}…`);
  setText(root, '#st-path-config', appPaths.config);
  setText(root, '#st-path-logs', appPaths.logs);
  setText(root, '#st-path-backups', appPaths.backups);

  /* ---- disclosure ---- */
  const adv = root.querySelector<HTMLButtonElement>('#st-adv')!;
  const advBody = root.querySelector<HTMLElement>('#st-adv-body')!;
  adv.addEventListener('click', () => {
    const open = adv.getAttribute('aria-expanded') !== 'true';
    adv.setAttribute('aria-expanded', String(open));
    advBody.classList.toggle('open', open);
  });

  // Apply the stored motion preference immediately (after paint, no flash).
  nextFrame(() => {
    document.documentElement.classList.toggle('force-reduce', motionOn);
  });
}

/* ------------------------------------------------------------------ update */

/**
 * The update card is a small state machine. Every stage names itself in words
 * next to the dot; no stage is ever conveyed by colour alone.
 */
function renderUpdate(root: HTMLElement, status: UpdateStatus): void {
  const version = root.querySelector<HTMLElement>('#st-version');
  if (version) {
    version.textContent = `v${status.current_version}`;
    version.title = status.current_version;
  }

  const autoHost = root.querySelector<HTMLElement>('#st-update-auto');
  if (autoHost && autoHost.tagName !== 'BUTTON') {
    const sw = switchControl(status.auto_check, async (next) => {
      await api.setAutoUpdateCheck(next);
      return next;
    });
    sw.id = 'st-update-auto';
    autoHost.replaceWith(sw);
  }

  const title = root.querySelector<HTMLElement>('#st-update-title');
  const hint = root.querySelector<HTMLElement>('#st-update-hint');
  const actions = root.querySelector<HTMLElement>('#st-update-actions');
  const progressWrap = root.querySelector<HTMLElement>('#st-update-progress-wrap');
  const fill = root.querySelector<HTMLElement>('#st-update-fill');
  const pct = root.querySelector<HTMLElement>('#st-update-pct');
  const notesWrap = root.querySelector<HTMLElement>('#st-update-notes-wrap');
  const notes = root.querySelector<HTMLElement>('#st-update-notes');
  if (!title || !hint || !actions || !progressWrap || !fill || !pct || !notesWrap || !notes) return;

  progressWrap.classList.toggle('open', status.stage === 'downloading');
  notesWrap.classList.toggle('open', status.stage === 'available' || status.stage === 'ready');
  notes.textContent = status.notes?.trim() || '这一版没有附发布说明。';

  const busy = status.stage === 'checking' || status.stage === 'downloading';
  const button = (id: string, label: string, iconName: string, primary: boolean): string =>
    `<button class="btn${primary ? ' primary' : ' ghost'}" id="${id}" ${busy ? 'disabled' : ''}>${icon(iconName)}<span>${label}</span></button>`;

  switch (status.stage) {
    case 'dev':
      title.textContent = '开发构建';
      hint.textContent = '调试构建不参与更新检查；打包后的应用才会联网';
      actions.innerHTML = '';
      break;

    case 'checking':
      title.textContent = '正在检查';
      hint.textContent = '正在读取发布信息';
      actions.innerHTML = button('st-update-check', '检查中', 'restart', false);
      break;

    case 'up_to_date':
      title.textContent = '已是最新';
      hint.textContent = `当前 v${status.current_version} 就是最新版本`;
      actions.innerHTML = button('st-update-check', '再检查一次', 'restart', false);
      break;

    case 'available':
      title.textContent = `发现 v${status.version ?? ''}`;
      hint.textContent = '下载并安装后需要重启一次才会生效';
      actions.innerHTML = `${button('st-update-restart', '重启并完成', 'play', true)}${button('st-update-install', '下载并安装', 'download', false)}`;
      break;

    case 'downloading':
      title.textContent = '正在下载';
      hint.textContent = '下载完成后会自动替换应用，不会中断代理设置';
      actions.innerHTML = button('st-update-check', '下载中', 'download', false);
      break;

    case 'ready':
      title.textContent = '已安装，等待重启';
      hint.textContent = '重启后运行新版本；当前代理会在退出前正常停止';
      actions.innerHTML = button('st-update-restart', '立即重启', 'restart', true);
      break;

    case 'failed':
      title.textContent = '检查失败';
      hint.textContent = status.error ?? '未知错误';
      actions.innerHTML = `${button('st-update-check', '重试', 'restart', false)}${button('st-update-release', '打开发布页', 'info', false)}`;
      break;

    default:
      title.textContent = '检查更新';
      hint.textContent = '手动检查会立即联网并明确报告结果';
      actions.innerHTML = button('st-update-check', '检查', 'restart', false);
      break;
  }

  if (status.stage === 'downloading') {
    const total = status.total;
    if (total && total > 0) {
      const ratio = Math.min(1, status.downloaded / total);
      fill.style.width = `${(ratio * 100).toFixed(1)}%`;
      pct.textContent = `${Math.round(ratio * 100)}%`;
    } else {
      // Unknown length: an indeterminate line, per the motion spec.
      fill.style.width = '38%';
      fill.classList.add('indeterminate');
      pct.textContent = '下载中';
    }
    if (total && total > 0) fill.classList.remove('indeterminate');
  } else {
    fill.style.width = '0%';
    fill.classList.remove('indeterminate');
    pct.textContent = '';
  }

  bindUpdateActions(root);
}

function bindUpdateActions(root: HTMLElement): void {
  const run = async (kind: 'check' | 'install' | 'restart' | 'release'): Promise<void> => {
    try {
      if (kind === 'check') {
        renderUpdate(root, await api.checkForUpdate());
      } else if (kind === 'install') {
        renderUpdate(root, await api.installUpdate());
      } else if (kind === 'restart') {
        await api.restartForUpdate();
      } else {
        await api.openReleasePage();
      }
    } catch (err) {
      toastError(err, '更新未完成');
    }
  };

  root.querySelector('#st-update-check')?.addEventListener('click', () => void run('check'));
  root.querySelector('#st-update-install')?.addEventListener('click', () => void run('install'));
  root.querySelector('#st-update-restart')?.addEventListener('click', () => void run('restart'));
  root.querySelector('#st-update-release')?.addEventListener('click', () => void run('release'));
}

/** Progress arrives from the Rust side while the download runs. */
function attachUpdateListener(root: HTMLElement): void {
  const bridge = (window as unknown as {
    __TAURI__?: { event?: { listen?: (name: string, cb: (e: { payload: unknown }) => void) => Promise<() => void> } };
  }).__TAURI__;
  if (!bridge?.event?.listen) return;

  void bridge.event
    .listen('update-status', (event) => {
      if (root.classList.contains('active')) renderUpdate(root, event.payload as UpdateStatus);
    })
    .catch(() => {
      /* the bridge may vanish during a reload */
    });
}

async function savePort(mode: 'auto' | 'fixed', value: number | null): Promise<void> {
  try {
    await api.setPortConfig(mode, value);
    ack('port');
    window.dispatchEvent(new CustomEvent('sluice:status'));
  } catch (err) {
    toast(errorText(err), { kind: 'err', ttl: 7000 });
  }
}

function setText(root: HTMLElement, selector: string, text: string): void {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) return;
  el.textContent = text;
  if (el.classList.contains('mono') || el.classList.contains('row-value')) el.title = text;
}

/* ------------------------------------------------------------------- wire */

function wire(root: HTMLElement): void {
  // 设置页没有保存按钮；⌘S 只是再确认一次已完成的状态。
  const visible = () => root.classList.contains('active');
  document.addEventListener('sluice:save', () => {
    if (visible()) toast('设置已自动保存', { kind: 'ok', ttl: 1800 });
  });
  document.addEventListener('sluice:refresh', () => {
    if (visible()) void boot(root);
  });
}
