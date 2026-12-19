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
semantic validation, and validate_county_layout) without duplicating schema or
semantic validators.

Checks:
  - states/, states/<ST>/, and states/<ST>/<County_Name>/ structure and safety
  - Opt-in Manifest v1 counties (states/<ST>/<County_Name>/manifest.yaml):
      * delegates schema, semantic, containment, and declared handler file checks
        to verify-manifest-v1.validate_county_layout
      * enforces exact on-disk casing and rejects undeclared entries under
        sources/, transforms/, and assemblers/
      * permits coexisting real legacy data group folders
  - Legacy-only counties (no manifest.yaml):
      * permits real legacy data group folders (County, Tax, Sales_History,
        Property_Improvement, Mortgage, and other <Group>/<hostname>/ groups)
  - Missing or misplaced manifests and Manifest v1 directories anywhere under
    states/ (never silently skips missing/misplaced manifests)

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
KNOWN_LEGACY_GROUPS = frozenset(
    {"County", "Tax", "Sales_History", "Property_Improvement", "Mortgage"}
)
LEGACY_GROUP_NAME_RE = re.compile(r"\A[A-Z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*\Z")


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


def _is_valid_hostname(name: str, hostname_re: re.Pattern[str]) -> bool:
    return "\n" not in name and "\r" not in name and bool(hostname_re.match(name))


def _is_real_legacy_group_dir(path: Path, hostname_re: re.Pattern[str]) -> bool:
    name = path.name
    lower = name.lower()
    if lower in MANIFEST_V1_DIRS or lower in MANIFEST_V1_DIR_TYPOS or lower == "seed":
        return False
    if name in KNOWN_LEGACY_GROUPS:
        return True
    if "\n" in name or "\r" in name or not LEGACY_GROUP_NAME_RE.match(name):
        return False
    entries = list(path.iterdir())
    if not entries:
        return False
    return all(
        not entry.is_symlink() and entry.is_dir() and _is_valid_hostname(entry.name, hostname_re)
        for entry in entries
    )


def _find_misplaced_manifests(county_dir: Path, county_rel: str) -> list[RepoValidationIssue]:
    issues: list[RepoValidationIssue] = []
    for root_str, dirnames, filenames in os.walk(county_dir, followlinks=False):
        dirnames.sort()
        filenames.sort()
        root_path = Path(root_str)
        rel_root = root_path.relative_to(county_dir)
        is_county_root = rel_root == Path(".")
        for name in [*dirnames, *filenames]:
            if not _is_manifest_filename(name):
                continue
            if is_county_root and name == "manifest.yaml":
                continue
            rel = name if is_county_root else f"{rel_root.as_posix()}/{name}"
            location = f"{county_rel}/{rel}"
            if is_county_root:
                msg = (
                    f"manifest file '{name}' must be named exact 'manifest.yaml' "
                    f"at {county_rel}/manifest.yaml"
                )
            else:
                msg = (
                    f"misplaced manifest file; manifests are only allowed at "
                    f"{county_rel}/manifest.yaml"
                )
            issues.append(RepoValidationIssue("REPO_MISPLACED_MANIFEST", location, msg))
    return issues


def _format_layout_error(county_rel: str, err: Any) -> RepoValidationIssue:
    if err.rule_id.startswith(("SCHEMA_", "SEMANTIC_", "YAML_")):
        location = f"{county_rel}/manifest.yaml"
        detail = f"({err.path}) {err.message}" if err.path and err.path != "manifest.yaml" else err.message
        return RepoValidationIssue(err.rule_id, location, detail)
    if err.path.startswith("states/") or err.path == "states":
        location = err.path
    else:
        location = f"{county_rel}/{err.path}"
    return RepoValidationIssue(err.rule_id, location, err.message)


def _check_exact_handler_casing(
    county_dir: Path, county_rel: str, manifest: dict[str, Any]
) -> list[RepoValidationIssue]:
    """Verify exact on-disk casing for declared Manifest v1 paths (guards case-insensitive hosts)."""
    issues: list[RepoValidationIssue] = []

    def child_names(directory: Path) -> set[str]:
        return {entry.name for entry in directory.iterdir()}

    sources_dir = county_dir / "sources"
    if sources_dir.is_dir() and not sources_dir.is_symlink():
        actual_sources = child_names(sources_dir)
        for sid in manifest["sources"]:
            sid_dir = sources_dir / sid
            if not sid_dir.exists():
                continue
            if sid not in actual_sources:
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_HANDLER_FILES",
                        f"{county_rel}/sources/{sid}/prepare/handler.js",
                        f"source directory '{sid}' does not match exact casing on disk",
                    )
                )
                continue
            if not sid_dir.is_dir() or sid_dir.is_symlink():
                continue
            prep_dir = sid_dir / "prepare"
            if not prep_dir.exists():
                continue
            if "prepare" not in child_names(sid_dir):
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_HANDLER_FILES",
                        f"{county_rel}/sources/{sid}/prepare/handler.js",
                        "directory 'prepare' does not match exact casing on disk",
                    )
                )
                continue
            if prep_dir.is_dir() and not prep_dir.is_symlink():
                if (prep_dir / "handler.js").exists() and "handler.js" not in child_names(prep_dir):
                    issues.append(
                        RepoValidationIssue(
                            "LAYOUT_HANDLER_FILES",
                            f"{county_rel}/sources/{sid}/prepare/handler.js",
                            "file 'handler.js' does not match exact casing on disk",
                        )
                    )

    transforms_dir = county_dir / "transforms"
    if transforms_dir.is_dir() and not transforms_dir.is_symlink():
        actual_transforms = child_names(transforms_dir)
        for tid in manifest["transforms"]:
            tid_dir = transforms_dir / tid
            if not tid_dir.exists():
                continue
            if tid not in actual_transforms:
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_HANDLER_FILES",
                        f"{county_rel}/transforms/{tid}/handler.js",
                        f"transform directory '{tid}' does not match exact casing on disk",
                    )
                )
                continue
            if tid_dir.is_dir() and not tid_dir.is_symlink():
                if (tid_dir / "handler.js").exists() and "handler.js" not in child_names(tid_dir):
                    issues.append(
                        RepoValidationIssue(
                            "LAYOUT_HANDLER_FILES",
                            f"{county_rel}/transforms/{tid}/handler.js",
                            "file 'handler.js' does not match exact casing on disk",
                        )
                    )

    assemblers = dict.fromkeys(
        ds["assemble"] for ds in manifest["datasets"].values() if ds.get("assemble")
    )
    if assemblers:
        assemblers_dir = county_dir / "assemblers"
        if assemblers_dir.is_dir() and not assemblers_dir.is_symlink():
            actual_assemblers = child_names(assemblers_dir)
            for aid in assemblers:
                aid_dir = assemblers_dir / aid
                if not aid_dir.exists():
                    continue
                if aid not in actual_assemblers:
                    issues.append(
                        RepoValidationIssue(
                            "LAYOUT_HANDLER_FILES",
                            f"{county_rel}/assemblers/{aid}/handler.js",
                            f"assembler directory '{aid}' does not match exact casing on disk",
                        )
                    )
                    continue
                if aid_dir.is_dir() and not aid_dir.is_symlink():
                    if (aid_dir / "handler.js").exists() and "handler.js" not in child_names(aid_dir):
                        issues.append(
                            RepoValidationIssue(
                                "LAYOUT_HANDLER_FILES",
                                f"{county_rel}/assemblers/{aid}/handler.js",
                                "file 'handler.js' does not match exact casing on disk",
                            )
                        )
    return issues


def _check_declared_v1_tree(
    county_dir: Path, county_rel: str, manifest: dict[str, Any]
) -> list[RepoValidationIssue]:
    """Ensure sources/, transforms/, and assemblers/ contain only declared Manifest v1 entries."""
    issues: list[RepoValidationIssue] = []
    declared_sources = set(manifest["sources"].keys())
    declared_transforms = set(manifest["transforms"].keys())
    declared_assemblers = {
        ds["assemble"] for ds in manifest["datasets"].values() if ds.get("assemble")
    }

    for dirname, declared, kind in (
        ("sources", declared_sources, "source"),
        ("transforms", declared_transforms, "transform"),
        ("assemblers", declared_assemblers, "assembler"),
    ):
        section_dir = county_dir / dirname
        if not section_dir.exists() and not section_dir.is_symlink():
            continue
        section_rel = f"{county_rel}/{dirname}"
        if section_dir.is_symlink():
            issues.append(
                RepoValidationIssue(
                    "LAYOUT_PATH_SAFETY",
                    section_rel,
                    f"Manifest v1 directory '{dirname}/' must not be a symlink",
                )
            )
            continue
        if not section_dir.is_dir():
            issues.append(
                RepoValidationIssue(
                    "LAYOUT_HANDLER_FILES",
                    section_rel,
                    f"Manifest v1 path '{dirname}' must be a directory",
                )
            )
            continue
        if dirname == "assemblers" and not declared_assemblers:
            issues.append(
                RepoValidationIssue(
                    "LAYOUT_UNDECLARED_PATH",
                    section_rel,
                    f"assemblers/ directory present, but no dataset in {county_rel}/manifest.yaml declares 'assemble'",
                )
            )
            continue

        for entry in sorted(section_dir.iterdir(), key=lambda p: p.name):
            entry_rel = f"{section_rel}/{entry.name}"
            if entry.is_symlink():
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_PATH_SAFETY",
                        entry_rel,
                        f"{kind} directory must not be a symlink",
                    )
                )
                continue
            if not entry.is_dir():
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_UNDECLARED_PATH",
                        entry_rel,
                        f"unexpected file under {dirname}/; expected only declared {kind} directories",
                    )
                )
                continue
            if entry.name not in declared:
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_UNDECLARED_PATH",
                        entry_rel,
                        f"undeclared {kind} directory '{entry.name}' is not listed in {county_rel}/manifest.yaml",
                    )
                )
                continue
            if dirname == "sources":
                for sub in sorted(entry.iterdir(), key=lambda p: p.name):
                    sub_rel = f"{entry_rel}/{sub.name}"
                    if sub.name != "prepare":
                        issues.append(
                            RepoValidationIssue(
                                "LAYOUT_UNDECLARED_PATH",
                                sub_rel,
                                f"unexpected entry under sources/{entry.name}/; expected only 'prepare/'",
                            )
                        )
                    elif sub.is_symlink():
                        issues.append(
                            RepoValidationIssue(
                                "LAYOUT_PATH_SAFETY",
                                sub_rel,
                                "sources/<source_id>/prepare must not be a symlink",
                            )
                        )

    issues.extend(_check_exact_handler_casing(county_dir, county_rel, manifest))
    return issues


def validate_states_repository(repo_root: Path) -> RepoValidationReport:
    v1 = _load_verify_manifest_v1()
    schema = json.loads(v1.SCHEMA_PATH.read_text(encoding="utf-8"))
    validator = v1.Draft202012Validator(schema)
    hostname_re = re.compile(schema["$defs"]["hostname"]["pattern"])

    issues: list[RepoValidationIssue] = []
    manifest_counties = 0
    coexisting_counties = 0
    legacy_only_counties = 0

    repo_resolved = repo_root.resolve()
    states_path = repo_resolved / "states"
    if not states_path.exists() and not states_path.is_symlink():
        issues.append(
            RepoValidationIssue("LAYOUT_PATH_SAFETY", "states", "missing states/ directory")
        )
        return RepoValidationReport(issues, 0, 0, 0)

    states_dir, err = v1._resolve_contained(
        states_path, repo_resolved, "states", allow_symlink=False
    )
    if err or states_dir is None:
        if err:
            issues.append(RepoValidationIssue(err.rule_id, "states", err.message))
        return RepoValidationReport(issues, 0, 0, 0)
    if not states_dir.is_dir():
        issues.append(
            RepoValidationIssue("LAYOUT_PATH_SAFETY", "states", "states is not a directory")
        )
        return RepoValidationReport(issues, 0, 0, 0)

    for state_entry in sorted(states_dir.iterdir(), key=lambda p: p.name):
        state = state_entry.name
        state_rel = f"states/{state}"
        if _is_manifest_filename(state):
            issues.append(
                RepoValidationIssue(
                    "REPO_MISPLACED_MANIFEST",
                    state_rel,
                    "misplaced manifest at states/ root; manifests must live at states/<ST>/<County_Name>/manifest.yaml",
                )
            )
            continue
        if state.lower() in MANIFEST_V1_DIRS or state.lower() in MANIFEST_V1_DIR_TYPOS:
            issues.append(
                RepoValidationIssue(
                    "REPO_MISPLACED_LAYOUT",
                    state_rel,
                    f"Manifest v1 directory '{state}' must live inside states/<ST>/<County_Name>/ alongside manifest.yaml",
                )
            )
            continue
        if state_entry.is_symlink():
            issues.append(
                RepoValidationIssue(
                    "LAYOUT_PATH_SAFETY",
                    state_rel,
                    "state directory must not be a symlink",
                )
            )
            continue
        if not state_entry.is_dir():
            issues.append(
                RepoValidationIssue(
                    "REPO_UNRECOGNIZED_PATH",
                    state_rel,
                    "unexpected file directly under states/",
                )
            )
            continue
        if not v1.STATE_SEGMENT_RE.match(state):
            issues.append(
                RepoValidationIssue(
                    "LAYOUT_PATH_SAFETY",
                    state_rel,
                    f"invalid state directory segment: {state!r}",
                )
            )
            continue

        for county_entry in sorted(state_entry.iterdir(), key=lambda p: p.name):
            county = county_entry.name
            county_rel = f"states/{state}/{county}"
            if _is_manifest_filename(county):
                issues.append(
                    RepoValidationIssue(
                        "REPO_MISPLACED_MANIFEST",
                        county_rel,
                        f"misplaced manifest under {state_rel}/; manifests must live at states/<ST>/<County_Name>/manifest.yaml",
                    )
                )
                continue
            if county.lower() in MANIFEST_V1_DIRS or county.lower() in MANIFEST_V1_DIR_TYPOS:
                issues.append(
                    RepoValidationIssue(
                        "REPO_MISPLACED_LAYOUT",
                        county_rel,
                        f"Manifest v1 directory '{county}' must live inside states/<ST>/<County_Name>/ alongside manifest.yaml",
                    )
                )
                continue
            if county_entry.is_symlink():
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_PATH_SAFETY",
                        county_rel,
                        "county directory must not be a symlink",
                    )
                )
                continue
            if not county_entry.is_dir():
                issues.append(
                    RepoValidationIssue(
                        "REPO_UNRECOGNIZED_PATH",
                        county_rel,
                        f"unexpected file directly under {state_rel}/",
                    )
                )
                continue
            if not v1.COUNTY_SEGMENT_RE.match(county) or county in {".", ".."}:
                issues.append(
                    RepoValidationIssue(
                        "LAYOUT_PATH_SAFETY",
                        county_rel,
                        f"invalid county directory segment: {county!r}",
                    )
                )
                continue

            # Inspect county directory contents.
            issues.extend(_find_misplaced_manifests(county_entry, county_rel))

            children = sorted(county_entry.iterdir(), key=lambda p: p.name)
            child_names = {c.name for c in children}
            has_manifest = "manifest.yaml" in child_names
            v1_entries = [c for c in children if c.name in MANIFEST_V1_DIRS]
            legacy_group_dirs: list[Path] = []

            for child in children:
                cname = child.name
                child_rel = f"{county_rel}/{cname}"
                if cname == "manifest.yaml" or cname in MANIFEST_V1_DIRS:
                    continue
                if _is_manifest_filename(cname):
                    # Already reported by _find_misplaced_manifests.
                    continue
                if cname.lower() in MANIFEST_V1_DIRS or cname.lower() in MANIFEST_V1_DIR_TYPOS:
                    issues.append(
                        RepoValidationIssue(
                            "REPO_MISPLACED_LAYOUT",
                            child_rel,
                            f"invalid or wrong-case Manifest v1 directory '{cname}'; expected lowercase sources/, transforms/, or assemblers/ alongside manifest.yaml",
                        )
                    )
                    continue
                if child.is_symlink():
                    issues.append(
                        RepoValidationIssue(
                            "LAYOUT_PATH_SAFETY",
                            child_rel,
                            "county entry must not be a symlink",
                        )
                    )
                    continue
                if child.is_dir() and _is_real_legacy_group_dir(child, hostname_re):
                    legacy_group_dirs.append(child)
                    for grp_child in sorted(child.iterdir(), key=lambda p: p.name):
                        if grp_child.name.lower() in (MANIFEST_V1_DIRS | MANIFEST_V1_DIR_TYPOS):
                            issues.append(
                                RepoValidationIssue(
                                    "REPO_MISPLACED_LAYOUT",
                                    f"{child_rel}/{grp_child.name}",
                                    f"Manifest v1 directory '{grp_child.name}' must live directly under {county_rel}/, not inside legacy group '{cname}/'",
                                )
                            )
                    continue
                issues.append(
                    RepoValidationIssue(
                        "REPO_UNRECOGNIZED_PATH",
                        child_rel,
                        "unrecognized entry in county directory (expected manifest.yaml, sources/transforms/assemblers, or a legacy data group folder)",
                    )
                )

            if has_manifest:
                manifest_counties += 1
                if legacy_group_dirs:
                    coexisting_counties += 1
                layout_errors = v1.validate_county_layout(
                    repo_resolved, state, county, validator
                )
                for lerr in layout_errors:
                    issues.append(_format_layout_error(county_rel, lerr))

                manifest_valid = not any(
                    lerr.rule_id.startswith(("SCHEMA_", "SEMANTIC_", "YAML_"))
                    or (lerr.path == "manifest.yaml")
                    for lerr in layout_errors
                )
                if manifest_valid:
                    manifest_resolved = (county_entry / "manifest.yaml").resolve()
                    manifest_data = v1.load_yaml_strict(
                        manifest_resolved.read_text(encoding="utf-8")
                    )
                    issues.extend(
                        _check_declared_v1_tree(county_entry, county_rel, manifest_data)
                    )
            else:
                if v1_entries:
                    for v1_entry in v1_entries:
                        issues.append(
                            RepoValidationIssue(
                                "REPO_MISSING_MANIFEST",
                                f"{county_rel}/{v1_entry.name}",
                                f"Manifest v1 path '{v1_entry.name}' found without {county_rel}/manifest.yaml",
                            )
                        )
                elif legacy_group_dirs:
                    legacy_only_counties += 1

    return RepoValidationReport(
        issues=issues,
        manifest_counties=manifest_counties,
        coexisting_counties=coexisting_counties,
        legacy_only_counties=legacy_only_counties,
    )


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
        sys.stderr.write(
            f"States manifest validation FAILED ({len(report.issues)} issue(s)):\n"
        )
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
