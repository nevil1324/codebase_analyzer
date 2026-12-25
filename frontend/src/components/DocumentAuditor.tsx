import React, { useState } from "react";

interface NliScores {
  entailed: number;
  neutral: number;
  contradicted: number;
}

interface SentenceVerdict {
  sentence: string;
  label: "entailed" | "neutral" | "contradicted";
  confidence: number;
  cited_chunk_index: number | null;
  scores: NliScores;
}

interface SourceChunk {
  index: number;
  chunk_id: string;
  page: number;
  text: string;
  score: number;
}

interface TraceStep {
  step: string;
  chunks_found?: number;
  faithfulness_score?: number;
  contradicted?: number;
  neutral?: number;
}

interface UploadResponse {
  doc_id: string;
  filename: string;
  chunks_indexed: number;
  pages: number;
}

interface AuditResponse {
  answer: string;
  faithfulness_score: number;
  corrected: boolean;
  verdicts: SentenceVerdict[];
  chunks: SourceChunk[];
  trace: TraceStep[];
}

interface DocumentAuditorProps {
  apiBaseUrl: string;
}

export const DocumentAuditor: React.FC<DocumentAuditorProps> = ({ apiBaseUrl }) => {
  const [file, setFile] = useState<File | null>(null);
  const [customDocId, setCustomDocId] = useState("");
  const [activeDoc, setActiveDoc] = useState<UploadResponse | null>(null);
  const [uploading, setUploading] = useState(false);

  const [question, setQuestion] = useState("");
  const [topK, setTopK] = useState(5);
  const [auditing, setAuditing] = useState(false);

  const [result, setResult] = useState<AuditResponse | null>(null);
  const [selectedChunk, setSelectedChunk] = useState<number | null>(null);
  const [selectedVerdictIdx, setSelectedVerdictIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError("Please select a PDF, TXT, or Markdown file first.");
      return;
    }

    setError(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (customDocId.trim()) {
        formData.append("doc_id", customDocId.trim());
      }

      const res = await fetch(`${apiBaseUrl}/auditor/upload`, {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Upload failed (${res.status})`);
      }

      const data: UploadResponse = await res.json();
      setActiveDoc(data);
      setResult(null);
      setSelectedChunk(null);
      setSelectedVerdictIdx(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Document upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const handleAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetDocId = activeDoc?.doc_id || customDocId.trim();
    if (!targetDocId) {
      setError("Upload a document or enter an existing doc_id first.");
      return;
    }
    if (!question.trim()) {
      setError("Enter a question to audit against the document.");
      return;
    }

    setError(null);
    setAuditing(true);
    setSelectedChunk(null);
    setSelectedVerdictIdx(null);
    try {
      const res = await fetch(`${apiBaseUrl}/auditor/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          doc_id: targetDocId,
          question: question.trim(),
          top_k: topK,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Audit failed (${res.status})`);
      }

      const data: AuditResponse = await res.json();
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Audit query failed.");
    } finally {
      setAuditing(false);
    }
  };

  const handleSentenceClick = (idx: number, citedChunk: number | null) => {
    setSelectedVerdictIdx(idx);
    setSelectedChunk(citedChunk);
    if (citedChunk !== null) {
      const el = document.getElementById(`auditor-chunk-${citedChunk}`);
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  return (
    <div className="auditor-container">
      <div className="auditor-header">
        <span className="auditor-kicker">AGENTIC RAG · DEBERTA-NLI · SELF-CORRECTION</span>
        <h2>Self-Correcting Document Auditor</h2>
        <p>
          Upload contracts, papers, or technical specs. Every generated sentence is verified
          against source chunks and automatically rewritten if hallucinations are detected.
        </p>
      </div>

      {/* Upload Panel */}
      <form className="auditor-card auditor-upload-row" onSubmit={handleUpload}>
        <label className="auditor-file-input">
          <input
            type="file"
            accept=".pdf,.txt,.md"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
          <span>{file ? file.name : "Choose PDF, TXT, or MD file..."}</span>
        </label>

        <input
          type="text"
          className="auditor-input"
          placeholder="Custom doc_id (optional)"
          value={customDocId}
          onChange={(e) => setCustomDocId(e.target.value)}
        />

        <button type="submit" className="auditor-btn-primary" disabled={uploading}>
          {uploading ? "Indexing..." : "Upload & Index"}
        </button>
      </form>

      {activeDoc && (
        <div className="auditor-doc-banner">
          <span>
            Active Document: <strong>{activeDoc.doc_id}</strong>
          </span>
          <span>
            {activeDoc.pages} {activeDoc.pages === 1 ? "page" : "pages"} · {activeDoc.chunks_indexed} chunks indexed
          </span>
        </div>
      )}

      {/* Query Panel */}
      <form className="auditor-card auditor-query-box" onSubmit={handleAudit}>
        <textarea
          className="auditor-textarea"
          rows={3}
          placeholder="Ask a question to verify against the document (e.g., What are the termination notice terms and penalty clauses?)"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <div className="auditor-query-controls">
          <label className="auditor-topk-label">
            Top-K Chunks
            <input
              type="number"
              min={1}
              max={10}
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value) || 5)}
              className="auditor-topk-input"
            />
          </label>

          <button type="submit" className="auditor-btn-primary" disabled={auditing}>
            {auditing ? "Auditing & Verifying..." : "Run Live Audit"}
          </button>
        </div>
      </form>

      {error && <div className="auditor-error">{error}</div>}

      {/* Results */}
      {result && (
        <div className="auditor-results">
          {/* Metrics & Agent Trace */}
          <div className="auditor-card auditor-metrics-bar">
            <div className="auditor-metric-group">
              <span
                className={`auditor-pill ${
                  result.faithfulness_score >= 0.8
                    ? "pill-green"
                    : result.faithfulness_score >= 0.5
                    ? "pill-amber"
                    : "pill-red"
                }`}
              >
                Faithfulness: {Math.round(result.faithfulness_score * 100)}%
              </span>

              {result.corrected ? (
                <span className="auditor-pill pill-blue">Self-Corrected Pass Applied</span>
              ) : (
                <span className="auditor-pill pill-neutral">Passed on Initial Draft</span>
              )}
            </div>

            <div className="auditor-trace">
              {result.trace.map((step, i) => (
                <span key={i} className="auditor-trace-step">
                  {i > 0 && <span className="trace-arrow">→</span>}
                  <strong>{step.step}</strong>
                  {step.chunks_found !== undefined && ` (${step.chunks_found} chunks)`}
                  {step.faithfulness_score !== undefined &&
                    ` (${Math.round(step.faithfulness_score * 100)}% entailed${
                      step.contradicted ? `, ${step.contradicted} contradicted` : ""
                    })`}
                </span>
              ))}
            </div>
          </div>

          {/* Legend */}
          <div className="auditor-legend">
            <span className="legend-item">
              <i className="dot dot-entailed" /> Entailed (Verified)
            </span>
            <span className="legend-item">
              <i className="dot dot-neutral" /> Neutral (Weakly Supported)
            </span>
            <span className="legend-item">
              <i className="dot dot-contradicted" /> Contradicted (Hallucination Risk)
            </span>
            <span className="legend-hint">Click any sentence to inspect its cited source chunk.</span>
          </div>

          {/* Split Pane */}
          <div className="auditor-split-pane">
            {/* Left: Verified Sentences */}
            <div className="auditor-card auditor-pane">
              <h3>Verified Answer</h3>
              {result.verdicts.length === 0 ? (
                <p className="auditor-plain-answer">{result.answer}</p>
              ) : (
                <div className="auditor-verdicts-list">
                  {result.verdicts.map((v, idx) => (
                    <div
                      key={idx}
                      onClick={() => handleSentenceClick(idx, v.cited_chunk_index)}
                      className={`verdict-sentence verdict-${v.label} ${
                        selectedVerdictIdx === idx ? "verdict-selected" : ""
                      }`}
                    >
                      <p>{v.sentence}</p>
                      <div className="verdict-meta">
                        <span className={`verdict-tag tag-${v.label}`}>
                          {v.label.toUpperCase()} ({Math.round(v.confidence * 100)}%)
                        </span>
                        {v.cited_chunk_index && (
                          <span className="verdict-cite">Chunk [{v.cited_chunk_index}]</span>
                        )}
                        <span className="verdict-probs">
                          E:{Math.round(v.scores.entailed * 100)}% · N:
                          {Math.round(v.scores.neutral * 100)}% · C:
                          {Math.round(v.scores.contradicted * 100)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right: Retrieved Chunks */}
            <div className="auditor-card auditor-pane">
              <h3>Source Evidence ({result.chunks.length} Chunks)</h3>
              <div className="auditor-chunks-list">
                {result.chunks.map((chunk) => (
                  <div
                    key={chunk.chunk_id}
                    id={`auditor-chunk-${chunk.index}`}
                    className={`evidence-chunk ${
                      selectedChunk === chunk.index ? "evidence-chunk-active" : ""
                    }`}
                  >
                    <div className="evidence-chunk-header">
                      <span className="chunk-badge">[{chunk.index}]</span>
                      <span>Page {chunk.page}</span>
                      <span className="chunk-score">Similarity: {chunk.score}</span>
                    </div>
                    <p className="evidence-chunk-text">{chunk.text}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};