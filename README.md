cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt

# For natural-language synthesis, set GROQ_API_KEY or GEMINI_API_KEY in backend/.env.
# The backend loads backend/.env automatically; shell environment variables take precedence.
# Groq defaults to openai/gpt-oss-20b; set GROQ_MODEL there to override it.

uvicorn backend.main:app --app-dir .. --reload --host 0.0.0.0 --port 7860


curl -s http://localhost:7860/health


Step C: Ingest a Small Public Repo
Pick a small-to-medium public repository first so cloning and AST parsing finish quickly:


curl -X POST http://localhost:7860/ingest \
  -H "Content-Type: application/json" \
  -d '{
    "repo_url": "https://github.com/pallets/click",
    "repo_id": "click_test"
  }'



  Check the response: confirm symbols_extracted > 0, graph_edges > 0, and vectors_upserted > 0.



  Step D: Test Architecture Q&A (/query) and Diff Blast Radius (/impact/diff)
Try a query against the indexed repo:



curl -X POST http://localhost:7860/query \
  -H "Content-Type: application/json" \
  -d '{
    "repo_id": "click_test",
    "question": "How are command options parsed and where are errors raised?",
    "language": "python",
    "max_hops": 2
  }'



  curl -X POST http://localhost:7860/impact/diff \
  -H "Content-Type: application/json" \
  -d '{
    "repo_id": "click_test",
    "diff_text": "--- a/src/click/core.py\n+++ b/src/click/core.py\n@@ -10,6 +10,7 @@ def main():\n+    pass",
    "max_hops": 2
  }'








## Frontend

The React/Vite frontend is in `frontend/`. Its local API URL is configured in
`frontend/.env.local` and defaults to `http://localhost:7860`.

With the backend running, open a second terminal at the project root and run:

```bash
cd frontend
npm install
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`). The UI
supports repository ingestion, architecture and impact Q&A, PR diff blast-radius
analysis, cited symbols, and upstream blast-radius results.