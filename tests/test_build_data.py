"""Offline builder and failure-path tests. Run from kurusta-web: python -B -m unittest discover -s tests -v."""
import contextlib
import copy
import io
import json
import pathlib
import runpy
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from tools import build_data as builder, data_sources, new_sisters_20270101 as new_sisters
from tools.data_io import (
    DATA_DIR, REF_DIR, ROOT, WEB_DIR, choose_workbook, indexed,
    read_json, write_candidate, write_json_atomic,
)
from tools.translate_skills import check_translations, generate_translations
from tools.web_rules import replace_fields


class SafeInputs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tmp = pathlib.Path(temp.name).resolve()

    def test_numeric_release_order_is_non_recursive_and_explicit_input_wins(self):
        def name(version):
            return f"クルスタ伤害计算器ver{version}.xlsx"
        with self.assertRaisesRegex(ValueError, "No official"):
            choose_workbook(root=self.tmp)
        for version in ("2.9.9", "2.10.2", "2.2.9", "2.10.11", "2.10.9"):
            (self.tmp / name(version)).touch()
        for junk in ("~$" + name("99.0.0"), "copy-" + name("80.0.0"), name("70.0.0-rc1"), "ver100.xlsx"):
            (self.tmp / junk).touch()
        (self.tmp / "archive").mkdir()
        (self.tmp / "archive" / name("90.0.0")).touch()
        self.assertEqual(choose_workbook(root=self.tmp).name, name("2.10.11"))
        custom = self.tmp / "review.xlsx"
        custom.touch()
        self.assertEqual(choose_workbook(custom, self.tmp), custom)
        with self.assertRaises(FileNotFoundError):
            choose_workbook(self.tmp / "missing.xlsx", self.tmp)
        (self.tmp / name("2.010.11")).touch()
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            choose_workbook(root=self.tmp)

    def test_duplicate_json_normalized_identity_and_nonfinite_inputs_fail(self):
        path = self.tmp / "test.json"
        for content in ('{"a":1,"a":2}', '{"ガ":1,"カ\\u3099":2}', '{"nested":{"id":1,"id":1}}', '{"v":NaN}'):
            path.write_text(content, encoding="utf-8")
            with self.assertRaises(ValueError):
                read_json(path)
        with self.assertRaisesRegex(ValueError, "duplicate"):
            indexed([{"name": "ガ"}, {"name": "カ\u3099"}], "name", "Sisters")

    def test_workbook_duplicates_partial_id_and_uncached_formulas_fail(self):
        def cell(value, kind="s"):
            return types.SimpleNamespace(value=value, data_type=kind)
        def sheet(rows):
            return {"角色库": types.SimpleNamespace(iter_rows=lambda min_row: iter(rows[min_row - 3:]))}
        headers = [cell(h) for h in ("角色", "卡面（称号）", "属性", "种族", "类型")]
        row = [cell(k) for k in ("ガ", "称号", "光", "人間", "アタック")]
        def read(values, formulas):
            return data_sources.library_rows(sheet([headers] + values), sheet([headers] + formulas),
                                             "角色库", {"角色", "卡面（称号）"}, ("角色", "卡面（称号）"))
        duplicate = [cell("カ\u3099")] + row[1:]
        with self.assertRaisesRegex(ValueError, "duplicate key"):
            read([row, duplicate], [row, duplicate])
        partial = [cell("")] + row[1:]
        with self.assertRaisesRegex(ValueError, "invalid identity"):
            read([partial], [partial])
        with self.assertRaisesRegex(ValueError, "missing recalculated cache"):
            read([row[:-1] + [cell(None)]], [row[:-1] + [cell("=A1", "f")]])

    def test_rejected_targets_and_interrupted_atomic_writes_preserve_bytes(self):
        for path in (ROOT / "database.json", DATA_DIR / "database.json", DATA_DIR / "skill_translations_zh.json",
                     REF_DIR / "sister.json", WEB_DIR / "package.json", self.tmp / "wrong.html"):
            with patch("tools.data_io.write_json_atomic", side_effect=AssertionError("unsafe publish")):
                with self.assertRaises(ValueError):
                    write_candidate(path, {})
        sentinel = self.tmp / "candidate.json"
        sentinel.write_bytes(b'{"preserve":true}')
        with patch("tools.data_io.os.replace", side_effect=PermissionError("simulated lock")):
            with self.assertRaises(PermissionError):
                write_json_atomic(sentinel, {"candidate": 1})
        self.assertEqual(sentinel.read_bytes(), b'{"preserve":true}')
        self.assertEqual(list(self.tmp.iterdir()), [sentinel])

    def test_cost_import_does_not_touch_roster_network_files_or_workers(self):
        with patch("pathlib.Path.read_text", side_effect=AssertionError("unexpected input")), \
                patch("pathlib.Path.write_text", side_effect=AssertionError("unexpected output")), \
                patch("urllib.request.urlopen", side_effect=AssertionError("unexpected fetch")), \
                patch("concurrent.futures.ThreadPoolExecutor", side_effect=AssertionError("unexpected thread pool")), \
                contextlib.redirect_stdout(io.StringIO()) as log:
            ns = runpy.run_path(str(WEB_DIR / "tools/fetch_wiki_skill_costs.py"), run_name="offline_import")
        self.assertTrue(callable(ns["main"]))
        self.assertEqual(log.getvalue(), "")

    def test_failed_or_partial_cost_refresh_never_overwrites_previous_cache(self):
        with patch("urllib.request.urlopen", side_effect=AssertionError("import fetch")), \
                patch("pathlib.Path.read_text", side_effect=AssertionError("import read")):
            from tools import fetch_wiki_skill_costs as costs
        path = self.tmp / "prices.json"
        entries = [{"skillName": "a", "cost": 100}, {"skillName": "b", "cost": 200}]
        original = json.dumps({"A": {"entries": entries}}).encode()
        path.write_bytes(original)
        fake = types.SimpleNamespace(extract_all_wiki_cards=lambda: {"A": {"url": "https://invalid.example"}})
        with patch.dict(sys.modules, {"tools.fetch_wiki_max_stats": fake}), patch.object(costs, "OUT_PATH", path), \
                contextlib.redirect_stdout(io.StringIO()):
            with patch("urllib.request.urlopen", side_effect=OSError("simulated outage")) as http:
                with self.assertRaisesRegex(ValueError, "simulated outage"):
                    costs.main()
                self.assertEqual(http.call_count, 3)
            self.assertEqual(path.read_bytes(), original)
            for result in [[], entries[:1], [*entries, {"skillName": "b", "cost": 0}],
                           [entries[0], {"skillName": "b", "cost": "-"}]]:
                with patch.object(costs, "fetch_one", return_value=("A", {"entries": result})):
                    with self.assertRaises(ValueError):
                        costs.main()
                self.assertEqual(path.read_bytes(), original)
            with patch.object(costs, "fetch_one", return_value=("A", {"entries": entries})):
                costs.main()
            self.assertEqual(read_json(path), {"A": {"entries": entries}})

    def test_malformed_cache_is_rejected_even_with_an_existing_candidate(self):
        sentinel = self.tmp / "out.json"
        sentinel.write_bytes(b"unchanged")
        cache = self.tmp / "cache"
        cache.mkdir()
        with patch.object(sys, "argv", ["build_data.py", "--cache-dir", str(cache), "--output", str(sentinel)]), \
                patch.object(builder, "choose_workbook", return_value=self.tmp / "fixture.xlsx"), \
                patch.object(builder, "load_workbook_libraries", return_value=({}, {})), \
                patch.object(builder, "load_catalog", return_value=({}, {})), \
                patch("urllib.request.urlopen", side_effect=AssertionError("automatic fetch")):
            with self.assertRaises(FileNotFoundError):
                builder.main()
        self.assertEqual(sentinel.read_bytes(), b"unchanged")


class WebRules(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = read_json(DATA_DIR / "database.json")
        cls.skills = indexed(cls.db["skills"], "key", "skill")
        cls.tr = read_json(DATA_DIR / "skill_translations_zh.json")
        cls.manual = read_json(DATA_DIR / "translation_overrides.json")

    def test_refund_gate_is_local_to_source_text_and_not_hardcoded(self):
        skill = self.skills["オオヒメ(ちぃ)|天恵の幼アバター|EX2"]
        for threshold in (50, 61):
            text = skill["fullText"].replace("ラッシュ50以上", f"ラッシュ{threshold}以上")
            gain = builder.parse_loop_effects("EX2", text)["exGain"][0]
            self.assertEqual(gain["gate"], {"minRush": threshold})
            self.assertEqual((gain["value"], gain["rushThreshold"]), (40, 30))

    def test_sister_overlay_rejects_duplicate_notice_and_a_future_workbook_collision(self):
        snapshot = read_json(DATA_DIR / new_sisters.SNAPSHOT)
        names = read_json(DATA_DIR / "bwiki_zh_names.json")["sisters"]
        with self.assertRaisesRegex(ValueError, "already contains"):
            new_sisters.add_new_year_sisters({"シスター|" + new_sisters.PATEL: {}}, names, DATA_DIR)
        snapshot["sisters"].append(snapshot["sisters"][0])
        with patch.object(new_sisters, "read_json", return_value=snapshot), self.assertRaisesRegex(ValueError, "duplicate"):
            new_sisters.add_new_year_sisters({}, names, DATA_DIR)

    def test_sister_active_numbers_come_from_the_notice_and_threshold_changes_need_review(self):
        row = next(s for s in read_json(DATA_DIR / new_sisters.SNAPSHOT)["sisters"] if s["name"] == new_sisters.PATEL)
        row["active"] = row["active"].replace("150％アップ（15CT）", "123％アップ（9CT）")
        attack = new_sisters.effects_for(row, False)[0]
        self.assertEqual((attack["value"], attack["durationCt"]), (123, 9))
        row["active"] = row["active"].replace("5回以上", "6回以上")
        with self.assertRaisesRegex(ValueError, "recheck Lv10"):
            new_sisters.effects_for(row, False)
        overrides = copy.deepcopy(self.manual)
        overrides["sisters"][new_sisters.KOUREI]["source"]["trigger"] = "別条件"
        with self.assertRaisesRegex(ValueError, "source change"):
            generate_translations(self.db["skills"], self.db["sisters"], overrides)

    def test_translation_keys_counts_and_manual_source_guards(self):
        for mutation in ("missing", "changed", "stale"):
            cache = copy.deepcopy(self.tr)
            if mutation == "missing":
                del cache["skills"]["ナターシャ|シーエージェント|EX2（强化）"]
            if mutation == "changed":
                cache["skills"]["シノ|楚々として艶やか|EX2"] = "被改写"
            if mutation == "stale":
                cache["sisterCount"] -= 1
            with self.assertRaises(ValueError):
                check_translations(self.tr, cache)
        changed = copy.deepcopy(self.manual)
        changed["skills"]["シノ|楚々として艶やか|EX2"]["source"]["fullText"] += "!"
        with self.assertRaisesRegex(ValueError, "source change"):
            generate_translations(self.db["skills"], self.db["sisters"], changed)

    def test_coverage_responds_to_record_changes_and_checks_corrected_values(self):
        records = copy.deepcopy(self.db)
        self.assertEqual(builder.summarize(records), records["summary"])
        skill = next(s for s in records["skills"] if s["loop"]["ctMods"])
        skill["loop"]["ctMods"] = []
        skill["zhText"] = " "
        records["sisters"][0]["activeZh"] = ""
        new = builder.summarize(records)
        self.assertEqual(new["loopCoverage"]["ct"], records["summary"]["loopCoverage"]["ct"] - 1)
        self.assertEqual(new["loopCoverage"]["trMatched"], len(records["skills"]) - 1)
        self.assertEqual(new["translationCoverage"]["sisters"], len(records["sisters"]) - 1)
        with self.assertRaisesRegex(ValueError, "Stale"):
            builder.validate_database(records)
        records["summary"] = new
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            builder.validate_database(records)
        with self.assertRaisesRegex(ValueError, "recheck"):
            replace_fields("edited", {"durationCt": 55}, {"durationCt": 40}, durationCt=30)

    def test_fresh_translation_generation_matches_audited_cache(self):
        with contextlib.redirect_stdout(io.StringIO()):
            result = generate_translations(self.db["skills"], self.db["sisters"], self.manual)
        check_translations(result, self.tr)


if __name__ == "__main__":
    unittest.main()
