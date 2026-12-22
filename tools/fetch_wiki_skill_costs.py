# -*- coding: utf-8 -*-
"""Fetch authoritative EX skill costs (EX1 / EX2 / EX1+ / EX2+) for all 302 cards from Wiki."""
import concurrent.futures, gzip, html, json, pathlib, re, sys, urllib.request
sys.stdout.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(r"c:\Users\Coskat\WorkBuddy\wb")
sys.path.insert(0, str(ROOT / "kurusta-web" / "tools"))
from fetch_wiki_max_stats import extract_all_wiki_cards

OUT_PATH = ROOT / "kurusta-web" / "data" / "wiki_skill_costs.json"

cards = extract_all_wiki_cards()
print(f"Fetching EX costs for {len(cards)} wiki cards...")

def fetch_one(item):
    wk, rec = item
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(rec["url"], headers={"User-Agent": "Mozilla/5.0", "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                h = raw.decode("utf-8", "ignore")
            # Parse all skill header tables containing "スキル名" and "消費EX"
            entries = []
            for tab in re.findall(r"<table[^>]*>.*?</table>", h, re.S):
                txt = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(tab))).strip()
                if "消費EX" not in txt or "スキル名" not in txt:
                    continue
                m = re.search(r"スキル名\s+(.+?)\s+消費EX\s+(\d+|ALL|全|[-ー])", txt)
                if m:
                    sk_name = m.group(1).strip()
                    cost_raw = m.group(2).strip()
                    cost_val = int(cost_raw) if cost_raw.isdigit() else cost_raw
                    entries.append({"skillName": sk_name, "cost": cost_val})
            return wk, {"entries": entries}
        except Exception as e:
            last_err = str(e)
    return wk, {"entries": [], "error": last_err}

results = {}
with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
    for wk, res in ex.map(fetch_one, cards.items()):
        results[wk] = res

OUT_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

non_std = []
errors = []
for wk, res in sorted(results.items()):
    if res.get("error"):
        errors.append((wk, res["error"]))
    ents = res.get("entries", [])
    if len(ents) < 2:
        non_std.append((wk, "FEW_ENTRIES", ents))
        continue
    # Check if any cost is not standard (100 for EX1/EX1+, 200 for EX2/EX2+)
    unusual = [e for e in ents if isinstance(e["cost"], int) and e["cost"] not in (100, 200)]
    non_int = [e for e in ents if not isinstance(e["cost"], int)]
    if unusual or non_int or (ents[0]["cost"] != 100) or (ents[1]["cost"] != 200):
        non_std.append((wk, "NON_STD", ents))

print(f"Saved {len(results)} cards to {OUT_PATH} (errors={len(errors)})")
print(f"Non-standard EX cost cards: {len(non_std)}")
for wk, kind, ents in non_std:
    print(f"  [{kind}] {wk}: {[(e['skillName'], e['cost']) for e in ents]}")
