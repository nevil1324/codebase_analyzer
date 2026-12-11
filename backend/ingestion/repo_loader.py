from pathlib import Path
import shutil
import subprocess
import tempfile
from .ast_parser import EXTENSION_TO_LANG

IGNORED_DIRS = {
    ".git",
    "node_modules",
    "vendor",
    "dist",
    "build",
    "target",
    "out",
    "__pycache__",
    ".venv",
    "venv",
    ".next",
    ".idea",
    ".vscode",
}

MAX_FILE_BYTES = 512 * 1024  # Skip huge generated/bundled source files (>512 KB)


class RepoLoader:
    def __init__(self, work_root: Path | None = None) -> None:
        self.work_root = work_root or Path(tempfile.gettempdir()) / "codebase_impact_repos"
        self.work_root.mkdir(parents=True, exist_ok=True)

    def clone_repo(self, repo_url: str, target_name: str | None = None) -> Path:
        folder_name = target_name or repo_url.rstrip("/").split("/")[-1].removesuffix(".git")
        dest = self.work_root / folder_name
        if dest.exists():
            shutil.rmtree(dest)

        subprocess.run(
            ["git", "clone", "--depth", "1", repo_url, str(dest)],
            check=True,
            capture_output=True,
            text=True,
            timeout=120,
        )
        return dest

    def iter_source_files(self, repo_root: Path) -> list[Path]:
        matched: list[Path] = []
        for path in repo_root.rglob("*"):
            if not path.is_file():
                continue
            if any(part in IGNORED_DIRS for part in path.parts):
                continue
            if path.suffix.lower() not in EXTENSION_TO_LANG:
                continue
            try:
                if path.stat().st_size > MAX_FILE_BYTES:
                    continue
            except OSError:
                continue
            matched.append(path)
        return sorted(matched)