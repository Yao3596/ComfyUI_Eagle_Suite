"""Build the single-file editor. Set ESBUILD to a local esbuild executable."""
import os
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parent
vendor = root.parent / "eagle-pose-studio/vendor"
out = root.parents[1] / "web/packaging/index.html"


def text(path):
    return (root / path).read_text(encoding="utf-8")


def build():
    esbuild = os.environ.get("ESBUILD") or shutil.which("esbuild")
    if not esbuild:
        raise SystemExit("Install esbuild 0.27.0 or set ESBUILD to the path of the binary.")
    script = subprocess.check_output(
        [esbuild, "main.js", "--bundle", "--minify", "--target=es2020"], cwd=root
    ).decode("utf-8").replace("\r\n", "\n")
    page = text("shell.html").replace("/*STYLE*/", "\n".join(
        text(name) for name in ("studio.css", "motion.css", "splitters.css", "previews.css", "controls.css")
    ))
    page = page.replace("/*JS*/", script.replace("</script", "<\\/script"))
    page = page.replace("THREE_LICENSE", text(vendor / "LICENSE.three"))
    out.parent.mkdir(parents=True, exist_ok=True)
    # The upstream GLSL template literals contain a few trailing spaces.
    page = "\n".join(line.rstrip(" \t") for line in page.split("\n"))
    out.write_bytes(page.encode("utf-8"))


if __name__ == "__main__":
    build()
