from dataclasses import dataclass
from fastembed import SparseTextEmbedding, TextEmbedding
from fastembed.rerank.cross_encoder import TextCrossEncoder
from qdrant_client import QdrantClient, models
from ..graph.dependency_graph import CodeDependencyGraph, ImpactResult


@dataclass
class RetrievalBundle:
    reranked_chunks: list[dict]
    impact: ImpactResult


class CodeGraphRetriever:
    def __init__(
        self,
        client: QdrantClient,
        dep_graph: CodeDependencyGraph,
        collection_name: str = "codebase_symbols",
        dense_model_name: str = "sentence-transformers/all-MiniLM-L6-v2",
        sparse_model_name: str = "Qdrant/bm25",
        reranker_model_name: str = "BAAI/bge-reranker-base",
    ) -> None:
        self.client = client
        self.dep_graph = dep_graph
        self.collection_name = collection_name
        self.dense_model = TextEmbedding(model_name=dense_model_name)
        self.sparse_model = SparseTextEmbedding(model_name=sparse_model_name)
        self.reranker = TextCrossEncoder(model_name=reranker_model_name)

    def _build_filter(
        self,
        repo_id: str,
        language: str | None = None,
        react_only: bool | None = None,
    ) -> models.Filter:
        must: list[models.Condition] = [
            models.FieldCondition(
                key="repo_id",
                match=models.MatchValue(value=repo_id),
            )
        ]
        if language:
            must.append(
                models.FieldCondition(
                    key="language",
                    match=models.MatchValue(value=language),
                )
            )
        if react_only is True:
            must.append(
                models.FieldCondition(
                    key="is_react_component",
                    match=models.MatchValue(value=True),
                )
            )
        return models.Filter(must=must)

    def retrieve(
        self,
        repo_id: str,
        query: str,
        language: str | None = None,
        react_only: bool | None = None,
        prefetch_limit: int = 20,
        final_top_k: int = 8,
        max_hops: int = 2,
    ) -> RetrievalBundle:
        q_dense = next(self.dense_model.embed([query])).tolist()
        q_sparse_raw = next(self.sparse_model.embed([query]))
        q_sparse = models.SparseVector(
            indices=q_sparse_raw.indices.tolist(),
            values=q_sparse_raw.values.tolist(),
        )
        query_filter = self._build_filter(repo_id=repo_id, language=language, react_only=react_only)

        fused = self.client.query_points(
            collection_name=self.collection_name,
            prefetch=[
                models.Prefetch(
                    query=q_dense,
                    using="dense",
                    filter=query_filter,
                    limit=prefetch_limit,
                ),
                models.Prefetch(
                    query=q_sparse,
                    using="sparse",
                    filter=query_filter,
                    limit=prefetch_limit,
                ),
            ],
            query=models.FusionQuery(fusion=models.Fusion.RRF),
            limit=prefetch_limit,
            with_payload=True,
        )

        candidates: list[dict] = []
        root_symbol_ids: list[str] = []

        for pt in fused.points:
            payload = pt.payload or {}
            sym_id = payload.get("symbol_id", "")
            if sym_id:
                root_symbol_ids.append(sym_id)
            candidates.append(
                {
                    "id": sym_id,
                    "name": payload.get("name", ""),
                    "kind": payload.get("kind", ""),
                    "language": payload.get("language", ""),
                    "file_path": payload.get("file_path", ""),
                    "start_line": payload.get("start_line", 0),
                    "end_line": payload.get("end_line", 0),
                    "rrf_score": pt.score,
                    "source": payload.get("source", ""),
                }
            )

        # Cross-encoder reranking over query + symbol context pairs
        if candidates:
            pairs = [
                f"{c['name']} ({c['language']} in {c['file_path']}): {c['source'][:1200]}"
                for c in candidates
            ]
            scores = list(self.reranker.rerank(query, pairs))
            for cand, r_score in zip(candidates, scores):
                cand["rerank_score"] = float(r_score)
            candidates.sort(key=lambda item: item["rerank_score"], reverse=True)

        top_chunks = candidates[:final_top_k]
        impact = self.dep_graph.upstream_blast_radius(root_symbol_ids[:5], max_hops=max_hops)

        return RetrievalBundle(reranked_chunks=top_chunks, impact=impact)