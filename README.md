# Sluice

本地请求改写网关：在客户端与上游 API 之间补上客户端无法配置的 HTTP 头，并把响应（含 SSE 流）原样回传。

首个目标是 OpenCode Go 网关的 `x-opencode-session` 要求，但核心不写死任何厂商逻辑。

设计文档：[docs/design.md](docs/design.md) · 界面规范：[DESIGN.md](DESIGN.md)

## 当前状态

v0.1 功能已完成，macOS 桌面应用可运行。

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

| 未实现 |
|---|
| DMG 打包（`.app` 已可用） |
| 自定义网络代理地址配置 |
| 钥匙串存储密钥（当前明文 0600） |
| Windows 构建 |

## 运行桌面应用

```sh
cargo build --release -p sluice-app
open target/release/bundle/Sluice.app
```

手工验收步骤见 [docs/testing.md](docs/testing.md)。

### 界面约定

- **改动即生效**：设置页没有「保存」按钮，开关与选项按下就写入，并在原处回一个「已保存」。
- **破坏性操作两次**：删除上游、清空日志、重新生成令牌都是「按下先上膛并说明后果，再按才执行」，4 秒自动收回，`Esc` 取消。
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
