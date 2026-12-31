"""Offline Web overlays must keep EX skill identities, thresholds and stat sources separate."""
import unittest
from unittest.mock import patch

from tools.build_data import parse_loop_effects
from tools.data_io import DATA_DIR, read_json
from tools.data_sources import cost_key, wiki_key
from tools.new_cards_20270101 import KOUREI, PATEL, SNAPSHOT, add_new_year_cards, add_new_year_skills


class NewYearCards(unittest.TestCase):
    def setUp(self):
        self.rows = {}
        self.snapshot = add_new_year_cards(self.rows, DATA_DIR)
        self.cards, self.prices = {}, {}
        for key in self.rows:
            name, title = key.split("|")
            self.cards[key] = {"no": self.rows[key]["编号"], "name": name, "title": title,
                               "nameZh": name, "titleZh": title, "isSister": False}
            row = next(r for r in self.snapshot["cards"] if r["name"] == name)
            self.prices[wiki_key(name, title)] = {
                cost_key(row[prefix + "_name"]): price
                for prefix, price in (("ex1", 100), ("ex2", 200), ("ex2p", 200))
            }

    def compile_skills(self):
        original = [{"name": name} for name in ("パテル", "シノ", "煌嶺", "シスター")]
        skills = list(original)
        add_new_year_skills(self.snapshot, self.cards, skills, self.prices, parse_loop_effects)
        self.assertEqual([item for item in skills if "key" not in item], original)
        self.assertEqual([item["name"] for item in skills], ["パテル"] * 4 + ["シノ"] + ["煌嶺"] * 4 + ["シスター"])
        return {s["key"]: s for s in skills if "key" in s}

    def test_snapshot_conflicts_fail_before_bypassing_join_validation(self):
        with self.assertRaisesRegex(ValueError, "already contains"):
            add_new_year_cards({PATEL: {"编号": "079003"}}, DATA_DIR)
        with self.assertRaisesRegex(ValueError, "already contains"):
            add_new_year_cards({"別|別": {"编号": "146002"}}, DATA_DIR)
        altered = read_json(DATA_DIR / SNAPSHOT)
        altered["cards"].append(altered["cards"][0])
        with patch("tools.new_cards_20270101.read_json", return_value=altered):
            with self.assertRaisesRegex(ValueError, "duplicate"):
                add_new_year_cards({}, DATA_DIR)
        self.prices[wiki_key(*KOUREI.split("|"))][cost_key("剣舞奥義・氷瀑怒涛")] = 150
        with self.assertRaisesRegex(ValueError, "27010104"):
            self.compile_skills()

    def test_normal_state_uses_star_rank_and_skill_text_keeps_accessory_tiers(self):
        normal = self.rows[PATEL]["通常状態"]
        for fragment in ("20～最後方", "★4で18", "★5以上で16", "12", "0.3％"):
            self.assertIn(fragment, normal)
        self.assertNotIn("[EX]", normal)
        skills = self.compile_skills()
        self.assertEqual(len(skills), 6)
        for key, s in skills.items():
            self.assertIn("[通]", s["fullText"])
            self.assertIn("[EX]", s["fullText"])
            self.assertNotIn("<span", s["fullText"])
        self.assertEqual([s["id"] for s in skills.values()],
                         [f"skill:{no}0{i}" for no in ("079003", "146002") for i in (1, 2, 3)])
        self.assertEqual([(s["rate"], s["hits"]) for s in skills.values()],
                         [(900, 1), (2400, 1), (3600, 1), (0, 0), (0, 0), (0, 1)])

    def test_effects_and_loop_leave_resource_gates_for_cast_time(self):
        skills = self.compile_skills()
        for owner, race in ((PATEL, "神族"), (KOUREI, "魔族")):
            for label, distance in (("EX1", 5), ("EX2", 7), ("EX2+", 10)):
                skill = skills[f"{owner}|{label}"]
                loop = skill["loop"]
                self.assertEqual(loop["exCost"], 100 if label == "EX1" else 200)
                self.assertEqual((loop["returnPos"], loop["exGain"], loop["exCostReduce"]), (None, [], []))
                advance, = loop["notesAdvance"]
                self.assertEqual((advance["min"], advance["max"]), (distance, distance))
                target = {"scope": "filtered_allies", "filter": ["水", race]}
                self.assertEqual(advance["target"], target)
                if owner == KOUREI and label == "EX1":
                    modifier, = loop["ctMods"]
                    self.assertEqual((modifier["target"], modifier["mode"], modifier["pct"], modifier["durationCt"]),
                                     (target, "shorten", 20, 5))
                else:
                    self.assertEqual(loop["ctMods"], [])
                for e in skill["effects"]:
                    self.assertEqual(e["condition"], "全/@ALL" if e["type"] == "易伤" else "水/" + race)
                    self.assertEqual(e["refTags"], ["水", race] if e["refKind"] == "team_count" else [])
        self.assertEqual([[e["value"] for e in s["effects"]] for s in skills.values()],
                         [[], [12, 90, 300], [16, 90, 300], [300], [90, 12, 300, 20], [90, 12, 300, 20]])
