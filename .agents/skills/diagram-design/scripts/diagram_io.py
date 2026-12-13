"""Local file policy for the project copy of Diagram Design."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
ASSETS = ROOT / ".agents/skills/diagram-design/assets"
HTML = {".html", ".htm"}


def project_path(raw, *, asset=False):
    """Reject ambiguous paths and symlinks before opening a file."""
    path = Path(raw).absolute()
    if not path.is_relative_to(ROOT) or ".." in path.parts or path == ROOT:
        raise PermissionError("Expected a path inside the project")
    parts = path.relative_to(ROOT).parts
    example = asset and path.parent == ASSETS
    for part in parts:
        if ":" in part or part.endswith((" ", ".")):
            raise PermissionError("Invalid path component")
        if part.startswith(".") and not (
            (example and part == ".agents") or part == ".openspec-artifacts"
            or part.startswith(".visual-build-")
        ):
            raise PermissionError("Private path is outside the diagram scope")
    if path.resolve() != path or any(p.is_symlink() for p in (path, *path.parents) if p != ROOT):
        raise PermissionError("Symbolic links are outside the diagram scope")
    return path


def input_file(raw, suffixes=HTML):
    path = project_path(raw, asset=suffixes == HTML)
    if path.suffix.lower() not in suffixes or not path.is_file() or path.stat().st_nlink != 1:
        raise PermissionError("Expected a regular diagram file of an approved type")
    if suffixes == HTML and path.stat().st_size > 16 * 1024 * 1024:
        raise ValueError("Diagram exceeds 16 MiB")
    return path


def new_output(raw, suffixes):
    path = project_path(raw)
    if path.suffix.lower() not in suffixes or not path.parent.is_dir():
        raise PermissionError("Invalid output type or folder")
    if path.exists():
        raise FileExistsError("Choose a fresh output name")
    return path


def save_text(raw, text, suffixes=(".json", ".txt", ".md")):
    with new_output(raw, suffixes).open("x", encoding="utf-8") as target:
        target.write(text)
