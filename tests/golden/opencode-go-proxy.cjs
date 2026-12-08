#!/usr/bin/env node
/**
 * opencode-go-proxy
 *
 * 作用：给不支持自定义 HTTP header 的客户端（如 WorkBuddy 的 models.json）
 * 补上 opencode Go 强制要求的 `x-opencode-session` 请求头。
 *
 * 监听 127.0.0.1:8899，把所有请求原样转发到 https://opencode.ai/inference/go
 * 并注入一个按「对话」稳定派生的 session id，保证路由与 prompt cache 命中。
 *
 * 启动：node ~/.workbuddy/bin/opencode-go-proxy.js
 * 环境变量：PORT（默认 8899）、UPSTREAM（默认 https://opencode.ai/inference/go）
 */

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const PORT = Number(process.env.PORT || 8919);
const HOST = '127.0.0.1';
const UPSTREAM = (process.env.UPSTREAM || 'https://opencode.ai/inference/go').replace(/\/+$/, '');
const LOG_DIR = path.join(process.env.HOME || '.', '.workbuddy', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'opencode-go-proxy.log');
const FALLBACK_SESSION = 'wb-' + crypto.randomUUID();

// 上游已认可的 session 头别名，客户端若已带则原样透传
const SESSION_HEADERS = ['x-opencode-session', 'x-session-id', 'session-id', 'x-conversation-id'];

// 逐跳头 / 需要重算的头，转发时丢弃
const HOP_BY_HOP = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length',
  'accept-encoding', // 去掉以确保上游返回明文，避免重复解压
]);

// 响应侧需要丢弃的头
const DROP_RESPONSE_HEADERS = new Set([
  'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive',
]);

fs.mkdirSync(LOG_DIR, { recursive: true });

function log(line) {
  const ts = new Date().toISOString();
  try {
    fs.appendFileSync(LOG_FILE, `[${ts}] ${line}\n`);
  } catch { /* 日志失败不影响主流程 */ }
}

/**
 * 派生稳定的 session id。
 * 优先级：客户端自带 header > 对话内容指纹 > 进程级兜底 UUID
 *
 * 用「首条 system + 首条 user」的内容哈希，保证同一对话每轮请求拿到同一个 id，
 * 不同对话之间互相隔离 —— 这正是 upstream 用来做路由和 prompt 缓存分区的依据。
 */
function deriveSession(rawBody, headers) {
  for (const h of SESSION_HEADERS) {
    const v = headers[h];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  try {
    const payload = JSON.parse(rawBody);
    const msgs = Array.isArray(payload?.messages) ? payload.messages : null;
    if (msgs && msgs.length) {
      const sys = msgs.find((m) => m?.role === 'system');
      const firstUser = msgs.find((m) => m?.role === 'user');
      const text = (m) => {
        if (!m) return '';
        if (typeof m.content === 'string') return m.content;
        try { return JSON.stringify(m.content); } catch { return ''; }
      };
      const seed = text(sys) + '\u0000' + text(firstUser);
      return 'wb-' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32);
    }
  } catch { /* 非 JSON 或结构异常时走兜底 */ }
  return FALLBACK_SESSION;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let raw = Buffer.alloc(0);

  try {
    raw = await readBody(req);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'proxy_read_body_failed', message: String(err) } }));
    return;
  }

  const session = deriveSession(raw.toString('utf8'), req.headers);
  const targetUrl = UPSTREAM + req.url;

  const outHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.has(k.toLowerCase())) continue;
    outHeaders[k] = v;
  }
  outHeaders['x-opencode-session'] = session;
  // 向上游明确标识自己不是通用 SDK，符合 Go 的使用要求
  outHeaders['user-agent'] = 'workbuddy-opencode-go-proxy/1.0';

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: outHeaders,
      body: hasBody ? raw : undefined,
      redirect: 'manual',
    });

    const respHeaders = {};
    upstream.headers.forEach((v, k) => {
      if (DROP_RESPONSE_HEADERS.has(k.toLowerCase())) return;
      respHeaders[k] = v;
    });
    res.writeHead(upstream.status, respHeaders);

    if (upstream.body) {
      const stream = Readable.fromWeb(upstream.body);
      stream.on('error', (e) => { log(`STREAM_ERR ${req.method} ${req.url} ${e}`); res.destroy(); });
      stream.pipe(res);
      res.on('close', () => stream.destroy());
    } else {
      res.end();
    }

    log(`${upstream.status} ${req.method} ${req.url} session=${session.slice(0, 18)} ${Date.now() - started}ms`);
  } catch (err) {
    log(`ERROR ${req.method} ${req.url} ${err?.name}: ${err?.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(JSON.stringify({
      error: {
        type: 'proxy_upstream_error',
        message: `无法连接 opencode Go: ${err?.message || err}`,
      },
    }));
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT} -> ${UPSTREAM}`);
  console.log(`opencode-go-proxy listening on http://${HOST}:${PORT} -> ${UPSTREAM}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log(`received ${sig}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
