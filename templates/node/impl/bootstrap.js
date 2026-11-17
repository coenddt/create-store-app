'use strict';

const path = require('node:path');
const fns = require('./fns');
const { createApp, load } = require('nodejs-store');
const { MongoClient } = require('mongodb');

const { META_TENANT, META_ENV } = process.env;

// 骨架是单库应用（`schema/<app>/` 只作物理组织），运行期按定义文件逐条注册。
// 不用 config 目录装载：core 的目录语义会给业务 schema 注入 database，
// 而 db 实例形态下命令不能携带 database（两者互斥，任一 CRUD 都会 500）。
// 需要多库 / 跨库时改成 MongoClient 形态 + config，并由 schema.database 声明库名。
const SCHEMA_ROOT = path.join(__dirname, '..', 'schema');

(async () => {
  const dbName = process.env.MONGO_DB || '__APP_NAME__';
  const client = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017');
  await client.connect();
  const schemas = load.collectFiles([SCHEMA_ROOT]).map((f) => f.defn);
  await createApp({
    // db 实例形态：控制面内建表（__workflowRun / __feedback 等）落点缺省，
    // 与业务表同库；业务表同样不带 database，命令直接落在该 db 上。
    datasource: client.db(dbName),
    schemas,
    fns,
    // __SKINS_START__
    skins: {
      http: { port: Number(process.env.PORT || 3000) },
      rest: { enabled: true, prefix: '/api' },
    },
    // __SKINS_END__
    // 配了 ns 才开启发布-重载闭环（publish → POST /-/reload → 新定义可见）；未配为 null
    reload: META_TENANT && META_ENV ? { tenant: META_TENANT, env: META_ENV } : null,
  });
  console.log('listening on http://127.0.0.1:' + (process.env.PORT || 3000));
})();
