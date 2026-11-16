import asyncio
import json
import os
from pathlib import Path

# __SKINS_IMPORT_START__
import uvicorn
from fns import FNS
from py_store import create_app
from pymongo import AsyncMongoClient
from store_gateway import build

# __SKINS_IMPORT_END__

ROOT = Path(__file__).resolve().parent.parent


def load_schemas(root: Path):
    """单库骨架：按定义文件逐条注册（`schema/<app>/` 只作物理组织）。

    不用 config 目录装载：core 的目录语义会给业务 schema 注入 database，
    而 db 实例形态下命令不能携带 database（两者互斥，任一 CRUD 都会 500）。
    需要多库 / 跨库时改成 MongoClient 形态 + config，并由 schema.database 声明库名。
    """
    files = sorted(
        p for p in (root / "schema").glob("*/*.json") if not p.name.startswith("_")
    )
    return [json.loads(p.read_text(encoding="utf-8")) for p in files]


async def main():
    db_name = os.environ.get("MONGO_DB", "__APP_NAME__")
    client = AsyncMongoClient(os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27017"))
    app = await create_app(
        datasource=client[db_name], schemas=load_schemas(ROOT), fns=FNS
    )
    store = app["store"]
    # __SKINS_START__
    gw = await build(store, rest={"enabled": True, "prefix": "/api"})
    _server = uvicorn.Server(
        uvicorn.Config(
            gw.app,
            host="127.0.0.1",
            port=int(os.environ.get("PORT", "3000")),
            log_level="warning",
        )
    )
    await _server.serve()
    # __SKINS_END__
    return app


if __name__ == "__main__":
    asyncio.run(main())
