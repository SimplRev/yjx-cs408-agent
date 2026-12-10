"""Hybrid retrieval and reranking for page-linked study material."""
import asyncio
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re

import httpx
from langchain_ollama import OllamaEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from psycopg.types.json import Jsonb
from pymilvus import AnnSearchRequest, DataType, Function, FunctionType, MilvusClient, RRFRanker

from app.database import fetch_all, fetch_one


def prepare_parents(folder: Path):
    paths = [folder / name for name in ("lecture-chunks.jsonl", "exam-chunks.jsonl")]
    version = b"cs408-parent-child-v1"
    generation = sha256(version + b"\0".join(path.read_bytes() for path in paths)).hexdigest()[:16]
    parents = {}
    original_hashes = {}
    project = folder.resolve().parent
    for path in paths:
        for line in path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            source = row["source"]
            if source["sourceType"] != "pdf" or source["page"] < 1 or not source["pdf"].endswith(".pdf"):
                raise ValueError("知识条目必须能定位到 PDF 物理页")
            original = (project / source["pdf"]).resolve()
            if not original.is_relative_to(project / "materials"):
                raise ValueError("来源 PDF 必须位于本课程资料目录")
            if original not in original_hashes:
                original_hashes[original] = sha256(original.read_bytes()).hexdigest()
            if source["sha256"] != original_hashes[original]:
                raise ValueError("PDF 指纹与抽取记录不符")
            kind = row["kind"]
            key = row["id"] if kind == "exam" else sha256(
                f'{source["pdf"]}:{source["page"]}:{source["section"]}'.encode()
            ).hexdigest()[:28]
            if key not in parents:
                parents[key] = {
                    **source, "id": key, "kind": kind, "year": row.get("year", 0),
                    "chapter": Path(source["pdf"]).name[:2] if kind == "note" else "",
                    "content": source["content"] if kind == "note" else row["text"],
                }
                if kind == "exam":
                    parents[key]["images"] = [f'materials/exam-images/{Path(image).name}' for image in source["images"]]
            else:
                parents[key]["content"] += "\n\n" + source["content"]
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=430, chunk_overlap=45, separators=["\n\n", "\n", "。", "；", "，", " ", ""],
    )
    children = []
    for parent in parents.values():
        title = parent.get("title") or parent["topic"]
        heading = f'{title} · {parent.get("section", title)}'
        parts = splitter.split_text(parent["content"]) if parent["kind"] == "note" else [parent["content"]]
        for index, part in enumerate(parts, 1):
            children.append({
                "id": f'{parent["id"]}-{index}', "parent_id": parent["id"], "kind": parent["kind"],
                "chapter": parent["chapter"], "year": parent["year"], "text": f"{heading}\n{part}",
            })
    return generation, list(parents.values()), children


class Retriever:
    def __init__(self, settings, pool):
        self.settings = settings
        self.pool = pool
        self.store = MilvusClient(
            uri=settings.milvus_url, token=settings.milvus_token.get_secret_value(),
            db_name=settings.milvus_database, timeout=20,
        )
        embedding_key = settings.embedding_api_key or (
            settings.rerank_api_key if settings.embedding_base_url.startswith("https://") else None
        )
        self.embeddings = OllamaEmbeddings(
            model=settings.embedding_model, base_url=settings.embedding_base_url,
            dimensions=settings.embedding_dimensions, client_kwargs={"timeout": 65, "trust_env": False, **(
                {"headers": {"Authorization": f"Bearer {embedding_key.get_secret_value()}"}} if embedding_key else {}
            )},
        )
        self.rerank_gate = asyncio.Semaphore(1)
        key = settings.rerank_api_key
        self.http = httpx.AsyncClient(timeout=65, trust_env=False, headers={
            "Authorization": f"Bearer {key.get_secret_value()}"
        } if key else {})

    async def close(self):
        await self.http.aclose()
        if self.embeddings._async_client:
            await self.embeddings._async_client._client.aclose()
        await asyncio.to_thread(self.store.close)

    def collection(self, generation):
        return f"{self.settings.db_schema}_{generation}"

    def create_collection(self, name):
        store = self.store
        if not name.startswith(self.settings.db_schema + "_"):
            raise ValueError("集合必须位于当前课程分支")
        if store.has_collection(name):
            return
        schema = store.create_schema(auto_id=False, enable_dynamic_field=False)
        schema.add_field("id", DataType.VARCHAR, is_primary=True, max_length=80)
        schema.add_field("parent_id", DataType.VARCHAR, max_length=64)
        schema.add_field("kind", DataType.VARCHAR, max_length=8)
        schema.add_field("chapter", DataType.VARCHAR, max_length=8)
        schema.add_field("year", DataType.INT32)
        schema.add_field("text", DataType.VARCHAR, max_length=12000, enable_analyzer=True,
                         analyzer_params={"type": "chinese"})
        schema.add_field("dense", DataType.FLOAT_VECTOR, dim=self.settings.embedding_dimensions)
        schema.add_field("sparse", DataType.SPARSE_FLOAT_VECTOR)
        schema.add_function(Function(name="pdf_bm25", input_field_names=["text"], output_field_names=["sparse"],
                                     function_type=FunctionType.BM25))
        indexes = store.prepare_index_params()
        indexes.add_index("dense", index_type="AUTOINDEX", metric_type="COSINE")
        indexes.add_index("sparse", index_type="SPARSE_INVERTED_INDEX", metric_type="BM25")
        store.create_collection(name, schema=schema, index_params=indexes, consistency_level="Strong")

    async def index(self, generation, parents, children, cache: Path):
        name = self.collection(generation)
        stats = {"generation": generation, "collection": name, "parents": len(parents), "children": len(children)}
        active = await fetch_one(self.pool, "SELECT generation,collection FROM kb_active WHERE slot")
        if active and active["generation"] == generation and active["collection"] == name:
            present = await fetch_one(self.pool, "SELECT count(*) AS n FROM pdf_parent WHERE generation=%s", (generation,))
            count = await asyncio.to_thread(self.store.query, name, filter="", output_fields=["count(*)"],
                                            consistency_level="Strong")
            if present["n"] == len(parents) and count[0]["count(*)"] == len(children):
                return stats
        await asyncio.to_thread(self.create_collection, name)
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache_key = sha256(f"{generation}:{self.settings.embedding_model}:{self.settings.embedding_dimensions}".encode()).hexdigest()
        saved = json.loads(cache.read_text()) if cache.is_file() else {}
        vectors = saved.get("vectors", []) if saved.get("key") == cache_key else []
        for start in range(len(vectors), len(children), 32):
            batch = children[start:start + 32]
            vectors.extend(await self.embeddings.aembed_documents([row["text"] for row in batch]))
            cache.write_text(json.dumps({"key": cache_key, "vectors": vectors}))
        if len(vectors) != len(children) or any(len(vector) != self.settings.embedding_dimensions for vector in vectors):
            raise ValueError("向量数量或维度不匹配")
        for start in range(0, len(children), 64):
            rows = [{**row, "dense": vector} for row, vector in zip(
                children[start:start+64], vectors[start:start+64], strict=True)]
            await asyncio.to_thread(self.store.upsert, name, rows)
        await asyncio.to_thread(self.store.flush, name)
        await asyncio.to_thread(self.store.load_collection, name)
        count = await asyncio.to_thread(self.store.query, name, filter="", output_fields=["count(*)"],
                                        consistency_level="Strong")
        if count[0]["count(*)"] != len(children):
            raise ValueError("Milvus 子块数量与构建清单不符")
        async with self.pool.connection() as conn, conn.transaction():
            async with conn.cursor() as cursor:
                await cursor.executemany(
                    """INSERT INTO pdf_parent VALUES (%s,%s,%s)
                       ON CONFLICT (generation,id) DO UPDATE SET payload=EXCLUDED.payload""",
                    [(generation, parent["id"], Jsonb(parent)) for parent in parents],
                )
            await conn.execute(
                """INSERT INTO kb_active VALUES (true,%s,%s)
                   ON CONFLICT (slot) DO UPDATE SET generation=EXCLUDED.generation, collection=EXCLUDED.collection""",
                (generation, name),
            )
        return stats

    async def active(self):
        active = await fetch_one(self.pool, "SELECT generation, collection FROM kb_active WHERE slot")
        if not active:
            raise RuntimeError("PDF 知识库尚未构建")
        return active

    async def rerank(self, query, docs):
        async def batch(start):
            items = docs[start:start + 5]
            response = await self.http.post(self.settings.rerank_url, json={
                "query": query, "texts": [doc["text"] for doc in items], "top_n": len(items), "return_text": False,
            })
            response.raise_for_status()
            results = response.json()
            if isinstance(results, dict):
                results = results["results"]
            if {item["index"] for item in results} != set(range(len(items))):
                raise ValueError("重排结果与输入不匹配")
            return [(float(item.get("score", item.get("relevance_score"))), start + item["index"]) for item in results]
        # Rank up to five query-document pairs per request.
        async with self.rerank_gate:
            results = [await batch(start) for start in range(0, len(docs), 5)]
        scores = sorted((item for group in results for item in group), key=lambda item: (-item[0], item[1]))
        return [docs[index] for _, index in scores]

    async def exam_catalog(self):
        active = await self.active()
        rows = await fetch_all(self.pool,
            "SELECT payload FROM pdf_parent WHERE generation=%s AND payload->>'kind'='exam' ORDER BY id",
            (active["generation"],))
        return [row["payload"] for row in rows]

    async def search(self, query, *, kind="note", chapter="", years=(), count=5, exclude=()):
        active = await self.active()
        expression = f'kind == "{kind}"'
        if chapter:
            expression += " and chapter == " + json.dumps(chapter)
        if years:
            expression += " and year in " + json.dumps(list(years))
        if exclude:
            expression += " and parent_id not in " + json.dumps(list(exclude))
        vector = await self.embeddings.aembed_query(query)
        search = [
            AnnSearchRequest([vector], "dense", {"metric_type": "COSINE"}, 18, expr=expression),
            AnnSearchRequest([query], "sparse", {"metric_type": "BM25"}, 18, expr=expression),
        ]
        raw = await asyncio.to_thread(
            self.store.hybrid_search, active["collection"], search, RRFRanker(60),
            limit=10, output_fields=["text", "parent_id"], consistency_level="Strong",
        )
        if not raw or not raw[0]:
            return []
        docs = await self.rerank(query, [item["entity"] for item in raw[0]])
        ids = list(dict.fromkeys(item["parent_id"] for item in docs))[:count]
        rows = await fetch_all(self.pool, "SELECT id,payload FROM pdf_parent WHERE generation=%s AND id=ANY(%s)",
                               (active["generation"], ids))
        by_id = {row["id"]: row["payload"] for row in rows}
        return [by_id[key] for key in ids if key in by_id]
