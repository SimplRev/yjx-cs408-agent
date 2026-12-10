"""The business tables and LangGraph checkpoints share the course database."""
from contextlib import asynccontextmanager
import re

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import sql
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.config import SERVICE, Settings


@asynccontextmanager
async def database(settings: Settings):
    schema = settings.db_schema
    if not re.fullmatch(r"cs408_(?:assistant|practice_[a-f0-9]{8}|test_[a-f0-9]{8})", schema):
        raise ValueError("必须使用课程专用 PostgreSQL schema")
    async with AsyncConnectionPool(
        settings.database_dsn.get_secret_value(), min_size=1, max_size=8, open=False, check=AsyncConnectionPool.check_connection,
        kwargs={"row_factory": dict_row, "autocommit": True, "prepare_threshold": None,
                "options": f"-c search_path={schema}", "connect_timeout": 8, "keepalives_idle": 15},
    ) as pool:
        await pool.wait(timeout=12)
        async with pool.connection() as conn:
            await conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(schema)))
            await conn.execute((SERVICE / "sql/schema.sql").read_text())
        saver = AsyncPostgresSaver(pool)
        await saver.setup()
        yield pool, saver


async def fetch_one(pool, sql, params=()):
    async with pool.connection() as conn:
        return await (await conn.execute(sql, params)).fetchone()


async def fetch_all(pool, sql, params=()):
    async with pool.connection() as conn:
        return await (await conn.execute(sql, params)).fetchall()


async def execute(pool, sql, params=()):
    async with pool.connection() as conn:
        return (await conn.execute(sql, params)).rowcount
