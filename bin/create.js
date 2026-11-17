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
 *
 * D4-4 零语义拆分：参数解析与交互问答下沉 ./lib/args.js、
 * 模板复制与协议皮装配下沉 ./lib/skins.js。本文件只做流程编排，导出面键名 / 键序不变。
 */

const fs = require('fs');
const path = require('path');

const {
  LANGS,
  SKINS,
  USAGE,
  DEFAULTS,
  fail,
  resolveOptions,
  ask,
  askDir,
  askLang,
  askSkins,
} = require('./lib/args');
const { copyTree, applySkins } = require('./lib/skins');

const TEMPLATES = path.join(__dirname, '..', 'templates');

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

/** CLI 主流程：解析 → 校验 → 问答补全 → 复制模板 → 装配协议皮 → 下一步提示 */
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
