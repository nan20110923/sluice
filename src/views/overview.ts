import { api, type StatusSnapshot } from '../api';
import { esc, errorText, toast } from '../ui';

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <h1>概览</h1>
    <p class="hint">代理在本机回环地址运行；客户端只需指向这里。</p>
    <div id="ov-banner"></div>
    <div class="card">
      <div class="card-title">运行状态</div>
      <div class="row"><span class="row-label">代理</span><span class="row-value" id="ov-state">—</span></div>
      <div class="row"><span class="row-label">监听地址</span><span class="row-value mono" id="ov-addr">—</span></div>
      <div class="row"><span class="row-label">当前上游</span><span class="row-value" id="ov-upstream">—</span></div>
      <div class="row"><span class="row-label">已勾选模型</span><span class="row-value" id="ov-models">—</span></div>
      <div style="display:flex; gap:8px; margin-top:14px;">
        <button class="btn primary" id="ov-toggle">启动</button>
        <button class="btn" id="ov-sync">同步到客户端</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">客户端</div>
      <div class="row"><span class="row-label">models.json</span><span class="row-value mono" id="ov-client">—</span></div>
      <div class="row"><span class="row-label">本地令牌</span><span class="row-value mono" id="ov-token">—</span></div>
    </div>
  `;

  root.querySelector<HTMLButtonElement>('#ov-toggle')!.addEventListener('click', async () => {
    const btn = root.querySelector<HTMLButtonElement>('#ov-toggle')!;
    btn.disabled = true;
    try {
      const current = await api.status();
      const next = current.running ? await api.stopProxy() : await api.startProxy();
      apply(next);
      toast(next.running ? `已启动 · 端口 ${next.port}` : '已停止', 'ok');
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      toast(errorText(err), 'err', 7000);
    } finally {
      btn.disabled = false;
    }
  });

  root.querySelector<HTMLButtonElement>('#ov-sync')!.addEventListener('click', async () => {
    try {
      const r = await api.syncClient();
      toast(
        r.unchanged
          ? '客户端已是最新'
          : `新增 ${r.added} · 更新 ${r.updated} · 移除 ${r.removed} · 保留 ${r.preserved}`,
        'ok',
        5200,
      );
      if (r.duplicateIds.length > 0) {
        const names = r.duplicateIds.map((d) => d.id).join('、');
        toast(`检测到重复模型 id：${names}。Sluice 不会自动删除其他来源的条目。`, 'err', 9000);
      }
      void banner();
    } catch (err) {
      toast(errorText(err), 'err', 7000);
    }
  });
}

export function apply(status: StatusSnapshot): void {
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  const state = document.getElementById('ov-state');
  if (state) {
    state.innerHTML = status.running
      ? '<span class="pill active">运行中</span>'
      : '<span class="pill">已停止</span>';
  }

  set('ov-addr', status.running && status.port ? `127.0.0.1:${status.port}` : '—');
  set('ov-upstream', status.active_profile_name ?? '未配置');
  set('ov-models', status.managed_count > 0 ? `${status.managed_count} 个` : '未勾选');
  set('ov-client', status.models_json_path);
  set('ov-token', `${status.token_prefix}…`);

  const toggle = document.getElementById('ov-toggle') as HTMLButtonElement | null;
  if (toggle) toggle.textContent = status.running ? '停止' : '启动';

  document.getElementById('side-dot')?.classList.toggle('on', status.running);
  const side = document.getElementById('side-status');
  if (side) side.textContent = status.running ? `运行中 · ${status.port}` : '已停止';

  void banner(status);
}

async function banner(status?: StatusSnapshot): Promise<void> {
  const host = document.getElementById('ov-banner');
  if (!host) return;

  const current = status ?? (await api.status());
  if (!current.running) {
    host.innerHTML = '';
    return;
  }

  try {
    const drift = await api.drift();

    if (drift.kinds.includes('unparseable')) {
      host.innerHTML = `
        <div class="banner">
          <span><strong class="warn">客户端配置无法解析</strong>，未写入以免损坏。</span>
          <span class="mono">${esc(drift.path)}</span>
        </div>`;
      return;
    }

    if (drift.kinds.includes('duplicates')) {
      host.innerHTML = `
        <div class="banner">
          <span><strong class="warn">客户端存在重复模型 id</strong>，Sluice 不会自动删除其他来源的条目，请在客户端内清理。</span>
        </div>`;
      return;
    }

    if (drift.kinds.length > 0) {
      host.innerHTML = `
        <div class="banner">
          <span>客户端托管条目已变化（${drift.kinds.map(esc).join('、')}）</span>
          <button class="btn" id="ov-fix">立即同步</button>
        </div>`;
      host.querySelector<HTMLButtonElement>('#ov-fix')?.addEventListener('click', async () => {
        try {
          await api.syncClient();
          host.innerHTML = '';
          toast('已同步', 'ok');
        } catch (err) {
          toast(errorText(err), 'err', 7000);
        }
      });
      return;
    }

    host.innerHTML = '';
  } catch {
    host.innerHTML = '';
  }
}
