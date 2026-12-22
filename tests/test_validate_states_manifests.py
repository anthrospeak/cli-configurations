#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "PyYAML>=6.0,<7",
#   "jsonschema>=4.18,<5",
# ]
# ///
"""Unit and CLI integration tests for scripts/validate-states-manifests.py."""

from __future__ import annotations

import importlib.util
import io
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parent.parent
VALID_EXAMPLES = REPO_ROOT / "examples" / "manifest-v1" / "valid"
VALIDATE_SCRIPT = REPO_ROOT / "scripts" / "validate-states-manifests.py"


def _load_validator_module():
    module_name = "validate_states_manifests"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, VALIDATE_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


MOD = _load_validator_module()


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _scaffold_minimal_direct(root: Path, state: str = "AZ", county: str = "Pinal") -> Path:
    county_dir = root / "states" / state / county
    _write(
        county_dir / "manifest.yaml",
        (VALID_EXAMPLES / "minimal-direct.yaml").read_text(encoding="utf-8"),
    )
    _write(county_dir / "sources/assessor/prepare/handler.js", "export async function fetch() {}\n")
    _write(county_dir / "transforms/property/handler.js", "export async function handler() {}\n")
    _write(county_dir / "transforms/taxes/handler.js", "export async function handler() {}\n")
    return county_dir


def _run_cli_inproc(repo_root: Path) -> tuple[int, str, str]:
    out = io.StringIO()
    err = io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        rc = MOD.main(["--repo-root", str(repo_root)])
    return rc, out.getvalue(), err.getvalue()


class ValidateStatesManifestsTests(unittest.TestCase):
    def test_current_repository_states_tree_passes(self) -> None:
        rc, stdout, stderr = _run_cli_inproc(REPO_ROOT)
        self.assertEqual(rc, 0, f"Unexpected failure on current repo:\n{stderr}")
        self.assertEqual(stderr, "")
        self.assertIn("States manifest validation PASSED:", stdout)

        report = MOD.validate_states_repository(REPO_ROOT)
        self.assertEqual(report.issues, [])
        self.assertGreaterEqual(report.manifest_counties, 0)
        self.assertGreaterEqual(report.legacy_only_counties, 0)
        self.assertGreaterEqual(report.coexisting_counties, 0)
        self.assertLessEqual(report.coexisting_counties, report.manifest_counties)

    def test_county_adoption_and_all_manifest_repo_states_pass(self) -> None:
        """Validator and test invariants work for legacy-only, mixed adoption, and manifest-only states/."""
        with tempfile.TemporaryDirectory(prefix="states-adoption-") as tmp:
            root = Path(tmp)

            # 1. Legacy-only states tree.
            _write(
                root / "states/AZ/Pinal/County/app1.pinal.gov/prepare/handler.js",
                "export async function fetch() {}\n",
            )
            _write(
                root / "states/TX/Denton/County/dentoncad.com/prepare/handler.js",
                "export async function fetch() {}\n",
            )
            report = MOD.validate_states_repository(root)
            self.assertEqual(report.issues, [])
            self.assertEqual(report.manifest_counties, 0)
            self.assertEqual(report.coexisting_counties, 0)
            self.assertEqual(report.legacy_only_counties, 2)

            # 2. First county migrates to Manifest v1 while coexisting with legacy.
            _scaffold_minimal_direct(root, "AZ", "Pinal")
            report = MOD.validate_states_repository(root)
            self.assertEqual(report.issues, [])
            self.assertEqual(report.manifest_counties, 1)
            self.assertEqual(report.coexisting_counties, 1)
            self.assertEqual(report.legacy_only_counties, 1)

            # 3. All counties migrated with zero legacy-only counties remaining.
            _scaffold_minimal_direct(root, "TX", "Denton")
            for legacy_file in (
                root / "states/AZ/Pinal/County/app1.pinal.gov/prepare/handler.js",
                root / "states/TX/Denton/County/dentoncad.com/prepare/handler.js",
            ):
                legacy_file.unlink()
            for legacy_dir in (
                root / "states/AZ/Pinal/County/app1.pinal.gov/prepare",
                root / "states/AZ/Pinal/County/app1.pinal.gov",
                root / "states/AZ/Pinal/County",
                root / "states/TX/Denton/County/dentoncad.com/prepare",
                root / "states/TX/Denton/County/dentoncad.com",
                root / "states/TX/Denton/County",
            ):
                legacy_dir.rmdir()
            report = MOD.validate_states_repository(root)
            self.assertEqual(report.issues, [])
            self.assertEqual(report.manifest_counties, 2)
            self.assertEqual(report.coexisting_counties, 0)
            self.assertEqual(report.legacy_only_counties, 0)

    def test_valid_manifest_coexistence_and_all_example_patterns(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-valid-") as tmp:
            root = Path(tmp)

            # 1. Legacy-only county with standard groups + additional real group folder.
            _write(
                root / "states/TX/Denton/County/dentoncad.com/prepare/handler.js",
                "export async function fetch() {}\n",
            )
            _write(
                root / "states/TX/Denton/Mortgage/denton.tx.publicsearch.us/prepare/params.json",
                '{"pageSize": 50}\n',
            )
            _write(
                root / "states/TX/Denton/Sales_History/dentoncad.com/transform/handler.js",
                "export async function handler() {}\n",
            )
            _write(
                root / "states/TX/Denton/Property_Improvement/aca.example.com/prepare/handler.js",
                "export async function list() {}\n",
            )
            _write(
                root / "states/TX/Denton/Tax/dentoncad.com/transform/handler.js",
                "export async function handler() {}\n",
            )
            _write(
                root / "states/TX/Denton/HOA/hoa.example.gov/prepare/handler.js",
                "export async function fetch() {}\n",
            )

            # 2. Shared direct page coexisting with legacy group folders + sidecar params.json.
            az = root / "states/AZ/Pinal"
            _write(
                az / "manifest.yaml",
                (VALID_EXAMPLES / "shared-direct-page.yaml").read_text(encoding="utf-8"),
            )
            _write(az / "sources/assessor/prepare/handler.js", "export async function fetch() {}\n")
            _write(az / "sources/assessor/prepare/params.json", "{}\n")
            for tid in ("county", "tax", "sales_history"):
                _write(az / f"transforms/{tid}/handler.js", "export async function handler() {}\n")
            _write(az / "County/app1.pinal.gov/prepare/handler.js", "export async function fetch() {}\n")
            _write(az / "Tax/app1.pinal.gov/transform/handler.js", "export async function handler() {}\n")
            _write(az / "Sales_History/app1.pinal.gov/transform/handler.js", "export async function handler() {}\n")

            # 3. Independent feeds fanning into one canonical publication.
            ca = root / "states/CA/Sacramento"
            _write(
                ca / "manifest.yaml",
                (VALID_EXAMPLES / "independent-feeds.yaml").read_text(encoding="utf-8"),
            )
            for sid in ("assessor", "permits_services1", "permits_services5"):
                _write(ca / f"sources/{sid}/prepare/handler.js", "export async function fetch() {}\n")
            for tid in ("county", "tax", "sales_history", "permits_s1", "permits_s5"):
                _write(ca / f"transforms/{tid}/handler.js", "export async function handler() {}\n")

            # 4. Multi-source offline assembly.
            fl = root / "states/FL/Hillsborough"
            _write(
                fl / "manifest.yaml",
                (VALID_EXAMPLES / "multi-source-assembly.yaml").read_text(encoding="utf-8"),
            )
            for sid in ("assessor_roll", "tax_collector", "clerk_mortgages"):
                _write(fl / f"sources/{sid}/prepare/handler.js", "export async function fetch() {}\n")
            for tid in ("county", "tax", "mortgage"):
                _write(fl / f"transforms/{tid}/handler.js", "export async function handler() {}\n")
            _write(fl / "assemblers/by_parcel/handler.js", "export async function assemble() {}\n")

            # 5. Bulk split assembly.
            bulk = root / "states/OH/Franklin"
            _write(
                bulk / "manifest.yaml",
                (VALID_EXAMPLES / "bulk-split-assembly.yaml").read_text(encoding="utf-8"),
            )
            _write(bulk / "sources/county_roll/prepare/handler.js", "export async function fetch() {}\n")
            _write(bulk / "assemblers/split_parcels/handler.js", "export async function assemble() {}\n")
            _write(bulk / "transforms/property/handler.js", "export async function handler() {}\n")
            _write(bulk / "transforms/taxes/handler.js", "export async function handler() {}\n")

            # 6. Manifest v1 with optional publication_identities.
            ident = root / "states/NC/Wake"
            _write(
                ident / "manifest.yaml",
                (VALID_EXAMPLES / "publication-identities.yaml").read_text(encoding="utf-8"),
            )
            _write(ident / "sources/assessor/prepare/handler.js", "export async function fetch() {}\n")
            for tid in ("county", "tax", "sales_history"):
                _write(ident / f"transforms/{tid}/handler.js", "export async function handler() {}\n")

            report = MOD.validate_states_repository(root)
            self.assertEqual(report.issues, [])
            self.assertEqual(report.manifest_counties, 5)
            self.assertEqual(report.coexisting_counties, 1)
            self.assertEqual(report.legacy_only_counties, 1)

            rc, stdout, stderr = _run_cli_inproc(root)
            self.assertEqual(rc, 0, stderr)
            self.assertIn("5 manifest counties (1 coexisting with legacy), 1 legacy-only counties", stdout)

    def test_untrusted_handler_code_is_never_executed(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-no-exec-") as tmp:
            root = Path(tmp)
            sentinel = root / "pwned.txt"
            county_dir = _scaffold_minimal_direct(root)
            _write(
                county_dir / "sources/assessor/prepare/handler.js",
                f'import fs from "node:fs"; fs.writeFileSync({str(sentinel)!r}, "executed"); process.exit(99);\n',
            )
            rc, _, stderr = _run_cli_inproc(root)
            self.assertEqual(rc, 0, stderr)
            self.assertFalse(sentinel.exists(), "handler.js must never be executed during validation")

    def test_invalid_manifest_schema_semantic_and_yaml_fail_with_location(self) -> None:
        cases = [
            (
                "schema-version",
                lambda text: text.replace("version: 1", "version: 2", 1),
                "SCHEMA_VERSION",
            ),
            (
                "semantic-unknown-source",
                lambda text: text.replace("sources: [assessor]", "sources: [missing_src]", 1),
                "SEMANTIC_UNKNOWN_SOURCE",
            ),
            (
                "duplicate-yaml-key",
                lambda text: text + "\nversion: 1\n",
                "YAML_SYNTAX",
            ),
            (
                "orphan-publication-identity",
                lambda text: text + "\npublication_identities:\n  Mortgage: [instrument_number]\n",
                "SEMANTIC_UNKNOWN_PUBLICATION_GROUP",
            ),
            (
                "invalid-publication-identity-field",
                lambda text: text + "\npublication_identities:\n  County: [parcel-id]\n",
                "SCHEMA_IDENTITY_FIELD",
            ),
        ]
        for label, mutate, expected_rule in cases:
            with self.subTest(label=label), tempfile.TemporaryDirectory(prefix="states-bad-manifest-") as tmp:
                root = Path(tmp)
                county_dir = _scaffold_minimal_direct(root)
                manifest_path = county_dir / "manifest.yaml"
                manifest_path.write_text(mutate(manifest_path.read_text(encoding="utf-8")), encoding="utf-8")

                rc, _, stderr = _run_cli_inproc(root)
                self.assertNotEqual(rc, 0)
                self.assertIn("states/AZ/Pinal/manifest.yaml", stderr)
                self.assertIn(expected_rule, stderr)

    def test_missing_or_empty_declared_handlers_fail_with_location(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-bad-handler-") as tmp:
            root = Path(tmp)
            county_dir = _scaffold_minimal_direct(root)

            # Empty transform handler.
            (county_dir / "transforms/taxes/handler.js").write_text("  \n\t\n", encoding="utf-8")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/transforms/taxes/handler.js", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)
            (county_dir / "transforms/taxes/handler.js").write_text("export async function handler() {}\n", encoding="utf-8")

            # Missing prepare handler.
            (county_dir / "sources/assessor/prepare/handler.js").unlink()
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/sources/assessor/prepare/handler.js", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)

            # Missing assembler handler when dataset.assemble is declared.
            fl = root / "states/FL/Hillsborough"
            _write(
                fl / "manifest.yaml",
                (VALID_EXAMPLES / "multi-source-assembly.yaml").read_text(encoding="utf-8"),
            )
            for rel in (
                "sources/assessor_roll/prepare/handler.js",
                "sources/tax_collector/prepare/handler.js",
                "sources/clerk_mortgages/prepare/handler.js",
                "transforms/county/handler.js",
                "transforms/tax/handler.js",
                "transforms/mortgage/handler.js",
            ):
                _write(fl / rel, "export async function handler() {}\n")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/FL/Hillsborough/assemblers/by_parcel/handler.js", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)

    def test_missing_manifest_under_new_paths_not_silently_skipped(self) -> None:
        for rel in (
            "states/AZ/Pinal/sources/assessor/prepare/handler.js",
            "states/AZ/Pinal/transforms/property/handler.js",
            "states/AZ/Pinal/assemblers/by_parcel/handler.js",
        ):
            with self.subTest(rel=rel), tempfile.TemporaryDirectory(prefix="states-missing-manifest-") as tmp:
                root = Path(tmp)
                _write(root / rel, "export async function handler() {}\n")
                # Even with coexisting legacy folder, missing manifest under new path must fail.
                _write(
                    root / "states/AZ/Pinal/County/app1.pinal.gov/prepare/handler.js",
                    "export async function fetch() {}\n",
                )
                rc, _, stderr = _run_cli_inproc(root)
                self.assertNotEqual(rc, 0)
                section = rel.split("/")[3]
                self.assertIn(f"states/AZ/Pinal/{section}", stderr)
                self.assertIn("REPO_MISSING_MANIFEST", stderr)

    def test_misplaced_manifests_not_silently_skipped(self) -> None:
        minimal = (VALID_EXAMPLES / "minimal-direct.yaml").read_text(encoding="utf-8")
        misplaced_paths = [
            "states/manifest.yaml",
            "states/AZ/manifest.yaml",
            "states/AZ/Pinal/manifest.yml",
            "states/AZ/Pinal/Manifest.yaml",
            "states/AZ/Pinal/County/manifest.yaml",
            "states/AZ/Pinal/sources/assessor/manifest.yaml",
        ]
        for rel in misplaced_paths:
            with self.subTest(rel=rel), tempfile.TemporaryDirectory(prefix="states-misplaced-manifest-") as tmp:
                root = Path(tmp)
                _write(root / "states/TX/Denton/County/dentoncad.com/prepare/handler.js", "export async function fetch() {}\n")
                _write(root / rel, minimal)
                rc, _, stderr = _run_cli_inproc(root)
                self.assertNotEqual(rc, 0)
                self.assertIn(rel, stderr)
                self.assertIn("REPO_MISPLACED_MANIFEST", stderr)

    def test_misplaced_or_typo_v1_directories_fail(self) -> None:
        bad_paths = [
            ("states/sources/assessor/prepare/handler.js", "states/sources"),
            ("states/AZ/transforms/property/handler.js", "states/AZ/transforms"),
            ("states/AZ/Pinal/Sources/assessor/prepare/handler.js", "states/AZ/Pinal/Sources"),
            ("states/AZ/Pinal/source/assessor/prepare/handler.js", "states/AZ/Pinal/source"),
            ("states/AZ/Pinal/County/sources/assessor/prepare/handler.js", "states/AZ/Pinal/County/sources"),
        ]
        for file_rel, expected_loc in bad_paths:
            with self.subTest(file_rel=file_rel), tempfile.TemporaryDirectory(prefix="states-misplaced-dir-") as tmp:
                root = Path(tmp)
                _write(root / file_rel, "export async function handler() {}\n")
                rc, _, stderr = _run_cli_inproc(root)
                self.assertNotEqual(rc, 0)
                self.assertIn(expected_loc, stderr)
                self.assertIn("REPO_MISPLACED_LAYOUT", stderr)

    def test_undeclared_v1_entries_and_case_mismatches_fail(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-undeclared-") as tmp:
            root = Path(tmp)
            county_dir = _scaffold_minimal_direct(root)
            _write(county_dir / "transforms/orphan/handler.js", "export async function handler() {}\n")
            _write(county_dir / "assemblers/unused/handler.js", "export async function assemble() {}\n")
            _write(county_dir / "sources/assessor/handler.js", "export async function fetch() {}\n")

            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/transforms/orphan", stderr)
            self.assertIn("states/AZ/Pinal/assemblers", stderr)
            self.assertIn("states/AZ/Pinal/sources/assessor/handler.js", stderr)
            self.assertIn("LAYOUT_UNDECLARED_PATH", stderr)

        with tempfile.TemporaryDirectory(prefix="states-casing-") as tmp:
            root = Path(tmp)
            county_dir = _scaffold_minimal_direct(root)
            orig = county_dir / "transforms/taxes/handler.js"
            orig.unlink()
            _write(county_dir / "transforms/taxes/Handler.js", "export async function handler() {}\n")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/transforms/taxes/handler.js", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)

    def test_nested_undeclared_handlers_sidecars_and_section_symlinks(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-nested-") as tmp:
            root = Path(tmp)
            fl = root / "states/FL/Hillsborough"
            _write(
                fl / "manifest.yaml",
                (VALID_EXAMPLES / "multi-source-assembly.yaml").read_text(encoding="utf-8"),
            )
            for rel in (
                "sources/assessor_roll/prepare/handler.js",
                "sources/tax_collector/prepare/handler.js",
                "sources/clerk_mortgages/prepare/handler.js",
                "transforms/county/handler.js",
                "transforms/tax/handler.js",
                "transforms/mortgage/handler.js",
                "assemblers/by_parcel/handler.js",
            ):
                _write(fl / rel, "export async function handler() {}\n")

            # Valid sidecars in sources, transforms, and assemblers (including helper subdirs) pass.
            for sidecar in (
                "sources/assessor_roll/prepare/params.json",
                "transforms/tax/params.json",
                "transforms/tax/helpers.js",
                "transforms/tax/lib/normalize.js",
                "assemblers/by_parcel/config.json",
            ):
                _write(fl / sidecar, "{}\n")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertEqual(rc, 0, stderr)

            # Nested undeclared handler.js (or wrong-case Handler.js) under any section must fail.
            for nested_rel in (
                "transforms/tax/extra/handler.js",
                "transforms/tax/deep/sub/Handler.js",
                "sources/assessor_roll/prepare/extra/handler.js",
                "assemblers/by_parcel/extra/handler.js",
            ):
                with self.subTest(nested_rel=nested_rel):
                    nested = _write(fl / nested_rel, "throw new Error('must never execute');\n")
                    rc, _, stderr = _run_cli_inproc(root)
                    self.assertNotEqual(rc, 0)
                    self.assertIn(f"states/FL/Hillsborough/{nested_rel}", stderr)
                    self.assertIn("LAYOUT_UNDECLARED_PATH", stderr)
                    nested.unlink()

            # Escaping sidecar symlink must fail LAYOUT_PATH_SAFETY.
            outside = _write(root / "outside.json", "{}\n")
            sidecar_link = fl / "transforms/tax/escaped.json"
            sidecar_link.symlink_to(outside)
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/FL/Hillsborough/transforms/tax/escaped.json", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            sidecar_link.unlink()

            # Symlinked subdirectory inside handler dir must fail LAYOUT_PATH_SAFETY.
            dir_link = fl / "transforms/tax/linked_dir"
            dir_link.symlink_to(fl / "transforms/county")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/FL/Hillsborough/transforms/tax/linked_dir", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            dir_link.unlink()

            # Dangling sidecar symlink must fail LAYOUT_PATH_SAFETY.
            dangling = fl / "sources/assessor_roll/prepare/dangling.json"
            dangling.symlink_to(fl / "sources/assessor_roll/prepare/does-not-exist.json")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/FL/Hillsborough/sources/assessor_roll/prepare/dangling.json", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            dangling.unlink()

        # Case mismatches on directory names across sources, transforms, and assemblers must fail.
        for label, setup_rel, expected_loc in (
            ("source-prepare-case", "sources/assessor/Prepare/handler.js", "states/AZ/Pinal/sources/assessor/Prepare"),
            ("transform-id-case", "transforms/Taxes/handler.js", "states/AZ/Pinal/transforms/Taxes"),
        ):
            with self.subTest(label=label), tempfile.TemporaryDirectory(prefix="states-dir-case-") as tmp:
                root = Path(tmp)
                county_dir = _scaffold_minimal_direct(root)
                if label == "source-prepare-case":
                    (county_dir / "sources/assessor/prepare/handler.js").unlink()
                    (county_dir / "sources/assessor/prepare").rmdir()
                else:
                    (county_dir / "transforms/taxes/handler.js").unlink()
                    (county_dir / "transforms/taxes").rmdir()
                _write(county_dir / setup_rel, "export async function handler() {}\n")
                rc, _, stderr = _run_cli_inproc(root)
                self.assertNotEqual(rc, 0)
                self.assertIn(expected_loc, stderr)
                self.assertIn("LAYOUT_HANDLER_FILES", stderr)

        with tempfile.TemporaryDirectory(prefix="states-asm-case-") as tmp:
            root = Path(tmp)
            fl = root / "states/FL/Hillsborough"
            _write(
                fl / "manifest.yaml",
                (VALID_EXAMPLES / "multi-source-assembly.yaml").read_text(encoding="utf-8"),
            )
            for rel in (
                "sources/assessor_roll/prepare/handler.js",
                "sources/tax_collector/prepare/handler.js",
                "sources/clerk_mortgages/prepare/handler.js",
                "transforms/county/handler.js",
                "transforms/tax/handler.js",
                "transforms/mortgage/handler.js",
                "assemblers/By_Parcel/handler.js",
            ):
                _write(fl / rel, "export async function handler() {}\n")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/FL/Hillsborough/assemblers/By_Parcel", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)

    def test_unrelated_legacy_entries_are_not_over_validated(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-legacy-unrelated-") as tmp:
            root = Path(tmp)
            # Legacy-only county with arbitrary legacy folder layout passes without over-checking.
            _write(
                root / "states/AZ/Pinal/CustomGroup/handler.js",
                "export async function handler() {}\n",
            )
            _write(root / "states/AZ/Pinal/legacy-notes.txt", "notes\n")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertEqual(rc, 0, stderr)

            # Coexisting county with manifest.yaml still permits unrelated legacy entries.
            _scaffold_minimal_direct(root, "AZ", "Pinal")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertEqual(rc, 0, stderr)

            # Misplaced manifest inside an unrelated legacy directory is still caught.
            bad_manifest = _write(
                root / "states/AZ/Pinal/CustomGroup/manifest.yaml",
                (VALID_EXAMPLES / "minimal-direct.yaml").read_text(encoding="utf-8"),
            )
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/CustomGroup/manifest.yaml", stderr)
            self.assertIn("REPO_MISPLACED_MANIFEST", stderr)
            bad_manifest.unlink()

    def test_path_safety_symlinks_and_bad_segments_fail(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-safety-") as tmp:
            root = Path(tmp)
            county_dir = _scaffold_minimal_direct(root)

            # Escaping handler symlink.
            outside = _write(root / "outside.js", "export async function fetch() {}\n")
            prep = county_dir / "sources/assessor/prepare/handler.js"
            prep.unlink()
            prep.symlink_to(outside)
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/sources/assessor/prepare/handler.js", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            prep.unlink()
            prep.write_text("export async function fetch() {}\n", encoding="utf-8")

            # Escaping manifest symlink.
            outside_manifest = _write(
                root / "outside-manifest.yaml",
                (VALID_EXAMPLES / "minimal-direct.yaml").read_text(encoding="utf-8"),
            )
            manifest_path = county_dir / "manifest.yaml"
            original_manifest = manifest_path.read_text(encoding="utf-8")
            manifest_path.unlink()
            manifest_path.symlink_to(outside_manifest)
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/manifest.yaml", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            manifest_path.unlink()
            manifest_path.write_text(original_manifest, encoding="utf-8")

            # Symlinked county directory.
            (root / "states/AZ/Linked_County").symlink_to(county_dir)
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Linked_County", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            (root / "states/AZ/Linked_County").unlink()

            # Symlinked state directory.
            (root / "states/NV").symlink_to(root / "states/AZ")
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/NV", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)
            (root / "states/NV").unlink()

            # Symlinked states/ root directory.
            alt_root = root / "alt-repo"
            alt_root.mkdir()
            (alt_root / "states").symlink_to(root / "states")
            rc, _, stderr = _run_cli_inproc(alt_root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states [LAYOUT_PATH_SAFETY]", stderr)

            # Invalid county segment (space in directory name).
            _write(
                root / "states/AZ/San Diego/County/sd.example.gov/prepare/handler.js",
                "export async function fetch() {}\n",
            )
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/San Diego", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)

        with tempfile.TemporaryDirectory(prefix="states-manifest-dir-") as tmp:
            root = Path(tmp)
            (root / "states/AZ/Pinal/manifest.yaml").mkdir(parents=True)
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/AZ/Pinal/manifest.yaml", stderr)
            self.assertIn("LAYOUT_HANDLER_FILES", stderr)

        with tempfile.TemporaryDirectory(prefix="states-bad-state-") as tmp:
            root = Path(tmp)
            # Invalid state segment (lowercase).
            _write(
                root / "states/ca/Sacramento/County/sac.example.gov/prepare/handler.js",
                "export async function fetch() {}\n",
            )
            rc, _, stderr = _run_cli_inproc(root)
            self.assertNotEqual(rc, 0)
            self.assertIn("states/ca", stderr)
            self.assertIn("LAYOUT_PATH_SAFETY", stderr)

    def test_cli_subprocess_exit_codes_and_stderr(self) -> None:
        with tempfile.TemporaryDirectory(prefix="states-cli-") as tmp:
            root = Path(tmp)
            _scaffold_minimal_direct(root)
            ok = subprocess.run(
                [sys.executable, str(VALIDATE_SCRIPT), "--repo-root", str(root)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            self.assertIn("PASSED", ok.stdout)

            # Break manifest and verify nonzero CLI exit code with clear path.
            (root / "states/AZ/Pinal/manifest.yaml").unlink()
            bad = subprocess.run(
                [sys.executable, str(VALIDATE_SCRIPT), "--repo-root", str(root)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(bad.returncode, 1)
            self.assertIn("states/AZ/Pinal/sources", bad.stderr)
            self.assertIn("REPO_MISSING_MANIFEST", bad.stderr)


if __name__ == "__main__":
    unittest.main()
