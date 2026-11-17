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

/** HTTP 请求：额外请求头与原始体/body 二选一（缺省 headers 空、raw 未给） */
function req(base, method, p, body, extra = {}) {
  const headers = extra.headers || {};
  return new Promise((resolve, reject) => {
    const data = extra.raw !== undefined ? extra.raw : (body === undefined ? null : JSON.stringify(body));
    const r = http.request(base + p, {
      method,
      headers: {
        ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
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

/** 起服务前清库：避免上一轮残留导致越权用例被 duplicate key 掩盖 */
function dropDbNode(dir, dbName) {
  execFileSync(process.execPath, ['-e', [
    'const {MongoClient}=require("mongodb");',
    '(async()=>{const c=new MongoClient(process.env.MONGO_URI);await c.connect();',
    'await c.db(process.env.MONGO_DB).dropDatabase();await c.close()})()',
    '.catch(e=>{console.error(e);process.exit(1)});',
  ].join('')], { cwd: dir, env: { ...process.env, MONGO_URI, MONGO_DB: dbName }, stdio: 'inherit' });
}

function dropDbPy(pyExe, dir, dbName) {
  execFileSync(pyExe, ['-c',
    'import os,pymongo;c=pymongo.MongoClient(os.environ["MONGO_URI"]);c.drop_database(os.environ["MONGO_DB"]);c.close()',
  ], { cwd: dir, env: { ...process.env, MONGO_URI, MONGO_DB: dbName }, stdio: 'inherit' });
}

/**
 * 在生成工程上追加「受限表 + 可选身份上下文」，用于验证越权语义。
 * 取值语义（core HEAD）：read/write 空名单 = 显式拒绝；无 ctx = 不设防。
 */
function applyAuthDemo(dir, lang) {
  const schemaDir = path.join(dir, 'schema', fs.readdirSync(path.join(dir, 'schema'))[0]);
  fs.writeFileSync(path.join(schemaDir, 'Secret.json'), JSON.stringify({
    name: 'Secret', collection: 'secrets', idPrefix: 's',
    read: [], write: [],
    fields: { _id: { type: 'string' }, v: { type: 'string' } },
    relations: {}, indexes: [],
  }, null, 2));
  if (lang === 'node') {
    const file = path.join(dir, 'impl', 'bootstrap.js');
    const src = fs.readFileSync(file, 'utf8');
    const next = src.replace(
      "rest: { enabled: true, prefix: '/api' },",
      "rest: { enabled: true, prefix: '/api',\n"
      + "        contextProvider: (r) => (r.headers['x-user-id'] ? { userId: String(r.headers['x-user-id']), roles: [String(r.headers['x-role'] || 'member')] } : null) },",
    );
    assert.notEqual(next, src, 'node 模板 rest 配置未命中，无法注入 contextProvider');
    fs.writeFileSync(file, next);
  } else {
    const file = path.join(dir, 'impl', 'bootstrap.py');
    const src = fs.readFileSync(file, 'utf8');
    const next = src.replace(
      'rest={"enabled": True, "prefix": "/api"}',
      'rest={"enabled": True, "prefix": "/api",\n'
      + '                      "context_provider": lambda r: ({"userId": r.headers.get("x-user-id"), '
      + '"roles": [r.headers.get("x-role") or "member"]} if r.headers.get("x-user-id") else None)}',
    );
    assert.notEqual(next, src, 'python 模板 rest 配置未命中，无法注入 context_provider');
    fs.writeFileSync(file, next);
  }
}

/**
 * 错误档 + 越权契约检查：收集全部差异后一次性断言，避免首个失败掩盖其余项。
 * 期望值来源：store-api/spec/03-errors.md（400/404/500）与 core 权限语义（403）。
 */
async function contract(base) {
  const diffs = [];
  const trail = [];
  const check = (label, r, expect) => {
    trail.push(`${label} => ${r.status}（期望 ${expect}）body=${String(r.body).slice(0, 200)}`);
    if (r.status !== expect) diffs.push(trail[trail.length - 1]);
  };
  const auth = { 'x-user-id': 'u1', 'x-role': 'member' };

  check('POST 非法 JSON', await req(base, 'POST', '/api/Order', undefined, { raw: '{"title":' }), 400);
  check('GET 不存在', await req(base, 'GET', '/api/Order/not-exist'), 404);
  check('DELETE 不存在', await req(base, 'DELETE', '/api/Order/not-exist'), 404);

  check('GET Secret 普通角色', await req(base, 'GET', '/api/Secret', undefined, { headers: auth }), 403);
  check('POST Secret 普通角色', await req(base, 'POST', '/api/Secret', { _id: 's1', v: 'x' }, { headers: auth }), 403);
  check('GET Order 普通角色', await req(base, 'GET', '/api/Order', undefined, { headers: auth }), 200);

  console.log('契约实测：\n' + trail.join('\n'));
  assert.deepEqual(diffs, [], `契约差异：\n${diffs.join('\n')}`);
}

test('node 模板：生成 → npm install → 起服务 → CRUD', { skip: !ENABLED, timeout: 600000 }, async () => {
  const dir = tmpDir('node');
  const base = 'http://127.0.0.1:3311';
  execFileSync(process.execPath, [CREATE, dir, '--lang', 'node', '--skins', 'rest', '--yes', '--force'], { stdio: 'inherit' });
  execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
  applyAuthDemo(dir, 'node');
  dropDbNode(dir, 'csa_e2e_node');
  const steps = await withProcess(process.execPath, ['impl/bootstrap.js'], {
    cwd: dir,
    env: { ...process.env, PORT: '3311', MONGO_URI, MONGO_DB: 'csa_e2e_node' },
  }, base, async () => {
    const s = await crud(base);
    await contract(base);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'nodejs-store', 'package.json'), 'utf8'));
    assert.match(pkg.version, /^6\./, `宿主须为 6.x，实际 ${pkg.version}`);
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
  applyAuthDemo(dir, 'python');
  dropDbPy(pyExe, dir, 'csa_e2e_py');
  const steps = await withProcess(pyExe, ['impl/bootstrap.py'], {
    cwd: dir,
    env: { ...process.env, PORT: '3312', MONGO_URI, MONGO_DB: 'csa_e2e_py' },
  }, base, async () => {
    const s = await crud(base);
    await contract(base);
    return s;
  });
  console.log(steps.join('\n'));
});
