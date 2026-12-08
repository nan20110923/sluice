import { api, type AppConfig, type NetworkMode, type SessionStrategy } from '../api';
import { esc, errorText, toast } from '../ui';

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <h1>设置</h1>
    <p class="hint">端口、自启、客户端路径与会话默认值。</p>

    <div class="card">
      <div class="card-title">端口</div>
      <div class="row">
        <div>
          <div class="row-label">模式</div>
          <div class="hint" style="margin:2px 0 0;">自动模式会优先复用上次成功的端口</div>
        </div>
        <select class="field" id="st-port-mode" style="width:140px;">
          <option value="auto">自动</option>
          <option value="fixed">固定</option>
        </select>
      </div>
      <div class="row" id="st-port-row" style="display:none;">
        <span class="row-label">固定端口</span>
        <input class="field mono" id="st-port-value" style="width:120px;" placeholder="8919" />
      </div>
      <div class="row">
        <span class="row-label">端口范围</span>
        <span class="row-value mono" id="st-range">8800–8999</span>
      </div>
      <div class="row">
        <span class="row-label">上次成功端口</span>
        <span class="row-value mono" id="st-last">—</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">启动</div>
      <div class="row">
        <div>
          <div class="row-label">开机自启</div>
          <div class="hint" style="margin:2px 0 0;">写入 LaunchAgent，登录时隐藏启动；崩溃后自动拉起</div>
        </div>
        <button class="toggle" id="st-autostart"></button>
      </div>
      <div class="row">
        <span class="row-label">LaunchAgent 文件</span>
        <span class="row-value mono" id="st-plist">—</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">客户端</div>
      <div class="field-group">
        <label class="field-label">models.json 路径（留空自动探测）</label>
        <input class="field mono" id="st-client-path" placeholder="~/.workbuddy/models.json" />
      </div>
      <div class="row">
        <span class="row-label">切换上游时自动写入</span>
        <button class="toggle" id="st-auto-apply"></button>
      </div>
      <div class="row">
        <span class="row-label">检测到漂移时自动修复</span>
        <button class="toggle" id="st-auto-heal"></button>
      </div>
      <div class="row">
        <div>
          <div class="row-label">本地令牌</div>
          <div class="hint mono" id="st-token" style="margin:2px 0 0;">—</div>
        </div>
        <button class="btn" id="st-regen">重新生成</button>
      </div>
      <div class="banner info" style="margin-top:12px; margin-bottom:0;">
        重新生成令牌会重写所有 Sluice 托管的客户端条目。
      </div>
    </div>

    <div class="card">
      <div class="card-title">会话与网络</div>
      <div class="row">
        <div>
          <div class="row-label">默认会话策略</div>
          <div class="hint" style="margin:2px 0 0;">上游可用时整体切换后立即生效</div>
        </div>
        <select class="field" id="st-strategy" style="width:150px;">
          <option value="content">内容哈希</option>
          <option value="fixed">固定值</option>
          <option value="passthrough">透传客户端</option>
        </select>
      </div>
      <div class="field-group" style="margin-top:10px;">
        <label class="field-label">会话前缀</label>
        <input class="field mono" id="st-prefix" placeholder="sluice-" />
      </div>
      <div class="row">
        <div>
          <div class="row-label">网络模式</div>
          <div class="hint" style="margin:2px 0 0;">跟随系统会读取 macOS 代理与 HTTP(S)_PROXY</div>
        </div>
        <select class="field" id="st-network" style="width:150px;">
          <option value="system">跟随系统</option>
          <option value="direct">直连</option>
          <option value="custom">自定义</option>
        </select>
      </div>
      <div class="field-group" style="margin-top:10px;">
        <label class="field-label">User-Agent</label>
        <input class="field mono" id="st-ua" />
      </div>
    </div>

    <div class="card">
      <div class="card-title">路径</div>
      <div class="row"><span class="row-label">配置</span><span class="row-value mono" id="st-path-config">—</span></div>
      <div class="row"><span class="row-label">日志</span><span class="row-value mono" id="st-path-logs">—</span></div>
      <div class="row"><span class="row-label">备份</span><span class="row-value mono" id="st-path-backups">—</span></div>
    </div>

    <div style="display:flex; gap:8px;">
      <button class="btn primary" id="st-save">保存设置</button>
    </div>
  `;

  void boot(root);

  const portMode = root.querySelector<HTMLSelectElement>('#st-port-mode')!;
  portMode.addEventListener('change', () => {
    const row = root.querySelector<HTMLElement>('#st-port-row')!;
    row.style.display = portMode.value === 'fixed' ? 'flex' : 'none';
  });

  root.querySelector<HTMLButtonElement>('#st-autostart')!.addEventListener('click', async () => {
    const btn = root.querySelector<HTMLButtonElement>('#st-autostart')!;
    const next = !btn.classList.contains('on');
    try {
      const status = await api.setAutostart(next);
      btn.classList.toggle('on', status.enabled);
      toast(status.enabled ? '已启用开机自启' : '已关闭开机自启', 'ok', 5200);
    } catch (err) {
      toast(errorText(err), 'err', 8000);
    }
  });

  root.querySelector<HTMLButtonElement>('#st-auto-apply')!.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const next = !btn.classList.contains('on');
    await api.setAutoApply(next);
    btn.classList.toggle('on', next);
  });

  root.querySelector<HTMLButtonElement>('#st-auto-heal')!.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const next = !btn.classList.contains('on');
    await api.setAutoHeal(next);
    btn.classList.toggle('on', next);
  });

  root.querySelector<HTMLButtonElement>('#st-regen')!.addEventListener('click', async () => {
    try {
      const token = await api.regenerateToken();
      const el = root.querySelector<HTMLElement>('#st-token');
      if (el) el.textContent = `${token.slice(0, 16)}…`;
      toast('已生成新令牌并同步客户端', 'ok', 5200);
    } catch (err) {
      toast(errorText(err), 'err', 8000);
    }
  });

  root.querySelector<HTMLButtonElement>('#st-save')!.addEventListener('click', async () => {
    const mode = portMode.value as 'auto' | 'fixed';
    const valueRaw = root.querySelector<HTMLInputElement>('#st-port-value')!.value.trim();
    const value = valueRaw ? Number(valueRaw) : null;

    try {
      await api.setPortConfig(mode, value);

      const strategy = root.querySelector<HTMLSelectElement>('#st-strategy')!.value as SessionStrategy;
      const prefix = root.querySelector<HTMLInputElement>('#st-prefix')!.value.trim();
      await api.setSessionDefaults(strategy, prefix || undefined);

      const network = root.querySelector<HTMLSelectElement>('#st-network')!.value as NetworkMode;
      await api.setNetworkMode(network);

      const ua = root.querySelector<HTMLInputElement>('#st-ua')!.value.trim();
      await api.setUserAgent(ua);

      const clientPath = root.querySelector<HTMLInputElement>('#st-client-path')!.value.trim();
      await api.setClientPath(clientPath);

      toast('设置已保存', 'ok', 4200);
      window.dispatchEvent(new CustomEvent('sluice:status'));
      void boot(root);
    } catch (err) {
      toast(errorText(err), 'err', 8000);
    }
  });
}

async function boot(root: HTMLElement): Promise<void> {
  try {
    const [cfg, status, autostart, paths] = await Promise.all([
      api.config(),
      api.status(),
      api.autostartStatus(),
      api.appPaths(),
    ]);

    fill(root, cfg, status.autostart, autostart.enabled, autostart.plist_path, paths);
  } catch (err) {
    toast(errorText(err), 'err', 8000);
  }
}

function fill(
  root: HTMLElement,
  cfg: AppConfig,
  autostartEnabled: boolean,
  plistEnabled: boolean,
  plistPath: string,
  paths: { config: string; logs: string; backups: string },
): void {
  const port = cfg.global.port;
  const mode = root.querySelector<HTMLSelectElement>('#st-port-mode')!;
  mode.value = port.mode;
  root.querySelector<HTMLElement>('#st-port-row')!.style.display =
    port.mode === 'fixed' ? 'flex' : 'none';

  root.querySelector<HTMLInputElement>('#st-port-value')!.value = port.value?.toString() ?? '';
  setText(root, '#st-range', `${port.range[0]}–${port.range[1]}`);
  setText(root, '#st-last', port.last_success?.toString() ?? '—');

  root.querySelector<HTMLButtonElement>('#st-autostart')!.classList.toggle('on', plistEnabled || autostartEnabled);
  setText(root, '#st-plist', plistPath);

  root.querySelector<HTMLInputElement>('#st-client-path')!.value = cfg.client_models_path ?? '';
  root.querySelector<HTMLButtonElement>('#st-auto-apply')!.classList.toggle('on', cfg.auto_apply_on_switch);
  root.querySelector<HTMLButtonElement>('#st-auto-heal')!.classList.toggle('on', cfg.auto_heal);
  setText(root, '#st-token', `${cfg.token.slice(0, 16)}…`);

  root.querySelector<HTMLSelectElement>('#st-strategy')!.value = cfg.global.session_default_strategy;
  root.querySelector<HTMLInputElement>('#st-prefix')!.value = cfg.global.session_prefix;
  root.querySelector<HTMLSelectElement>('#st-network')!.value = cfg.global.network_mode;
  root.querySelector<HTMLInputElement>('#st-ua')!.value = cfg.global.user_agent;

  setText(root, '#st-path-config', paths.config);
  setText(root, '#st-path-logs', paths.logs);
  setText(root, '#st-path-backups', paths.backups);
}

function setText(root: HTMLElement, selector: string, text: string): void {
  const el = root.querySelector<HTMLElement>(selector);
  if (el) el.textContent = text;
}
