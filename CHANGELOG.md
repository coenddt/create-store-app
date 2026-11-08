# Changelog

## 0.2.5 (2026-11-08)

目标版本 **0.2.5**（全部非破坏）。

### Breaking

- 无 —— 模板变更只影响新生成工程，已生成工程不受影响：不改代码、不改配置仍可运行。

### Added

- `test/e2e.test.js`：`STORE_E2E=1` 时真实生成项目 → `npm install` / 干净 venv `pip install -e .` → 起服务 → 跑完整 CRUD；
  两模板各一条用例，实跑输出即证据（不再只断言文件存在）。
- e2e 追加**契约矩阵**（同一轮真实服务上执行，差异一次性汇总）：POST 非法 JSON → 400、GET/DELETE 不存在 → 404、
  受限表（`read: []` / `write: []`）普通角色读/写 → 403、未限制表普通角色 → 200；起服务前先 drop 库，
  避免上一轮残留把越权用例掩盖成 duplicate key。
- `.github/workflows/ci.yml`：push / PR 触发，带 `mongo:7` service，跑 `npm test` 与 `npm run test:e2e`。
- `smoke.test.js` 新增断言：模板 `amount` 必须为 `float`、pyproject 必须有 `packages = []`、模板依赖版本必须符合钉定值。

### Changed（生成工程运行形态：单库 db 实例 + schemas 逐条注册，仅影响新生成工程）

- **P0-1 修复**：模板 `bootstrap` 不再用 `config` 目录装载（该形态下 `sources.*.databases` 会给每条命令注入 `database`，
  与 `datasource: client.db(name)` 互斥 → 任何 CRUD 都 500）。改为 `datasource: client.db(dbName)` + `schemas`
  逐条注册（node：`load.collectFiles([SCHEMA_ROOT]).map(f => f.defn)`；py：`load_schemas()` 读取 `schema/*/*.json`）。
  `store.config.json` 保留为定义发布/多库改造的参考，不再参与运行期装载。
- **P0-2 修复**：python 模板 `build()` 补 `await`；承载改为 `await uvicorn.Server(uvicorn.Config(gw.app, ...)).serve()`
  （`gw.run()` 在事件循环内调 `uvicorn.run` 会抛 `RuntimeError`）。
- **P1-4 修复**：python 模板 `pyproject.toml` 增加 `[tool.setuptools] packages = []`，
  使多顶层目录（`impl/` `schema/` `seed/` `cases/`）在干净 venv 里 `pip install -e .` 不再触发 flat-layout 报错。
- **P2-7 修复**：模板 `Order.json` 的 `amount` 由 `type: "number"` 改为 `"float"`
  （`number` 不在皮肤词表内，GraphQL 侧静默退化为 `JSON` 标量）。
- **P1-5 版本策略统一**：模板依赖钉到 1.0.0 线 —— `nodejs-store ^6.0.0`（宿主 6.0.0 随本批次发布）、`store-api-node ^1.0.0`、
  `store-graphql-node ^1.0.0`、`store-grpc-node ^1.0.0`、`store-gateway-node ^0.3.0`（三皮必须同批，
  网关 0.3.0 的依赖下限即 `>=1.0.0 <2.0.0`，混用旧皮装不上）；
  python 侧 `storepy>=6.0.0,<7.0.0`（补上限，禁止跨 major 装到未来版本）、`store-gateway-py>=0.3.0`。

### Fixed

- **网关传递依赖对齐（overrides）**：已发布的 `store-gateway-node@0.2.2` 把三个皮钉在旧版本
  （`store-api-node ^0.4.x` / `store-graphql-node ^0.3.x`），npm 无法与模板顶层钉的新版去重，
  会在 gateway 下再装一份旧皮并被实际加载 —— 实测「顶层装 `store-api-node@0.6.3`，运行期加载 `0.4.1`」。
  模板 `package.json` 增加 `overrides.store-gateway-node.<皮>`，与顶层依赖同版本区间；实测改为
  `store-api-node@0.6.3 deduped`，运行期不再加载旧皮。本版模板的 `overrides` 已随皮肤表抬到
  `store-api-node ^1.0.0`（网关同步升到 `^0.3.0`），新生成工程直接落在 1.0.0 线。
- `bin/create.js` 的 `replaceBlock` 保留 `__*_END__` 标记行的缩进（此前会被压到行首）。

## 0.2.1 (2026-10-08)

### Changed

- **版本声明点调整**：`package.json` 格式化与版本号调整（无功能变更）。

## 0.2.0 (2026-10-04)

### Breaking（定义零落点 / 目录即落点 / 依赖下限抬升）

- **定义零落点**：模板 `schema/**/*.json` 不再声明定位字段；落点由「定义目录布局 + `store.config.json` 连接配置」解析
  —— `<defs-root>/` 一级目录 = `database`，PostgreSQL 再加二级 = `schema`（Mongo / MySQL / SQLite 无此级），更深层级自由并在装载时打平。
- **`namespace` 一词移除**：旧「子目录相对路径 → `defn.namespace`」表述整体改由落点目录约定取代。
- **依赖下限抬升**：模板 `nodejs-store` `^3.3.0 → ^4.0.0`；模板 `storepy` `>=3.3.0 → >=4.0.0`（对齐 4.0.0 的落点 / 翻译 / 命名契约）。

### Migration

1. 按新语义重排 `schema/` 目录：一级目录 = `database`，PostgreSQL 再加二级 = `schema`。
2. 从定义文件中删除任何定位字段（`source` / `database` / `schema` / `namespace`）。
3. 用 `store.config.json` 声明 `sources`（`kind` + `databases`）与 `defs`。
4. 重新生成项目（模板依赖下限已抬升到 4.x）。

### Docs

- 模板 README 与顶层 README 写入「定义目录与落点约定」（`SPEC:LOCATION` 片段），并由 `tools/check-spec-snippets.js` 在 CI 校验各载体逐字一致。

## 0.1.1 (2026-10-04)

### Added

- **模板 schema 补 `idPrefix`**：`POST` 可自动生成 `_id`。

## 0.1.0 (2026-10-04)

### Added（首发）

- **脚手架首发**：`create-store-app` CLI 生成逻辑（node / python 模板）、仓库骨架，及冒烟用例与
  npm release 链路（`repository` 字段以过 provenance 校验）。
