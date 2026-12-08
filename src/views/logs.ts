import { api, type LogEntry } from '../api';
import { esc, errorText, fmtBytes, fmtTime, statusClass, toast } from '../ui';

let timer: number | null = null;

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <h1>日志</h1>
    <p class="hint">仅记录元数据：时间、状态码、路径、会话前缀、耗时。不记录请求头、请求体或密钥。</p>

    <div class="card">
      <div style="display:flex; gap:8px; align-items:center; margin-bottom:12px;">
        <button class="btn" id="lg-refresh">刷新</button>
        <button class="btn" id="lg-autorefresh">自动刷新：开</button>
        <button class="btn" id="lg-clear">清空</button>
        <div style="flex:1"></div>
        <span class="hint" id="lg-count" style="margin:0;"></span>
      </div>
      <div class="log-wrap">
        <table class="log-table">
          <thead>
            <tr>
              <th>时间</th><th>方法</th><th>路径</th><th>状态</th>
              <th>耗时</th><th>会话</th><th>大小</th><th>错误</th>
            </tr>
          </thead>
          <tbody id="lg-body"><tr><td colspan="8"><div class="empty">暂无记录</div></td></tr></tbody>
        </table>
      </div>
      <div style="margin-top:12px;">
        <button class="btn" id="lg-export">导出 JSONL</button>
      </div>
    </div>
  `;

  root.querySelector<HTMLButtonElement>('#lg-refresh')!.addEventListener('click', () => void reload());
  root.querySelector<HTMLButtonElement>('#lg-clear')!.addEventListener('click', async () => {
    await api.clearLogs();
    await reload();
    toast('已清空', 'ok');
  });
  root.querySelector<HTMLButtonElement>('#lg-export')!.addEventListener('click', async () => {
    const home = '~';
    const path = `${home}/Library/Application Support/Sluice/logs/export.jsonl`;
    try {
      const count = await api.exportLogs(path);
      toast(`已导出 ${count} 条到 ${path}`, 'ok', 6000);
    } catch (err) {
      toast(errorText(err), 'err', 7000);
    }
  });

  const auto = root.querySelector<HTMLButtonElement>('#lg-autorefresh')!;
  const toggleAuto = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
      auto.textContent = '自动刷新：关';
    } else {
      timer = window.setInterval(() => void reload(), 2000);
      auto.textContent = '自动刷新：开';
    }
  };
  auto.addEventListener('click', toggleAuto);
  timer = window.setInterval(() => void reload(), 2000);

  void reload();

  async function reload(): Promise<void> {
    try {
      const entries = await api.logs(300);
      render(entries);
    } catch (err) {
      const body = document.getElementById('lg-body');
      if (body) {
        body.innerHTML = `<tr><td colspan="8"><div class="empty">${esc(errorText(err))}</div></td></tr>`;
      }
    }
  }
}

function render(entries: LogEntry[]): void {
  const body = document.getElementById('lg-body');
  const count = document.getElementById('lg-count');
  if (!body) return;

  if (count) count.textContent = `${entries.length} 条`;

  if (entries.length === 0) {
    body.innerHTML = '<tr><td colspan="8"><div class="empty">暂无记录</div></td></tr>';
    return;
  }

  body.innerHTML = entries
    .slice()
    .reverse()
    .map(
      (e) => `
      <tr>
        <td>${esc(fmtTime(e.at))}</td>
        <td>${esc(e.method)}</td>
        <td>${esc(e.path)}</td>
        <td class="${statusClass(e.status)}">${e.status}</td>
        <td>${e.elapsed_ms}ms</td>
        <td>${esc(e.session_prefix)}…</td>
        <td>${esc(fmtBytes(e.request_bytes))}</td>
        <td>${esc(e.error ?? '')}</td>
      </tr>`,
    )
    .join('');
}

export function unmount(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}
