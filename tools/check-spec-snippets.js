#!/usr/bin/env node
// SPEC 片段一致性校验：本仓所有必含载体归一后逐段一致，否则 exit 1。
// 运行：node tools/check-spec-snippets.js（须在 create-store-app/ 根目录执行；root = process.cwd()）
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** 本仓配置：需含各片段的载体 + 取等集合（equality） */
const REPO = {
  root: process.cwd(),
  carriers: {
    // 名称 -> { file, ids }；ids='*' 表示需含全部片段
    'templates/node/README.md':   { file: 'templates/node/README.md',   ids: '*' },
    'templates/python/README.md': { file: 'templates/python/README.md', ids: '*' },
    'README.md':                  { file: 'README.md',                  ids: '*' },
  },
  equality: ['templates/node/README.md', 'templates/python/README.md', 'README.md'],
  ids: ['LOCATION'],
};

/** 归一化：CRLF→LF、逐行 trim、去空行、行内多空白折叠为单空格 —— 抵消各载体排版差异 */
function norm(t) {
  return t.replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.trim()).filter((l) => l.length)
    .map((l) => l.replace(/[ \t]+/g, ' ')).join('\n');
}
/** 取某个 SPEC 片段的归一化正文；片段标记缺失返回 null（由调用方记错） */
function extract(text, id) {
  const re = new RegExp(`<!-- SPEC:${id}:BEGIN -->([\\s\\S]*?)<!-- SPEC:${id}:END -->`);
  const m = text.match(re);
  return m ? norm(m[1]) : null;
}

/** 校验失败项收集器（非空即 exit 1） */
const errors = [];
/** id → { 载体名: 归一化正文 }，供后续 equality 逐对比对 */
const seen = {}; // id -> { carrier: normalized }
for (const name of Object.keys(REPO.carriers)) {
  const { file, ids } = REPO.carriers[name];
  const want = ids === '*' ? REPO.ids : ids;
  let text;
  try { text = fs.readFileSync(path.join(REPO.root, file), 'utf8'); }
  catch { errors.push(`缺少载体文件: ${file}`); continue; }
  for (const id of want) {
    const got = extract(text, id);
    if (got === null) { errors.push(`${file} 缺少片段 ${id}`); continue; }
    if (!(id in seen)) seen[id] = {};
    seen[id][name] = got;
  }
}
for (const id of REPO.ids) {
  const members = seen[id] || {};
  const eq = REPO.equality.filter((n) => n in members);
  const ref = members[eq[0]];
  for (const n of eq) {
    if (members[n] !== ref) errors.push(`片段 ${id} 不一致: ${eq[0]} vs ${n}`);
  }
}
if (errors.length) { console.error('SPEC 片段校验失败:\n' + errors.join('\n')); process.exit(1); }
console.log('SPEC 片段校验通过');
