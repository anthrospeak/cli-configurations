#!/usr/bin/env python3
"""Focused verification for Manifest v1 schema, examples, and county layout contract.

Scope (slice 1.1):
  1. Validates schemas/manifest.v1.schema.json structure, $ref targets, and
     ECMA-262 + Rust-regex/RE2-compatible patterns.
  2. Evaluates examples/manifest-v1/valid/*.yaml directly against the schema
     and semantic rules (including pruned --plan subgraph validity).
  3. Evaluates examples/manifest-v1/invalid/*.yaml and asserts each fails with
     its annotated `# expected-error: <RULE_ID>`.
  4. Exercises county directory layout and path-safety rules against temporary
     fixtures without scanning states/.
"""

from __future__ import annotations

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
except ImportError as exc:  # pragma: no cover
    sys.stderr.write(f"PyYAML is required to run verify-manifest-v1.py: {exc}\n")
    sys.exit(2)


REPO_ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = REPO_ROOT / "schemas" / "manifest.v1.schema.json"
VALID_DIR = REPO_ROOT / "examples" / "manifest-v1" / "valid"
INVALID_DIR = REPO_ROOT / "examples" / "manifest-v1" / "invalid"

STATE_SEGMENT_RE = re.compile(r"^[A-Z]{2}$")
COUNTY_SEGMENT_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")
UNSAFE_RUST_REGEX_RE = re.compile(r"\(\?[=!<]|\\[1-9]")


@dataclass(frozen=True)
class ValidationError:
    rule_id: str
    path: str
    message: str


class StrictYaml12Loader(yaml.SafeLoader):
    """YAML 1.2-like SafeLoader that rejects duplicate keys and avoids YAML 1.1
    yes/no/on/off boolean coercion (matching Rust serde_yaml)."""


# Replace PyYAML's YAML 1.1 bool resolver with YAML 1.2 (true/false only).
for ch, resolvers in list(StrictYaml12Loader.yaml_implicit_resolvers.items()):
    StrictYaml12Loader.yaml_implicit_resolvers[ch] = [
        (tag, regexp) for tag, regexp in resolvers if tag != "tag:yaml.org,2002:bool"
    ]
StrictYaml12Loader.add_implicit_resolver(
    "tag:yaml.org,2002:bool",
    re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"),
    list("tTfF"),
)


def _construct_mapping_no_duplicates(
    loader: StrictYaml12Loader, node: yaml.nodes.MappingNode, deep: bool = False
) -> dict[Any, Any]:
    mapping: dict[Any, Any] = {}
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


def resolve_ref(root_schema: dict[str, Any], ref: str) -> dict[str, Any]:
    if not ref.startswith("#/"):
        raise ValueError(f"Only local JSON Pointer $ref supported, got: {ref}")
    current: Any = root_schema
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        if not isinstance(current, dict) or part not in current:
            raise ValueError(f"Unresolvable $ref: {ref}")
        current = current[part]
    if not isinstance(current, dict):
        raise ValueError(f"$ref target is not a schema object: {ref}")
    return current


def is_json_type(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    raise ValueError(f"Unsupported schema type: {expected}")


def classify_schema_error(path: str, keyword: str, detail: str) -> str:
    if path == "$.version" or (path == "$" and keyword == "required" and "'version'" in detail):
        return "SCHEMA_VERSION"
    if path == "$" and keyword == "required":
        return "SCHEMA_REQUIRED_SECTIONS"
    if keyword == "additionalProperties":
        if path in {"$.sources", "$.datasets", "$.transforms"}:
            return "SCHEMA_LOGICAL_ID"
        if path == "$.publications":
            return "SCHEMA_PUBLICATION_GROUP"
        return "SCHEMA_NO_EXTRA_FIELDS"
    if path.startswith("$.sources.") and path.endswith(".mode"):
        return "SCHEMA_SOURCE_MODE"
    if path.startswith("$.sources.") and path.endswith(".host"):
        return "SCHEMA_SOURCE_HOST"
    if path.startswith("$.datasets.") and keyword == "required" and "'assemble'" in detail:
        return "SCHEMA_MULTI_SOURCE_ASSEMBLER"
    if keyword in {"uniqueItems", "minItems"}:
        return "SCHEMA_UNIQUE_LISTS"
    if path == "$.publications" or path.startswith("$.publications[key:"):
        return "SCHEMA_PUBLICATION_GROUP"
    if (
        path.startswith("$.sources[key:")
        or path.startswith("$.datasets[key:")
        or path.startswith("$.transforms[key:")
        or path.endswith(".assemble")
        or path.endswith(".dataset")
        or ".sources[" in path
        or path.startswith("$.publications.")
    ):
        return "SCHEMA_LOGICAL_ID"
    return "SCHEMA_REQUIRED_SECTIONS"


def compile_ecma_pattern(pattern: str) -> re.Pattern[str]:
    """Compile a JSON Schema pattern with ECMA-262/Rust-regex end-of-string `$` semantics
    (in Python `re`, `$` matches before a trailing newline unless converted to `\\Z`)."""
    py_pattern = pattern[:-1] + r"\Z" if pattern.endswith("$") and not pattern.endswith(r"\$") else pattern
    return re.compile(py_pattern)


def validate_against_schema(
    instance: Any,
    schema: dict[str, Any],
    root_schema: dict[str, Any],
    path: str = "$",
) -> list[ValidationError]:
    errors: list[ValidationError] = []

    if "$ref" in schema:
        target = resolve_ref(root_schema, schema["$ref"])
        errors.extend(validate_against_schema(instance, target, root_schema, path))

    if "type" in schema:
        expected_type = schema["type"]
        if not is_json_type(instance, expected_type):
            detail = f"expected {expected_type}, got {type(instance).__name__}"
            errors.append(ValidationError(classify_schema_error(path, "type", detail), path, detail))
            return errors

    if "const" in schema:
        expected_const = schema["const"]
        same_type = type(instance) is type(expected_const)
        if not (same_type and instance == expected_const):
            detail = f"expected constant {expected_const!r}, got {instance!r}"
            errors.append(ValidationError(classify_schema_error(path, "const", detail), path, detail))

    if "enum" in schema:
        if not any(type(instance) is type(item) and instance == item for item in schema["enum"]):
            detail = f"value {instance!r} not in allowed enum {schema['enum']!r}"
            errors.append(ValidationError(classify_schema_error(path, "enum", detail), path, detail))

    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            detail = f"length {len(instance)} < minLength {schema['minLength']}"
            errors.append(ValidationError(classify_schema_error(path, "minLength", detail), path, detail))
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            detail = f"length {len(instance)} > maxLength {schema['maxLength']}"
            errors.append(ValidationError(classify_schema_error(path, "maxLength", detail), path, detail))
        if "pattern" in schema and compile_ecma_pattern(schema["pattern"]).search(instance) is None:
            detail = f"value {instance!r} does not match pattern {schema['pattern']!r}"
            errors.append(ValidationError(classify_schema_error(path, "pattern", detail), path, detail))

    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            detail = f"array length {len(instance)} < minItems {schema['minItems']}"
            errors.append(ValidationError(classify_schema_error(path, "minItems", detail), path, detail))
        if schema.get("uniqueItems"):
            seen: list[str] = []
            for item in instance:
                encoded = json.dumps(item, sort_keys=True)
                if encoded in seen:
                    detail = f"duplicate item {item!r}"
                    errors.append(ValidationError(classify_schema_error(path, "uniqueItems", detail), path, detail))
                    break
                seen.append(encoded)
        if "items" in schema:
            item_schema = schema["items"]
            for idx, item in enumerate(instance):
                errors.extend(validate_against_schema(item, item_schema, root_schema, f"{path}[{idx}]"))

    if isinstance(instance, dict):
        if "minProperties" in schema and len(instance) < schema["minProperties"]:
            detail = f"object has {len(instance)} properties < minProperties {schema['minProperties']}"
            errors.append(ValidationError(classify_schema_error(path, "minProperties", detail), path, detail))

        for req in schema.get("required", []):
            if req not in instance:
                detail = f"missing required property '{req}'"
                errors.append(ValidationError(classify_schema_error(path, "required", detail), path, detail))

        if "propertyNames" in schema:
            for key in instance:
                errors.extend(
                    validate_against_schema(key, schema["propertyNames"], root_schema, f"{path}[key:{key}]")
                )

        properties = schema.get("properties", {})
        pattern_properties = schema.get("patternProperties", {})
        additional = schema.get("additionalProperties", True)

        for key, value in instance.items():
            matched = False
            child_path = f"{path}.{key}"
            if key in properties:
                matched = True
                errors.extend(validate_against_schema(value, properties[key], root_schema, child_path))
            for pat, subschema in pattern_properties.items():
                if compile_ecma_pattern(pat).search(key) is not None:
                    matched = True
                    errors.extend(validate_against_schema(value, subschema, root_schema, child_path))
            if not matched:
                if additional is False:
                    detail = f"unexpected property '{key}'"
                    errors.append(
                        ValidationError(classify_schema_error(path, "additionalProperties", detail), path, detail)
                    )
                elif isinstance(additional, dict):
                    errors.extend(validate_against_schema(value, additional, root_schema, child_path))

    if "if" in schema:
        cond_errors = validate_against_schema(instance, schema["if"], root_schema, path)
        if not cond_errors and "then" in schema:
            errors.extend(validate_against_schema(instance, schema["then"], root_schema, path))
        elif cond_errors and "else" in schema:
            errors.extend(validate_against_schema(instance, schema["else"], root_schema, path))

    return errors


def normalize_publication_group(name: str) -> str:
    return re.sub(r"\s+", " ", name.replace("_", " ").strip()).lower()


def validate_semantics(manifest: dict[str, Any]) -> list[ValidationError]:
    errors: list[ValidationError] = []
    sources: dict[str, Any] = manifest["sources"]
    datasets: dict[str, Any] = manifest["datasets"]
    transforms: dict[str, Any] = manifest["transforms"]
    publications: dict[str, list[str]] = manifest["publications"]

    referenced_sources: set[str] = set()
    for dataset_id, dataset in datasets.items():
        for source_id in dataset["sources"]:
            if source_id not in sources:
                errors.append(
                    ValidationError(
                        "SEMANTIC_UNKNOWN_SOURCE",
                        f"$.datasets.{dataset_id}.sources",
                        f"unknown source reference '{source_id}'",
                    )
                )
            else:
                referenced_sources.add(source_id)

    referenced_datasets: set[str] = set()
    for transform_id, transform in transforms.items():
        dataset_id = transform["dataset"]
        if dataset_id not in datasets:
            errors.append(
                ValidationError(
                    "SEMANTIC_UNKNOWN_DATASET",
                    f"$.transforms.{transform_id}.dataset",
                    f"unknown dataset reference '{dataset_id}'",
                )
            )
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
                errors.append(
                    ValidationError(
                        "SEMANTIC_UNKNOWN_TRANSFORM",
                        f"$.publications.{group_name}",
                        f"unknown transform reference '{tid}'",
                    )
                )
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
            errors.append(
                ValidationError(
                    "SEMANTIC_UNREFERENCED_SOURCE",
                    f"$.sources.{source_id}",
                    f"declared source '{source_id}' is not referenced by any dataset",
                )
            )

    for dataset_id in datasets:
        if dataset_id not in referenced_datasets:
            errors.append(
                ValidationError(
                    "SEMANTIC_UNREFERENCED_DATASET",
                    f"$.datasets.{dataset_id}",
                    f"declared dataset '{dataset_id}' is not referenced by any transform",
                )
            )

    return errors


def validate_manifest_text(
    text: str, schema: dict[str, Any], jsonschema_validator: Any = None
) -> tuple[dict[str, Any] | None, list[ValidationError]]:
    try:
        parsed = load_yaml_strict(text)
    except Exception as exc:
        return None, [ValidationError("YAML_SYNTAX", "$", str(exc))]

    schema_errors = validate_against_schema(parsed, schema, schema, "$")

    if jsonschema_validator is not None:
        ext_errors = list(jsonschema_validator.iter_errors(parsed))
        if bool(schema_errors) != bool(ext_errors):
            raise AssertionError(
                f"Schema evaluator disagreement with jsonschema library: "
                f"builtin={schema_errors!r}, jsonschema={ext_errors!r}"
            )

    if schema_errors:
        return None, schema_errors

    assert isinstance(parsed, dict)
    semantic_errors = validate_semantics(parsed)
    if semantic_errors:
        return None, semantic_errors

    return parsed, []


def validate_county_layout(
    repo_root: Path, state: str, county: str, schema: dict[str, Any]
) -> list[ValidationError]:
    errors: list[ValidationError] = []

    if not STATE_SEGMENT_RE.match(state):
        errors.append(
            ValidationError("LAYOUT_PATH_SAFETY", state, f"invalid state directory segment: {state!r}")
        )
    if not COUNTY_SEGMENT_RE.match(county) or county in {".", ".."}:
        errors.append(
            ValidationError("LAYOUT_PATH_SAFETY", county, f"invalid county directory segment: {county!r}")
        )
    if errors:
        return errors

    states_root = (repo_root / "states").resolve()
    county_dir = (states_root / state / county).resolve()
    try:
        county_dir.relative_to(states_root)
    except ValueError:
        return [
            ValidationError(
                "LAYOUT_PATH_SAFETY",
                f"states/{state}/{county}",
                "county directory escapes states/ root",
            )
        ]

    manifest_path = county_dir / "manifest.yaml"
    if not manifest_path.is_file():
        return [
            ValidationError(
                "LAYOUT_HANDLER_FILES",
                str(manifest_path),
                "missing manifest.yaml in county directory",
            )
        ]

    manifest, manifest_errors = validate_manifest_text(manifest_path.read_text(encoding="utf-8"), schema)
    if manifest_errors or manifest is None:
        return manifest_errors

    expected_files: list[Path] = []
    for source_id in manifest["sources"]:
        expected_files.append(county_dir / "sources" / source_id / "prepare" / "handler.js")
    for transform_id in manifest["transforms"]:
        expected_files.append(county_dir / "transforms" / transform_id / "handler.js")
    seen_assemblers: set[str] = set()
    for dataset in manifest["datasets"].values():
        assembler_id = dataset.get("assemble")
        if assembler_id and assembler_id not in seen_assemblers:
            seen_assemblers.add(assembler_id)
            expected_files.append(county_dir / "assemblers" / assembler_id / "handler.js")

    for handler_path in expected_files:
        if not handler_path.exists() and not handler_path.is_symlink():
            errors.append(
                ValidationError(
                    "LAYOUT_HANDLER_FILES",
                    str(handler_path.relative_to(county_dir)),
                    "missing required handler.js",
                )
            )
            continue
        resolved = handler_path.resolve()
        try:
            resolved.relative_to(county_dir)
        except ValueError:
            errors.append(
                ValidationError(
                    "LAYOUT_PATH_SAFETY",
                    str(handler_path.relative_to(county_dir)),
                    f"handler path escapes county directory ({resolved})",
                )
            )
            continue
        if not resolved.is_file():
            errors.append(
                ValidationError(
                    "LAYOUT_HANDLER_FILES",
                    str(handler_path.relative_to(county_dir)),
                    "handler path is not a regular file",
                )
            )
            continue
        if not resolved.read_text(encoding="utf-8").strip():
            errors.append(
                ValidationError(
                    "LAYOUT_HANDLER_FILES",
                    str(handler_path.relative_to(county_dir)),
                    "handler.js must not be empty",
                )
            )

    return errors


def prune_plan(manifest: dict[str, Any], selected_groups: list[str]) -> dict[str, Any]:
    """Compute a CLI --plan selected subgraph in exact Manifest v1 shape."""
    selected_publications = {g: list(manifest["publications"][g]) for g in selected_groups}
    needed_transforms = {tid for tids in selected_publications.values() for tid in tids}
    selected_transforms = {
        tid: dict(manifest["transforms"][tid]) for tid in manifest["transforms"] if tid in needed_transforms
    }
    needed_datasets = {t["dataset"] for t in selected_transforms.values()}
    selected_datasets = {
        did: dict(manifest["datasets"][did]) for did in manifest["datasets"] if did in needed_datasets
    }
    needed_sources = {sid for ds in selected_datasets.values() for sid in ds["sources"]}
    selected_sources = {
        sid: dict(manifest["sources"][sid]) for sid in manifest["sources"] if sid in needed_sources
    }
    return {
        "version": manifest["version"],
        "sources": selected_sources,
        "datasets": selected_datasets,
        "transforms": selected_transforms,
        "publications": selected_publications,
    }


def check_schema_self(schema: dict[str, Any]) -> list[str]:
    failures: list[str] = []
    if schema.get("$schema") != "https://json-schema.org/draft/2020-12/schema":
        failures.append("Schema $schema must target Draft 2020-12")

    patterns: list[tuple[str, str]] = []

    def walk(node: Any, location: str) -> None:
        if isinstance(node, dict):
            if "$ref" in node:
                try:
                    resolve_ref(schema, node["$ref"])
                except ValueError as exc:
                    failures.append(f"{location}: {exc}")
            if "pattern" in node:
                patterns.append((f"{location}.pattern", node["pattern"]))
            if "patternProperties" in node:
                for pat in node["patternProperties"]:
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
        if UNSAFE_RUST_REGEX_RE.search(pat):
            failures.append(f"{loc}: pattern {pat!r} uses lookaround/backreference incompatible with Rust regex")

    # Cross-check patterns in Node.js RegExp when node is available.
    try:
        js_check = (
            "const pats = JSON.parse(process.argv[1]); "
            "for (const [loc, p] of pats) { new RegExp(p); }"
        )
        proc = subprocess.run(
            ["node", "-e", js_check, json.dumps(patterns)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            failures.append(f"Node.js RegExp check failed: {proc.stderr.strip()}")
    except FileNotFoundError:
        pass

    return failures


def run_layout_tests(schema: dict[str, Any]) -> list[str]:
    failures: list[str] = []

    with tempfile.TemporaryDirectory(prefix="manifest-v1-layout-") as tmp:
        root = Path(tmp)
        county_dir = root / "states" / "AZ" / "Pinal"
        (county_dir / "sources" / "assessor" / "prepare").mkdir(parents=True)
        (county_dir / "transforms" / "property").mkdir(parents=True)
        (county_dir / "transforms" / "taxes").mkdir(parents=True)
        # Coexisting legacy folder must remain unaffected.
        (county_dir / "County" / "app1.pinal.gov" / "prepare").mkdir(parents=True)
        (county_dir / "County" / "app1.pinal.gov" / "prepare" / "handler.js").write_text(
            "export async function fetch() {}\n", encoding="utf-8"
        )

        minimal_text = (VALID_DIR / "minimal-direct.yaml").read_text(encoding="utf-8")
        (county_dir / "manifest.yaml").write_text(minimal_text, encoding="utf-8")
        (county_dir / "sources" / "assessor" / "prepare" / "handler.js").write_text(
            "export async function fetch() {}\n", encoding="utf-8"
        )
        (county_dir / "transforms" / "property" / "handler.js").write_text(
            "export async function handler() {}\n", encoding="utf-8"
        )
        (county_dir / "transforms" / "taxes" / "handler.js").write_text(
            "export async function handler() {}\n", encoding="utf-8"
        )

        # 1. Valid layout with coexisting legacy directory passes.
        errs = validate_county_layout(root, "AZ", "Pinal", schema)
        if errs:
            failures.append(f"valid layout unexpectedly failed: {errs}")

        # 2. Empty placeholder transform handler fails.
        (county_dir / "transforms" / "taxes" / "handler.js").write_text("   \n", encoding="utf-8")
        errs = validate_county_layout(root, "AZ", "Pinal", schema)
        if not any(e.rule_id == "LAYOUT_HANDLER_FILES" for e in errs):
            failures.append(f"empty handler should fail LAYOUT_HANDLER_FILES, got: {errs}")
        (county_dir / "transforms" / "taxes" / "handler.js").write_text(
            "export async function handler() {}\n", encoding="utf-8"
        )

        # 3. Missing prepare handler fails.
        (county_dir / "sources" / "assessor" / "prepare" / "handler.js").unlink()
        errs = validate_county_layout(root, "AZ", "Pinal", schema)
        if not any(e.rule_id == "LAYOUT_HANDLER_FILES" for e in errs):
            failures.append(f"missing prepare handler should fail LAYOUT_HANDLER_FILES, got: {errs}")

        # 4. Symlink escaping county directory fails LAYOUT_PATH_SAFETY.
        outside = root / "outside.js"
        outside.write_text("export async function fetch() {}\n", encoding="utf-8")
        (county_dir / "sources" / "assessor" / "prepare" / "handler.js").symlink_to(outside)
        errs = validate_county_layout(root, "AZ", "Pinal", schema)
        if not any(e.rule_id == "LAYOUT_PATH_SAFETY" for e in errs):
            failures.append(f"escaping symlink should fail LAYOUT_PATH_SAFETY, got: {errs}")
        (county_dir / "sources" / "assessor" / "prepare" / "handler.js").unlink()
        (county_dir / "sources" / "assessor" / "prepare" / "handler.js").write_text(
            "export async function fetch() {}\n", encoding="utf-8"
        )

        # 5. Referenced assembler required when dataset.assemble is set.
        asm_county = root / "states" / "FL" / "Hillsborough"
        (asm_county / "sources" / "assessor_roll" / "prepare").mkdir(parents=True)
        (asm_county / "sources" / "tax_collector" / "prepare").mkdir(parents=True)
        (asm_county / "sources" / "clerk_mortgages" / "prepare").mkdir(parents=True)
        (asm_county / "transforms" / "county").mkdir(parents=True)
        (asm_county / "transforms" / "tax").mkdir(parents=True)
        (asm_county / "transforms" / "mortgage").mkdir(parents=True)
        (asm_county / "manifest.yaml").write_text(
            (VALID_DIR / "multi-source-assembly.yaml").read_text(encoding="utf-8"),
            encoding="utf-8",
        )
        for rel in [
            "sources/assessor_roll/prepare/handler.js",
            "sources/tax_collector/prepare/handler.js",
            "sources/clerk_mortgages/prepare/handler.js",
            "transforms/county/handler.js",
            "transforms/tax/handler.js",
            "transforms/mortgage/handler.js",
        ]:
            (asm_county / rel).write_text("export async function handler() {}\n", encoding="utf-8")
        errs = validate_county_layout(root, "FL", "Hillsborough", schema)
        if not any(e.rule_id == "LAYOUT_HANDLER_FILES" for e in errs):
            failures.append(f"missing assembler handler should fail LAYOUT_HANDLER_FILES, got: {errs}")

        (asm_county / "assemblers" / "by_parcel").mkdir(parents=True)
        (asm_county / "assemblers" / "by_parcel" / "handler.js").write_text(
            "export async function assemble() {}\n", encoding="utf-8"
        )
        errs = validate_county_layout(root, "FL", "Hillsborough", schema)
        if errs:
            failures.append(f"complete assembler layout unexpectedly failed: {errs}")

        # 6. Invalid state or county directory segments fail LAYOUT_PATH_SAFETY.
        for bad_state, bad_county in [("az", "Pinal"), ("..", "Pinal"), ("AZ", "../Pinal"), ("AZ", "San Diego")]:
            errs = validate_county_layout(root, bad_state, bad_county, schema)
            if not any(e.rule_id == "LAYOUT_PATH_SAFETY" for e in errs):
                failures.append(
                    f"bad segment ({bad_state!r}, {bad_county!r}) should fail LAYOUT_PATH_SAFETY, got: {errs}"
                )

    return failures


def run_edge_case_tests(schema: dict[str, Any], jsonschema_validator: Any) -> list[str]:
    failures: list[str] = []
    base = (VALID_DIR / "minimal-direct.yaml").read_text(encoding="utf-8")

    cases: list[tuple[str, str, str]] = [
        ("boolean-version", base.replace("version: 1", "version: true", 1), "SCHEMA_VERSION"),
        ("uppercase-host", base.replace("assessor.example.org", "Assessor.Example.Org", 1), "SCHEMA_SOURCE_HOST"),
        ("host-with-port", base.replace("assessor.example.org", "assessor.example.org:443", 1), "SCHEMA_SOURCE_HOST"),
        ("host-with-path", base.replace("assessor.example.org", "assessor.example.org/search", 1), "SCHEMA_SOURCE_HOST"),
        ("host-ip-address", base.replace("assessor.example.org", "127.0.0.1", 1), "SCHEMA_SOURCE_HOST"),
        (
            "host-trailing-newline",
            base.replace("assessor.example.org", '"assessor.example.org\\n"', 1),
            "SCHEMA_SOURCE_HOST",
        ),
        (
            "id-leading-digit",
            base.replace("assessor:", "1assessor:").replace("[assessor]", "[1assessor]"),
            "SCHEMA_LOGICAL_ID",
        ),
        (
            "id-trailing-newline",
            base.replace("assessor:", '"assessor\\n":').replace("[assessor]", '["assessor\\n"]'),
            "SCHEMA_LOGICAL_ID",
        ),
        (
            "publication-double-space",
            base.replace("County:", '"Sales  History":'),
            "SCHEMA_PUBLICATION_GROUP",
        ),
        (
            "publication-too-long",
            base.replace("County:", '"' + ("A" * 65) + '":'),
            "SCHEMA_PUBLICATION_GROUP",
        ),
        (
            "empty-sources",
            "version: 1\nsources: {}\ndatasets:\n  parcels: {sources: [a]}\ntransforms:\n  p: {dataset: parcels}\npublications:\n  County: [p]\n",
            "SCHEMA_REQUIRED_SECTIONS",
        ),
        (
            "multi-document-yaml",
            base + "\n---\nversion: 1\n",
            "YAML_SYNTAX",
        ),
    ]

    for name, text, expected_rule in cases:
        _, errs = validate_manifest_text(text, schema, jsonschema_validator)
        if not any(e.rule_id == expected_rule for e in errs):
            failures.append(f"[edge:{name}] expected {expected_rule}, got {errs}")

    # Valid boundary: 64-character logical ID and YAML 1.2 unquoted `on` logical ID must pass.
    id64 = "a" + "b" * 63
    ok64 = base.replace("assessor:", f"{id64}:").replace("[assessor]", f"[{id64}]")
    _, errs64 = validate_manifest_text(ok64, schema, jsonschema_validator)
    if errs64:
        failures.append(f"[edge:id-64-chars] expected valid, got {errs64}")

    ok_on = base.replace("assessor:", "on:").replace("[assessor]", "[on]")
    _, errs_on = validate_manifest_text(ok_on, schema, jsonschema_validator)
    if errs_on:
        failures.append(f"[edge:yaml12-on-id] expected valid, got {errs_on}")

    return failures


def main() -> int:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))

    # Optional cross-check with python jsonschema if installed in environment.
    jsonschema_validator = None
    try:
        import jsonschema  # type: ignore

        jsonschema.Draft202012Validator.check_schema(schema)
        jsonschema_validator = jsonschema.Draft202012Validator(schema)
    except ImportError:
        pass

    failures: list[str] = []

    # 1. Schema self-checks
    schema_self_failures = check_schema_self(schema)
    failures.extend(f"[schema] {msg}" for msg in schema_self_failures)

    # 2. Valid examples
    valid_files = sorted(VALID_DIR.glob("*.yaml"))
    if not valid_files:
        failures.append("No valid example files found")
    for path in valid_files:
        parsed, errs = validate_manifest_text(path.read_text(encoding="utf-8"), schema, jsonschema_validator)
        if errs or parsed is None:
            failures.append(f"[valid:{path.name}] unexpected errors: {errs}")

    # Verify pruned --plan subgraphs stay schema- and semantically valid.
    indep_manifest, indep_errs = validate_manifest_text(
        (VALID_DIR / "independent-feeds.yaml").read_text(encoding="utf-8"), schema, jsonschema_validator
    )
    if indep_manifest and not indep_errs:
        for selection in [["Property Improvement"], ["County", "Tax"]]:
            subgraph = prune_plan(indep_manifest, selection)
            sub_schema_errs = validate_against_schema(subgraph, schema, schema, "$")
            sub_sem_errs = validate_semantics(subgraph) if not sub_schema_errs else []
            if sub_schema_errs or sub_sem_errs:
                failures.append(
                    f"[plan-subgraph:{selection}] invalid pruned plan: {sub_schema_errs + sub_sem_errs}"
                )

    # 3. Invalid examples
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
        _, errs = validate_manifest_text(text, schema, jsonschema_validator)
        if not errs:
            failures.append(f"[invalid:{path.name}] expected {expected_rule}, but passed validation")
        elif not any(e.rule_id == expected_rule for e in errs):
            got = [e.rule_id for e in errs]
            failures.append(f"[invalid:{path.name}] expected {expected_rule}, got {got} ({errs})")

    # Edge-case boundary checks
    edge_failures = run_edge_case_tests(schema, jsonschema_validator)
    failures.extend(edge_failures)

    # 4. Layout and path-safety checks
    layout_failures = run_layout_tests(schema)
    failures.extend(f"[layout] {msg}" for msg in layout_failures)

    if failures:
        sys.stderr.write("Manifest v1 verification FAILED:\n")
        for item in failures:
            sys.stderr.write(f"  - {item}\n")
        return 1

    print(
        f"Manifest v1 verification PASSED: schema OK, "
        f"{len(valid_files)} valid examples OK, "
        f"{len(invalid_files)} invalid examples rejected with expected rules, "
        f"edge cases & pruned plan subgraphs OK, layout & path-safety fixtures OK."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
