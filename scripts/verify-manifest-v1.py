#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "PyYAML>=6.0,<7",
#   "jsonschema>=4.18,<5",
# ]
# ///
"""Focused verification for Manifest v1 schema, examples, and county layout contract.

Scope (slice 1.1):
  1. Validates schemas/manifest.v1.schema.json via Draft202012Validator.check_schema
     and verifies ECMA-262 + Rust-regex/RE2 pattern portability.
  2. Evaluates examples/manifest-v1/valid/*.yaml directly via Draft202012Validator
     and semantic rules (including pruned --plan subgraph validity).
  3. Evaluates examples/manifest-v1/invalid/*.yaml and asserts each fails ONLY
     with its annotated `# expected-error: <RULE_ID>`.
  4. Exercises PyYAML SafeLoader isolation, trailing line-break guards, and county
     directory layout + containment checks against temporary fixtures without
     scanning states/.
"""

from __future__ import annotations

import copy
import json
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    import yaml
    from jsonschema import Draft202012Validator
    from jsonschema.exceptions import ValidationError as JsonSchemaValidationError
except ImportError as exc:  # pragma: no cover
    sys.stderr.write(
        f"PyYAML and jsonschema are required ({exc}).\n"
        "Run with: uv run scripts/verify-manifest-v1.py\n"
        "Or install: python3 -m pip install -r scripts/requirements-manifest-v1.txt\n"
    )
    sys.exit(2)


REPO_ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = REPO_ROOT / "schemas" / "manifest.v1.schema.json"
VALID_DIR = REPO_ROOT / "examples" / "manifest-v1" / "valid"
INVALID_DIR = REPO_ROOT / "examples" / "manifest-v1" / "invalid"

STATE_SEGMENT_RE = re.compile(r"\A[A-Z]{2}\Z")
COUNTY_SEGMENT_RE = re.compile(r"\A[A-Za-z][A-Za-z0-9_-]*\Z")
GROUP_SELECTOR_RE = re.compile(r"\A[A-Za-z][A-Za-z0-9]*(?:[ _][A-Za-z0-9]+)*\Z")
UNSAFE_PORTABLE_REGEX_RE = re.compile(r"\(\?[=!<]|\\[1-9AZ]")


@dataclass(frozen=True)
class ValidationError:
    rule_id: str
    path: str
    message: str


class StrictYaml12Loader(yaml.SafeLoader):
    """YAML 1.2-like SafeLoader rejecting duplicate keys and YAML 1.1 yes/no/on/off
    booleans without mutating yaml.SafeLoader."""

    # Only decimal integers, booleans and null have non-string meanings in v1.
    # PyYAML's default numeric resolver also accepts 0x1 and 1.0 as version 1.
    yaml_implicit_resolvers = {}

    def compose_node(self, parent, index):
        event = self.peek_event()
        if event.anchor is not None or event.tag is not None:
            raise yaml.YAMLError(f"anchors, aliases and tags are unsupported at {event.start_mark}")
        # Manifest lists contain strings. The CLI treats these plain scalars
        # as YAML numbers, even though our version parser only resolves decimal integers.
        if (
            isinstance(parent, yaml.SequenceNode)
            and isinstance(event, yaml.ScalarEvent)
            and event.style is None
            and re.fullmatch(r"0x[0-9A-Fa-f]+|0o[0-7]+|[0-9]+[eE][+-]?[0-9]+", event.value)
        ):
            raise yaml.YAMLError(f"quote numeric list items at {event.start_mark}")
        return super().compose_node(parent, index)


StrictYaml12Loader.add_implicit_resolver(
    "tag:yaml.org,2002:bool", re.compile(r"(?ai)\A(?:true|false)\Z"), list("tTfF")
)
StrictYaml12Loader.add_implicit_resolver(
    "tag:yaml.org,2002:null", re.compile(r"(?ai)\A(?:null|~|)\Z"), ["n", "N", "~", ""]
)
StrictYaml12Loader.add_implicit_resolver(
    "tag:yaml.org,2002:int", re.compile(r"\A[+]?[0-9]+\Z"), list("+0123456789")
)
StrictYaml12Loader.add_constructor(
    "tag:yaml.org,2002:int", lambda loader, node: int(node.value, 10)
)


def _construct_mapping_no_duplicates(
    loader: StrictYaml12Loader, node: yaml.nodes.MappingNode, deep: bool = False
) -> dict[str, Any]:
    mapping: dict[str, Any] = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if not isinstance(key, str):
            raise yaml.constructor.ConstructorError(
                "while constructing a mapping",
                node.start_mark,
                f"expected string key, got {type(key).__name__} ({key!r})",
                key_node.start_mark,
            )
        if key in mapping:
            raise yaml.constructor.ConstructorError(
                "while constructing a mapping",
                node.start_mark,
                f"duplicate YAML mapping key: {key!r}",
                key_node.start_mark,
            )
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


StrictYaml12Loader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_mapping_no_duplicates,
)


def load_yaml_strict(text: str) -> Any:
    docs = list(yaml.load_all(text, Loader=StrictYaml12Loader))
    if len(docs) != 1:
        raise ValueError(f"Expected exactly 1 YAML document, found {len(docs)}")
    return docs[0]


def _format_path(path: tuple[Any, ...]) -> str:
    return "$" + "".join(f"[{p}]" if isinstance(p, int) else f".{p}" for p in path)


def classify_schema_error(err: JsonSchemaValidationError) -> str:
    path = tuple(err.absolute_path)
    keyword = err.validator
    if path == ("version",) or (path == () and keyword == "required" and "'version'" in err.message):
        return "SCHEMA_VERSION"
    if path == ():
        return "SCHEMA_NO_EXTRA_FIELDS" if keyword == "additionalProperties" else "SCHEMA_REQUIRED_SECTIONS"
    if path[0] == "publication_priority":
        if len(path) == 1 and "propertyNames" in err.absolute_schema_path:
            return "SCHEMA_PUBLICATION_GROUP"
        return "SCHEMA_PUBLICATION_PRIORITY"
    if len(path) == 1:
        if "propertyNames" in err.absolute_schema_path:
            return "SCHEMA_PUBLICATION_GROUP" if path[0] in {"publications", "publication_identities"} else "SCHEMA_LOGICAL_ID"
        if path[0] == "publication_identities":
            return "SCHEMA_PUBLICATION_IDENTITIES"
        return "SCHEMA_REQUIRED_SECTIONS"
    if len(path) == 2:
        if path[0] in {"publications", "publication_identities"}:
            return "SCHEMA_UNIQUE_LISTS"
        if keyword == "additionalProperties":
            return "SCHEMA_NO_EXTRA_FIELDS"
        if keyword == "required":
            if path[0] == "datasets" and "'assemble'" in err.message:
                return "SCHEMA_MULTI_SOURCE_ASSEMBLER"
            if path[0] == "sources" and "'mode'" in err.message:
                return "SCHEMA_SOURCE_MODE"
            if path[0] == "sources" and "'host'" in err.message:
                return "SCHEMA_SOURCE_HOST"
        return "SCHEMA_REQUIRED_SECTIONS"
    if path[0] == "sources" and path[2] == "mode":
        return "SCHEMA_SOURCE_MODE"
    if path[0] == "sources" and path[2] == "host":
        return "SCHEMA_SOURCE_HOST"
    if path[0] == "sources" and path[2] == "browser":
        return "SCHEMA_NO_EXTRA_FIELDS" if keyword == "additionalProperties" else "SCHEMA_SOURCE_BROWSER"
    if path[0] == "datasets" and len(path) == 3 and path[2] == "sources":
        return "SCHEMA_UNIQUE_LISTS"
    if path[0] == "publication_identities":
        return "SCHEMA_IDENTITY_FIELD"
    return "SCHEMA_LOGICAL_ID"


def normalize_publication_group(name: str) -> str:
    return re.sub(r"\s+", " ", name.replace("_", " ").strip()).lower()


def validate_semantics(manifest: dict[str, Any]) -> list[ValidationError]:
    errors: list[ValidationError] = []
    sources, datasets = manifest["sources"], manifest["datasets"]
    transforms, publications = manifest["transforms"], manifest["publications"]

    referenced_sources: set[str] = set()
    for dataset_id, dataset in datasets.items():
        for source_id in dataset["sources"]:
            if source_id not in sources:
                errors.append(ValidationError("SEMANTIC_UNKNOWN_SOURCE", f"$.datasets.{dataset_id}.sources", f"unknown source '{source_id}'"))
            else:
                referenced_sources.add(source_id)

    referenced_datasets: set[str] = set()
    for transform_id, transform in transforms.items():
        dataset_id = transform["dataset"]
        if dataset_id not in datasets:
            errors.append(ValidationError("SEMANTIC_UNKNOWN_DATASET", f"$.transforms.{transform_id}.dataset", f"unknown dataset '{dataset_id}'"))
        else:
            referenced_datasets.add(dataset_id)

    seen_groups: dict[str, str] = {}
    transform_publications: dict[str, list[str]] = {tid: [] for tid in transforms}
    for group_name, transform_ids in publications.items():
        canonical = normalize_publication_group(group_name)
        if canonical in seen_groups:
            errors.append(
                ValidationError(
                    "SEMANTIC_PUBLICATION_GROUP_COLLISION",
                    f"$.publications.{group_name}",
                    f"publication group '{group_name}' collides canonically with '{seen_groups[canonical]}'",
                )
            )
        else:
            seen_groups[canonical] = group_name
        for tid in transform_ids:
            if tid not in transforms:
                errors.append(ValidationError("SEMANTIC_UNKNOWN_TRANSFORM", f"$.publications.{group_name}", f"unknown transform '{tid}'"))
            else:
                transform_publications[tid].append(group_name)

    for tid, bound_groups in transform_publications.items():
        if len(bound_groups) != 1:
            errors.append(
                ValidationError(
                    "SEMANTIC_TRANSFORM_PUBLICATION_EXACT_ONCE",
                    f"$.transforms.{tid}",
                    f"transform '{tid}' must belong to exactly 1 publication, found {len(bound_groups)} ({bound_groups})",
                )
            )
    for source_id in sources:
        if source_id not in referenced_sources:
            errors.append(ValidationError("SEMANTIC_UNREFERENCED_SOURCE", f"$.sources.{source_id}", f"unreferenced source '{source_id}'"))
    for dataset_id in datasets:
        if dataset_id not in referenced_datasets:
            errors.append(ValidationError("SEMANTIC_UNREFERENCED_DATASET", f"$.datasets.{dataset_id}", f"unreferenced dataset '{dataset_id}'"))
    for group_name in manifest.get("publication_identities", ()):
        if group_name not in publications:
            canonical = normalize_publication_group(group_name)
            detail = (
                f"publication_identities group '{group_name}' must match declared publication '{seen_groups[canonical]}' exactly"
                if canonical in seen_groups
                else f"unknown publication group '{group_name}'"
            )
            errors.append(
                ValidationError(
                    "SEMANTIC_UNKNOWN_PUBLICATION_GROUP",
                    f"$.publication_identities.{group_name}",
                    detail,
                )
            )

    for group, producers in manifest.get("publication_priority", {}).items():
        path = f"$.publication_priority.{group}"
        if group not in publications:
            errors.append(ValidationError("SEMANTIC_UNKNOWN_PUBLICATION_GROUP", path, f"unknown publication group '{group}'"))
            continue
        if group not in manifest.get("publication_identities", {}):
            errors.append(ValidationError("SEMANTIC_PRIORITY_IDENTITY", path, "priority requires a publication identity"))
        ranked = [producer["transform"] for producer in producers]
        if sorted(ranked) != sorted(publications[group]):
            errors.append(ValidationError(
                "SEMANTIC_PRIORITY_TRANSFORMS", path,
                f"rank each transform in {publications[group]} exactly once, found {ranked}",
            ))
        owners: dict[str, set[str | None]] = {}
        for index, producer in enumerate(producers):
            route = producer.get("path")
            for host in producer["hosts"]:
                paths = owners.setdefault(host, set())
                if paths and (route is None or None in paths or route in paths):
                    errors.append(ValidationError(
                        "SEMANTIC_PRIORITY_HOST", f"{path}[{index}].hosts",
                        f"overlapping request rules for host '{host}' in this publication",
                    ))
                paths.add(route)
    return errors


def validate_manifest_data(
    parsed: Any, validator: Draft202012Validator
) -> tuple[dict[str, Any] | None, list[ValidationError]]:
    schema_errors = [
        ValidationError(classify_schema_error(err), _format_path(tuple(err.absolute_path)), err.message)
        for err in validator.iter_errors(parsed)
    ]
    if schema_errors:
        return None, schema_errors
    assert isinstance(parsed, dict)
    semantic_errors = validate_semantics(parsed)
    return (None, semantic_errors) if semantic_errors else (parsed, [])


def validate_manifest_text(
    text: str, validator: Draft202012Validator
) -> tuple[dict[str, Any] | None, list[ValidationError]]:
    try:
        parsed = load_yaml_strict(text)
    except Exception as exc:
        return None, [ValidationError("YAML_SYNTAX", "$", str(exc))]
    return validate_manifest_data(parsed, validator)


def _resolve_contained(
    path: Path, container: Path, label: str, *, allow_symlink: bool = True
) -> tuple[Path | None, ValidationError | None]:
    try:
        resolved = path.resolve()
    except (OSError, RuntimeError) as exc:
        return None, ValidationError("LAYOUT_PATH_SAFETY", label, f"unresolvable path: {exc}")
    if not allow_symlink and (path.is_symlink() or resolved != path):
        return None, ValidationError("LAYOUT_PATH_SAFETY", label, f"path must not symlink/redirect ({resolved})")
    try:
        resolved.relative_to(container)
    except ValueError:
        return None, ValidationError("LAYOUT_PATH_SAFETY", label, f"path escapes {container.name}/ ({resolved})")
    return resolved, None


def validate_county_layout(
    repo_root: Path, state: str, county: str, validator: Draft202012Validator
) -> list[ValidationError]:
    errors: list[ValidationError] = []
    if not STATE_SEGMENT_RE.match(state):
        errors.append(ValidationError("LAYOUT_PATH_SAFETY", state, f"invalid state directory segment: {state!r}"))
    if not COUNTY_SEGMENT_RE.match(county) or county in {".", ".."}:
        errors.append(ValidationError("LAYOUT_PATH_SAFETY", county, f"invalid county directory segment: {county!r}"))
    if errors:
        return errors

    repo_resolved = repo_root.resolve()
    states_dir, err = _resolve_contained(repo_resolved / "states", repo_resolved, "states", allow_symlink=False)
    if err or states_dir is None:
        return [err] if err else []
    state_dir, err = _resolve_contained(states_dir / state, states_dir, f"states/{state}", allow_symlink=False)
    if err or state_dir is None:
        return [err] if err else []
    county_dir, err = _resolve_contained(state_dir / county, state_dir, f"states/{state}/{county}", allow_symlink=False)
    if err or county_dir is None:
        return [err] if err else []

    manifest_path = county_dir / "manifest.yaml"
    if not manifest_path.exists() and not manifest_path.is_symlink():
        return [ValidationError("LAYOUT_HANDLER_FILES", "manifest.yaml", "missing manifest.yaml in county directory")]
    manifest_resolved, err = _resolve_contained(manifest_path, county_dir, "manifest.yaml", allow_symlink=False)
    if err or manifest_resolved is None:
        return [err] if err else []
    if manifest_resolved == county_dir or not manifest_resolved.is_file():
        return [ValidationError("LAYOUT_HANDLER_FILES", "manifest.yaml", "manifest.yaml is not a regular file")]

    try:
        manifest_text = manifest_resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        return [ValidationError("YAML_SYNTAX", "manifest.yaml", f"invalid UTF-8: {exc}")]

    manifest, manifest_errors = validate_manifest_text(manifest_text, validator)
    if manifest_errors or manifest is None:
        return manifest_errors

    assemblers = dict.fromkeys(ds["assemble"] for ds in manifest["datasets"].values() if ds.get("assemble"))
    expected_files = [
        *(county_dir / "sources" / sid / "prepare" / "handler.js" for sid in manifest["sources"]),
        *(county_dir / "transforms" / tid / "handler.js" for tid in manifest["transforms"]),
        *(county_dir / "assemblers" / aid / "handler.js" for aid in assemblers),
    ]

    for handler_path in expected_files:
        rel = str(handler_path.relative_to(county_dir))
        if not handler_path.exists() and not handler_path.is_symlink():
            errors.append(ValidationError("LAYOUT_HANDLER_FILES", rel, "missing required handler.js"))
            continue
        resolved, err = _resolve_contained(handler_path, county_dir, rel, allow_symlink=False)
        if err or resolved is None:
            if err:
                errors.append(err)
            continue
        if resolved == county_dir or not resolved.is_file():
            errors.append(ValidationError("LAYOUT_HANDLER_FILES", rel, "handler path is not a regular file"))
            continue
        try:
            content = resolved.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            errors.append(ValidationError("LAYOUT_HANDLER_FILES", rel, f"handler.js is not valid UTF-8: {exc}"))
            continue
        if not content.strip():
            errors.append(ValidationError("LAYOUT_HANDLER_FILES", rel, "handler.js must not be empty"))
    return errors


def prune_plan(manifest: dict[str, Any], selected_groups: list[str]) -> dict[str, Any]:
    """Compute a CLI --plan selected subgraph in exact Manifest v1 shape."""
    canonical_map = {normalize_publication_group(g): g for g in manifest["publications"]}
    selected_publications: dict[str, list[str]] = {}
    for raw_group in selected_groups:
        group_key = (
            raw_group
            if raw_group in manifest["publications"]
            else canonical_map.get(normalize_publication_group(raw_group))
            if GROUP_SELECTOR_RE.match(raw_group)
            else None
        )
        if group_key is None:
            raise KeyError(raw_group)
        selected_publications[group_key] = list(manifest["publications"][group_key])
    needed_transforms = {tid for tids in selected_publications.values() for tid in tids}
    selected_transforms = {tid: dict(manifest["transforms"][tid]) for tid in manifest["transforms"] if tid in needed_transforms}
    needed_datasets = {t["dataset"] for t in selected_transforms.values()}
    selected_datasets = {did: dict(manifest["datasets"][did]) for did in manifest["datasets"] if did in needed_datasets}
    needed_sources = {sid for ds in selected_datasets.values() for sid in ds["sources"]}
    selected_sources = {sid: dict(manifest["sources"][sid]) for sid in manifest["sources"] if sid in needed_sources}
    plan: dict[str, Any] = {
        "version": manifest["version"],
        "sources": selected_sources,
        "datasets": selected_datasets,
        "transforms": selected_transforms,
        "publications": selected_publications,
    }
    for section in ("publication_identities", "publication_priority"):
        entries = manifest.get(section, {})
        selected = {group: copy.deepcopy(value) for group, value in entries.items() if group in selected_publications}
        if selected:
            plan[section] = selected
    return plan


def check_schema_self(schema: dict[str, Any]) -> list[str]:
    failures: list[str] = []
    if schema.get("$schema") != "https://json-schema.org/draft/2020-12/schema":
        failures.append("Schema $schema must target Draft 2020-12")
    Draft202012Validator.check_schema(schema)

    patterns: list[tuple[str, str]] = []

    def walk(node: Any, location: str) -> None:
        if isinstance(node, dict):
            if "pattern" in node:
                patterns.append((f"{location}.pattern", node["pattern"]))
            for pat in node.get("patternProperties", ()):
                patterns.append((f"{location}.patternProperties[{pat}]", pat))
            for key, val in node.items():
                walk(val, f"{location}.{key}")
        elif isinstance(node, list):
            for idx, item in enumerate(node):
                walk(item, f"{location}[{idx}]")

    walk(schema, "$")
    for loc, pat in patterns:
        try:
            re.compile(pat)
        except re.error as exc:
            failures.append(f"{loc}: Python regex compile error: {exc}")
        if UNSAFE_PORTABLE_REGEX_RE.search(pat):
            failures.append(f"{loc}: pattern {pat!r} uses non-portable regex syntax")

    try:
        js_check = "for (const [, p] of JSON.parse(process.argv[1])) { new RegExp(p); }"
        proc = subprocess.run(["node", "-e", js_check, json.dumps(patterns)], capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            failures.append(f"Node.js RegExp check failed: {proc.stderr.strip()}")
    except FileNotFoundError:
        pass
    return failures


def run_loader_isolation_tests() -> list[str]:
    failures: list[str] = []
    if yaml.safe_load("yes") is not True or yaml.safe_load("no") is not False or yaml.safe_load("on") is not True:
        failures.append("StrictYaml12Loader mutated global yaml.SafeLoader boolean handling")
    if load_yaml_strict("yes") != "yes" or load_yaml_strict("on") != "on":
        failures.append("StrictYaml12Loader failed to preserve YAML 1.2 plain strings 'yes'/'on'")
    if load_yaml_strict("true") is not True or load_yaml_strict("false") is not False:
        failures.append("StrictYaml12Loader failed to parse YAML 1.2 booleans 'true'/'false'")
    return failures


def run_edge_case_tests(validator: Draft202012Validator) -> list[str]:
    failures: list[str] = []
    base = (VALID_DIR / "minimal-direct.yaml").read_text(encoding="utf-8")

    cases = [
        (
            "browser-required-integer",
            base.replace("host: assessor.example.org", "host: assessor.example.org, browser: {required: 1, engine: camoucat}"),
            "SCHEMA_SOURCE_BROWSER",
        ),
        ("float-version", base.replace("version: 1", "version: 1.0", 1), "SCHEMA_VERSION"),
        ("hex-version", base.replace("version: 1", "version: 0x1", 1), "SCHEMA_VERSION"),
        ("explicit-tag", base.replace("County:", "!!str County:"), "YAML_SYNTAX"),
        ("anchor", base.replace("sources:", "sources: &feeds", 1), "YAML_SYNTAX"),
        ("plain-bool-key", base.replace("County:", "tRue:"), "YAML_SYNTAX"),
        ("boolean-version", base.replace("version: 1", "version: true", 1), "SCHEMA_VERSION"),
        ("uppercase-host", base.replace("assessor.example.org", "Assessor.Example.Org", 1), "SCHEMA_SOURCE_HOST"),
        ("host-with-port", base.replace("assessor.example.org", "assessor.example.org:443", 1), "SCHEMA_SOURCE_HOST"),
        ("host-with-path", base.replace("assessor.example.org", "assessor.example.org/search", 1), "SCHEMA_SOURCE_HOST"),
        ("host-ip-address", base.replace("assessor.example.org", "127.0.0.1", 1), "SCHEMA_SOURCE_HOST"),
        ("host-trailing-newline", base.replace("assessor.example.org", '"assessor.example.org\\n"', 1), "SCHEMA_SOURCE_HOST"),
        ("host-trailing-cr", base.replace("assessor.example.org", '"assessor.example.org\\r"', 1), "SCHEMA_SOURCE_HOST"),
        ("id-leading-digit", base.replace("assessor:", "1assessor:").replace("[assessor]", "[1assessor]"), "SCHEMA_LOGICAL_ID"),
        ("id-trailing-newline", base.replace("assessor:", '"assessor\\n":').replace("[assessor]", '["assessor\\n"]'), "SCHEMA_LOGICAL_ID"),
        (
            "assemble-id-trailing-newline",
            base.replace("parcels: {sources: [assessor]}", 'parcels: {sources: [assessor], assemble: "by_parcel\\n"}'),
            "SCHEMA_LOGICAL_ID",
        ),
        ("publication-double-space", base.replace("County:", '"Sales  History":'), "SCHEMA_PUBLICATION_GROUP"),
        ("publication-too-long", base.replace("County:", '"' + ("A" * 65) + '":'), "SCHEMA_PUBLICATION_GROUP"),
        ("publication-trailing-newline", base.replace("County:", '"County\\n":'), "SCHEMA_PUBLICATION_GROUP"),
        ("publication-reserved-seed-lower", base.replace("County:", "seed:"), "SCHEMA_PUBLICATION_GROUP"),
        (
            "empty-sources",
            "version: 1\nsources: {}\ndatasets:\n  parcels: {sources: [a]}\ntransforms:\n  p: {dataset: parcels}\npublications:\n  County: [p]\n",
            "SCHEMA_REQUIRED_SECTIONS",
        ),
        ("multi-document-yaml", base + "\n---\nversion: 1\n", "YAML_SYNTAX"),
    ]
    for name, text, expected_rule in cases:
        _, errs = validate_manifest_text(text, validator)
        if not errs or not all(e.rule_id == expected_rule for e in errs):
            failures.append(f"[edge:{name}] expected only {expected_rule}, got {errs}")

    id64 = "a" + "b" * 63
    for name, text in [
        ("id-64-chars", base.replace("assessor:", f"{id64}:").replace("[assessor]", f"[{id64}]")),
        ("yaml12-on-id", base.replace("assessor:", "on:").replace("[assessor]", "[on]")),
        ("yaml12-yes-id", base.replace("assessor:", "yes:").replace("[assessor]", "[yes]")),
    ]:
        _, errs = validate_manifest_text(text, validator)
        if errs:
            failures.append(f"[edge:{name}] expected valid, got {errs}")
    return failures


def run_layout_tests(validator: Draft202012Validator) -> list[str]:
    failures: list[str] = []

    def expect_rule(label: str, errs: list[ValidationError], rule: str) -> None:
        if not errs or not all(e.rule_id == rule for e in errs):
            failures.append(f"{label} should fail only {rule}, got: {errs}")

    def write(path: Path, text: str) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path

    with tempfile.TemporaryDirectory(prefix="manifest-v1-layout-") as tmp:
        root = Path(tmp)
        county_dir = root / "states" / "AZ" / "Pinal"
        minimal_text = (VALID_DIR / "minimal-direct.yaml").read_text(encoding="utf-8")

        manifest_file = write(county_dir / "manifest.yaml", minimal_text)
        prep_handler = write(county_dir / "sources/assessor/prepare/handler.js", "export async function fetch() {}\n")
        write(county_dir / "transforms/property/handler.js", "export async function handler() {}\n")
        tax_handler = write(county_dir / "transforms/taxes/handler.js", "export async function handler() {}\n")
        # Coexisting legacy folder must remain unaffected.
        write(county_dir / "County/app1.pinal.gov/prepare/handler.js", "export async function fetch() {}\n")

        if errs := validate_county_layout(root, "AZ", "Pinal", validator):
            failures.append(f"valid layout unexpectedly failed: {errs}")

        tax_handler.write_text("   \n", encoding="utf-8")
        expect_rule("empty handler", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_HANDLER_FILES")
        tax_handler.write_text("export async function handler() {}\n", encoding="utf-8")

        prep_handler.unlink()
        expect_rule("missing prepare handler", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_HANDLER_FILES")

        prep_handler.symlink_to(tax_handler)
        expect_rule("in-county handler symlink", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")
        prep_handler.unlink()

        outside_js = write(root / "outside.js", "export async function fetch() {}\n")
        prep_handler.symlink_to(outside_js)
        expect_rule("escaping handler symlink", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")
        prep_handler.unlink()
        prep_handler.write_text("export async function fetch() {}\n", encoding="utf-8")

        # Symlinked manifest.yaml pointing outside county directory must fail LAYOUT_PATH_SAFETY before reading.
        outside_manifest = write(root / "outside-manifest.yaml", minimal_text)
        manifest_file.unlink()
        manifest_file.symlink_to(write(county_dir / "other.yaml", minimal_text))
        expect_rule("in-county manifest symlink", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")
        manifest_file.unlink()
        manifest_file.symlink_to(outside_manifest)
        expect_rule("external manifest symlink", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")

        sibling_manifest = write(root / "states/AZ/Maricopa/manifest.yaml", minimal_text)
        manifest_file.unlink()
        manifest_file.symlink_to(sibling_manifest)
        expect_rule("sibling county manifest symlink", validate_county_layout(root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")
        manifest_file.unlink()
        manifest_file.write_text(minimal_text, encoding="utf-8")

        # Symlinked states/, state, or county directories must fail LAYOUT_PATH_SAFETY.
        (root / "states/AZ/Linked_County").symlink_to(county_dir)
        expect_rule("symlinked county dir", validate_county_layout(root, "AZ", "Linked_County", validator), "LAYOUT_PATH_SAFETY")
        (root / "states/NV").symlink_to(root / "states/AZ")
        expect_rule("symlinked state dir", validate_county_layout(root, "NV", "Pinal", validator), "LAYOUT_PATH_SAFETY")
        alt_root = root / "alt-repo"
        alt_root.mkdir()
        (alt_root / "states").symlink_to(root / "states")
        expect_rule("symlinked states root", validate_county_layout(alt_root, "AZ", "Pinal", validator), "LAYOUT_PATH_SAFETY")

        # Referenced assembler required when dataset.assemble is set.
        asm_county = root / "states/FL/Hillsborough"
        write(asm_county / "manifest.yaml", (VALID_DIR / "multi-source-assembly.yaml").read_text(encoding="utf-8"))
        for rel in (
            "sources/assessor_roll/prepare/handler.js",
            "sources/tax_collector/prepare/handler.js",
            "sources/clerk_mortgages/prepare/handler.js",
            "transforms/county/handler.js",
            "transforms/tax/handler.js",
            "transforms/mortgage/handler.js",
        ):
            write(asm_county / rel, "export async function handler() {}\n")
        expect_rule("missing assembler handler", validate_county_layout(root, "FL", "Hillsborough", validator), "LAYOUT_HANDLER_FILES")
        write(asm_county / "assemblers/by_parcel/handler.js", "export async function assemble() {}\n")
        if errs := validate_county_layout(root, "FL", "Hillsborough", validator):
            failures.append(f"complete assembler layout unexpectedly failed: {errs}")

        for bad_state, bad_county in (
            ("az", "Pinal"),
            ("AZ\n", "Pinal"),
            ("..", "Pinal"),
            ("AZ", "../Pinal"),
            ("AZ", "Pinal\n"),
            ("AZ", "San Diego"),
        ):
            expect_rule(
                f"bad segment ({bad_state!r}, {bad_county!r})",
                validate_county_layout(root, bad_state, bad_county, validator),
                "LAYOUT_PATH_SAFETY",
            )
    return failures


def main() -> int:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    failures = [
        *(f"[loader] {m}" for m in run_loader_isolation_tests()),
        *(f"[schema] {m}" for m in check_schema_self(schema)),
    ]
    validator = Draft202012Validator(schema)

    valid_files = sorted(VALID_DIR.glob("*.yaml"))
    if not valid_files:
        failures.append("No valid example files found")
    for path in valid_files:
        parsed, errs = validate_manifest_text(path.read_text(encoding="utf-8"), validator)
        if errs or parsed is None:
            failures.append(f"[valid:{path.name}] unexpected errors: {errs}")

    indep_manifest, indep_errs = validate_manifest_text(
        (VALID_DIR / "independent-feeds.yaml").read_text(encoding="utf-8"), validator
    )
    if indep_manifest and not indep_errs:
        for selection in (["Property Improvement"], ["County", "Tax"]):
            pruned = prune_plan(indep_manifest, selection)
            if "publication_identities" in pruned:
                failures.append(f"[plan-subgraph:{selection}] unexpected publication_identities in legacy plan")
            _, sub_errs = validate_manifest_data(pruned, validator)
            if sub_errs:
                failures.append(f"[plan-subgraph:{selection}] invalid pruned plan: {sub_errs}")

    ident_manifest, ident_errs = validate_manifest_text(
        (VALID_DIR / "publication-identities.yaml").read_text(encoding="utf-8"), validator
    )
    if ident_manifest and not ident_errs:
        for selection, expected_identities in (
            (["County", "Tax"], {"County": ["parcel_identifier"]}),
            (["Tax"], None),
            (["Sales History"], {"Sales History": ["parcel_identifier", "sale_date", "document_number"]}),
        ):
            pruned = prune_plan(ident_manifest, selection)
            if pruned.get("publication_identities") != expected_identities or (
                expected_identities is None and "publication_identities" in pruned
            ):
                failures.append(
                    f"[plan-identities:{selection}] expected {expected_identities!r}, got {pruned.get('publication_identities')!r}"
                )
            _, sub_errs = validate_manifest_data(pruned, validator)
            if sub_errs:
                failures.append(f"[plan-identities:{selection}] invalid pruned plan: {sub_errs}")

    browser_manifest, browser_errs = validate_manifest_text(
        (VALID_DIR / "source-browser.yaml").read_text(encoding="utf-8"), validator
    )
    if browser_manifest and not browser_errs:
        for group, expected_source in (
            ("Property Improvement", {"mode": "list", "host": "reports.example.org", "browser": {"required": True, "engine": "camoucat"}}),
            ("County", {"mode": "direct", "host": "assessor.example.org"}),
        ):
            planned = list(prune_plan(browser_manifest, [group])["sources"].values())
            if planned != [expected_source]:
                failures.append(f"[plan-browser:{group}] expected {expected_source!r}, got {planned!r}")

    invalid_files = sorted(INVALID_DIR.glob("*.yaml"))
    if not invalid_files:
        failures.append("No invalid example files found")
    for path in invalid_files:
        text = path.read_text(encoding="utf-8")
        match = re.search(r"^#\s*expected-error:\s*([A-Z0-9_]+)\s*$", text, re.MULTILINE)
        if not match:
            failures.append(f"[invalid:{path.name}] missing '# expected-error: <RULE_ID>' annotation")
            continue
        expected_rule = match.group(1)
        _, errs = validate_manifest_text(text, validator)
        if not errs:
            failures.append(f"[invalid:{path.name}] expected {expected_rule}, but passed validation")
        elif not all(e.rule_id == expected_rule for e in errs):
            failures.append(f"[invalid:{path.name}] expected only {expected_rule}, got {[e.rule_id for e in errs]} ({errs})")

    failures.extend(run_edge_case_tests(validator))
    failures.extend(f"[layout] {m}" for m in run_layout_tests(validator))

    if failures:
        sys.stderr.write("Manifest v1 verification FAILED:\n")
        for item in failures:
            sys.stderr.write(f"  - {item}\n")
        return 1

    print(
        f"Manifest v1 verification PASSED: schema OK (Draft202012Validator), "
        f"{len(valid_files)} valid examples OK, "
        f"{len(invalid_files)} invalid examples rejected with exact expected rules, "
        f"loader isolation, edge cases, pruned plan subgraphs, and layout containment OK."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
