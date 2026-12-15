"""Build an uncommitted engine into separate development resources, offline.

Never changes the sibling checkout, release wheelhouse or user runtime. The
caller supplies a build interpreter with setuptools, wheel and pybind11.
"""
from __future__ import annotations

import argparse
from email.parser import BytesParser
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def metadata(wheel):
    with zipfile.ZipFile(wheel) as package:
        return BytesParser().parsebytes(package.read(next(
            name for name in package.namelist() if name.endswith(".dist-info/METADATA"))))


def prepare(source, destination, python, base=ROOT / "desktop"):
    source, destination, base = source.resolve(), destination.resolve(), base.resolve()
    if destination.exists():
        raise ValueError("Development resource destination must not exist")
    if not (source / "pyroller" / "backends" / "llm.py").is_file():
        raise ValueError("Source does not contain the experimental LLM backend")
    original = next((base / "engine" / "wheels").glob("py_roller-*.whl"))
    with tempfile.TemporaryDirectory(prefix="rollingpebble-local-engine-") as temporary:
        stage = Path(temporary)
        snapshot = stage / "source"
        files = [p for p in (source / "pyroller").rglob("*") if p.is_file()
                 and "__pycache__" not in p.parts and p.suffix in {".py", ".cpp", ".h", ".hpp", ".txt"}]
        files += [source / name for name in ("pyproject.toml", "setup.py", "README.md", "LICENSE", "MANIFEST.in")
                  if (source / name).is_file()]
        hashes = {}
        for path in sorted(files):
            relative = path.relative_to(source)
            target = snapshot / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)
            hashes[relative.as_posix()] = digest(target)
        identity = hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()
        wheels = stage / "wheels"
        # Resolving the executable symlink would silently leave its virtualenv.
        env = {**os.environ, "MACOSX_DEPLOYMENT_TARGET": "14.0", "SOURCE_DATE_EPOCH": "1791504000"}
        platform_tag = original.name.rsplit("-", 1)[1].removesuffix(".whl")
        subprocess.run([str(python.absolute()), "-m", "pip", "wheel", "--no-index", "--no-deps", "--no-cache-dir",
                        "--no-build-isolation", "--config-settings=--build-option=--plat-name=" + platform_tag,
                        "--wheel-dir", str(wheels), str(snapshot)], check=True, env=env)
        wheel = next(wheels.glob("py_roller-*.whl"))
        # A new dependency needs an explicit wheelhouse update, never an implicit download.
        def dependencies(path):
            return sorted(r for r in metadata(path).get_all("Requires-Dist", [])
                          if 'extra == "test"' not in r and 'extra == "release"' not in r)
        if dependencies(wheel) != dependencies(original):
            raise ValueError("Local engine dependencies changed; prepare and review its wheelhouse first")
        resources = stage / "resources"
        shutil.copytree(base / "engine", resources / "engine", ignore=shutil.ignore_patterns(".DS_Store"))
        engine = resources / "engine"
        for old in (engine / "wheels").glob("py_roller-*.whl"):
            old.unlink()
        shutil.copy2(wheel, engine / "wheels" / wheel.name)
        requirement = f'py-roller=={metadata(wheel)["Version"]} --hash=sha256:{digest(wheel)}'
        for name in ("requirements.txt", "vocals.txt"):
            path = engine / name
            path.write_text("\n".join(requirement if line.startswith("py-roller==") else line
                                      for line in path.read_text().splitlines()) + "\n")
        manifest_path = engine / "manifest.json"
        manifest = json.loads(manifest_path.read_text())
        manifest.update(source="local-sha256:" + identity,
                        files={p.relative_to(engine).as_posix(): digest(p) for p in engine.rglob("*")
                               if p.is_file() and p != manifest_path})
        manifest_path.write_text(json.dumps(manifest, indent=2))
        (resources / "local-source.json").write_text(json.dumps({"sha256": identity, "files": hashes}, indent=2))
        shutil.copytree(base / "python-runtime", resources / "python-runtime", symlinks=True)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(resources, destination, symlinks=True)
    return identity


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--python", type=Path, required=True)
    args = parser.parse_args()
    print("Local engine snapshot:", prepare(args.source, args.destination, args.python))
