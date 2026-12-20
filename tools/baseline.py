"""Converts vardeFM's recorded level points to web/src/baseline.json.

Reads `crates/vardefm-modem/perf/levels.toml` and the gate margins in
`crates/vardefm-modem/src/level_eval.rs` from cargo's checkout of the vardeFM rev that
Cargo.lock pins, so the JSON always describes the pinned rev. Run `just baseline` after each
repin; `just baseline-check` (and CI) fails when the committed file differs from a fresh
conversion. Standard library only (Python 3.11 or later, for tomllib).
"""

import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "src" / "baseline.json"
MARGINS = ("GATE_MARGIN_DB", "HEADER_MARGIN_DB")


def modem_package() -> dict:
    """The `vardefm-modem` entry of `cargo metadata`; cargo checks it out if it has to."""
    out = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    found = [p for p in json.loads(out)["packages"] if p["name"] == "vardefm-modem"]
    if len(found) != 1:
        sys.exit(f"expected one vardefm-modem package in cargo metadata, found {len(found)}")
    return found[0]


def margin(source: str, name: str) -> float:
    m = re.search(rf"^const {name}: f32 = ([0-9.]+);$", source, re.MULTILINE)
    if not m:
        sys.exit(f"no `const {name}: f32` in level_eval.rs")
    return float(m.group(1))


def convert() -> dict:
    package = modem_package()
    # The source is "git+https://github.com/notepid/vardeFM?rev=<rev>#<full commit>".
    rev = package["source"].rsplit("#", 1)[-1]
    crate = Path(package["manifest_path"]).parent
    with open(crate / "perf" / "levels.toml", "rb") as f:
        levels = tomllib.load(f)
    eval_rs = (crate / "src" / "level_eval.rs").read_text(encoding="utf-8")
    gate, header = (margin(eval_rs, name) for name in MARGINS)
    return {
        "vardefm_rev": rev,
        "gate_margin_db": gate,
        "header_margin_db": header,
        **levels,
    }


def main() -> None:
    fresh = convert()
    if sys.argv[1:] == ["--check"]:
        committed = json.loads(OUT.read_text(encoding="utf-8"))
        if committed != fresh:
            sys.exit(f"{OUT.relative_to(ROOT)} does not match vardeFM at the pinned rev: run `just baseline`")
        print(f"{OUT.relative_to(ROOT)} matches vardeFM {fresh['vardefm_rev'][:7]}")
    elif sys.argv[1:] == []:
        OUT.write_text(json.dumps(fresh, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {OUT.relative_to(ROOT)} from vardeFM {fresh['vardefm_rev'][:7]}")
    else:
        sys.exit("usage: baseline.py [--check]")


if __name__ == "__main__":
    main()
