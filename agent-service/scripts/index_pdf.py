"""Command-line entry for the same operations demonstrated in the notebooks."""
from pathlib import Path
import argparse
import asyncio
import json

from app.config import Settings
from app.database import database
from app.rag import prepare_parents, Retriever


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    generation, parents, children = prepare_parents(args.folder)
    settings = Settings()
    async with database(settings) as (pool, _):
        retriever = Retriever(settings, pool)
        try:
            stats = await retriever.index(generation, parents, children, args.folder / ".embedding-cache.json")
            print(json.dumps(stats, ensure_ascii=False))
        finally:
            await retriever.close()


if __name__ == "__main__":
    asyncio.run(main())
