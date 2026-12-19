#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "PyYAML>=6.0,<7",
#   "jsonschema>=4.18,<5",
# ]
# ///
"""Repository-wide validator for Manifest v1 adoption under states/.

Reuses scripts/verify-manifest-v1.py (Draft202012Validator, strict YAML 1.2 loader,
semantic validation, and validate_county_layout) as the single source of truth.

Checks:
  - states/, states/<ST>/, and states/<ST>/<County_Name>/ directory safety
  - Opt-in Manifest v1 counties (states/<ST>/<County_Name>/manifest.yaml):
      * delegates schema, semantic, containment, and declared handler checks
        to verify-manifest-v1.validate_county_layout
      * traverses sources/, transforms/, and assemblers/ once, comparing
        expected paths against actual on-disk paths (detecting undeclared
        entries, nested undeclared handler.js files, exact-casing mismatches,
        and symlink escapes while retaining valid sidecars)
      * allows unrelated legacy directories/files to coexist without enforcing
        unrelated legacy layout rules
  - Missing or misplaced manifests and Manifest v1 section directories under
    states/ (never silently skips broken or misplaced Manifest v1 layouts)

Does not perform network requests, require credentials, or execute handler.js.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any


REPO_ROOT = Path(__file__).resolve().parent.parent
VERIFY_SCRIPT_PATH = Path(__file__).resolve().parent / "verify-manifest-v1.py"

MANIFEST_V1_DIRS = frozenset({"sources", "transforms", "assemblers"})
MANIFEST_V1_DIR_TYPOS = frozenset({"source", "transform", "assembler"})
MANIFEST_V1_SECTION_NAMES = MANIFEST_V1_DIRS | MANIFEST_V1_DIR_TYPOS


@dataclass(frozen=True)
class RepoValidationIssue:
    rule_id: str
    location: str
    message: str

    def format(self) -> str:
        return f"{self.location} [{self.rule_id}]: {self.message}"


@dataclass(frozen=True)
class RepoValidationReport:
    issues: list[RepoValidationIssue]
    manifest_counties: int
    coexisting_counties: int
    legacy_only_counties: int


def _load_verify_manifest_v1() -> ModuleType:
    module_name = "verify_manifest_v1"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, VERIFY_SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {VERIFY_SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def _is_manifest_filename(name: str) -> bool:
    return name.lower() in {"manifest.yaml", "manifest.yml"}


def _check_hierarchy_entry(
    entry: Path,
    rel: str,
    parent_label: str,
    kind: str,
    segment_re: re.Pattern[str],
) -> tuple[bool, RepoValidationIssue | None]:
    """Validate a states/<ST> or states/<ST>/<County> entry; return (descend, issue)."""
    name = entry.name
    if _is_manifest_filename(name):
        return False, RepoValidationIssue(
            "REPO_MISPLACED_MANIFEST",
            rel,
            f"misplaced manifest under {parent_label}; manifests must live at states/<ST>/<County_Name>/manifest.yaml",
        )
    if name.lower() in MANIFEST_V1_SECTION_NAMES:
        return False, RepoValidationIssue(
            "REPO_MISPLACED_LAYOUT",
            rel,
            f"Manifest v1 directory '{name}' must live inside states/<ST>/<County_Name>/ alongside manifest.yaml",
        )
    if entry.is_symlink():
        return False, RepoValidationIssue(
            "LAYOUT_PATH_SAFETY", rel, f"{kind} directory must not be a symlink"
        )
    if not entry.is_dir():
        return False, None
    if not segment_re.match(name) or name in {".", ".."}:
        return False, RepoValidationIssue(
            "LAYOUT_PATH_SAFETY", rel, f"invalid {kind} directory segment: {name!r}"
        )
    return True, None


def _find_misplaced_manifests(county_dir: Path, county_rel: str) -> list[RepoValidationIssue]:
    issues: list[RepoValidationIssue] = []
    for root_str, dirnames, filenames in os.walk(county_dir, followlinks=False):
        dirnames.sort()
        filenames.sort()
        rel_root = Path(root_str).relative_to(county_dir)
        is_county_root = rel_root == Path(".")
        for name in (*dirnames, *filenames):
            if not _is_manifest_filename(name) or (is_county_root and name == "manifest.yaml"):
                continue
            rel = name if is_county_root else f"{rel_root.as_posix()}/{name}"
            msg = (
                f"manifest file '{name}' must be named exact 'manifest.yaml' at {county_rel}/manifest.yaml"
                if is_county_root
                else f"misplaced manifest file; manifests are only allowed at {county_rel}/manifest.yaml"
            )
            issues.append(RepoValidationIssue("REPO_MISPLACED_MANIFEST", f"{county_rel}/{rel}", msg))
    return issues


def _format_layout_error(county_rel: str, err: Any) -> RepoValidationIssue:
    if err.rule_id.startswith(("SCHEMA_", "SEMANTIC_", "YAML_")):
        location = f"{county_rel}/manifest.yaml"
        detail = f"({err.path}) {err.message}" if err.path and err.path != "manifest.yaml" else err.message
        return RepoValidationIssue(err.rule_id, location, detail)
    location = err.path if err.path.startswith("states/") or err.path == "states" else f"{county_rel}/{err.path}"
    return RepoValidationIssue(err.rule_id, location, err.message)


def _validate_v1_sections(
    county_dir: Path,
    county_rel: str,
    manifest: dict[str, Any],
    v1: ModuleType,
    reported_paths: set[str],
) -> list[RepoValidationIssue]:
    """Traverse Manifest v1 sections once and compare expected vs actual on-disk paths."""
    issues: list[RepoValidationIssue] = []
    add = lambda rule, loc, msg: issues.append(RepoValidationIssue(rule, loc, msg))

    declared_assemblers = dict.fromkeys(
        ds["assemble"] for ds in manifest["datasets"].values() if ds.get("assemble")
    )
    expected_handlers: set[tuple[str, ...]] = {
        *(("sources", sid, "prepare", "handler.js") for sid in manifest["sources"]),
        *(("transforms", tid, "handler.js") for tid in manifest["transforms"]),
        *(("assemblers", aid, "handler.js") for aid in declared_assemblers),
    }
    handler_dirs = {parts[:-1] for parts in expected_handlers}
    structural_dirs = {parts[:depth] for parts in handler_dirs for depth in range(1, len(parts))}
    expected_dirs = structural_dirs | handler_dirs
    expected_dirs_lower = {tuple(seg.lower() for seg in parts) for parts in expected_dirs}

    actual_handlers: set[tuple[str, ...]] = set()
    blocked_prefixes: set[tuple[str, ...]] = set()

    def visit(entry: Path, parts: tuple[str, ...], in_handler_dir: bool) -> None:
        rel = "/".join(parts)
        location = f"{county_rel}/{rel}"
        is_link = entry.is_symlink()

        if is_link:
            resolved, err = v1._resolve_contained(entry, county_dir, rel)
            if err or resolved is None:
                if err and rel not in reported_paths:
                    add(err.rule_id, location, err.message)
                blocked_prefixes.add(parts)
                return
            if not resolved.exists():
                if rel not in reported_paths:
                    add("LAYOUT_PATH_SAFETY", location, "dangling symlink in Manifest v1 tree")
                blocked_prefixes.add(parts)
                return
            if resolved.is_dir() or parts in expected_dirs:
                add("LAYOUT_PATH_SAFETY", location, "Manifest v1 directory must not be a symlink")
                blocked_prefixes.add(parts)
                return

        if not is_link and entry.is_dir():
            if parts in structural_dirs:
                for child in sorted(entry.iterdir(), key=lambda p: p.name):
                    visit(child, (*parts, child.name), False)
            elif parts in handler_dirs:
                for child in sorted(entry.iterdir(), key=lambda p: p.name):
                    visit(child, (*parts, child.name), True)
            elif in_handler_dir:
                if entry.name.lower() == "handler.js" and parts not in expected_handlers:
                    add("LAYOUT_UNDECLARED_PATH", location, f"unexpected directory named '{entry.name}' inside Manifest v1 handler directory")
                    return
                for child in sorted(entry.iterdir(), key=lambda p: p.name):
                    visit(child, (*parts, child.name), True)
            elif tuple(seg.lower() for seg in parts) in expected_dirs_lower:
                add("LAYOUT_HANDLER_FILES", location, f"directory '{entry.name}' does not match exact casing declared in {county_rel}/manifest.yaml")
            else:
                add("LAYOUT_UNDECLARED_PATH", location, f"undeclared directory in Manifest v1 tree (not declared in {county_rel}/manifest.yaml)")
            return

        # Regular file (or contained symlink to an existing regular file).
        if _is_manifest_filename(entry.name):
            return  # Already reported by _find_misplaced_manifests.
        if parts in expected_dirs:
            add("LAYOUT_HANDLER_FILES", location, f"Manifest v1 path '{rel}' must be a directory")
            blocked_prefixes.add(parts)
            return
        if not in_handler_dir:
            add("LAYOUT_UNDECLARED_PATH", location, f"unexpected file under '{'/'.join(parts[:-1])}/'")
            return
        if parts in expected_handlers:
            actual_handlers.add(parts)
            return
        if entry.name.lower() == "handler.js":
            if parts[:-1] in handler_dirs:
                add("LAYOUT_HANDLER_FILES", location, f"file '{entry.name}' does not match exact casing 'handler.js'")
            else:
                add("LAYOUT_UNDECLARED_PATH", location, f"undeclared nested handler '{rel}' is not declared in {county_rel}/manifest.yaml")
            return
        # Otherwise: valid contained sidecar file inside a declared handler directory.

    for child in sorted(county_dir.iterdir(), key=lambda p: p.name):
        if child.name in MANIFEST_V1_DIRS:
            visit(child, (child.name,), False)

    for exp_parts in sorted(expected_handlers - actual_handlers):
        exp_rel = "/".join(exp_parts)
        if exp_rel in reported_paths or any(exp_parts[: len(p)] == p for p in blocked_prefixes):
            continue
        add("LAYOUT_HANDLER_FILES", f"{county_rel}/{exp_rel}", "expected handler path does not match exact casing on disk")

    return issues


def validate_states_repository(repo_root: Path) -> RepoValidationReport:
    v1 = _load_verify_manifest_v1()
    schema = json.loads(v1.SCHEMA_PATH.read_text(encoding="utf-8"))
    validator = v1.Draft202012Validator(schema)

    issues: list[RepoValidationIssue] = []
    add = lambda rule, loc, msg: issues.append(RepoValidationIssue(rule, loc, msg))
    manifest_counties = coexisting_counties = legacy_only_counties = 0

    repo_resolved = repo_root.resolve()
    states_path = repo_resolved / "states"
    if not states_path.exists() and not states_path.is_symlink():
        add("LAYOUT_PATH_SAFETY", "states", "missing states/ directory")
        return RepoValidationReport(issues, 0, 0, 0)

    states_dir, err = v1._resolve_contained(states_path, repo_resolved, "states", allow_symlink=False)
    if err or states_dir is None:
        if err:
            add(err.rule_id, "states", err.message)
        return RepoValidationReport(issues, 0, 0, 0)
    if not states_dir.is_dir():
        add("LAYOUT_PATH_SAFETY", "states", "states is not a directory")
        return RepoValidationReport(issues, 0, 0, 0)

    for state_entry in sorted(states_dir.iterdir(), key=lambda p: p.name):
        state = state_entry.name
        state_rel = f"states/{state}"
        descend, issue = _check_hierarchy_entry(state_entry, state_rel, "states/", "state", v1.STATE_SEGMENT_RE)
        if issue is not None:
            issues.append(issue)
        if not descend:
            continue

        for county_entry in sorted(state_entry.iterdir(), key=lambda p: p.name):
            county = county_entry.name
            county_rel = f"states/{state}/{county}"
            descend, issue = _check_hierarchy_entry(county_entry, county_rel, f"{state_rel}/", "county", v1.COUNTY_SEGMENT_RE)
            if issue is not None:
                issues.append(issue)
            if not descend:
                continue

            issues.extend(_find_misplaced_manifests(county_entry, county_rel))

            children = sorted(county_entry.iterdir(), key=lambda p: p.name)
            has_manifest = any(c.name == "manifest.yaml" for c in children)
            v1_entries = [c for c in children if c.name in MANIFEST_V1_DIRS]
            has_legacy_dir = False

            for child in children:
                cname = child.name
                child_rel = f"{county_rel}/{cname}"
                if cname == "manifest.yaml" or cname in MANIFEST_V1_DIRS or _is_manifest_filename(cname):
                    continue
                if cname.lower() in MANIFEST_V1_SECTION_NAMES:
                    add("REPO_MISPLACED_LAYOUT", child_rel, f"invalid or wrong-case Manifest v1 directory '{cname}'; expected lowercase sources/, transforms/, or assemblers/ alongside manifest.yaml")
                    continue
                if child.is_dir() and not child.is_symlink():
                    has_legacy_dir = True
                    for grp_child in sorted(child.iterdir(), key=lambda p: p.name):
                        if grp_child.name.lower() in MANIFEST_V1_DIRS:
                            add("REPO_MISPLACED_LAYOUT", f"{child_rel}/{grp_child.name}", f"Manifest v1 directory '{grp_child.name}' must live directly under {county_rel}/, not inside '{cname}/'")

            if has_manifest:
                manifest_counties += 1
                if has_legacy_dir:
                    coexisting_counties += 1
                layout_errors = v1.validate_county_layout(repo_resolved, state, county, validator)
                issues.extend(_format_layout_error(county_rel, lerr) for lerr in layout_errors)

                manifest_valid = not any(
                    lerr.rule_id.startswith(("SCHEMA_", "SEMANTIC_", "YAML_")) or lerr.path == "manifest.yaml"
                    for lerr in layout_errors
                )
                if manifest_valid:
                    manifest_data = v1.load_yaml_strict((county_entry / "manifest.yaml").resolve().read_text(encoding="utf-8"))
                    reported_paths = {lerr.path.replace("\\", "/") for lerr in layout_errors}
                    issues.extend(_validate_v1_sections(county_entry, county_rel, manifest_data, v1, reported_paths))
            elif v1_entries:
                for v1_entry in v1_entries:
                    add("REPO_MISSING_MANIFEST", f"{county_rel}/{v1_entry.name}", f"Manifest v1 path '{v1_entry.name}' found without {county_rel}/manifest.yaml")
            elif has_legacy_dir:
                legacy_only_counties += 1

    return RepoValidationReport(issues, manifest_counties, coexisting_counties, legacy_only_counties)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate Manifest v1 adoption across states/ while preserving legacy counties."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=REPO_ROOT,
        help="Path to the cli-configurations repository root (defaults to this repository).",
    )
    args = parser.parse_args(argv)

    report = validate_states_repository(args.repo_root)
    if report.issues:
        sys.stderr.write(f"States manifest validation FAILED ({len(report.issues)} issue(s)):\n")
        for issue in report.issues:
            sys.stderr.write(f"  - {issue.format()}\n")
        return 1

    print(
        "States manifest validation PASSED: "
        f"{report.manifest_counties} manifest counties "
        f"({report.coexisting_counties} coexisting with legacy), "
        f"{report.legacy_only_counties} legacy-only counties checked under states/."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
