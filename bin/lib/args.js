'use strict';

/**
 * create-store-app — 参数解析与交互问答（CLI 契约层）。
 *
 * D4-4 零语义拆分：自 ../create.js 原样下沉。选项模型仍是单一来源，
 * bin/store-app.js 继续经 ../create.js 的门面取 LANGS / SKINS。
 *
 * 契约：退出码 0 成功 / 2 参数错误 / 3 目标目录已存在且无 --force。
 */

const readline = require('node:readline/promises');

/** 支持的目标语言（与 templates/ 下的语言子目录一一对应） */
const LANGS = ['node', 'python'];
/** 支持的协议皮；MCP 本轮不做 */
const SKINS = ['rest', 'graphql', 'grpc'];                 // 网关三皮；MCP 本轮不做
/** 交互问答与 --yes 的缺省取值（空回车一律落到这里） */
const DEFAULTS = { lang: 'node', skins: ['rest'] };

/** 用法说明：ERR_ARGS 时随错误一起打到 stderr */
const USAGE = [
  '用法: create-store-app <target-dir> [--lang node|python] [--skins rest,graphql,grpc] [--yes] [--force]',
  '  无 <target-dir> 且为 TTY 时进入交互问答；--yes 全取默认（node + rest）。',
].join('\n');

/** 参数 / 目录类错误的统一出口：写 stderr 后按契约退出（ERR_ARGS→2，其余→3） */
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

/** 交互问答：目标目录（空回车返回 null，交由调用方按 ERR_ARGS 处理） */
async function askDir() {
  return (await ask('目标目录: ')).trim() || null;
}

/** 交互问答：语言（空回车取默认 node；非法值即 fail） */
async function askLang() {
  const v = (await ask('语言 (node/python) [node]: ')).trim() || DEFAULTS.lang;
  if (!LANGS.includes(v)) fail('ERR_ARGS', `不支持的语言 ${v}（可选 ${LANGS.join(' | ')}）`);
  return v;
}

/** 交互问答：逐项确认协议皮（空回车取该项默认开关；一个不选即 fail） */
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

module.exports = {
  LANGS,
  SKINS,
  DEFAULTS,
  USAGE,
  fail,
  resolveOptions,
  ask,
  askDir,
  askLang,
  askSkins,
};
