from dataclasses import dataclass
import os
import re
import httpx
from ..graph.dependency_graph import CodeDependencyGraph, ImpactResult
from ..retrieval.search import CodeGraphRetriever


@dataclass
class AnalysisResponse:
    answer: str
    citations: list[dict]
    impact: ImpactResult


class LLMProviderError(Exception):
    def __init__(self, provider: str, response: httpx.Response) -> None:
        detail = response.text.strip()[:1000] or response.reason_phrase
        super().__init__(f"{provider} API returned HTTP {response.status_code}: {detail}")


class CodeImpactAnalyzer:
    def __init__(self, retriever: CodeGraphRetriever, dep_graph: CodeDependencyGraph) -> None:
        self.retriever = retriever
        self.dep_graph = dep_graph
        self.groq_api_key = os.getenv("GROQ_API_KEY", "").strip()
        self.gemini_api_key = os.getenv("GEMINI_API_KEY", "").strip()

    @staticmethod
    def extract_diff_symbols(diff_text: str) -> list[str]:
        """Extracts likely symbol/identifier names from added/removed lines or hunk headers."""
        candidates: list[str] = []

        # Hunk headers often include the enclosing function/class name
        for match in re.finditer(r"^@@[^@]*@@\s*(.+)$", diff_text, re.MULTILINE):
            header_tail = match.group(1)
            for ident in re.findall(r"\b([A-Za-z_][A-Za-z0-9_]{2,})\b", header_tail):
                if ident not in ("def", "class", "func", "function", "public", "private", "async"):
                    candidates.append(ident)

        # Added/removed lines: look for function/class definitions or called identifiers
        for line in diff_text.splitlines():
            if not line.startswith(("+", "-")) or line.startswith(("+++", "---")):
                continue
            code_line = line[1:]
            for ident in re.findall(r"\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(", code_line):
                candidates.append(ident)
            for ident in re.findall(r"\b(?:def|class|func|function|struct|interface)\s+([A-Za-z_][A-Za-z0-9_]*)", code_line):
                candidates.append(ident)

        return list(dict.fromkeys(candidates))

    def _build_context_block(self, chunks: list[dict], impact: ImpactResult) -> str:
        chunk_lines: list[str] = []
        for idx, c in enumerate(chunks, start=1):
            chunk_lines.append(
                f"[S{idx}] {c['name']} ({c['kind']}, {c['language']}) — {c['file_path']}:{c['start_line']}-{c['end_line']} "
                f"(rerank={c.get('rerank_score', 0.0):.3f})\n"
                f"```{c['language']}\n{c['source'][:1800]}\n```"
            )

        hop_lines: list[str] = []
        for node in impact.impacted_nodes[:30]:
            react_flag = " [React Component]" if node.get("is_react_component") else ""
            hop_lines.append(
                f"- hop={node['hop']}: `{node['name']}` ({node['language']}, {node['file_path']}:{node['start_line']}){react_flag}"
            )

        return (
            "### Retrieved Code Symbols\n"
            + ("\n\n".join(chunk_lines) if chunk_lines else "None")
            + "\n\n### Upstream Dependency Graph Impact\n"
            + ("\n".join(hop_lines) if hop_lines else "No upstream callers found in graph.")
        )

    async def _call_llm(self, system_prompt: str, user_prompt: str) -> str:
        if self.groq_api_key:
            async with httpx.AsyncClient(timeout=45.0) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {self.groq_api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": os.getenv("GROQ_MODEL", "openai/gpt-oss-20b"),
                        "temperature": 0.15,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                )
                if resp.is_error:
                    raise LLMProviderError("Groq", resp)
                data = resp.json()
                return data["choices"][0]["message"]["content"].strip()

        if self.gemini_api_key:
            model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            async with httpx.AsyncClient(timeout=45.0) as client:
                resp = await client.post(
                    url,
                    params={"key": self.gemini_api_key},
                    json={
                        "system_instruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"parts": [{"text": user_prompt}]}],
                        "generationConfig": {"temperature": 0.15},
                    },
                )
                if resp.is_error:
                    raise LLMProviderError("Gemini", resp)
                data = resp.json()
                parts = data["candidates"][0]["content"]["parts"]
                return "".join(p.get("text", "") for p in parts).strip()

        return (
            "No LLM API key configured (`GROQ_API_KEY` or `GEMINI_API_KEY`). "
            "Set one in your environment to enable natural-language synthesis; "
            "structured retrieval and graph blast-radius data are still returned."
        )

    async def answer_question(
        self,
        repo_id: str,
        question: str,
        language: str | None = None,
        react_only: bool | None = None,
        max_hops: int = 2,
    ) -> AnalysisResponse:
        bundle = self.retriever.retrieve(
            repo_id=repo_id,
            query=question,
            language=language,
            react_only=react_only,
            max_hops=max_hops,
        )
        context_block = self._build_context_block(bundle.reranked_chunks, bundle.impact)

        system_prompt = (
            "You are a senior software architecture and blast-radius assistant. "
            "Ground every claim strictly in the provided code snippets and dependency graph hops. "
            "Cite sources like [S1], [S2] and clearly distinguish direct callers (hop=1) from transitive impact (hop>=2). "
            "If something is not shown in the retrieved context, say so rather than guessing."
        )
        user_prompt = f"Question:\n{question}\n\n{context_block}"
        answer = await self._call_llm(system_prompt, user_prompt)

        citations = [
            {
                "ref": f"S{i}",
                "symbol_id": c["id"],
                "name": c["name"],
                "language": c["language"],
                "file_path": c["file_path"],
                "start_line": c["start_line"],
                "end_line": c["end_line"],
                "rerank_score": c.get("rerank_score"),
            }
            for i, c in enumerate(bundle.reranked_chunks, start=1)
        ]
        return AnalysisResponse(answer=answer, citations=citations, impact=bundle.impact)

    async def analyze_diff(
        self,
        repo_id: str,
        diff_text: str,
        max_hops: int = 3,
    ) -> AnalysisResponse:
        extracted_names = self.extract_diff_symbols(diff_text)
        matched_roots: list[str] = []
        for sym_name in extracted_names:
            for sym in self.dep_graph.find_symbols_by_name(sym_name):
                if sym.id not in matched_roots:
                    matched_roots.append(sym.id)

        query_summary = (
            f"Analyze risk and downstream impact for modified symbols: {', '.join(extracted_names[:12])}"
            if extracted_names
            else "Analyze risk and downstream impact for this git diff"
        )
        bundle = self.retriever.retrieve(repo_id=repo_id, query=query_summary, max_hops=max_hops)

        # Merge direct symbol matches from diff into blast-radius roots
        combined_roots = list(dict.fromkeys(matched_roots + bundle.impact.roots))
        impact = self.dep_graph.upstream_blast_radius(combined_roots[:8], max_hops=max_hops)
        context_block = self._build_context_block(bundle.reranked_chunks, impact)

        system_prompt = (
            "You are a PR risk & blast-radius reviewer. "
            "Given a git diff, retrieved code symbols, and upstream graph callers, produce: "
            "1) Summary of changed behavior, 2) Direct & transitive impact across files/languages/React components, "
            "3) Risk rating (Low/Medium/High) and concrete regression test recommendations. "
            "Cite [S1], [S2] where applicable."
        )
        user_prompt = (
            f"Git Diff:\n```diff\n{diff_text[:6000]}\n```\n\n"
            f"Extracted Symbol Candidates: {extracted_names[:20]}\n\n"
            f"{context_block}"
        )
        answer = await self._call_llm(system_prompt, user_prompt)

        citations = [
            {
                "ref": f"S{i}",
                "symbol_id": c["id"],
                "name": c["name"],
                "language": c["language"],
                "file_path": c["file_path"],
                "start_line": c["start_line"],
                "end_line": c["end_line"],
                "rerank_score": c.get("rerank_score"),
            }
            for i, c in enumerate(bundle.reranked_chunks, start=1)
        ]
        return AnalysisResponse(answer=answer, citations=citations, impact=impact)