# Sluice

本地请求改写网关：在客户端与上游 API 之间补上客户端无法配置的 HTTP 头，并把响应（含 SSE 流）原样回传。

首个目标是 OpenCode Go 网关的 `x-opencode-session` 要求，但核心不写死任何厂商逻辑。

设计文档：[docs/design.md](docs/design.md) · 界面规范：[DESIGN.md](DESIGN.md) · 变更记录：[CHANGELOG.md](CHANGELOG.md)

## 当前状态

v0.2：在 v0.1 的代理与桌面壳之上加入应用内更新。

| 已实现 |
|---|
| axum 流式透传、全路径透明转发 |
| 会话派生（content / fixed / passthrough），策略可覆盖客户端头 |
| 本地令牌鉴权、真 key 替换、Host 校验 |
| 多上游 profile 与即时切换 |
| `/v1/models` 拉取、元数据映射、模型勾选 |
| `models.json` 合并写入（只碰自有条目）、漂移自动修复（带写回上限） |
| 菜单栏托盘、关窗隐藏、单实例 |
| LaunchAgent 自启（隐藏启动 + 崩溃拉起） |
| 元数据日志、环形缓冲、文件轮转、JSONL 导出 |
| 界面：原生质感控制面板、浅/深色、减弱动态效果、窄窗/宽屏自适应 |
| 应用内更新：启动静默检查、设置页手动检查、下载安装、重启生效 |
| 发布流水线：tag 触发 macOS arm64 构建，签名后发布 GitHub Release |

| 未实现 |
|---|
| 自定义网络代理地址配置 |
| 钥匙串存储密钥（当前明文 0600） |
| Apple 签名与公证（更新包另有 minisign 校验，见 [ADR 0001](docs/adr/0001-in-app-updates.md)） |
| Windows Authenticode 签名（同上，靠 minisign，见 [ADR 0002](docs/adr/0002-windows-port.md)） |

## 安装与更新

正式使用请把 `Sluice.app` 放到 `/Applications`——更新器原地替换的就是这个路径，LaunchAgent 也指向它。

Windows 版从 Releases 下载 `Sluice_x.y.z_x64-setup.exe`。装到用户目录，不需要管理员权限，
后续更新也不弹 UAC；首次运行可能被 SmartScreen 拦一次（无 Authenticode 签名，
见 [ADR 0002](docs/adr/0002-windows-port.md)），点「更多信息 → 仍要运行」。

- **0.1.0 → 0.2.0**：0.1.0 没有更新器，需从 [Releases](https://github.com/nan20110923/sluice/releases) 手动下载安装一次。
- **0.2.0 之后**：启动几秒后静默检查；设置页「关于与更新」显示版本、发布说明、下载进度，下载完成后由你按重启。
- 更新包在安装前校验 minisign 签名；校验失败不会改动现有版本。
- Windows 上安装时应用会退出，装完自动打开新版本（没有「等待重启」这一步）。

## 运行桌面应用

正常渠道是从 Releases 下载安装。要在本机构建：

```sh
npx vite build
cargo build --release -p sluice-app
open target/release/bundle/Sluice.app
```

或走完整打包（`.app` + `.dmg` + 更新包）：

```sh
npx tauri build
```

### 安装到 /Applications

```sh
npm run install:app          # 打包 + 安装
# 或安装已有产物 / DMG 里的 app：
./scripts/install.sh /Volumes/Sluice/Sluice.app
```

安装前会**自动退出正在运行的 Sluice**（先正常退出，必要时强制结束），备份上一版到
`~/Library/Application Support/Sluice/previous.app`，再原子替换并校验签名。

> 不要用 `cp -R` 覆盖正在运行的 `.app`：macOS 上它会“成功”但让新包持有旧进程的陈旧页，
> 表现为装了却打不开。需要手工处理时先退出进程，或用上面的脚本。

> 本机 `tauri build` 已可用（曾因 `tauri_macros` 构建缓存损坏失败过，恢复方法见 [docs/testing.md](docs/testing.md)）。签名需要的私钥不在仓库里：本地构建更新包时设置 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 即可，否则只会缺 `.sig`。正式发布仍走 CI。

手工验收步骤见 [docs/testing.md](docs/testing.md)。

### 发版

1. 改 `Cargo.toml` 的 `version`（唯一来源），并在 `CHANGELOG.md` 加同名 `## x.y.z` 小节。
2. push `vx.y.z` tag。
3. CI 校验 tag 与 crate 版本一致、抽取 CHANGELOG 小节作 Release 正文，构建 arm64 产物、签名并发布。

签名私钥不在仓库里：CI 用 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 两个 Secret，本机副本在 `~/.tauri/`。私钥或密码丢失将无法再向已安装用户推送更新。

### 界面约定

- **改动即生效**：设置页没有「保存」按钮，开关与选项按下就写入，并在原处回一个「已保存」。
- **破坏性操作两次**：删除上游、清空日志、重新生成令牌都是「按下先上膛并说明后果，再按才执行」，4 秒自动收回，`Esc` 取消。
- **一屏一件事**：设置页只留外观、启动、端口、客户端同步与更新；会话策略、请求头、网络、令牌与路径都收在「高级」里，点开才出现。
- **快捷键**：`⌘1–4` 切换页面、`⌘S` 保存编辑器、`⌘R` 刷新、`⌘K` / `/` 聚焦过滤、`⌘/` 快捷键表、`Esc` 关闭或取消。
- **动效**：全站一套时长（90 / 160 / 220 ms）与曲线，跟随系统「减弱动态效果」，可在设置页单独覆盖。

## 运行 headless 代理

```sh
cargo build
./target/debug/sluice --headless \
  --upstream https://opencode.ai/inference/go \
  --api-key "$OC_GO_KEY" \
  --header 'x-opencode-session: {{session}}'
```

启动后打印：

```
listening 127.0.0.1:8800
token sk-sluice-…
```

客户端用打印出的 token 作为 Bearer 访问该端口；真实 key 只在 Sluice 内部使用。

### 常用参数

| 参数 | 说明 |
|---|---|
| `--port 0` | 让系统分配端口 |
| `--session-strategy content\|fixed\|passthrough` | 会话策略，默认 `content` |
| `--fixed-session <值>` | `fixed` 策略的值 |
| `--header 'Name: value'` | 可重复；值支持 `{{session}}`、`{{api_key}}` |
| `--config <path>` | 读取 JSON 配置 |
| `RUST_LOG=debug` | 详细日志 |

## 测试

```sh
cargo test --workspace          # 单元 + 集成（含 5 个 M0 验收场景）
node tests/differential/run.mjs # 与 Node 参考实现的差分测试
```

```sh
npx vite build && node tests/ui/render.mjs   # 前端四页渲染与命令接线
```

差分测试需要先 `cargo build`，并会对照 `tests/golden/opencode-go-proxy.cjs`（只读参考实现）。

## 网络注意事项

若 shell 中导出了 `HTTP_PROXY` 等变量，发往**回环地址**的上游会自动绕过代理；非回环上游默认跟随系统代理设置。

因此在本机跑测试需要让 cargo 能访问 crates.io：

```sh
HTTPS_PROXY=http://127.0.0.1:7890 cargo build
```

## 已知实现约束

- `reqwest` 的 `bytes_stream()` 需要显式开启 `stream` feature。
- axum 0.8 的 2 MB 默认 body 限制不适用于本代理：请求体由 handler 自行读取，`chat/completions` 缓冲上限 32 MB，超限改为流式转发并降级会话派生。
- 参考实现（Node）无法真正剥离 `accept-encoding`——undici 会在 fetch 层重新加上；Rust 版会剥离。
