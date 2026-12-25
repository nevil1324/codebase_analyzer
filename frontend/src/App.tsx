import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { DocumentAuditor } from "./components/DocumentAuditor";
import { EvolutionSimulator } from "./components/EvolutionSimulator";

interface Citation {
  ref: string;
  symbol_id: string;
  name: string;
  language: string;
  file_path: string;
  start_line: number;
  end_line: number;
  rerank_score?: number;
}

interface ImpactNode {
  id: string;
  name: string;
  kind: string;
  language: string;
  file_path: string;
  start_line: number;
  end_line: number;
  hop: number;
  is_react_component: boolean;
}

interface ImpactEdge {
  source: string;
  target: string;
}

interface AnalysisResult {
  answer: string;
  citations: Citation[];
  impact: {
    roots: string[];
    nodes: ImpactNode[];
    edges: ImpactEdge[];
  };
}

interface IngestStats {
  repo_id: string;
  files_scanned: number;
  symbols_extracted: number;
  graph_edges: number;
  vectors_upserted: number;
  symbols_by_language: Record<string, number>;
}

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ||
  "http://localhost:7860";

const LANGUAGES = ["", "python", "go", "java", "c", "cpp", "javascript", "typescript", "tsx"];

const HOP_COLORS: Record<number, { border: string; badgeBg: string; badgeText: string; label: string }> = {
  0: {
    border: "#f59e0b",
    badgeBg: "rgba(245, 158, 11, 0.15)",
    badgeText: "#fbbf24",
    label: "Hop 0 · Target / Root",
  },
  1: {
    border: "#38bdf8",
    badgeBg: "rgba(56, 189, 248, 0.15)",
    badgeText: "#7dd3fc",
    label: "Hop 1 · Direct Caller",
  },
  2: {
    border: "#a78bfa",
    badgeBg: "rgba(167, 139, 250, 0.15)",
    badgeText: "#c4b5fd",
    label: "Hop 2 · Transitive",
  },
};

function getHopStyle(hop: number) {
  return (
    HOP_COLORS[hop] || {
      border: "#34d399",
      badgeBg: "rgba(52, 211, 153, 0.15)",
      badgeText: "#6ee7b7",
      label: `Hop ${hop} · Transitive`,
    }
  );
}

function BlastRadiusGraph({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
}: {
  nodes: ImpactNode[];
  edges: ImpactEdge[];
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
}) {
  const { positionedNodes, positionedEdges, svgWidth, svgHeight, hops } = useMemo(() => {
    if (!nodes.length) {
      return {
        positionedNodes: [],
        positionedEdges: [],
        svgWidth: 640,
        svgHeight: 260,
        hops: [],
      };
    }

    const grouped = new Map<number, ImpactNode[]>();
    for (const node of nodes) {
      const list = grouped.get(node.hop) || [];
      list.push(node);
      grouped.set(node.hop, list);
    }

    const sortedHops = Array.from(grouped.keys()).sort((a, b) => a - b);
    const colWidth = 235;
    const nodeWidth = 188;
    const nodeHeight = 64;
    const rowGap = 18;
    const padX = 28;
    const padY = 48;

    const maxRows = Math.max(...sortedHops.map((h) => (grouped.get(h) || []).length), 1);
    const width = Math.max(660, padX * 2 + sortedHops.length * colWidth);
    const height = Math.max(300, padY + maxRows * (nodeHeight + rowGap) + 28);

    const coords = new Map<
      string,
      ImpactNode & { x: number; y: number; width: number; height: number }
    >();

    sortedHops.forEach((hop, colIdx) => {
      const colNodes = grouped.get(hop) || [];
      const x = padX + colIdx * colWidth;
      colNodes.forEach((n, rowIdx) => {
        const y = padY + rowIdx * (nodeHeight + rowGap);
        coords.set(n.id, { ...n, x, y, width: nodeWidth, height: nodeHeight });
      });
    });

    const nodeIdSet = new Set(nodes.map((n) => n.id));
    const validEdges = edges
      .filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))
      .map((e, idx) => {
        const src = coords.get(e.source)!;
        const dst = coords.get(e.target)!;
        const x1 = src.x + src.width;
        const y1 = src.y + src.height / 2;
        const x2 = dst.x;
        const y2 = dst.y + dst.height / 2;
        const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
        const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        return {
          key: `${e.source}->${e.target}-${idx}`,
          source: e.source,
          target: e.target,
          path,
        };
      });

    return {
      positionedNodes: Array.from(coords.values()),
      positionedEdges: validEdges,
      svgWidth: width,
      svgHeight: height,
      hops: sortedHops,
    };
  }, [nodes, edges]);

  const activeNeighbors = useMemo(() => {
    if (!selectedNodeId) return new Set<string>();
    const set = new Set<string>([selectedNodeId]);
    for (const e of edges) {
      if (e.source === selectedNodeId || e.target === selectedNodeId) {
        set.add(e.source);
        set.add(e.target);
      }
    }
    return set;
  }, [selectedNodeId, edges]);

  if (!nodes.length) {
    return (
      <div className="empty-state">
        No graph nodes traversed for this query. Try increasing <strong>Max Hops</strong> or querying a symbol with callers.
      </div>
    );
  }

  return (
    <div>
      <div className="graph-legend">
        {hops.map((h) => {
          const st = getHopStyle(h);
          return (
            <span key={h} className="legend-pill" style={{ borderColor: st.border, color: st.badgeText }}>
              {st.label}
            </span>
          );
        })}
        {selectedNodeId && (
          <button type="button" className="ghost-btn" onClick={() => onSelectNode(null)}>
            Clear selection
          </button>
        )}
      </div>

      <div className="graph-canvas-wrap">
        <svg width={svgWidth} height={svgHeight} className="graph-svg">
          <defs>
            <marker
              id="arrow-default"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
            </marker>
            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
            </marker>
          </defs>

          {hops.map((h, idx) => (
            <text
              key={h}
              x={28 + idx * 235}
              y={24}
              fill="#94a3b8"
              fontSize="12"
              fontWeight="600"
            >
              {getHopStyle(h).label}
            </text>
          ))}

          {positionedEdges.map((edge) => {
            const isHighlighted =
              selectedNodeId !== null &&
              (edge.source === selectedNodeId || edge.target === selectedNodeId);
            const dimmed = selectedNodeId !== null && !isHighlighted;
            return (
              <path
                key={edge.key}
                d={edge.path}
                fill="none"
                stroke={isHighlighted ? "#38bdf8" : "#475569"}
                strokeWidth={isHighlighted ? 2.2 : 1.4}
                strokeOpacity={dimmed ? 0.2 : 0.85}
                markerEnd={isHighlighted ? "url(#arrow-active)" : "url(#arrow-default)"}
              />
            );
          })}

          {positionedNodes.map((node) => {
            const st = getHopStyle(node.hop);
            const isSelected = selectedNodeId === node.id;
            const dimmed = selectedNodeId !== null && !activeNeighbors.has(node.id);
            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                onClick={() => onSelectNode(isSelected ? null : node.id)}
                style={{ cursor: "pointer", opacity: dimmed ? 0.3 : 1 }}
              >
                <rect
                  width={node.width}
                  height={node.height}
                  rx={10}
                  fill={isSelected ? "#1e293b" : "#0f172a"}
                  stroke={isSelected ? "#f8fafc" : st.border}
                  strokeWidth={isSelected ? 2.2 : 1.5}
                />
                <text
                  x={12}
                  y={22}
                  fill="#f1f5f9"
                  fontSize="13"
                  fontWeight="600"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {node.name.length > 21 ? `${node.name.slice(0, 20)}…` : node.name}
                </text>
                <text x={12} y={40} fill="#94a3b8" fontSize="11">
                  {node.language} · {node.file_path.split("/").slice(-1)[0]}:{node.start_line}
                </text>
                <text x={12} y={55} fill={st.badgeText} fontSize="10" fontWeight="600">
                  hop {node.hop}
                  {node.is_react_component ? " · React" : ""}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export default function App() {
  const [activeProject, setActiveProject] = useState<"codebase" | "auditor" | "evolution">("codebase");

  const [repoUrl, setRepoUrl] = useState("https://github.com/nevil1324/version_control_system");
  const [repoId, setRepoId] = useState("");
  const [stats, setStats] = useState<IngestStats | null>(null);
  const [ingesting, setIngesting] = useState(false);

  const [mode, setMode] = useState<"query" | "diff">("query");
  const [question, setQuestion] = useState("what does this function do ? getShaOfContent");
  const [diffText, setDiffText] = useState("");
  const [language, setLanguage] = useState("");
  const [reactOnly, setReactOnly] = useState(false);
  const [maxHops, setMaxHops] = useState(2);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [graphView, setGraphView] = useState<"diagram" | "list">("diagram");

  const selectedNode = useMemo(
    () => result?.impact.nodes.find((n) => n.id === selectedNodeId) || null,
    [result, selectedNodeId]
  );

  async function handleIngest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIngesting(true);
    try {
      const res = await fetch(`${API_BASE}/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo_url: repoUrl.trim(),
          repo_id: repoId.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Ingestion failed");
      setStats(data);
      setRepoId(data.repo_id);
      setReactOnly(false);
      setSelectedNodeId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setIngesting(false);
    }
  }

  async function handleAnalyze(e: React.FormEvent) {
    e.preventDefault();
    if (!repoId.trim()) {
      setError("Ingest a repository first so a repo_id is available.");
      return;
    }
    setError(null);
    setLoading(true);
    setSelectedNodeId(null);
    try {
      const endpoint = mode === "query" ? "/query" : "/impact/diff";
      const payload =
        mode === "query"
          ? {
              repo_id: repoId.trim(),
              question: question.trim(),
              language: language || null,
              react_only: reactOnly ? true : null,
              max_hops: maxHops,
            }
          : {
              repo_id: repoId.trim(),
              diff_text: diffText.trim(),
              max_hops: maxHops,
            };

      const res = await fetch(`${API_BASE}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Analysis failed");
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="app-shell">
      <nav className="project-switcher" aria-label="Project Switcher">
        <button
          type="button"
          className={`project-tab ${activeProject === "codebase" ? "project-tab-active" : ""}`}
          onClick={() => setActiveProject("codebase")}
        >
          Codebase Impact Analyzer
        </button>
        <button
          type="button"
          className={`project-tab ${activeProject === "auditor" ? "project-tab-active" : ""}`}
          onClick={() => setActiveProject("auditor")}
        >
          Document Auditor (NLI)
        </button>
        <button
          type="button"
          className={`project-tab ${activeProject === "evolution" ? "project-tab-active" : ""}`}
          onClick={() => setActiveProject("evolution")}
        >
          Neural Ecosystem Sim
        </button>
      </nav>

      {activeProject === "auditor" ? (
        <DocumentAuditor apiBaseUrl={API_BASE} />
      ) : activeProject === "evolution" ? (
        <EvolutionSimulator />
      ) : (
        <>
          {/* Existing Codebase Impact Analyzer JSX */}
        </>
      )}

      {activeProject === "auditor" ? (
        <DocumentAuditor apiBaseUrl={API_BASE} />
      ) : (
        <>
          <header className="top-header">
            <div>
              <span className="eyebrow">AST · DEPENDENCY GRAPH · HYBRID RRF · CROSS-ENCODER</span>
              <h1>Codebase Architecture &amp; Impact Analyzer</h1>
              <p className="subtitle">
                Supports C, C++, Python, Go, Java, React, JavaScript &amp; TypeScript
              </p>
            </div>
          </header>

          {/* Ingestion Bar */}
          <section className="card">
            <form onSubmit={handleIngest} className="ingest-row">
              <input
                type="text"
                className="input"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/owner/repo"
                required
              />
              <input
                type="text"
                className="input repo-id-input"
                value={repoId}
                onChange={(e) => setRepoId(e.target.value)}
                placeholder="Custom repo_id (optional)"
              />
              <button type="submit" className="btn-primary" disabled={ingesting}>
                {ingesting ? "Indexing..." : "Ingest Repo"}
              </button>
            </form>

            {stats && (
              <div className="stats-bar">
                <div className="stats-metrics">
                  <span className="stat-chip">
                    Repo: <strong>{stats.repo_id}</strong>
                  </span>
                  <span className="stat-chip">
                    Files: <strong>{stats.files_scanned}</strong>
                  </span>
                  <span className="stat-chip">
                    Symbols: <strong>{stats.symbols_extracted}</strong>
                  </span>
                  <span className="stat-chip">
                    Call Edges: <strong>{stats.graph_edges}</strong>
                  </span>
                  <span className="stat-chip">
                    Vectors: <strong>{stats.vectors_upserted}</strong>
                  </span>
                </div>
                <div className="lang-tags">
                  {Object.entries(stats.symbols_by_language).map(([lang, count]) => (
                    <span key={lang} className="lang-badge">
                      {lang} · {count}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Query / Diff Controls */}
          <section className="card">
            <div className="mode-tabs">
              <button
                type="button"
                className={`tab-btn ${mode === "query" ? "active" : ""}`}
                onClick={() => setMode("query")}
              >
                Architecture &amp; Impact Q&amp;A
              </button>
              <button
                type="button"
                className={`tab-btn ${mode === "diff" ? "active" : ""}`}
                onClick={() => setMode("diff")}
              >
                PR Diff Blast Radius
              </button>
            </div>

            <form onSubmit={handleAnalyze} className="query-form">
              {mode === "query" ? (
                <>
                  <textarea
                    rows={2}
                    className="textarea"
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="Ask about a symbol, flow, or blast radius..."
                    required
                  />
                  <div className="controls-row">
                    <label className="control-item">
                      <span>Language</span>
                      <select
                        className="select"
                        value={language}
                        onChange={(e) => setLanguage(e.target.value)}
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l || "all"} value={l}>
                            {l || "All Languages"}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="control-item">
                      <span>Max Hops</span>
                      <input
                        type="number"
                        className="num-input"
                        min={1}
                        max={5}
                        value={maxHops}
                        onChange={(e) => setMaxHops(Number(e.target.value) || 2)}
                      />
                    </label>

                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={reactOnly}
                        onChange={(e) => setReactOnly(e.target.checked)}
                      />
                      <span>React components only</span>
                    </label>

                    <button type="submit" className="btn-primary ml-auto" disabled={loading}>
                      {loading ? "Analyzing..." : "Run Impact Query"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <textarea
                    rows={7}
                    className="textarea code-area"
                    value={diffText}
                    onChange={(e) => setDiffText(e.target.value)}
                    placeholder="Paste unified git diff (diff --git ... @@ ... + / -)..."
                    required
                  />
                  <div className="controls-row">
                    <label className="control-item">
                      <span>Max Hops</span>
                      <input
                        type="number"
                        className="num-input"
                        min={1}
                        max={5}
                        value={maxHops}
                        onChange={(e) => setMaxHops(Number(e.target.value) || 3)}
                      />
                    </label>
                    <button type="submit" className="btn-primary ml-auto" disabled={loading}>
                      {loading ? "Analyzing Diff..." : "Analyze Diff Impact"}
                    </button>
                  </div>
                </>
              )}
            </form>
          </section>

          {error && <div className="error-banner">{error}</div>}

          {/* Main Workspace */}
          {result && (
            <div className="results-grid">
              <div className="card">
                <div className="card-header">
                  <h2>Architectural Analysis</h2>
                  <span className="pill-neutral">{result.citations.length} citations</span>
                </div>

                <div className="markdown-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{result.answer}</ReactMarkdown>
                </div>

                {result.citations.length > 0 && (
                  <div className="citations-box">
                    <h3>Cited Symbols</h3>
                    <div className="citation-list">
                      {result.citations.map((c) => (
                        <div key={`${c.ref}-${c.symbol_id}`} className="citation-item">
                          <span className="ref-tag">[{c.ref}]</span>
                          <div>
                            <div className="citation-title">
                              <code>{c.name}</code> <span className="muted">({c.language})</span>
                            </div>
                            <div className="citation-path">
                              {c.file_path}:{c.start_line}-{c.end_line}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-header">
                  <h2>
                    Upstream Blast Radius{" "}
                    <span className="pill-accent">
                      {result.impact.nodes.length} nodes · {result.impact.edges.length} edges
                    </span>
                  </h2>
                  <div className="mini-toggle">
                    <button
                      type="button"
                      className={graphView === "diagram" ? "active" : ""}
                      onClick={() => setGraphView("diagram")}
                    >
                      Graph
                    </button>
                    <button
                      type="button"
                      className={graphView === "list" ? "active" : ""}
                      onClick={() => setGraphView("list")}
                    >
                      List
                    </button>
                  </div>
                </div>

                {graphView === "diagram" ? (
                  <BlastRadiusGraph
                    nodes={result.impact.nodes}
                    edges={result.impact.edges}
                    selectedNodeId={selectedNodeId}
                    onSelectNode={setSelectedNodeId}
                  />
                ) : (
                  <div className="hop-list">
                    {result.impact.nodes.map((n) => {
                      const st = getHopStyle(n.hop);
                      return (
                        <div
                          key={n.id}
                          className={`hop-row ${selectedNodeId === n.id ? "selected" : ""}`}
                          onClick={() => setSelectedNodeId(selectedNodeId === n.id ? null : n.id)}
                        >
                          <div>
                            <span
                              className="hop-badge"
                              style={{ background: st.badgeBg, color: st.badgeText }}
                            >
                              Hop {n.hop}
                            </span>
                            <code>{n.name}</code>{" "}
                            <span className="muted">({n.language})</span>
                            {n.is_react_component && <span className="react-tag">React</span>}
                            <div className="citation-path">
                              {n.file_path}:{n.start_line}-{n.end_line}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {selectedNode && (
                  <div className="inspector-card">
                    <div className="inspector-title">Selected Symbol</div>
                    <div>
                      <code>{selectedNode.name}</code> ({selectedNode.kind} · {selectedNode.language})
                    </div>
                    <div className="citation-path">
                      {selectedNode.file_path}:{selectedNode.start_line}-{selectedNode.end_line}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}