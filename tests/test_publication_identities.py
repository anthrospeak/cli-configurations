#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "PyYAML>=6.0,<7",
#   "jsonschema>=4.18,<5",
# ]
# ///
"""Behavior tests for Manifest v1 publication_identities validation and plan selection."""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parent.parent
VERIFY_SCRIPT = REPO_ROOT / "scripts" / "verify-manifest-v1.py"


def _load_verify_module():
    module_name = "verify_manifest_v1"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, VERIFY_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


V1 = _load_verify_module()


def _make_validator():
    schema = json.loads(V1.SCHEMA_PATH.read_text(encoding="utf-8"))
    return V1.Draft202012Validator(schema)


BASE_MANIFEST = """\
version: 1
sources:
  assessor:
    mode: direct
    host: assessor.example.org
datasets:
  parcels:
    sources: [assessor]
transforms:
  county:
    dataset: parcels
  tax:
    dataset: parcels
  sales:
    dataset: parcels
publications:
  County: [county]
  Tax: [tax]
  Sales History: [sales]
"""


class PublicationIdentitiesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.validator = _make_validator()

    def _assert_rejected_with(self, text: str, expected_rule: str, label: str) -> None:
        parsed, errs = V1.validate_manifest_text(text, self.validator)
        self.assertIsNone(parsed, f"{label}: unexpectedly accepted")
        self.assertTrue(errs, f"{label}: expected errors")
        self.assertTrue(
            all(e.rule_id == expected_rule for e in errs),
            f"{label}: expected only {expected_rule}, got {errs}",
        )

    def test_accepts_valid_publication_identities_and_preserves_order(self) -> None:
        # Legacy Manifest v1 without publication_identities remains valid.
        parsed_legacy, errs_legacy = V1.validate_manifest_text(BASE_MANIFEST, self.validator)
        self.assertEqual(errs_legacy, [])
        assert parsed_legacy is not None
        self.assertNotIn("publication_identities", parsed_legacy)

        # Valid publication_identities: partial group coverage, space-separated group,
        # ordered composite fields, case-sensitive distinct names, 1-char and 128-char ASCII.
        max_len_field = "F" * 128
        manifest_text = (
            BASE_MANIFEST
            + "publication_identities:\n"
            + '  County: [parcel_id, Parcel_ID, _, "0"]\n'
            + f"  Sales History: [sale_date, parcel_identifier, {max_len_field}]\n"
        )
        parsed, errs = V1.validate_manifest_text(manifest_text, self.validator)
        self.assertEqual(errs, [])
        assert parsed is not None
        self.assertEqual(
            parsed["publication_identities"],
            {
                "County": ["parcel_id", "Parcel_ID", "_", "0"],
                "Sales History": ["sale_date", "parcel_identifier", max_len_field],
            },
        )

    def test_rejects_empty_map_and_bad_container_types_for_publication_identities(self) -> None:
        bad_maps = [
            ("empty-map", "publication_identities: {}\n"),
            ("null-map", "publication_identities: null\n"),
            ("list-map", "publication_identities: [parcel_identifier]\n"),
            ("string-map", 'publication_identities: "County"\n'),
            ("int-map", "publication_identities: 1\n"),
            ("bool-map", "publication_identities: true\n"),
        ]
        for label, snippet in bad_maps:
            with self.subTest(label=label):
                self._assert_rejected_with(BASE_MANIFEST + snippet, "SCHEMA_PUBLICATION_IDENTITIES", label)

        bad_keys = [
            ("underscore-group", "publication_identities:\n  Sales_History: [parcel_identifier]\n"),
            ("reserved-seed", "publication_identities:\n  Seed: [parcel_identifier]\n"),
            ("reserved-seed-lower", "publication_identities:\n  seed: [parcel_identifier]\n"),
            ("double-space-group", 'publication_identities:\n  "Sales  History": [parcel_identifier]\n'),
            ("trailing-newline-group", 'publication_identities:\n  "County\\n": [parcel_identifier]\n'),
        ]
        for label, snippet in bad_keys:
            with self.subTest(label=label):
                self._assert_rejected_with(BASE_MANIFEST + snippet, "SCHEMA_PUBLICATION_GROUP", label)

    def test_rejects_empty_duplicate_and_non_array_identity_lists(self) -> None:
        cases = [
            ("empty-list", "publication_identities:\n  County: []\n"),
            ("duplicate-field", "publication_identities:\n  County: [parcel_identifier, parcel_identifier]\n"),
            ("string-value", "publication_identities:\n  County: parcel_identifier\n"),
            ("null-value", "publication_identities:\n  County: null\n"),
            ("object-value", "publication_identities:\n  County: {field: parcel_identifier}\n"),
        ]
        for label, snippet in cases:
            with self.subTest(label=label):
                self._assert_rejected_with(BASE_MANIFEST + snippet, "SCHEMA_UNIQUE_LISTS", label)

    def test_numeric_field_names_require_quotes(self) -> None:
        for value in ("0x10", "0o7", "1e5"):
            with self.subTest(value=value):
                body = BASE_MANIFEST + "publication_identities:\n  County: "
                self._assert_rejected_with(body + f"[{value}]\n", "YAML_SYNTAX", value)
                parsed, errors = V1.validate_manifest_text(body + f'["{value}"]\n', self.validator)
                self.assertEqual(errors, [])
                self.assertEqual(parsed["publication_identities"]["County"], [value])

    def test_rejects_invalid_identity_field_names_and_item_types(self) -> None:
        cases = [
            ("empty-string", 'publication_identities:\n  County: [""]\n'),
            ("too-long-129", f'publication_identities:\n  County: ["{"a" * 129}"]\n'),
            ("hyphen", "publication_identities:\n  County: [parcel-identifier]\n"),
            ("space", 'publication_identities:\n  County: ["parcel identifier"]\n'),
            ("dot", "publication_identities:\n  County: [parcel.identifier]\n"),
            ("slash", 'publication_identities:\n  County: ["parcel/id"]\n'),
            ("trailing-lf", 'publication_identities:\n  County: ["parcel_id\\n"]\n'),
            ("trailing-cr", 'publication_identities:\n  County: ["parcel_id\\r"]\n'),
            ("non-ascii", 'publication_identities:\n  County: ["café"]\n'),
            ("int-item", "publication_identities:\n  County: [123]\n"),
            ("zero-int-item", "publication_identities:\n  County: [0]\n"),
            ("bool-item", "publication_identities:\n  County: [true]\n"),
            ("null-item", "publication_identities:\n  County: [null]\n"),
            ("object-item", "publication_identities:\n  County: [{}]\n"),
            ("array-item", "publication_identities:\n  County: [[parcel_id]]\n"),
        ]
        for label, snippet in cases:
            with self.subTest(label=label):
                self._assert_rejected_with(BASE_MANIFEST + snippet, "SCHEMA_IDENTITY_FIELD", label)

    def test_rejects_orphan_groups_case_drift_and_duplicate_yaml_keys(self) -> None:
        semantic_cases = [
            ("orphan-group", "publication_identities:\n  Mortgage: [instrument_number]\n"),
            ("case-mismatch-single", "publication_identities:\n  county: [parcel_identifier]\n"),
            ("case-mismatch-spaced", "publication_identities:\n  sales history: [parcel_identifier]\n"),
            (
                "exact-plus-case-duplicate",
                "publication_identities:\n  County: [parcel_identifier]\n  county: [parcel_identifier]\n",
            ),
        ]
        for label, snippet in semantic_cases:
            with self.subTest(label=label):
                self._assert_rejected_with(
                    BASE_MANIFEST + snippet, "SEMANTIC_UNKNOWN_PUBLICATION_GROUP", label
                )

        dup_yaml = (
            BASE_MANIFEST
            + "publication_identities:\n"
            + "  County: [parcel_identifier]\n"
            + "  County: [alt_id]\n"
        )
        self._assert_rejected_with(dup_yaml, "YAML_SYNTAX", "duplicate-yaml-key")

    def test_prune_plan_filters_publication_identities_and_preserves_old_plans(self) -> None:
        # 1. Old manifest without publication_identities preserves exact legacy plan shape.
        legacy_manifest, errs = V1.validate_manifest_text(BASE_MANIFEST, self.validator)
        self.assertEqual(errs, [])
        assert legacy_manifest is not None
        legacy_plan = V1.prune_plan(legacy_manifest, ["County"])
        self.assertEqual(
            set(legacy_plan.keys()),
            {"version", "sources", "datasets", "transforms", "publications"},
        )
        self.assertNotIn("publication_identities", legacy_plan)
        _, plan_errs = V1.validate_manifest_data(legacy_plan, self.validator)
        self.assertEqual(plan_errs, [])

        # 2. Manifest with partial publication_identities.
        manifest_text = (
            BASE_MANIFEST
            + "publication_identities:\n"
            + "  County: [parcel_identifier]\n"
            + "  Sales History: [sale_date, parcel_identifier]\n"
        )
        manifest, errs = V1.validate_manifest_text(manifest_text, self.validator)
        self.assertEqual(errs, [])
        assert manifest is not None

        # Selected groups include one with identity and one without -> only matching entry included.
        mixed_plan = V1.prune_plan(manifest, ["County", "Tax"])
        self.assertEqual(mixed_plan.get("publication_identities"), {"County": ["parcel_identifier"]})
        _, plan_errs = V1.validate_manifest_data(mixed_plan, self.validator)
        self.assertEqual(plan_errs, [])

        # Selected group has no identity entry -> omit publication_identities field completely.
        unmatched_plan = V1.prune_plan(manifest, ["Tax"])
        self.assertNotIn("publication_identities", unmatched_plan)
        _, plan_errs = V1.validate_manifest_data(unmatched_plan, self.validator)
        self.assertEqual(plan_errs, [])

        # Order preserved, list copied (no aliasing), and normalized CLI group names resolve to exact label.
        sales_plan = V1.prune_plan(manifest, ["sales_history"])
        self.assertEqual(sales_plan["publications"], {"Sales History": ["sales"]})
        self.assertEqual(
            sales_plan.get("publication_identities"),
            {"Sales History": ["sale_date", "parcel_identifier"]},
        )
        sales_plan["publication_identities"]["Sales History"].append("mutated")
        self.assertEqual(
            manifest["publication_identities"]["Sales History"],
            ["sale_date", "parcel_identifier"],
        )
        _, plan_errs = V1.validate_manifest_data(V1.prune_plan(manifest, ["Sales History"]), self.validator)
        self.assertEqual(plan_errs, [])

        for bad_selector in ("Nonexistent", "Sales__History", "County\n", "  County  "):
            with self.subTest(bad_selector=bad_selector), self.assertRaises(KeyError):
                V1.prune_plan(manifest, [bad_selector])

    def test_repository_manifests_declare_valid_emitted_identities(self) -> None:
        # CT/Capitol emits town-scoped Parcel_ID ?? CAMA_Link (non-unique across towns/condos);
        # NY/Nassau fans two independent sources into County with differing facts per parcel.
        omitted_county_groups = {"CT/Capitol", "NY/Nassau"}

        manifests = sorted((REPO_ROOT / "states").glob("*/*/manifest.yaml"))
        self.assertGreater(len(manifests), 0)

        for manifest_path in manifests:
            county = f"{manifest_path.parent.parent.name}/{manifest_path.parent.name}"
            parsed = V1.load_yaml_strict(manifest_path.read_text(encoding="utf-8"))
            publications = parsed["publications"]
            identities = parsed.get("publication_identities", {})

            if "County" in publications:
                expected = None if county in omitted_county_groups else ["parcel_identifier"]
                self.assertEqual(identities.get("County"), expected, f"{county} [County]")

            if "Mortgage" in publications:
                # FL/Pinellas lists Legistar agenda attachments keyed by attachment ID, not
                # instrument number, so one recorded mortgage can appear on multiple matters.
                expected = None if county == "FL/Pinellas" else ["loan_identifier"]
                self.assertEqual(identities.get("Mortgage"), expected, f"{county} [Mortgage]")

            for group, fields in identities.items():
                for tid in publications[group]:
                    code = (manifest_path.parent / "transforms" / tid / "handler.js").read_text(
                        encoding="utf-8"
                    )
                    code = re.sub(r"//[^\n]*", "", code)
                    for field in fields:
                        self.assertRegex(
                            code,
                            rf"(?<![.\w'\"]){re.escape(field)}\s*[:,}}]",
                            f"{county} [{group}] transform '{tid}' does not emit '{field}'",
                        )


class PublicationPriorityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.validator = _make_validator()
        cls.example = (V1.VALID_DIR / "publication-priority.yaml").read_text(encoding="utf-8")

    def test_shared_host_requires_disjoint_exact_request_paths(self) -> None:
        body = self.example.replace("hosts: [search.example.org]", "hosts: [search.example.org]\n      path: /detail")
        body = body.replace("hosts: [downloads.example.org, assets.example.org]", "hosts: [search.example.org]\n      path: /dal/download")
        manifest, errors = V1.validate_manifest_text(body, self.validator)
        self.assertEqual(errors, [])
        self.assertEqual(V1.prune_plan(manifest, ["County"])["publication_priority"]["County"][0]["path"], "/detail")
        for alt in ["", "path: /dal/download", "path: /../detail", "path: /detail?x", "path: //detail"]:
            with self.subTest(alt=alt):
                _, errors = V1.validate_manifest_text(body.replace("path: /detail", alt), self.validator)
                self.assertTrue(errors)

    def test_plan_keeps_selected_priority_independent_of_publication_order(self) -> None:
        manifest, errors = V1.validate_manifest_text(self.example, self.validator)
        self.assertEqual(errors, [])
        plan = V1.prune_plan(manifest, ["county"])
        self.assertEqual(plan["publications"]["County"], ["summary", "detail"])
        ranked = plan["publication_priority"]["County"]
        self.assertEqual([row["transform"] for row in ranked], ["detail", "summary"])
        self.assertEqual(V1.validate_manifest_data(plan, self.validator)[1], [])
        ranked[0]["hosts"].clear()
        self.assertEqual(manifest["publication_priority"]["County"][0]["hosts"], ["search.example.org"])
        self.assertNotIn("publication_priority", V1.prune_plan(manifest, ["sales_history"]))

    def test_priority_requires_exact_group_and_complete_ranking(self) -> None:
        for group in ("county", "Tax", "Sales_History", "Seed"):
            with self.subTest(group=group):
                text = self.example.replace("  County:\n", f"  {group}:\n")
                _, errors = V1.validate_manifest_text(text, self.validator)
                self.assertIn(errors[0].rule_id, {"SEMANTIC_UNKNOWN_PUBLICATION_GROUP", "SCHEMA_PUBLICATION_GROUP"})
        for producer in ("summary", "sales", "unknown"):
            with self.subTest(producer=producer):
                text = self.example.replace("transform: detail", f"transform: {producer}")
                _, errors = V1.validate_manifest_text(text, self.validator)
                self.assertEqual([err.rule_id for err in errors], ["SEMANTIC_PRIORITY_TRANSFORMS"])

    def test_priority_is_optional_and_scoped_to_each_group(self) -> None:
        body, rules = self.example.split("publication_priority:\n")
        manifest, errors = V1.validate_manifest_text(body, self.validator)
        self.assertEqual(errors, [])
        self.assertNotIn("publication_priority", V1.prune_plan(manifest, ["County"]))
        # The same hosts can distinguish the two flows for another group.
        body = body.replace("  sales: {dataset: parcels}", "  sales: {dataset: parcels}\n  transfers: {dataset: roll}")
        body = body.replace("Sales History: [sales]", "Sales History: [sales, transfers]")
        more = rules.replace("County:", "Sales History:").replace("detail", "sales").replace("summary", "transfers")
        text = body + "  Sales History: [parcel_identifier]\npublication_priority:\n" + rules + more
        manifest, errors = V1.validate_manifest_text(text, self.validator)
        self.assertEqual(errors, [])
        selected = V1.prune_plan(manifest, ["sales_history"])
        self.assertEqual(list(selected["publication_priority"]), ["Sales History"])
        self.assertEqual(V1.validate_manifest_data(selected, self.validator)[1], [])

    def test_rejects_invalid_priority_shapes_and_hosts(self) -> None:
        body = self.example.split("publication_priority:\n")[0]
        for value in ("{}", "null", "[]", "{County: []}", "{County: [{transform: detail, hosts: [a.org]}]}"):
            with self.subTest(value=value):
                _, errors = V1.validate_manifest_text(body + "publication_priority: " + value, self.validator)
                self.assertEqual(errors[0].rule_id, "SCHEMA_PUBLICATION_PRIORITY")
        for hosts in ("[]", "[a.org, a.org]", "[a.org:443]", "[A.org]", "[https://a.org]", "[a.org/path]",
                      "[a.org]\n      rank: 1", '["a.org\\n"]', "search.example.org"):
            with self.subTest(hosts=hosts):
                text = self.example.replace("[search.example.org]", hosts)
                _, errors = V1.validate_manifest_text(text, self.validator)
                self.assertEqual(errors[0].rule_id, "SCHEMA_PUBLICATION_PRIORITY")


if __name__ == "__main__":
    unittest.main()
