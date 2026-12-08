#!/usr/bin/env node
/**
 * Differential harness: run the Node golden proxy and the Rust headless proxy
 * against the same fake upstream, then compare what the upstream saw.
 *
 * Usage: node tests/differential/run.mjs
 *
 * The fake upstream records method, path, session header, auth header and body
 * length. Session values are compared only by *stability*, not literal equality
 * — the two implementations intentionally use different seeds (Rust adds
 * profile id and model to the hash, per design Q23).
 */

import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const goldenPath = path.join(repoRoot, 'tests/golden/opencode-go-proxy.cjs');

const UPSTREAM_API_KEY = 'sk-real-upstream';
const BODY = JSON.stringify({
  model: 'm1',
  messages: [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'differential check' },
  ],
});

function startFakeUpstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        path: req.url,
        session: req.headers['x-opencode-session'] ?? null,
        auth: req.headers.authorization ?? null,
        acceptEncoding: req.headers['accept-encoding'] ?? null,
        bodyLength: Buffer.concat(chunks).length,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, port: server.address().port });
    });
  });
}

function post(port, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer local-placeholder',
          'content-length': Buffer.byteLength(BODY),
          ...extraHeaders,
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end(BODY);
  });
}

function waitForLine(proc, needle, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${needle}`)), timeoutMs);
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      if (buf.includes(needle)) {
        clearTimeout(timer);
        resolve(buf);
      }
    });
    proc.stderr.on('data', (d) => { buf += d.toString(); });
    proc.on('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(`process exited ${code}: ${buf}`));
      }
    });
  });
}

function extractPort(buf, label) {
  const m = buf.match(/listening \S*:(\d+)/);
  if (!m) throw new Error(`could not read port for ${label}: ${buf}`);
  return Number(m[1]);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const fake = await startFakeUpstream();
  const upstream = `http://127.0.0.1:${fake.port}`;

  // ---- Node golden proxy ------------------------------------------------
  const nodePort = 18919;
  const nodeProc = spawn(process.execPath, [goldenPath], {
    env: {
      ...process.env,
      PORT: String(nodePort),
      UPSTREAM: upstream,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForLine(nodeProc, String(nodePort));

  const nodeStatus = await post(nodePort, { 'x-opencode-session': 'client-supplied' });
  const nodeSeen = fake.seen.at(-1);

  // ---- Rust headless proxy ---------------------------------------------
  const rustBin = path.join(repoRoot, 'target/debug/sluice');
  if (!fs.existsSync(rustBin)) {
    throw new Error(`Rust binary missing at ${rustBin}; run \`cargo build\` first`);
  }
  const rustProc = spawn(
    rustBin,
    [
      '--headless',
      '--port', '0',
      '--upstream', upstream,
      '--api-key', UPSTREAM_API_KEY,
      '--token', 'sk-sluice-difftoken',
      '--session-strategy', 'content',
      '--header', 'x-opencode-session: {{session}}',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const rustOut = await waitForLine(rustProc, 'listening');
  const rustPort = extractPort(rustOut, 'rust');

  const rustStatus = await post(rustPort, { authorization: 'Bearer sk-sluice-difftoken' });
  const rustSeen = fake.seen.at(-1);

  // ---- compare ----------------------------------------------------------
  check('status codes match', nodeStatus === rustStatus, `node=${nodeStatus} rust=${rustStatus}`);
  check('methods match', nodeSeen.method === rustSeen.method);
  check('paths match', nodeSeen.path === rustSeen.path, `${nodeSeen.path} vs ${rustSeen.path}`);
  check(
    'body lengths match',
    nodeSeen.bodyLength === rustSeen.bodyLength,
    `${nodeSeen.bodyLength} vs ${rustSeen.bodyLength}`,
  );
  // Node's undici re-adds `accept-encoding` after the script deletes it, so the
  // golden reference cannot actually strip the header. Rust does. Record the
  // divergence rather than asserting an equality that never held.
  const nodeStripped = nodeSeen.acceptEncoding === null;
  check(
    'rust strips accept-encoding (node cannot)',
    rustSeen.acceptEncoding === null,
    `node=${nodeSeen.acceptEncoding} rust=${rustSeen.acceptEncoding}`,
  );
  if (!nodeStripped) {
    console.log('info: golden reference leaks accept-encoding via undici; not a regression');
  }
  check(
    'both inject a session header',
    Boolean(nodeSeen.session) && Boolean(rustSeen.session),
    `node=${nodeSeen.session} rust=${rustSeen.session}`,
  );

  // Golden forwards the client's own session (passthrough-first);
  // Rust in `content` mode overrides it by design (Q4). Record, don't fail.
  console.log(`\ninfo: node session=${nodeSeen.session} rust session=${rustSeen.session}`);
  console.log(`info: node auth=${nodeSeen.auth} rust auth=${rustSeen.auth}`);

  // Session stability within each implementation.
  await post(rustPort, { authorization: 'Bearer sk-sluice-difftoken' });
  const rustSecond = fake.seen.at(-1);
  check(
    'rust session is stable for identical input',
    rustSeen.session === rustSecond.session,
    `${rustSeen.session} vs ${rustSecond.session}`,
  );

  nodeProc.kill('SIGTERM');
  rustProc.kill('SIGTERM');
  fake.server.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('harness error:', err);
  process.exit(1);
});
