import hashlib
from typing import Iterable
from fastembed import SparseTextEmbedding, TextEmbedding
from qdrant_client import QdrantClient, models
from ..ingestion.ast_parser import CodeSymbol


class HybridCodeIndexer:
    def __init__(
        self,
        client: QdrantClient,
        collection_name: str = "codebase_symbols",
        dense_model_name: str = "sentence-transformers/all-MiniLM-L6-v2",
        sparse_model_name: str = "Qdrant/bm25",
        dense_dim: int = 384,
    ) -> None:
        self.client = client
        self.collection_name = collection_name
        self.dense_dim = dense_dim
        self.dense_model = TextEmbedding(model_name=dense_model_name)
        self.sparse_model = SparseTextEmbedding(model_name=sparse_model_name)

    def ensure_collection(self) -> None:
        if self.client.collection_exists(self.collection_name):
            return

        self.client.create_collection(
            collection_name=self.collection_name,
            vectors_config={
                "dense": models.VectorParams(
                    size=self.dense_dim,
                    distance=models.Distance.COSINE,
                )
            },
            sparse_vectors_config={
                "sparse": models.SparseVectorParams(
                    modifier=models.Modifier.IDF,
                )
            },
        )

        # Payload indexes so multi-repo and language filters stay fast
        for field_name, schema in [
            ("repo_id", models.PayloadSchemaType.KEYWORD),
            ("language", models.PayloadSchemaType.KEYWORD),
            ("kind", models.PayloadSchemaType.KEYWORD),
            ("is_react_component", models.PayloadSchemaType.BOOL),
        ]:
            self.client.create_payload_index(
                collection_name=self.collection_name,
                field_name=field_name,
                field_schema=schema,
            )

    @staticmethod
    def _symbol_to_text(sym: CodeSymbol) -> str:
        calls_str = ", ".join(sym.calls) if sym.calls else "none"
        react_tag = " | react_component=true" if sym.is_react_component else ""
        header = (
            f"Symbol: {sym.name} ({sym.kind}, {sym.language}{react_tag})\n"
            f"File: {sym.file_path}:{sym.start_line}-{sym.end_line}\n"
            f"Calls: {calls_str}\n"
        )
        # Cap source snippet so giant classes don't crowd embedding context
        return header + sym.source[:3500]

    @staticmethod
    def _point_id(repo_id: str, symbol_id: str) -> str:
        digest = hashlib.md5(f"{repo_id}:{symbol_id}".encode("utf-8")).hexdigest()
        return digest

    def upsert_symbols(
        self,
        repo_id: str,
        symbols: list[CodeSymbol],
        batch_size: int = 64,
    ) -> int:
        if not symbols:
            return 0

        self.ensure_collection()
        total = 0

        for start in range(0, len(symbols), batch_size):
            batch = symbols[start : start + batch_size]
            texts = [self._symbol_to_text(s) for s in batch]

            dense_vecs = list(self.dense_model.embed(texts))
            sparse_vecs = list(self.sparse_model.embed(texts))

            points: list[models.PointStruct] = []
            for sym, d_vec, s_vec in zip(batch, dense_vecs, sparse_vecs):
                points.append(
                    models.PointStruct(
                        id=self._point_id(repo_id, sym.id),
                        vector={
                            "dense": d_vec.tolist(),
                            "sparse": models.SparseVector(
                                indices=s_vec.indices.tolist(),
                                values=s_vec.values.tolist(),
                            ),
                        },
                        payload={
                            "repo_id": repo_id,
                            "symbol_id": sym.id,
                            "name": sym.name,
                            "kind": sym.kind,
                            "language": sym.language,
                            "file_path": sym.file_path,
                            "start_line": sym.start_line,
                            "end_line": sym.end_line,
                            "calls": sym.calls,
                            "is_react_component": sym.is_react_component,
                            "source": sym.source[:4000],
                        },
                    )
                )

            self.client.upsert(collection_name=self.collection_name, points=points, wait=True)
            total += len(points)

        return total