import asyncio
from contextlib import asynccontextmanager
import re

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

from app.api import router
from app.config import Settings
from app.database import database, fetch_one
from app.graph import build_graph
from app.identity import ensure_default_user
from app.rag import Retriever


@asynccontextmanager
async def lifespan(application):
    settings = Settings()
    async with database(settings) as (pool, saver):
        await ensure_default_user(pool)
        retriever = Retriever(settings, pool)
        application.state.settings = settings
        application.state.pool = pool
        application.state.saver = saver
        application.state.retriever = retriever
        application.state.running = set()
        application.state.tasks = set()
        application.state.graph = build_graph(settings, pool, retriever, saver)
        try:
            yield
        finally:
            if application.state.tasks:
                await asyncio.gather(*application.state.tasks, return_exceptions=True)
            await retriever.close()


app = FastAPI(title="408 数据结构考研助教", lifespan=lifespan)
app.include_router(router)


@app.middleware("http")
async def same_origin(request: Request, call_next):
    if request.method in {"POST", "PATCH", "DELETE"}:
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") != request.app.state.settings.public_origin.rstrip("/"):
            return JSONResponse(status_code=403, content={"detail": "请从课程网页发起请求"})
    return await call_next(request)


@app.get("/health")
async def health(request: Request):
    await fetch_one(request.app.state.pool, "SELECT 1")
    try:
        await request.app.state.retriever.active()
    except RuntimeError:
        return JSONResponse(status_code=503, content={"status": "index_pending"})
    return {"status": "ready"}


ASSETS = re.compile(
    r"^(?:index\.html|assistant\.html|content\.js|assets/app\.js|web/style\.css|"
    r"(?:page|search)-chunks/[0-9a-f]{64}\.js|"
    r"materials/讲义/src/[^/\\]+\.(?:png|jpe?g|gif|webp)|"
    r"materials/(?:PDF|真题/原卷)/[^/\\]+\.pdf|materials/exam-images/[^/\\]+\.png)$"
)


@app.api_route("/{asset:path}", methods=["GET", "HEAD"], include_in_schema=False)
async def website(request: Request, asset: str = "index.html"):
    asset = asset or "index.html"
    if not ASSETS.fullmatch(asset):
        raise HTTPException(404)
    settings = request.app.state.settings
    root = settings.web_root
    if asset.startswith("materials/exam-images/"):
        folder = "rag_practice" if settings.db_schema.startswith("cs408_practice_") else "rag"
        path = root / folder / "题图" / asset.rsplit("/", 1)[-1]
    else:
        path = root / asset
    if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise HTTPException(404)
    return FileResponse(path)
