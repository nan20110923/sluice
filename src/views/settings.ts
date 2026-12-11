import { api, type AppConfig, type NetworkMode, type SessionStrategy, type UpdateStatus } from '../api';
import { isMac, isWindows } from '../platform';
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
      <header class="page-head" data-tauri-drag-region="deep">
        <h1 class="page-title">设置</h1>
        <div class="page-actions" data-tauri-drag-region="false">
          <span class="hint">更改立即生效</span>
        </div>
      </header>

      <section class="group first">
        <div class="card">
          <div class="row">
            <div class="row-main">
              <div class="row-title">外观</div>
            </div>
            <div class="row-control" id="st-theme"></div>
          </div>
          <div class="row">
            <div class="row-main">
              <div class="row-title">开机自启</div>
              <div class="row-desc">${
                isMac ? '登录时静默启动，崩溃后自动拉起' : '登录时静默启动（崩溃后不会自动拉起）'
              }</div>
            </div>
            <div class="row-control">
              <span class="saved-flag" data-ack="autostart">${icon('check')}已保存</span>
              <div id="st-autostart"></div>
            </div>
          </div>
          <div class="row">
            <div class="row-main">
              <div class="row-title">监听端口</div>
              <div class="row-desc" id="st-port-hint">自动挑选空闲端口</div>
            </div>
            <div class="row-control">
              <span class="saved-flag" data-ack="port">${icon('check')}已保存</span>
              <div id="st-port-mode"></div>
            </div>
          </div>
          <div class="reveal" id="st-port-fixed-wrap">
            <div>
              <div class="row">
                <div class="row-main">
                  <div class="row-title">固定端口</div>
                  <div class="row-desc">被占用时启动会失败并给出提示</div>
                </div>
                <div class="row-control">
                  <input class="field mono" id="st-port-value" style="width:88px; text-align:right;" inputmode="numeric" placeholder="8800" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="card">
          <div class="row">
            <div class="row-main">
              <div class="row-title">客户端 models.json</div>
              <div class="row-desc mono truncate" id="st-client-now">自动探测中</div>
            </div>
            <div class="row-control">
              <button class="btn plain" id="st-client-choose">更改</button>
            </div>
          </div>
          <div class="reveal" id="st-client-edit">
            <div>
              <div class="row">
                <div class="row-main">
                  <div class="input-wrap">
                    <input class="field mono" id="st-client-path" placeholder="留空自动探测 · ${
                      isMac ? '~/.workbuddy/models.json' : '%USERPROFILE%\\.workbuddy\\models.json'
                    }" autocomplete="off" spellcheck="false" />
                    <button class="icon-btn" id="st-client-clear" title="恢复自动探测" aria-label="恢复自动探测">${icon('err', 13)}</button>
                  </div>
                </div>
                <div class="row-control">
                  <button class="btn" id="st-client-save">保存路径</button>
                </div>
              </div>
            </div>
          </div>
          <div class="row">
            <div class="row-main">
              <div class="row-title">切换上游时自动写入</div>
              <div class="row-desc">切换后立刻把模型列表同步给客户端</div>
            </div>
            <div class="row-control">
              <div id="st-auto-apply"></div>
            </div>
          </div>
          <div class="row">
            <div class="row-main">
              <div class="row-title">检测到漂移时自动修复</div>
              <div class="row-desc">托管条目被外部修改时自动补回</div>
            </div>
            <div class="row-control">
              <div id="st-auto-heal"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="card">
          <div class="row">
            <div class="row-main">
              <div class="row-title">
                <span class="dot" id="st-update-dot" hidden></span>
                <span id="st-update-title">版本</span>
              </div>
              <div class="row-desc" id="st-update-hint">手动检查会立即联网并报告结果</div>
            </div>
            <div class="row-control">
              <span class="row-value" id="st-version">—</span>
              <div class="inline-actions" id="st-update-actions"></div>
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
          <div class="row">
            <div class="row-main">
              <div class="row-title">启动时检查更新</div>
              <div class="row-desc">启动几秒后静默检查一次，失败不会打扰你</div>
            </div>
            <div class="row-control">
              <div id="st-update-auto"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="card">
          <button class="adv" id="st-adv" aria-expanded="false" aria-controls="st-adv-body">
            ${icon('chevron', 11)}
            <span>高级</span>
            <span class="spacer" style="flex:1"></span>
            <span class="hint">会话、网络、令牌与路径</span>
          </button>
          <div class="adv-body" id="st-adv-body">
            <div>
              <div class="adv-inner">
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">默认会话策略</div>
                    <div class="row-desc" id="st-strategy-hint">上游未单独配置时使用</div>
                  </div>
                  <div class="row-control">
                    <div class="select-wrap" style="width:132px;">
                      <select class="field" id="st-strategy">
                        <option value="content">内容哈希</option>
                        <option value="fixed">固定值</option>
                        <option value="passthrough">透传客户端</option>
                      </select>
                    </div>
                  </div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">会话前缀</div>
                    <div class="row-desc">派生出的会话值会带上这个前缀</div>
                  </div>
                  <div class="row-control">
                    <input class="field mono" id="st-prefix" style="width:132px; text-align:right;" placeholder="sluice-" autocomplete="off" />
                  </div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">网络模式</div>
                    <div class="row-desc">跟随系统会读取系统代理设置与 HTTP(S)_PROXY</div>
                  </div>
                  <div class="row-control" id="st-network"></div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">User-Agent</div>
                    <div class="row-desc">默认如实透传，避免上游按 UA 限流</div>
                  </div>
                  <div class="row-control">
                    <input class="field mono" id="st-ua" style="width:200px; text-align:right;" autocomplete="off" spellcheck="false" />
                  </div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">本地令牌</div>
                    <div class="row-desc mono" id="st-token">—</div>
                  </div>
                  <div class="row-control">
                    <button class="btn danger" id="st-regen">${icon('restart', 12)}<span>重新生成</span></button>
                  </div>
                </div>
                <div class="reveal" id="st-regen-warn">
                  <div>
                    <div class="banner" style="margin:10px 16px 12px;">
                      ${icon('warn')}
                      <span class="banner-body">重新生成会立刻重写所有托管条目；已连接的客户端需要换成新令牌，否则会收到 401。</span>
                    </div>
                  </div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">减少动态效果</div>
                    <div class="row-desc">系统开启「减弱动态效果」时自动生效</div>
                  </div>
                  <div class="row-control">
                    <span class="saved-flag" data-ack="motion">${icon('check')}已保存</span>
                    <div id="st-motion"></div>
                  </div>
                </div>
                <div class="row">
                  <div class="row-main">
                    <div class="row-title">存储路径</div>
                    <div class="row-desc mono truncate" id="st-path-config" title="">—</div>
                    <div class="row-desc mono truncate" id="st-path-logs" title="">—</div>
                    <div class="row-desc mono truncate" id="st-path-backups" title="">—</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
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
    fill(root, config, autostart.enabled, appPaths);
    renderUpdate(root, update);
  } catch (err) {
    toastError(err, '设置未能加载');
  }
}

function fill(
  root: HTMLElement,
  config: AppConfig,
  autostartEnabled: boolean,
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
        ? '固定端口被占用时启动会失败'
        : '自动挑选空闲端口，优先复用上次成功的端口';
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
    ack('autostart');
    toast(status.enabled ? '已启用开机自启' : '已关闭开机自启', { kind: 'ok', ttl: 2800 });
    return status.enabled;
  });
  autostartSwitch.id = 'st-autostart';
  autostartHost.replaceWith(autostartSwitch);

  /* ---- client ---- */
  const pathInput = root.querySelector<HTMLInputElement>('#st-client-path')!;
  const clientEdit = root.querySelector<HTMLElement>('#st-client-edit')!;
  const chooseBtn = root.querySelector<HTMLButtonElement>('#st-client-choose')!;

  const openClientEdit = (open: boolean) => {
    clientEdit.classList.toggle('open', open);
    chooseBtn.textContent = open ? '收起' : '更改';
  };

  chooseBtn.addEventListener('click', () => {
    openClientEdit(!clientEdit.classList.contains('open'));
    if (clientEdit.classList.contains('open')) pathInput.focus();
  });

  pathInput.value = config.client_models_path ?? '';
  root.querySelector<HTMLButtonElement>('#st-client-clear')!.addEventListener('click', async () => {
    pathInput.value = '';
    try {
      await api.setClientPath('');
      toast('已恢复自动探测', { kind: 'ok', ttl: 2400 });
      void boot(root);
    } catch (err) {
      toastError(err, '路径未保存');
    }
  });

  root.querySelector<HTMLButtonElement>('#st-client-save')!.addEventListener('click', async () => {
    try {
      await api.setClientPath(pathInput.value.trim());
      toast('已更新客户端路径', { kind: 'ok', ttl: 2400 });
      openClientEdit(false);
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
    if (regen.isConnected) regen.innerHTML = `${icon('restart', 12)}<span>重新生成</span>`;
    regenWarn.classList.remove('open');
    regen.removeEventListener('sluice:disarm', disarmRegen);
  };
  regen.addEventListener('sluice:disarm', disarmRegen);

  regen.addEventListener('click', async () => {
    if (regen.dataset.armed !== 'true') {
      regen.dataset.armed = 'true';
      regen.classList.add('armed');
      regen.innerHTML = `${icon('warn', 12)}<span>确认重新生成</span>`;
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
      regen.innerHTML = `${icon('restart', 12)}<span>重新生成</span>`;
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
  // `custom` stays in the config enum so old files keep loading, but it is not
  // offered here: a picked-but-ignored option is worse than a missing one.
  const netSeg = segmented(
    [
      { value: 'system', label: '跟随系统' },
      { value: 'direct', label: '直连' },
    ],
    config.global.network_mode === 'custom' ? 'system' : config.global.network_mode,
    async (value) => {
      setSegment(netSeg, value);
      try {
        await api.setNetworkMode(value as NetworkMode);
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
  setText(root, '#st-client-now', config.client_models_path || '自动探测 · 未手动指定');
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
  const actions = root.querySelector<HTMLElement>('#st-update-actions');
  const hint = root.querySelector<HTMLElement>('#st-update-hint');
  const progressWrap = root.querySelector<HTMLElement>('#st-update-progress-wrap');
  const fill = root.querySelector<HTMLElement>('#st-update-fill');
  const pct = root.querySelector<HTMLElement>('#st-update-pct');
  const notesWrap = root.querySelector<HTMLElement>('#st-update-notes-wrap');
  const notes = root.querySelector<HTMLElement>('#st-update-notes');
  if (!actions || !hint || !progressWrap || !fill || !pct || !notesWrap || !notes) return;

  const autoHost = root.querySelector<HTMLElement>('#st-update-auto');
  if (autoHost && autoHost.tagName !== 'BUTTON') {
    const sw = switchControl(status.auto_check, async (next) => {
      await api.setAutoUpdateCheck(next);
      return next;
    });
    sw.id = 'st-update-auto';
    autoHost.replaceWith(sw);
  }

  progressWrap.classList.toggle('open', status.stage === 'downloading');
  notesWrap.classList.toggle('open', status.stage === 'available' || status.stage === 'ready');
  notes.textContent = status.notes?.trim() || '这一版没有附发布说明。';

  const busy = status.stage === 'checking' || status.stage === 'downloading';
  const button = (id: string, label: string, iconName: string, primary: boolean): string =>
    `<button class="btn${primary ? ' primary' : ''}" id="${id}" ${busy ? 'disabled' : ''}>${icon(iconName, 12)}<span>${label}</span></button>`;

  // The row title names the stage; the current version reads on the right.
  const title = root.querySelector<HTMLElement>('#st-update-title');
  const tone = root.querySelector<HTMLElement>('#st-update-dot');
  const version = root.querySelector<HTMLElement>('#st-version');
  if (version) {
    version.textContent = `v${status.current_version}`;
    version.title = `当前 v${status.current_version}`;
  }
  const setTitle = (text: string) => {
    if (title) title.textContent = text;
  };
  // Tone is a second channel, never the only one: the title always says the
  // same thing in words. Quiet stages get no dot at all.
  const setTone = (toneName: 'ok' | 'warn' | 'err' | null) => {
    if (!tone) return;
    tone.hidden = toneName === null;
    tone.classList.toggle('ok', toneName === 'ok');
    tone.classList.toggle('warn', toneName === 'warn');
    tone.classList.toggle('err', toneName === 'err');
  };

  switch (status.stage) {
    case 'dev':
      setTitle('版本');
      setTone(null);
      hint.textContent = '开发构建不参与更新检查';
      actions.innerHTML = '';
      break;

    case 'checking':
      setTitle('正在检查更新');
      setTone(null);
      hint.textContent = '正在读取发布信息…';
      actions.innerHTML = button('st-update-check', '检查中', 'restart', false);
      break;

    case 'up_to_date':
      setTitle('已是最新');
      setTone('ok');
      hint.textContent = `v${status.current_version} 就是最新版本`;
      actions.innerHTML = button('st-update-check', '再检查一次', 'restart', false);
      break;

    case 'available':
      setTitle(`发现 v${status.version ?? ''}`);
      setTone('warn');
      hint.textContent = isWindows ? '安装时应用会退出，完成后自动重新打开' : '安装后需要重启一次才会生效';
      actions.innerHTML = isWindows
        ? button('st-update-install', '下载并安装', 'download', true)
        : `${button('st-update-restart', '重启并完成', 'play', true)}${button('st-update-install', '下载并安装', 'download', false)}`;
      break;

    case 'downloading':
      setTitle('正在下载');
      setTone(null);
      hint.textContent = isWindows
        ? '下载完成后会关闭应用并启动安装程序'
        : '完成后自动替换应用，不会中断代理';
      actions.innerHTML = button('st-update-check', '下载中', 'download', false);
      break;

    // Windows never reaches this stage: the installer takes the process down
    // inside `download_and_install`. See `update::install`.
    case 'ready':
      setTitle('已安装，等待重启');
      setTone('ok');
      hint.textContent = '重启后运行新版本';
      actions.innerHTML = button('st-update-restart', '立即重启', 'restart', true);
      break;

    case 'failed':
      setTitle('检查失败');
      setTone('err');
      hint.textContent = status.error ?? '未知错误';
      actions.innerHTML = `${button('st-update-check', '重试', 'restart', false)}${button('st-update-release', '发布页', 'info', false)}`;
      break;

    default:
      setTitle('版本');
      setTone(null);
      hint.textContent = '手动检查会立即联网并报告结果';
      actions.innerHTML = button('st-update-check', '检查更新', 'restart', false);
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
  el.title = text;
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
