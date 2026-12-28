# -*- coding: utf-8 -*-
"""Explicit Wiki table cache refresh helpers. Never imported by the offline build."""
import gzip
import html as _html
import json
import pathlib
import re
import urllib.parse
import urllib.request
from datetime import date

DATA_DIR = pathlib.Path(__file__).resolve().parents[1] / "data"
WIKI_CACHE = DATA_DIR / "wiki_char_stats.json"
WIKI_HTML_CACHE = DATA_DIR / "wiki_char_stats_raw.html"
WIKI_ACC_CACHE = DATA_DIR / "wiki_accessories.json"
WIKI_ACC_HTML_CACHE = DATA_DIR / "wiki_accessories_raw.html"


def strip_html(text: str) -> str:
    if not text:
        return ""
    text = _html.unescape(text)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return text.strip()


def fetch_wiki_char_stats(force: bool = False) -> dict:
    if WIKI_CACHE.exists() and not force:
        return json.loads(WIKI_CACHE.read_text(encoding="utf-8"))

    url = "https://twinklestarknights.wikiru.jp/?" + urllib.parse.quote("テーブル/全キャラ総合")
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept-Encoding": "gzip, deflate",
            "Accept-Language": "ja,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
    page_html = raw.decode("utf-8", errors="replace")
    WIKI_HTML_CACHE.write_text(page_html, encoding="utf-8")

    tables = re.findall(r"<table[^>]*>.*?</table>", page_html, re.S)
    target_rows = []
    for t in tables:
        rows = re.findall(r"<tr[^>]*>.*?</tr>", t, re.S)
        if len(rows) > 100:
            target_rows = rows
            break

    stats_by_no = {}
    for row in target_rows:
        cells = [
            re.sub(r"\s+", " ", strip_html(c)).strip()
            for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row, re.S)
        ]
        if len(cells) < 17:
            continue
        no = cells[0].strip()
        if not re.fullmatch(r"\d{6}", no):
            continue

        def to_num(val, default=0):
            m = re.search(r"-?\d+(?:\.\d+)?", val or "")
            if not m:
                return default
            v = float(m.group(0))
            return int(v) if v.is_integer() else v

        stats_by_no[no] = {
            "no": no,
            "rarity": to_num(cells[1], 3),
            "wikiName": cells[3],
            "yomi": cells[4],
            "attribute": cells[5],
            "race": cells[6],
            "belong": cells[7],
            "type": cells[8],
            "attackType": cells[9],
            "hp": to_num(cells[10], 0),
            "atk": to_num(cells[11], 0),
            "exInit": to_num(cells[12], 30),
            "exUp": to_num(cells[13], 80),
            "ctMin": to_num(cells[14], 15),
            "ctMax": to_num(cells[15], 19),
            "crit": to_num(cells[16], 5.0),
            "releaseDate": cells[17] if len(cells) > 17 else "",
            "obtain": cells[18] if len(cells) > 18 else "",
        }

    payload = {
        "fetchedAt": date.today().isoformat(),
        "source": url,
        "count": len(stats_by_no),
        "byNo": stats_by_no,
    }
    WIKI_CACHE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Fetched Wiki char stats: {len(stats_by_no)} cards")
    return payload


def fetch_wiki_accessories(force: bool = False) -> dict:
    """Fetch & parse Wiki 装飾品一覧 and apply official Wiki 武具覚醒 Lv50 -> Lv60 exact mapping."""
    if WIKI_ACC_CACHE.exists() and not force:
        cached = json.loads(WIKI_ACC_CACHE.read_text(encoding="utf-8"))
        if cached.get("level") == 60:
            return cached

    # Authoritative Wiki 武具覚醒・覚醒強化・エンチャント Lv50 -> Lv60 exact stat table
    LV60_HP = {2073: 2436, 3456: 4061}
    LV60_ATK = {432: 508, 720: 846}
    LV60_EX = {60: 70, 100: 116}
    LV60_EXUP = {30: 35, 50: 58}
    LV60_CRIT = {14.4: 16.8}

    url = "https://twinklestarknights.wikiru.jp/?" + urllib.parse.quote("装飾品一覧")
    if WIKI_ACC_HTML_CACHE.exists() and not force:
        page_html = WIKI_ACC_HTML_CACHE.read_text(encoding="utf-8", errors="replace")
    else:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept-Encoding": "gzip, deflate",
                "Accept-Language": "ja,en;q=0.8",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
            if resp.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
        page_html = raw.decode("utf-8", errors="replace")
        WIKI_ACC_HTML_CACHE.write_text(page_html, encoding="utf-8")

    tables = re.findall(r"<table[^>]*>.*?</table>", page_html, re.S)
    target_table = max(tables, key=lambda t: len(re.findall(r"<tr", t)))
    rows = re.findall(r"<tr[^>]*>.*?</tr>", target_table, re.S)

    def to_num(val, default=0):
        m = re.search(r"-?\d+(?:\.\d+)?", (val or "").replace(",", ""))
        if not m:
            return default
        v = float(m.group(0))
        return int(v) if v.is_integer() else v

    items = []
    for row in rows:
        tds = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(tds) < 11:
            continue
        clean = [re.sub(r"\s+", " ", strip_html(c)).strip() for c in tds]
        no = clean[0]
        if not re.fullmatch(r"\d{6}", no):
            continue
        hrefs = [urllib.parse.unquote(h.lstrip("./?")) for h in re.findall(r'href="(\./\?[^"]+)"', tds[2])]
        title = ""
        char = ""
        for h in hrefs:
            m = re.match(r"［([^］]+)］(.*)", h)
            if m:
                title, char = m.group(1).strip(), m.group(2).strip()
                break
        if not title:
            m = re.search(r"［([^］]+)］(.*)", clean[2])
            if m:
                title, char = m.group(1).strip(), m.group(2).strip()
        acc_name = clean[2].split("［")[0].strip() if "［" in clean[2] else clean[2]
        hp_50 = int(to_num(clean[4], 0))
        atk_50 = int(to_num(clean[5], 0))
        ex_50 = int(to_num(clean[6], 0))
        exup_50 = int(to_num(clean[7], 0))
        ct_raw = int(to_num(clean[8], 0))
        ct_delta = -abs(ct_raw) if ct_raw else 0
        crit_50 = float(to_num(clean[9], 0))

        # Upgrade Lv50 -> Lv60 using exact Wiki 武具覚醒・覚醒強化 table (fail-fast if unexpected value appears)
        if hp_50 and hp_50 not in LV60_HP:
            raise RuntimeError(f"Unexpected Lv50 accessory HP={hp_50} for {clean[2]}")
        if atk_50 and atk_50 not in LV60_ATK:
            raise RuntimeError(f"Unexpected Lv50 accessory ATK={atk_50} for {clean[2]}")
        if ex_50 and ex_50 not in LV60_EX:
            raise RuntimeError(f"Unexpected Lv50 accessory EX={ex_50} for {clean[2]}")
        if exup_50 and exup_50 not in LV60_EXUP:
            raise RuntimeError(f"Unexpected Lv50 accessory EXUp={exup_50} for {clean[2]}")
        if crit_50 and round(crit_50, 2) not in LV60_CRIT:
            raise RuntimeError(f"Unexpected Lv50 accessory Crit={crit_50} for {clean[2]}")

        hp_v = LV60_HP.get(hp_50, 0)
        atk_v = LV60_ATK.get(atk_50, 0)
        ex_v = LV60_EX.get(ex_50, 0)
        exup_v = LV60_EXUP.get(exup_50, 0)
        crit_v = LV60_CRIT.get(round(crit_50, 2), 0.0) if crit_50 else 0.0
        ability = clean[10]
        m_first_ct = re.search(r"初回行動CT-(\d+)", ability)
        first_ct_delta = -int(m_first_ct.group(1)) if m_first_ct else 0

        items.append({
            "no": no,
            "name": acc_name,
            "title": title,
            "char": char,
            "type": clean[3],
            "level": 60,
            "hp": hp_v,
            "atk": atk_v,
            "exInit": ex_v,
            "exUp": exup_v,
            "ctDelta": ct_delta,
            "firstCtDelta": first_ct_delta,
            "crit": crit_v,
            "lv50": {"hp": hp_50, "atk": atk_50, "exInit": ex_50, "exUp": exup_50, "crit": crit_50},
            "ability": ability,
        })

    payload = {
        "fetchedAt": date.today().isoformat(),
        "source": url,
        "level": 60,
        "count": len(items),
        "items": items,
    }
    WIKI_ACC_CACHE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Parsed Wiki accessories (Lv60 Awakened MAX): {len(items)} items")
    return payload
