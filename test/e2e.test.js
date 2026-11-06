'use strict';

/**
 * 脚手架端到端闭环（真生成 → 真装依赖 → 真起服务 → 真 CRUD）。
 *
 * 需外部环境：MongoDB（默认 127.0.0.1:27017）+ 可访问 npm / PyPI。
 * 未设 STORE_E2E=1 时整组跳过（本地 `npm test` 只跑结构断言）；
 * CI 设 STORE_E2E=1 并配 MongoDB service 执行本文件。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const ENABLED = process.env.STORE_E2E === '1';
const CREATE = path.join(__dirname, '..', 'bin', 'create.js');
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017';

function req(base, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request(base + p, {
      method,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function waitReady(base, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await req(base, 'GET', '/api/Order');
      if (r.status < 500) return;
    } catch { /* 未监听，继续等 */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`服务在 ${ms}ms 内未就绪：${base}`);
}

/** 一轮完整 CRUD；任何非 2xx 都直接失败并附响应体 */
async function crud(base) {
  const steps = [];
  const record = async (label, r, expect) => {
    steps.push(`${label} => ${r.status} ${r.body}`);
    assert.equal(r.status, expect, `${label} 期望 ${expect}，实际 ${r.status}：${r.body}`);
    return r;
  };
  await record('POST /api/Order', await req(base, 'POST', '/api/Order', {
    _id: 'o1', title: 't1', amount: 1.5, status: 'new',
  }), 201);
  const list = await record('GET /api/Order', await req(base, 'GET', '/api/Order'), 200);
  assert.ok(list.body.includes('"o1"'), `列表缺 o1：${list.body}`);
  await record('GET /api/Order/o1', await req(base, 'GET', '/api/Order/o1'), 200);
  await record('PATCH /api/Order/o1', await req(base, 'PATCH', '/api/Order/o1', { status: 'paid' }), 200);
  const after = await record('GET /api/Order/o1#2', await req(base, 'GET', '/api/Order/o1'), 200);
  assert.ok(after.body.includes('"paid"'), `PATCH 未生效：${after.body}`);
  await record('DELETE /api/Order/o1', await req(base, 'DELETE', '/api/Order/o1'), 200);
  const empty = await record('GET /api/Order#3', await req(base, 'GET', '/api/Order'), 200);
  assert.ok(!empty.body.includes('"o1"'), `删除后列表仍有 o1：${empty.body}`);
  return steps;
}

/** 启动子进程并在整轮 CRUD 后杀掉；失败时把 stdout/stderr 带进断言消息 */
async function withProcess(cmd, args, opts, base, run) {
  const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  try {
    await waitReady(base);
    return await run();
  } catch (e) {
    e.message += `\n--- 子进程输出 ---\n${out}`;
    throw e;
  } finally {
    child.kill('SIGKILL');
  }
}

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `csa-e2e-${tag}-`));
}

test('node 模板：生成 → npm install → 起服务 → CRUD', { skip: !ENABLED, timeout: 600000 }, async () => {
  const dir = tmpDir('node');
  const base = 'http://127.0.0.1:3311';
  execFileSync(process.execPath, [CREATE, dir, '--lang', 'node', '--skins', 'rest', '--yes', '--force'], { stdio: 'inherit' });
  execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
  const steps = await withProcess(process.execPath, ['impl/bootstrap.js'], {
    cwd: dir,
    env: { ...process.env, PORT: '3311', MONGO_URI, MONGO_DB: 'csa_e2e_node' },
  }, base, async () => {
    const s = await crud(base);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'nodejs-store', 'package.json'), 'utf8'));
    assert.match(pkg.version, /^5\./, `宿主须为 5.x，实际 ${pkg.version}`);
    return s;
  });
  console.log(steps.join('\n'));
});

test('python 模板：生成 → 干净 venv pip install -e . → 起服务 → CRUD', { skip: !ENABLED, timeout: 900000 }, async () => {
  const dir = tmpDir('py');
  const venv = tmpDir('pyvenv');
  const base = 'http://127.0.0.1:3312';
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const pyExe = process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
  execFileSync(process.execPath, [CREATE, dir, '--lang', 'python', '--skins', 'rest', '--yes', '--force'], { stdio: 'inherit' });
  // 干净外部 venv：工程目录内无 .venv，验证 flat-layout 的 pyproject 可安装（P1-4）
  execFileSync(py, ['-m', 'venv', venv], { stdio: 'inherit' });
  execFileSync(pyExe, ['-m', 'pip', 'install', '-q', '-e', dir], { stdio: 'inherit' });
  const steps = await withProcess(pyExe, ['impl/bootstrap.py'], {
    cwd: dir,
    env: { ...process.env, PORT: '3312', MONGO_URI, MONGO_DB: 'csa_e2e_py' },
  }, base, () => crud(base));
  console.log(steps.join('\n'));
});
