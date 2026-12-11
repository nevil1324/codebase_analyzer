from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path
import networkx as nx
from ..ingestion.ast_parser import CodeSymbol


@dataclass
class ImpactResult:
    roots: list[str]
    impacted_nodes: list[dict]  # {"id", "name", "kind", "language", "file_path", "hop", "is_react_component"}
    edges: list[dict]           # {"source": caller_id, "target": callee_id}


class CodeDependencyGraph:
    def __init__(self) -> None:
        self.graph = nx.DiGraph()
        self.symbols_by_id: dict[str, CodeSymbol] = {}
        self.ids_by_name: dict[str, list[str]] = defaultdict(list)

    def build(self, symbols: list[CodeSymbol]) -> None:
        self.graph.clear()
        self.symbols_by_id.clear()
        self.ids_by_name.clear()

        for sym in symbols:
            self.symbols_by_id[sym.id] = sym
            self.ids_by_name[sym.name].append(sym.id)
            self.graph.add_node(
                sym.id,
                name=sym.name,
                kind=sym.kind,
                language=sym.language,
                file_path=sym.file_path,
                start_line=sym.start_line,
                end_line=sym.end_line,
                is_react_component=sym.is_react_component,
            )

        # Directed edge caller -> callee
        for caller in symbols:
            for callee_name in caller.calls:
                for callee_id in self._resolve_callee(caller, callee_name):
                    if callee_id != caller.id:
                        self.graph.add_edge(caller.id, callee_id, relation="CALLS")

    def _resolve_callee(self, caller: CodeSymbol, callee_name: str) -> list[str]:
        candidates = self.ids_by_name.get(callee_name, [])
        if not candidates:
            return []

        caller_dir = str(Path(caller.file_path).parent)
        scored: list[tuple[int, str]] = []

        for cid in candidates:
            cand = self.symbols_by_id[cid]
            score = 0
            if cand.file_path == caller.file_path:
                score += 100
            if str(Path(cand.file_path).parent) == caller_dir:
                score += 30
            if cand.language == caller.language:
                score += 10
            scored.append((score, cid))

        scored.sort(key=lambda item: item[0], reverse=True)
        best_score = scored[0][0]

        # Keep top-scoring matches (if best is a clear local/same-file match, avoid noisy global collisions)
        if best_score >= 100:
            return [cid for s, cid in scored if s == best_score]
        return [cid for s, cid in scored[:3]]

    def find_symbols_by_name(self, name: str) -> list[CodeSymbol]:
        return [self.symbols_by_id[sid] for sid in self.ids_by_name.get(name, [])]

    def upstream_blast_radius(self, root_ids: list[str], max_hops: int = 3) -> ImpactResult:
        """
        Finds all callers/components transitively affected if `root_ids` change.
        In `caller -> callee`, upstream dependents are `predecessors`.
        """
        visited: dict[str, int] = {rid: 0 for rid in root_ids if rid in self.symbols_by_id}
        queue: deque[tuple[str, int]] = deque((rid, 0) for rid in visited)
        relevant_edges: set[tuple[str, str]] = set()

        while queue:
            curr_id, depth = queue.popleft()
            if depth >= max_hops:
                continue
            for pred_id in self.graph.predecessors(curr_id):
                relevant_edges.add((pred_id, curr_id))
                next_depth = depth + 1
                if pred_id not in visited or next_depth < visited[pred_id]:
                    visited[pred_id] = next_depth
                    queue.append((pred_id, next_depth))

        impacted_nodes = []
        for nid, hop in sorted(visited.items(), key=lambda x: (x[1], x[0])):
            sym = self.symbols_by_id[nid]
            impacted_nodes.append(
                {
                    "id": sym.id,
                    "name": sym.name,
                    "kind": sym.kind,
                    "language": sym.language,
                    "file_path": sym.file_path,
                    "start_line": sym.start_line,
                    "end_line": sym.end_line,
                    "hop": hop,
                    "is_react_component": sym.is_react_component,
                }
            )

        edge_list = [{"source": src, "target": dst} for src, dst in sorted(relevant_edges)]
        return ImpactResult(roots=list(visited.keys()), impacted_nodes=impacted_nodes, edges=edge_list)