# -*- coding: utf-8 -*-
"""Fetch authoritative MAX (LV100, 親愛度LV30, ★5, コアLV3) stats for all cards from Wiki character pages.

Improvements (2026-12-16):
- Parses all rows directly from wiki_char_stats_raw.html (including title, char, attr, type, rarity, init stats & URL),
  eliminating las-ely.net vs Wiki 6-digit ID drift after 108xxx.
- Captures both LV100 and MAX columns from each character page and audits Core3 job abilities:
    * ATK Core3: +25% ATK (stacked additively with Affection LV30 +10% => 1.35x vs 1.10x)
    * HEAL Core3: +30% HP (1.40x vs 1.10x)
    * SUP Core3: +30 EX
    * SPD Core3: +25 EX上昇
  If an older Wiki page's MAX column still omits Core3 (matches the 1.10x pre-Core formula within rounding),
  automatically upgrades it to true Core3 and records `core3Corrected`.
"""
import concurrent.futures
import gzip
import html as _html
import json
import pathlib
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date

sys.stdout.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "kurusta-web" / "data"
RAW_ALL_HTML = DATA_DIR / "wiki_char_stats_raw.html"
OUT_MAX_JSON = DATA_DIR / "wiki_char_max_stats.json"


def strip_scripts_and_tags(s: str) -> str:
    if not s:
        return ""
    s = re.sub(r"<script[^>]*>.*?</script>", " ", s, flags=re.S | re.I)
    s = re.sub(r"document\.addEventListener\([^\n]*", " ", s)
    s = _html.unescape(s)
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def to_num(val, default=None):
    if not val:
        return default
    m = re.search(r"-?\d+(?:\.\d+)?", str(val).replace(",", ""))
    if not m:
        return default
    v = float(m.group(0))
    return int(v) if v.is_integer() else v


def compute_core3_fallback(init_rec: dict) -> dict:
    """Fallback Core3 estimate when Wiki page lacks MAX column."""
    rar = int(init_rec.get("rarity") or 3)
    tp = init_rec.get("type") or "ATK"
    ex_mult = {3: 4 / 3, 2: 1.6, 1: 2.0}.get(rar, 4 / 3)
    hp_mult = {3: 11.83, 2: 14.2, 1: 17.5}.get(rar, 11.83) * (1.30 / 1.10 if tp == "HEAL" else 1.0)
    atk_mult = {3: 11.75, 2: 14.1, 1: 17.4}.get(rar, 11.75) * (1.35 / 1.10 if tp == "ATK" else 1.0)

    ex_init = round((init_rec.get("exInit") or 30) * ex_mult) + (30 if tp == "SUP" else 0)
    ex_up = round((init_rec.get("exUp") or 80) * ex_mult) + (25 if tp == "SPD" else 0)
    hp = round((init_rec.get("hp") or 1000) * hp_mult)
    atk = round((init_rec.get("atk") or 200) * atk_mult)
    crit = round((init_rec.get("crit") or 5.0) + 1.0, 2)
    return {
        "hp": hp,
        "atk": atk,
        "exInit": ex_init,
        "exUp": ex_up,
        "ctMin": init_rec.get("ctMin") or 15,
        "ctMax": init_rec.get("ctMax") or 19,
        "crit": crit,
        "weight": 30,
        "lv100Hp": None,
        "lv100Atk": None,
        "core3Corrected": [],
        "source": "formula_core3",
    }


def parse_wiki_char_page(page_html: str, init_rec: dict) -> dict:
    """Parse status table (初期 / LV100 / MAX / 装飾品) from a Wiki character page with Core3 audit."""
    target_table = None
    for t in re.findall(r"<table[^>]*>.*?</table>", page_html, re.S):
        if "EX上昇" in t and "行動CT" in t and ("MAX" in t or "最大" in t):
            target_table = t
            break

    if not target_table:
        return compute_core3_fallback(init_rec)

    rows = re.findall(r"<tr[^>]*>.*?</tr>", target_table, re.S)
    parsed = {}
    for row in rows:
        cell_matches = re.findall(r"<t([hd])([^>]*)>(.*?)</t\1>", row, re.S)
        if not cell_matches:
            continue
        label = strip_scripts_and_tags(cell_matches[0][2])
        if label not in ("HP", "ATK", "EX", "EX上昇", "行動CT", "クリティカル", "重さ"):
            continue
        vals = []
        for _tag, attrs, content in cell_matches[1:5]:
            txt = strip_scripts_and_tags(content)
            m_cs = re.search(r'colspan=["\']?(\d+)', attrs, re.I)
            cs = int(m_cs.group(1)) if m_cs else 1
            for _ in range(cs):
                vals.append(txt)
        parsed[label] = vals

    fb = compute_core3_fallback(init_rec)

    def pick_col(label, col_idx, fallback_val=None):
        arr = parsed.get(label)
        if not arr or len(arr) <= col_idx:
            return fallback_val
        v = to_num(arr[col_idx])
        return v if v is not None else fallback_val

    def pick_max(label, col_idx=2, fallback_val=None):
        arr = parsed.get(label)
        if not arr:
            return fallback_val
        if len(arr) > col_idx:
            v = to_num(arr[col_idx])
            if v is not None:
                return v
        for idx in (2, 1):
            if len(arr) > idx:
                v = to_num(arr[idx])
                if v is not None:
                    return v
        return fallback_val

    # Columns after label: 0=初期, 1=LV100(☆3, 親愛度0), 2=MAX(LV100, 親愛度30, ★5, コアLV3), 3=装飾品
    init_hp_page = pick_col("HP", 0, init_rec.get("hp"))
    init_atk_page = pick_col("ATK", 0, init_rec.get("atk"))
    init_ex_page = pick_col("EX", 0, init_rec.get("exInit"))
    init_exup_page = pick_col("EX上昇", 0, init_rec.get("exUp"))

    lv100_hp = pick_col("HP", 1, None)
    lv100_atk = pick_col("ATK", 1, None)
    lv100_ex = pick_col("EX", 1, None)
    lv100_exup = pick_col("EX上昇", 1, None)

    hp = pick_max("HP", 2, fb["hp"])
    atk = pick_max("ATK", 2, fb["atk"])
    ex_init = pick_max("EX", 2, fb["exInit"])
    ex_up = pick_max("EX上昇", 2, fb["exUp"])
    crit = pick_max("クリティカル", 2, fb["crit"])
    weight = pick_max("重さ", 0, 30)

    tp = init_rec.get("type") or ""
    rar = int(init_rec.get("rarity") or 3)
    corrected = []

    # 1. SPD Core3 swap guard: Wiki SPD editors occasionally put +25 onto EX instead of EX上昇
    # Base ★3 LV100 EX/EX上昇 = lv100_ex / lv100_exup (for ★1/★2, lv100 column is ☆3 LV100!)
    base_star3_ex = lv100_ex if lv100_ex is not None else init_ex_page
    base_star3_exup = lv100_exup if lv100_exup is not None else init_exup_page
    if tp == "SPD" and base_star3_ex and base_star3_exup:
        exp_ex_no_bonus = round(base_star3_ex * 4 / 3)
        exp_exup_no_bonus = round(base_star3_exup * 4 / 3)
        if ex_init == exp_ex_no_bonus + 25 and ex_up == exp_exup_no_bonus:
            ex_init = exp_ex_no_bonus
            ex_up = exp_exup_no_bonus + 25
            corrected.append("spd_ex_swap")
        elif ex_up == exp_exup_no_bonus and ex_init == exp_ex_no_bonus:
            # Missing SPD Core3 +25 completely
            ex_up = exp_exup_no_bonus + 25
            corrected.append("spd_core3_exup")

    # 2. SUP Core3 missing guard (+30 EX)
    if tp == "SUP" and base_star3_ex:
        exp_ex_no_bonus = round(base_star3_ex * 4 / 3)
        if ex_init is not None and abs(ex_init - exp_ex_no_bonus) <= 1:
            ex_init = exp_ex_no_bonus + 30
            corrected.append("sup_core3_ex")

    # 3. ATK Core3 missing guard (+25% ATK stacked additively with Affection +10%: 1.35x vs 1.10x)
    # Note: Wiki LV100 column is ALWAYS ☆3 LV100 Affection 0, so star3->star5 scale is 2.5/1.4!
    if tp == "ATK" and lv100_atk and lv100_atk > 0 and atk is not None:
        pre_core_atk = lv100_atk * (2.5 / 1.4) * 1.10
        core3_atk = lv100_atk * (2.5 / 1.4) * 1.35
        if abs(atk - pre_core_atk) <= max(6, pre_core_atk * 0.008) and abs(atk - core3_atk) > max(30, core3_atk * 0.05):
            atk = round(core3_atk)
            corrected.append("atk_core3")

    # 4. HEAL Core3 missing guard (+30% HP stacked additively with Affection +10%: 1.40x vs 1.10x)
    if tp == "HEAL" and lv100_hp and lv100_hp > 0 and hp is not None:
        pre_core_hp = lv100_hp * (2.5 / 1.4) * 1.10
        core3_hp = lv100_hp * (2.5 / 1.4) * 1.40
        if abs(hp - pre_core_hp) <= max(12, pre_core_hp * 0.008) and abs(hp - core3_hp) > max(80, core3_hp * 0.05):
            hp = round(core3_hp)
            corrected.append("heal_core3")

    ct_min, ct_max = init_rec.get("ctMin") or 15, init_rec.get("ctMax") or 19
    if "行動CT" in parsed and parsed["行動CT"]:
        m_ct = re.search(r"(\d+)\s*[～〜~-]\s*(\d+)", parsed["行動CT"][0])
        if m_ct:
            ct_min, ct_max = int(m_ct.group(1)), int(m_ct.group(2))

    got_real_max = (hp is not None and hp > (init_hp_page or 0) * 2) and (
        atk is not None and atk > (init_atk_page or 0) * 2
    )

    return {
        "wikiNo": init_rec["wikiNo"],
        "title": init_rec["title"],
        "char": init_rec["char"],
        "baseChar": init_rec["baseChar"],
        "attr": init_rec["attr"],
        "race": init_rec["race"],
        "type": tp,
        "rarity": rar,
        "hp": int(round(hp)) if got_real_max else fb["hp"],
        "atk": int(round(atk)) if got_real_max else fb["atk"],
        "exInit": int(round(ex_init)) if ex_init is not None else fb["exInit"],
        "exUp": int(round(ex_up)) if ex_up is not None else fb["exUp"],
        "ctMin": ct_min,
        "ctMax": ct_max,
        "crit": float(crit) if crit is not None else fb["crit"],
        "weight": int(round(weight)) if weight is not None else 30,
        "lv100Hp": int(round(lv100_hp)) if lv100_hp is not None else None,
        "lv100Atk": int(round(lv100_atk)) if lv100_atk is not None else None,
        "init": {
            "hp": int(round(init_hp_page)) if init_hp_page is not None else init_rec["hp"],
            "atk": int(round(init_atk_page)) if init_atk_page is not None else init_rec["atk"],
            "exInit": int(round(init_ex_page)) if init_ex_page is not None else init_rec["exInit"],
            "exUp": int(round(init_exup_page)) if init_exup_page is not None else init_rec["exUp"],
            "crit": init_rec["crit"],
        },
        "releaseDate": init_rec.get("releaseDate", ""),
        "obtain": init_rec.get("obtain", ""),
        "core3Corrected": corrected,
        "source": "wiki_max_core3" if got_real_max else "formula_core3",
    }


def extract_all_wiki_cards() -> dict:
    raw = RAW_ALL_HTML.read_text(encoding="utf-8")
    cards = {}
    for row in re.findall(r"<tr[^>]*>.*?</tr>", raw, re.S):
        m_no = re.search(r">(\d{6})</td>", row)
        m_href = re.search(r'href="(\./\?[^"]+)"', row)
        if not (m_no and m_href):
            continue
        tds = [
            re.sub(r"\s+", " ", _html.unescape(re.sub(r"<[^>]+>", " ", td))).strip()
            for td in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        ]
        if len(tds) < 17:
            continue
        no = m_no.group(1)
        url = "https://twinklestarknights.wikiru.jp/" + m_href.group(1).lstrip("./")
        decoded = urllib.parse.unquote(m_href.group(1).lstrip("./?"))
        m_tc = re.match(r"［([^］]+)］(.*)", decoded)
        w_title = m_tc.group(1).strip() if m_tc else ""
        w_char = m_tc.group(2).strip() if m_tc else tds[4]
        w_key = f"{w_title}|{w_char}"
        cards[w_key] = {
            "wikiKey": w_key,
            "wikiNo": no,
            "rarity": int(tds[1]) if tds[1].isdigit() else 3,
            "title": w_title,
            "char": w_char,
            "baseChar": tds[4],
            "attr": tds[5],
            "race": tds[6],
            "type": tds[8],
            "atkType": tds[9],
            "hp": int(tds[10]) if tds[10].isdigit() else 0,
            "atk": int(tds[11]) if tds[11].isdigit() else 0,
            "exInit": int(tds[12]) if tds[12].isdigit() else 0,
            "exUp": int(tds[13]) if tds[13].isdigit() else 0,
            "ctMin": int(tds[14]) if tds[14].isdigit() else 15,
            "ctMax": int(tds[15]) if tds[15].isdigit() else 19,
            "crit": float(tds[16]) if re.match(r"^\d+(\.\d+)?$", tds[16]) else 5.0,
            "releaseDate": tds[17] if len(tds) > 17 else "",
            "obtain": tds[18] if len(tds) > 18 else "",
            "url": url,
        }
    return cards


def fetch_one(w_key: str, rec: dict) -> tuple[str, dict]:
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                rec["url"],
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    "Accept-Encoding": "gzip, deflate",
                },
            )
            with urllib.request.urlopen(req, timeout=18) as r:
                data = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    data = gzip.decompress(data)
            page = data.decode("utf-8", errors="replace")
            res = parse_wiki_char_page(page, rec)
            res["wikiKey"] = w_key
            return w_key, res
        except Exception as ex:
            last_err = str(ex)
            time.sleep(0.8 * (attempt + 1))
    fb = compute_core3_fallback(rec)
    fb.update({
        "wikiKey": w_key,
        "wikiNo": rec["wikiNo"],
        "title": rec["title"],
        "char": rec["char"],
        "baseChar": rec["baseChar"],
        "attr": rec["attr"],
        "race": rec["race"],
        "type": rec["type"],
        "rarity": rec["rarity"],
        "init": {"hp": rec["hp"], "atk": rec["atk"], "exInit": rec["exInit"], "exUp": rec["exUp"], "crit": rec["crit"]},
        "fetchError": last_err,
    })
    return w_key, fb


def main():
    force = "--force" in sys.argv
    wiki_cards = extract_all_wiki_cards()
    cached = {}
    if OUT_MAX_JSON.exists() and not force:
        old = json.loads(OUT_MAX_JSON.read_text(encoding="utf-8"))
        # Support migrating previous byNo cache into byKey without re-fetching 301 pages
        if "byKey" in old:
            cached = old.get("byKey", {})
        elif "byNo" in old:
            for rec in old.get("byNo", {}).values():
                if rec.get("title") and rec.get("char"):
                    cached[f"{rec['title']}|{rec['char']}"] = rec

    todo = [
        (w_key, rec)
        for w_key, rec in wiki_cards.items()
        if force or w_key not in cached or "lv100Atk" not in cached[w_key] or cached[w_key].get("source") != "wiki_max_core3"
    ]
    print(f"Total Wiki cards: {len(wiki_cards)}, cached: {len(wiki_cards) - len(todo)}, fetching: {len(todo)}")

    done = 0
    if todo:
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            futs = [pool.submit(fetch_one, w_key, rec) for w_key, rec in todo]
            for fut in concurrent.futures.as_completed(futs):
                w_key, res = fut.result()
                cached[w_key] = res
                done += 1
                if done % 50 == 0 or done == len(todo):
                    print(f"  Progress: {done}/{len(todo)}")

    real_cnt = sum(1 for v in cached.values() if v.get("source") == "wiki_max_core3")
    fb_cnt = len(cached) - real_cnt
    corr_list = [
        (v.get("wikiNo"), v.get("title"), v.get("char"), v.get("type"), v.get("core3Corrected"), v.get("hp"), v.get("atk"), v.get("exInit"), v.get("exUp"))
        for v in sorted(cached.values(), key=lambda x: (x.get("wikiNo", ""), x.get("title", "")))
        if v.get("core3Corrected")
    ]

    by_no_compat = {v["wikiNo"]: v for v in cached.values() if v.get("wikiNo")}
    payload = {
        "fetchedAt": date.today().isoformat(),
        "definition": "LV100 + 親愛度LV30 + ★5 + コアLV3 (不含装备/饰品；已对 Wiki 遗漏 Core3 的旧表自动补正)",
        "total": len(cached),
        "wikiMaxCount": real_cnt,
        "formulaFallbackCount": fb_cnt,
        "core3CorrectedCount": len(corr_list),
        "byKey": cached,
        "byNo": by_no_compat,
    }
    OUT_MAX_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {OUT_MAX_JSON}: total={len(cached)}, wiki_max_core3={real_cnt}, formula_fallback={fb_cnt}, core3Corrected={len(corr_list)}")
    for item in corr_list:
        print("  Corrected:", item)


if __name__ == "__main__":
    main()
