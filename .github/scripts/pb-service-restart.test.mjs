// Tester för .github/scripts/pb-service-restart.sh mot en lokal mock av
// Coolify-API:et (CLAUDE.md § 63). Asserterar exit-kod, utdata och exakt
// vilket anrop som nådde servern.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pb-service-restart.sh');

async function startMock(responses) {
  const seen = [];
  let n = 0;
  const server = createServer((req, res) => {
    seen.push({ key: `${req.method} ${req.url}`, auth: req.headers.authorization ?? '' });
    const spec = responses[Math.min(n, responses.length - 1)];
    n += 1;
    res.writeHead(spec.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(spec.body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function run(env) {
  const out = path.join(mkdtempSync(path.join(tmpdir(), 'pbrestart-')), 'out');
  return new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME ?? '/tmp',
        COOLIFY_TOKEN: 'test-token',
        COOLIFY_RETRY_DELAYS: '0 0',
        GITHUB_OUTPUT: out,
        ...env
      }
    });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stdout += d));
    child.on('close', (code) => {
      let output = '';
      try {
        output = readFileSync(out, 'utf8');
      } catch {
        output = '';
      }
      resolve({ code, stdout, output });
    });
  });
}

test('utan UUID: varning, ingen omstart, exit 0', async () => {
  const r = await run({ COOLIFY_BASE_URL: 'http://127.0.0.1:1', COOLIFY_PB_SERVICE_UUID: '' });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /::warning::/);
  assert.match(r.output, /restarted=false/);
});

test('2xx: anropar restart?latest=true med Bearer-token', async () => {
  const mock = await startMock([{ status: 200, body: { message: 'Service restarting request queued.' } }]);
  try {
    const r = await run({ COOLIFY_BASE_URL: mock.baseUrl, COOLIFY_PB_SERVICE_UUID: 'abc123' });
    assert.equal(r.code, 0);
    assert.match(r.output, /restarted=true/);
    assert.deepEqual(mock.seen, [
      { key: 'GET /api/v1/services/abc123/restart?latest=true', auth: 'Bearer test-token' }
    ]);
  } finally {
    await mock.close();
  }
});

test('5xx försöks igen och lyckas sedan', async () => {
  const mock = await startMock([{ status: 502 }, { status: 200 }]);
  try {
    const r = await run({ COOLIFY_BASE_URL: mock.baseUrl, COOLIFY_PB_SERVICE_UUID: 'abc123' });
    assert.equal(r.code, 0);
    assert.equal(mock.seen.length, 2);
  } finally {
    await mock.close();
  }
});

test('404 = fel UUID (inte en tjänst)', async () => {
  const mock = await startMock([{ status: 404 }]);
  try {
    const r = await run({ COOLIFY_BASE_URL: mock.baseUrl, COOLIFY_PB_SERVICE_UUID: 'abc123' });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /TJÄNSTEN/);
  } finally {
    await mock.close();
  }
});

test('401 = token nekad, inga omförsök', async () => {
  const mock = await startMock([{ status: 401 }]);
  try {
    const r = await run({ COOLIFY_BASE_URL: mock.baseUrl, COOLIFY_PB_SERVICE_UUID: 'abc123' });
    assert.equal(r.code, 1);
    assert.equal(mock.seen.length, 1);
  } finally {
    await mock.close();
  }
});

test('ogiltigt UUID-format avvisas utan anrop', async () => {
  const r = await run({ COOLIFY_BASE_URL: 'http://127.0.0.1:1', COOLIFY_PB_SERVICE_UUID: '../x?y' });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /ogiltigt format/);
});
