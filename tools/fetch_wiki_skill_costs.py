# -*- coding: utf-8 -*-
"""Fetch EX skill costs (EX1 / EX2 / EX1+ / EX2+) for the cached Wiki roster."""
import concurrent.futures
import gzip
import html
import pathlib
import re
import sys
import urllib.request

OUT_PATH = pathlib.Path(__file__).resolve().parents[1] / "data" / "wiki_skill_costs.json"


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
                h = raw.decode("utf-8")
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


def main():
    # Loading the roster, network access and publication are explicit CLI operations only.
    if __package__:
        from .fetch_wiki_max_stats import extract_all_wiki_cards
        from .data_io import insert_unique, read_json, require, same_keys, write_json_atomic
    else:
        from fetch_wiki_max_stats import extract_all_wiki_cards
        from data_io import insert_unique, read_json, require, same_keys, write_json_atomic

    cards = extract_all_wiki_cards()
    previous = read_json(OUT_PATH) if OUT_PATH.exists() else {}
    require(cards and set(previous) <= set(cards), "Empty or incomplete Wiki roster; retaining EX cost cache")
    print(f"Fetching EX costs for {len(cards)} wiki cards...")
    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as executor:
        for key, record in executor.map(fetch_one, cards.items()):
            insert_unique(results, key, record, "Wiki cost result")
    same_keys(cards, results, "Wiki cost results")

    for key, record in results.items():
        require(not record.get("error"), f"{key}: {record.get('error')}")
        entries = record["entries"]
        costs = {}
        for entry in entries:
            name, price = entry["skillName"].strip(), entry["cost"]
            require(name and (price == "ALL" or type(price) is int and price >= 0),
                    f"{key}: invalid skill or price {entry}")
            require(name not in costs or price == costs[name], f"{key}: conflicting prices for {name}")
            costs[name] = price
        old_names = {e["skillName"] for e in previous.get(key, {}).get("entries", [])}
        require(len(costs) >= 2 and old_names <= set(costs), f"{key}: incomplete skill list")
        if any(price not in (100, 200) for price in costs.values()) or [e["cost"] for e in entries[:2]] != [100, 200]:
            print(f"  Non-standard EX: {key}: {costs}")
    write_json_atomic(OUT_PATH, results, pretty=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
