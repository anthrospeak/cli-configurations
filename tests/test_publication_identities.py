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

    def test_repository_county_and_mortgage_publications_declare_identities(self) -> None:
        states_dir = REPO_ROOT / "states"
        # NY/Nassau fans two independent sources (data.ny.gov rolls + nysgeohub centroids)
        # into County for the same parcel_identifier with differing facts, so it cannot key
        # County on parcel_identifier.
        overlapping_county_groups = {"NY/Nassau"}

        manifests = sorted(states_dir.glob("*/*/manifest.yaml"))
        self.assertGreater(len(manifests), 0)

        for manifest_path in manifests:
            county = f"{manifest_path.parent.parent.name}/{manifest_path.parent.name}"
            parsed, errs = V1.validate_manifest_text(
                manifest_path.read_text(encoding="utf-8"), self.validator
            )
            self.assertEqual(errs, [], f"{county}: unexpected manifest errors: {errs}")
            assert parsed is not None
            publications = parsed["publications"]
            identities = parsed.get("publication_identities", {})

            if "County" in publications:
                if county in overlapping_county_groups:
                    self.assertNotIn("County", identities, f"{county}: overlapping County must omit identity")
                else:
                    self.assertEqual(
                        identities.get("County"),
                        ["parcel_identifier"],
                        f"{county}: County must declare [parcel_identifier]",
                    )

            if "Mortgage" in publications:
                self.assertEqual(
                    identities.get("Mortgage"),
                    ["loan_identifier"],
                    f"{county}: Mortgage must declare [loan_identifier]",
                )

    def test_repository_publication_identities_match_transform_outputs_and_plans(self) -> None:
        states_dir = REPO_ROOT / "states"
        manifests = sorted(states_dir.glob("*/*/manifest.yaml"))
        self.assertGreater(len(manifests), 0)

        # Full multi-year historical Tax sources verified safe for parcel_identifier replacement
        # per docs/manifest-v1-contract.md section 5.5 (excludes single-year, rolling-window,
        # and overlapping multi-transform Tax groups).
        historical_tax_counties = {
            "AL/Jefferson",
            "AZ/Pima",
            "CA/Los_Angeles",
            "CA/Riverside",
            "CA/San_Bernardino",
            "FL/Orange",
            "FL/Osceola",
            "FL/Pasco",
            "FL/Pinellas",
            "GA/Clayton",
            "GA/Forsyth",
            "NM/Dona_Ana",
            "NY/Dutchess",
            "NY/Erie",
            "NY/Onondaga",
            "NY/Orange",
            "NY/Rockland",
            "NY/Westchester",
            "PA/Berks",
            "TN/Davidson",
            "TX/Montgomery",
        }

        # Full multi-sale parcel transfer histories verified safe for parcel_identifier replacement
        # (excludes latest-sale-only and fixed-slot rolling-window Sales History sources).
        historical_sales_counties = {
            "AL/Jefferson",
            "CA/Los_Angeles",
            "CA/Riverside",
            "CA/San_Bernardino",
            "CO/Adams",
            "CO/El_Paso",
            "FL/Lake",
            "FL/Orange",
            "FL/Osceola",
            "FL/Pasco",
            "FL/Pinellas",
            "FL/Polk",
            "GA/Clayton",
            "NC/Guilford",
            "SC/Richland",
            "SC/York",
            "TN/Davidson",
            "TX/Montgomery",
            "TX/Williamson",
        }

        # Property Improvement counties whose sources cannot safely guarantee unique/non-null
        # entity identities (duplicate permit numbers, FID/GLOBALID-keyed without permit uniqueness,
        # or optional parcel on multi-parcel permits).
        omitted_permit_counties = {
            "CA/Alameda",
            "CA/San_Bernardino",
            "FL/Polk",
            "TN/Davidson",
        }

        for manifest_path in manifests:
            county = f"{manifest_path.parent.parent.name}/{manifest_path.parent.name}"
            parsed, errs = V1.validate_manifest_text(
                manifest_path.read_text(encoding="utf-8"), self.validator
            )
            self.assertEqual(errs, [], f"{county}: unexpected manifest errors: {errs}")
            assert parsed is not None
            publications = parsed["publications"]
            identities = parsed.get("publication_identities", {})

            if "Tax" in publications:
                if county in historical_tax_counties:
                    self.assertEqual(
                        identities.get("Tax"),
                        ["parcel_identifier"],
                        f"{county}: historical Tax must declare [parcel_identifier]",
                    )
                else:
                    self.assertNotIn(
                        "Tax",
                        identities,
                        f"{county}: single-year/rolling-window/overlapping Tax must omit identity",
                    )

            if "Sales History" in publications:
                if county in historical_sales_counties:
                    self.assertEqual(
                        identities.get("Sales History"),
                        ["parcel_identifier"],
                        f"{county}: historical Sales History must declare [parcel_identifier]",
                    )
                else:
                    self.assertNotIn(
                        "Sales History",
                        identities,
                        f"{county}: latest-sale-only/rolling-window Sales History must omit identity",
                    )

            if "Property Improvement" in publications:
                if county in omitted_permit_counties:
                    self.assertNotIn(
                        "Property Improvement",
                        identities,
                        f"{county}: ambiguous Property Improvement must omit identity",
                    )
                else:
                    fields = identities.get("Property Improvement")
                    self.assertIsInstance(
                        fields,
                        list,
                        f"{county}: Property Improvement must declare publication_identities",
                    )
                    self.assertIn(
                        "permit_number",
                        fields,
                        f"{county}: Property Improvement identity must include permit_number",
                    )

            # Verify every declared identity field is actually emitted as an object property
            # in every transform feeding that publication group, and every pruned per-group plan
            # validates cleanly.
            for group, transform_ids in publications.items():
                plan = V1.prune_plan(parsed, [group])
                _, plan_errs = V1.validate_manifest_data(plan, self.validator)
                self.assertEqual(plan_errs, [], f"{county} [{group}]: invalid pruned plan: {plan_errs}")
                if group in identities:
                    self.assertEqual(plan.get("publication_identities"), {group: identities[group]})
                    for tid in transform_ids:
                        handler = manifest_path.parent / "transforms" / tid / "handler.js"
                        code = handler.read_text(encoding="utf-8")
                        for field in identities[group]:
                            emitted = re.search(
                                rf"\b{re.escape(field)}\s*(?::|,|\}})",
                                code,
                            )
                            self.assertIsNotNone(
                                emitted,
                                f"{county} [{group}] transform '{tid}' does not emit identity field '{field}'",
                            )
                else:
                    self.assertNotIn("publication_identities", plan)


if __name__ == "__main__":
    unittest.main()
