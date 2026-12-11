import hashlib
import os
from pathlib import Path
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from qdrant_client import QdrantClient, models
from .graph.dependency_graph import CodeDependencyGraph
from .ingestion.ast_parser import CodeSymbol, PolyglotASTExtractor
from .ingestion.repo_loader import RepoLoader
from .llm.analyzer import CodeImpactAnalyzer, LLMProviderError
from .retrieval.indexer import HybridCodeIndexer
from .retrieval.search import CodeGraphRetriever

app = FastAPI(title="Codebase Architecture & Impact Analyzer", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Tighten to your frontend URL before production lock-down
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

QDRANT_URL = os.getenv("QDRANT_URL", "").strip()
QDRANT_API_KEY = os.getenv("QDRANT_API_KEY", "").strip() or None
COLLECTION_NAME = os.getenv("QDRANT_COLLECTION", "codebase_symbols")

if QDRANT_URL:
    qdrant_client = QdrantClient(url=QDRANT_URL, api_key=QDRANT_API_KEY)
else:
    # Local embedded fallback when testing without Qdrant Cloud
    qdrant_client = QdrantClient(path="/tmp/qdrant_local_codebase")

repo_loader = RepoLoader()
ast_extractor = PolyglotASTExtractor()
indexer = HybridCodeIndexer(client=qdrant_client, collection_name=COLLECTION_NAME)
graphs_by_repo: dict[str, CodeDependencyGraph] = {}


def get_or_rebuild_graph(repo_id: str) -> CodeDependencyGraph:
    if repo_id in graphs_by_repo:
        return graphs_by_repo[repo_id]

    if not qdrant_client.collection_exists(COLLECTION_NAME):
        raise HTTPException(status_code=404, detail=f"Repository '{repo_id}' has not been indexed yet.")

    rebuilt_symbols: list[CodeSymbol] = []
    offset = None
    while True:
        points, next_offset = qdrant_client.scroll(
            collection_name=COLLECTION_NAME,
            scroll_filter=models.Filter(
                must=[models.FieldCondition(key="repo_id", match=models.MatchValue(value=repo_id))]
            ),
            limit=256,
            offset=offset,
            with_payload=True,
            with_vectors=False,
        )
        for pt in points:
            p = pt.payload or {}
            rebuilt_symbols.append(
                CodeSymbol(
                    id=p.get("symbol_id", ""),
                    name=p.get("name", ""),
                    kind=p.get("kind", "function"),
                    language=p.get("language", "python"),
                    file_path=p.get("file_path", ""),
                    start_line=p.get("start_line", 1),
                    end_line=p.get("end_line", 1),
                    source=p.get("source", ""),
                    calls=p.get("calls", []) or [],
                    is_react_component=bool(p.get("is_react_component", False)),
                )
            )
        if next_offset is None:
            break
        offset = next_offset

    if not rebuilt_symbols:
        raise HTTPException(status_code=404, detail=f"No indexed symbols found for repo_id '{repo_id}'.")

    g = CodeDependencyGraph()
    g.build(rebuilt_symbols)
    graphs_by_repo[repo_id] = g
    return g


class IngestRequest(BaseModel):
    repo_url: str = Field(..., min_length=5)
    repo_id: str | None = None


class QueryRequest(BaseModel):
    repo_id: str
    question: str = Field(..., min_length=2)
    language: str | None = None
    react_only: bool | None = None
    max_hops: int = Field(default=2, ge=1, le=5)


class DiffImpactRequest(BaseModel):
    repo_id: str
    diff_text: str = Field(..., min_length=5)
    max_hops: int = Field(default=3, ge=1, le=5)


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/ingest")
def ingest_repo(req: IngestRequest) -> dict:
    repo_id = req.repo_id or hashlib.sha1(req.repo_url.encode("utf-8")).hexdigest()[:12]
    try:
        repo_path = repo_loader.clone_repo(req.repo_url, target_name=repo_id)
        source_files = repo_loader.iter_source_files(repo_path)

        all_symbols: list[CodeSymbol] = []
        lang_counts: dict[str, int] = {}
        for fpath in source_files:
            extracted = ast_extractor.extract_file(fpath, repo_path)
            all_symbols.extend(extracted)
            for sym in extracted:
                lang_counts[sym.language] = lang_counts.get(sym.language, 0) + 1

        dep_graph = CodeDependencyGraph()
        dep_graph.build(all_symbols)
        graphs_by_repo[repo_id] = dep_graph

        indexed_count = indexer.upsert_symbols(repo_id=repo_id, symbols=all_symbols)
        return {
            "repo_id": repo_id,
            "files_scanned": len(source_files),
            "symbols_extracted": len(all_symbols),
            "graph_edges": dep_graph.graph.number_of_edges(),
            "vectors_upserted": indexed_count,
            "symbols_by_language": lang_counts,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Ingestion failed: {exc}") from exc


@app.post("/query")
async def query_codebase(req: QueryRequest) -> dict:
    dep_graph = get_or_rebuild_graph(req.repo_id)
    retriever = CodeGraphRetriever(
        client=qdrant_client,
        dep_graph=dep_graph,
        collection_name=COLLECTION_NAME,
    )
    analyzer = CodeImpactAnalyzer(retriever=retriever, dep_graph=dep_graph)
    try:
        res = await analyzer.answer_question(
            repo_id=req.repo_id,
            question=req.question,
            language=req.language,
            react_only=req.react_only,
            max_hops=req.max_hops,
        )
    except LLMProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "answer": res.answer,
        "citations": res.citations,
        "impact": {
            "roots": res.impact.roots,
            "nodes": res.impact.impacted_nodes,
            "edges": res.impact.edges,
        },
    }


@app.post("/impact/diff")
async def analyze_diff_impact(req: DiffImpactRequest) -> dict:
    dep_graph = get_or_rebuild_graph(req.repo_id)
    retriever = CodeGraphRetriever(
        client=qdrant_client,
        dep_graph=dep_graph,
        collection_name=COLLECTION_NAME,
    )
    analyzer = CodeImpactAnalyzer(retriever=retriever, dep_graph=dep_graph)
    try:
        res = await analyzer.analyze_diff(
            repo_id=req.repo_id,
            diff_text=req.diff_text,
            max_hops=req.max_hops,
        )
    except LLMProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "answer": res.answer,
        "citations": res.citations,
        "impact": {
            "roots": res.impact.roots,
            "nodes": res.impact.impacted_nodes,
            "edges": res.impact.edges,
        },
    }