'use strict';

/**
 * create-store-app — 模板复制与协议皮装配（生成物改写层）。
 *
 * D4-4 零语义拆分：自 ../create.js 原样下沉。替换标记、正则与注入文本逐字未改。
 */

const fs = require('fs');
const path = require('path');

/** 协议皮 → npm 包名映射（依赖注入与 overrides 共用同一张表） */
const NODE_SKIN_PKG = { rest: 'store-api-node', graphql: 'store-graphql-node', grpc: 'store-grpc-node' };
/**
 * 皮肤版本表：与目标发布版本（1.0.0 线）对齐（发布新皮肤时同步此表）。
 * node 侧用 caret（同 major 内升级）；python 侧 gateway 用 `>=` 下限（未锁上限，与 pyproject 写法一致）。
 */
const NODE_SKIN_VERSION = { rest: '1.0.0', graphql: '1.0.0', grpc: '1.0.0' };
const PY_GATEWAY_VERSION = '0.3.0';
const PLACEHOLDER = '__APP_NAME__';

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

/** 就地改写单个文件：读 → fn 变换 → 写回（生成物改写的唯一落盘点） */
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

module.exports = { copyTree, applySkins, nodeSkinsBlock, pySkinsBlock };
