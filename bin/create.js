#!/usr/bin/env node
'use strict';

/**
 * create-store-app — 脚手架 CLI。
 *
 * 契约：
 *   create-store-app <target-dir> [--lang node|python] [--skins rest,graphql,grpc] [--yes] [--force]
 *   - 无 <target-dir> 且为 TTY 时进入交互问答；--yes 全取默认（node + rest）。
 *   - 退出码：0 成功 / 2 参数错误 / 3 目标目录已存在且无 --force。
 *   - 生成方式：复制 templates/<lang>/** 到目标目录，占位符 __APP_NAME__ 替换为
 *     <target-dir> 的 basename（文件内容与路径名都替换，如 schema/__APP_NAME__/）。
 */

const fs = require('fs');
const path = require('path');
const readline = require('node:readline/promises');

const LANGS = ['node', 'python'];
const SKINS = ['rest', 'graphql', 'grpc'];                 // 网关三皮；MCP 本轮不做
const NODE_SKIN_PKG = { rest: 'store-api-node', graphql: 'store-graphql-node', grpc: 'store-grpc-node' };
// 皮肤版本表：与目标发布版本（1.0.0 线）对齐（发布新皮肤时同步此表）。
// node 侧用 caret（同 major 内升级）；python 侧 gateway 用 `>=` 下限（未锁上限，与 pyproject 写法一致）。
const NODE_SKIN_VERSION = { rest: '1.0.0', graphql: '1.0.0', grpc: '1.0.0' };
const PY_GATEWAY_VERSION = '0.3.0';
const DEFAULTS = { lang: 'node', skins: ['rest'] };
const PLACEHOLDER = '__APP_NAME__';
const TEMPLATES = path.join(__dirname, '..', 'templates');

const USAGE = [
  '用法: create-store-app <target-dir> [--lang node|python] [--skins rest,graphql,grpc] [--yes] [--force]',
  '  无 <target-dir> 且为 TTY 时进入交互问答；--yes 全取默认（node + rest）。',
].join('\n');

function fail(code, msg) {
  process.stderr.write(`create-store-app: ${code}: ${msg}\n`);
  if (code === 'ERR_ARGS') process.stderr.write(USAGE + '\n');
  process.exit(code === 'ERR_ARGS' ? 2 : 3);
}

/** `--lang`：取下一个 argv（缺失即报错）；返回额外消耗的 argv 个数 */
function setLang(o, argv, i) {
  o.lang = argv[i + 1];
  if (o.lang === undefined) fail('ERR_ARGS', '--lang 缺少取值');
  return 1;
}

/** `--skins`：逗号分隔 → 去空去空格（缺失即报错）；返回额外消耗的 argv 个数 */
function setSkins(o, argv, i) {
  const v = argv[i + 1];
  if (v === undefined) fail('ERR_ARGS', '--skins 缺少取值');
  o.skins = v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
  return 1;
}

/** flag 分派表：无值 flag 只置位（返回 undefined），有值 flag 返回额外消耗个数 */
const FLAG_SETTERS = {
  '--force': (o) => { o.force = true; },
  '--yes': (o) => { o.yes = true; },
  '-h': (o) => { o.help = true; },
  '--help': (o) => { o.help = true; },
  '--lang': (o, argv, i) => setLang(o, argv, i),
  '--skins': (o, argv, i) => setSkins(o, argv, i),
};

/** 校验 --lang 取值（null 表示未指定，放过） */
function checkLang(o) {
  if (o.lang !== null && !LANGS.includes(o.lang)) {
    fail('ERR_ARGS', `不支持的语言 ${o.lang}（可选 ${LANGS.join(' | ')}）`);
  }
}

/** 校验 --skins 取值：全部合法且至少 1 个（null 表示未指定，放过） */
function checkSkins(o) {
  if (o.skins === null) return;
  const bad = o.skins.filter((s) => !SKINS.includes(s));
  if (bad.length) fail('ERR_ARGS', `不支持的协议皮 ${bad.join(',')}（可选 ${SKINS.join(' | ')}）`);
  if (o.skins.length === 0) fail('ERR_ARGS', '至少选择 1 个协议皮');
}

/** 纯函数：argv → {dir, lang, skins, force, yes, help}；参数非法即 fail */
function resolveOptions(argv) {
  const o = { dir: null, lang: null, skins: null, force: false, yes: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const setter = FLAG_SETTERS[a];
    if (setter) { i += setter(o, argv, i) || 0; continue; }
    if (a.startsWith('-')) fail('ERR_ARGS', `未知参数 ${a}`);
    if (o.dir !== null) fail('ERR_ARGS', `多余参数 ${a}`);
    o.dir = a;
  }
  checkLang(o);
  checkSkins(o);
  return o;
}

/** 单次问答 */
async function ask(prompt) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(prompt); } finally { rl.close(); }
}

async function askDir() {
  return (await ask('目标目录: ')).trim() || null;
}

async function askLang() {
  const v = (await ask('语言 (node/python) [node]: ')).trim() || DEFAULTS.lang;
  if (!LANGS.includes(v)) fail('ERR_ARGS', `不支持的语言 ${v}（可选 ${LANGS.join(' | ')}）`);
  return v;
}

async function askSkins() {
  const picked = [];
  for (const s of SKINS) {
    const def = DEFAULTS.skins.includes(s);                 // rest 默认启用，其余默认关闭
    const ans = (await ask(`启用协议皮 ${s}? ${def ? '(Y/n)' : '(y/N)'}: `)).trim().toLowerCase();
    const on = ans === '' ? def : (ans === 'y' || ans === 'yes');
    if (on) picked.push(s);
  }
  if (!picked.length) fail('ERR_ARGS', '至少选择 1 个协议皮');
  return picked;
}

/** 递归复制模板并做占位符替换（文件内容与路径名都替换） */
function copyTree(srcDir, dstDir, appName) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const name = entry.name.split(PLACEHOLDER).join(appName);
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, name);
    if (entry.isDirectory()) {
      copyTree(src, dst, appName);
    } else {
      const text = fs.readFileSync(src, 'utf8');
      fs.writeFileSync(dst, text.split(PLACEHOLDER).join(appName));
    }
  }
}

/** 按所选协议皮生成 node skins 装配块（注入 __SKINS_START__/__SKINS_END__ 之间） */
function nodeSkinsBlock(skins) {
  const L = ['    skins: {', '      http: { port: Number(process.env.PORT || 3000) },'];
  if (skins.includes('rest')) L.push("      rest: { enabled: true, prefix: '/api' },");
  if (skins.includes('graphql')) L.push("      graphql: { enabled: true, path: '/graphql' },");
  if (skins.includes('grpc')) L.push('      grpc: { enabled: true, port: Number(process.env.GRPC_PORT || 50051) },');
  L.push('    },');
  return L.join('\n');
}

/** python import 段：有皮即引入 build + uvicorn（无皮为空） */
function pySkinsImportBlock(skins) {
  return skins.length ? 'import uvicorn\nfrom store_gateway import build' : '';
}

/** 按所选协议皮生成 python 网关装配块（注入 # __SKINS_START__/# __SKINS_END__ 之间） */
function pySkinsBlock(skins) {
  const args = [];
  if (skins.includes('rest')) args.push('rest={"enabled": True, "prefix": "/api"}');
  if (skins.includes('graphql')) args.push('graphql={"enabled": True, "path": "/graphql"}');
  if (skins.includes('grpc')) args.push('grpc={"enabled": True, "port": int(os.environ.get("GRPC_PORT", "50051"))}');
  const call = args.length === 1 ? `build(store, ${args[0]})`
    : `build(store,\n           ${args.join(',\n           ')})`;
  // build 是协程；run() 是阻塞 uvicorn.run，不能在事件循环内调用。
  // 模板依赖已发布的 store-gateway-py（尚无 async serve），故直接用其稳定 ASGI 入口 gw.app
  // 交给 uvicorn.Server 在协程内承载。
  return `    gw = await ${call}\n`
    + '    _server = uvicorn.Server(uvicorn.Config(gw.app,\n'
    + '        host="127.0.0.1", port=int(os.environ.get("PORT", "3000")), log_level="warning"))\n'
    + '    await _server.serve()';
}

/** node 依赖注入点：模板内为一个合法 JSON 成员（含前导逗号），无皮时整体移除以保持 JSON 合法。
 *  用正则匹配以避免 CRLF / 缩进差异导致标记失配。 */
const NODE_SKIN_DEPS_RE = /,\s*"__SKIN_DEPS__"\s*:\s*"[^"]*"/;
/** 网关传递依赖注入点：store-gateway-node 已发布版本把三个皮钉在旧版本
 *  （0.2.2 → store-api-node ^0.4.1 / store-graphql-node ^0.3.1），npm 无法与顶层
 *  已钉的新版去重，会在 gateway 下装一份旧皮并被实际加载。overrides 把网关内
 *  的皮强制对齐到本工程钉的版本，避免「装的是 0.6.3、跑的是 0.4.1」的假绿。 */
const NODE_SKIN_OVERRIDES_RE = /"__SKIN_OVERRIDES__"\s*:\s*"[^"]*"/;

/** node 依赖注入：直接加皮包（替换文本以逗号开头，无皮为空以保持 JSON 合法） */
function nodeDepsReplacement(skins) {
  return skins.map((s) => `,\n    "${NODE_SKIN_PKG[s]}": "^${NODE_SKIN_VERSION[s]}"`).join('');
}

/** 网关传递依赖注入：与顶层依赖同版本区间（至少 1 个皮，CLI 已保证非空） */
function nodeOverridesReplacement(skins) {
  return skins.map((s) => `"${NODE_SKIN_PKG[s]}": "^${NODE_SKIN_VERSION[s]}"`).join(',\n      ');
}

/** python 依赖注入：用 gateway extras 承载三皮（避免 extras 与直连依赖双轨） */
function pyDepsReplacement(skins) {
  return skins.length ? `, "store-gateway-py[${skins.join(',')}]>=${PY_GATEWAY_VERSION}"` : '';
}

/** 标记区间替换（保留标记本身）；标记缺失即抛 ERR_TEMPLATE，不静默 */
function replaceBlock(text, startMark, endMark, body) {
  const s = text.indexOf(startMark), e = text.indexOf(endMark);
  if (s < 0 || e < 0) throw new Error(`ERR_TEMPLATE 标记缺失：${startMark}`);
  // 保留 END 标记所在行的缩进（否则把 `    # __SKINS_END__` 削成顶格）
  const lineStart = text.lastIndexOf('\n', e) + 1;
  return text.slice(0, s + startMark.length) + (body ? '\n' + body : '') + '\n' + text.slice(lineStart);
}

/** 字面量替换（依赖注入点）；标记缺失即抛 ERR_TEMPLATE，不静默 */
function replaceLiteral(text, mark, body) {
  if (!text.includes(mark)) throw new Error(`ERR_TEMPLATE 标记缺失：${mark}`);
  return text.split(mark).join(body);
}

function replaceFile(file, fn) {
  fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')));
}

/** 按 lang 对生成物做标记替换（node：bootstrap.js + package.json；python：bootstrap.py + pyproject.toml） */
function applySkins(target, lang, skins) {
  if (lang === 'node') {
    replaceFile(path.join(target, 'impl', 'bootstrap.js'),
      (t) => replaceBlock(t, '// __SKINS_START__', '// __SKINS_END__', nodeSkinsBlock(skins)));
    replaceFile(path.join(target, 'package.json'), (t) => {
      // 标记缺失即抛 ERR_TEMPLATE，不静默
      if (!NODE_SKIN_DEPS_RE.test(t)) throw new Error('ERR_TEMPLATE 标记缺失：__SKIN_DEPS__');
      if (!NODE_SKIN_OVERRIDES_RE.test(t)) throw new Error('ERR_TEMPLATE 标记缺失：__SKIN_OVERRIDES__');
      return t
        .replace(NODE_SKIN_DEPS_RE, nodeDepsReplacement(skins))
        .replace(NODE_SKIN_OVERRIDES_RE, nodeOverridesReplacement(skins));
    });
  } else {
    replaceFile(path.join(target, 'impl', 'bootstrap.py'), (t) => {
      const out = replaceBlock(t, '# __SKINS_IMPORT_START__', '# __SKINS_IMPORT_END__', pySkinsImportBlock(skins));
      return replaceBlock(out, '# __SKINS_START__', '# __SKINS_END__', pySkinsBlock(skins));
    });
    replaceFile(path.join(target, 'pyproject.toml'),
      (t) => replaceLiteral(t, ', "skin_deps_placeholder"', pyDepsReplacement(skins)));
  }
}

/** 非 TTY 且完全未指定：无 <target-dir> ⇒ 报错退 2（禁静默挂起） */
function assertInvocation(o) {
  if (!o.yes && !o.lang && !process.stdin.isTTY && !o.dir) {
    fail('ERR_ARGS', '非交互终端请显式传 --lang（或用 --yes 取默认）');
  }
}

/** 目标目录：显式参数优先，否则交互问答（非交互缺参即报错） */
async function resolveDir(o, interactive) {
  if (o.dir) return o.dir;
  if (!interactive) fail('ERR_ARGS', '缺少 <target-dir>');
  const dir = await askDir();
  if (!dir) fail('ERR_ARGS', '缺少 <target-dir>');
  return dir;
}

/** 协议皮：显式参数优先，否则交互问答 / 默认值；至少 1 个 */
async function resolveSkins(o, interactive) {
  const skins = o.skins || (interactive ? await askSkins() : DEFAULTS.skins);
  if (!skins.length) fail('ERR_ARGS', '至少选择 1 个协议皮');
  return skins;
}

/** 目标目录占用校验：非目录 / 非空且未 --force 即拒绝（TTY 时询问覆盖） */
async function confirmOverwrite(target, o) {
  if (!fs.existsSync(target)) return;
  if (!fs.statSync(target).isDirectory()) {
    fail('ERR_TARGET_EXISTS', `目标已存在且不是目录：${target}`);
  }
  if (fs.readdirSync(target).length === 0 || o.force) return;
  // 非交互（--yes / 非 TTY）不覆盖，沿用退出码 3；TTY 时询问是否覆盖（等价 --force）
  if (o.yes || !process.stdin.isTTY) {
    fail('ERR_TARGET_EXISTS', `目标目录已存在且非空（加 --force 覆盖）：${target}`);
  }
  const yn = (await ask('目标目录已存在且非空，覆盖？(y/N): ')).trim().toLowerCase();
  if (yn !== 'y' && yn !== 'yes') {
    fail('ERR_TARGET_EXISTS', `目标目录已存在且非空（加 --force 覆盖）：${target}`);
  }
}

/** 成功收尾输出（node / python 的下一步提示） */
function reportDone(lang, target, dir) {
  process.stdout.write(`已生成 ${lang} 应用骨架：${target}\n`);
  process.stdout.write(
    lang === 'node'
      ? `下一步: cd ${dir} && npm install && npm start\n`
      : `下一步: cd ${dir} && pip install -e . && python impl/bootstrap.py\n`
  );
}

async function main() {
  const o = resolveOptions(process.argv.slice(2));
  if (o.help) { process.stdout.write(USAGE + '\n'); process.exit(0); }

  assertInvocation(o);
  const interactive = !o.yes && !o.lang && !!process.stdin.isTTY;   // 无 --yes / --lang 且 TTY ⇒ 进入问答

  const dir = await resolveDir(o, interactive);
  const lang = o.lang || (interactive ? await askLang() : DEFAULTS.lang);
  const skins = await resolveSkins(o, interactive);

  const templateDir = path.join(TEMPLATES, lang);
  if (!fs.existsSync(templateDir)) fail('ERR_ARGS', `模板缺失：${templateDir}`);

  const target = path.resolve(dir);
  await confirmOverwrite(target, o);
  copyTree(templateDir, target, path.basename(target));
  applySkins(target, lang, skins);
  reportDone(lang, target, dir);
  process.exit(0);
}

if (require.main === module) main();
module.exports = { LANGS, SKINS, USAGE };
