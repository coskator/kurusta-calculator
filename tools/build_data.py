# -*- coding: utf-8 -*-
"""Build unified kurusta-web/data/database.json from:
1. .クルスタ_简化版.ref/data/skill_catalog.json (v2.1.5 structured skills + effects)
2. .クルスタ_简化版.ref/chars_all.json & sister.json (raw cards + sisters)
3. Wiki テーブル/全キャラ総合 (cached to kurusta-web/data/wiki_char_stats.json)
4. kurusta-html/src/skill-translations.json (Chinese reference translations)
5. クルスタ伤害计算器ver2.1.5.xlsx (authoritative v2.1.5 skill/card fields, marks, heal/subattr specs)

Adds structured EX-loop metadata (exCost, notesAdvance, ctMod, exUp, exGain,
exCostReduce, chargeGrant, rushGain, knockback) for every character & sister skill.
"""
import gzip
import html as _html
import json
import pathlib
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import date

sys.stdout.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(__file__).resolve().parents[2]
WEB_DIR = ROOT / "kurusta-web"
DATA_DIR = WEB_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

REF_DIR = ROOT / ".クルスタ_简化版.ref"
WIKI_CACHE = DATA_DIR / "wiki_char_stats.json"
WIKI_MAX_CACHE = DATA_DIR / "wiki_char_max_stats.json"
WIKI_HTML_CACHE = DATA_DIR / "wiki_char_stats_raw.html"
WIKI_ACC_CACHE = DATA_DIR / "wiki_accessories.json"
WIKI_ACC_HTML_CACHE = DATA_DIR / "wiki_accessories_raw.html"
WIKI_UA_CACHE = DATA_DIR / "wiki_unique_abilities.json"
BWIKI_NAMES_CACHE = DATA_DIR / "bwiki_zh_names.json"
SKILL_TR_V2_CACHE = DATA_DIR / "skill_translations_zh.json"
OUT_DB = DATA_DIR / "database.json"


def nfc(val):
    """Normalize string values to Unicode NFC (e.g. NFD ウ+U+3099 -> NFC ヴ)."""
    return unicodedata.normalize("NFC", val) if isinstance(val, str) else val


def nfc_dict(d):
    """Return a shallow dict with all string keys normalized to NFC (preferring explicit NFC on collisions)."""
    if not isinstance(d, dict):
        return {}
    out = {}
    for k, v in d.items():
        nk = nfc(k)
        if nk not in out or k == nk:
            out[nk] = v
    return out


def strip_html(text: str) -> str:
    if not text:
        return ""
    text = _html.unescape(text)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return text.strip()


def clean_ex_text(raw_html: str) -> tuple[str, str]:
    """Return (ex_accelerated_text, raw_cleaned_text) where <span class='noacce'> is dropped for EX-accel."""
    if not raw_html:
        return "", ""
    s = _html.unescape(raw_html)
    # Remove non-acce span to get max-acce / EX-accelerated value
    ex_only = re.sub(r'<span\s+class="noacce"[^>]*>.*?</span>', "", s, flags=re.S | re.I)
    ex_only = strip_html(ex_only)
    both = re.sub(r'<span\s+class="noacce"[^>]*>(.*?)</span>', r"[通]\1", s, flags=re.S | re.I)
    both = re.sub(r'<span\s+class="acce"[^>]*>(.*?)</span>', r"[EX]\1", both, flags=re.S | re.I)
    both = strip_html(both)
    return ex_only, both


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


def _strip_balanced_parens(text: str) -> str:
    """Remove balanced Japanese/ASCII parenthetical segments (including nested ones)."""
    out = []
    depth = 0
    for ch in text:
        if ch in "（(":
            depth += 1
        elif ch in "）)":
            if depth > 0:
                depth -= 1
        elif depth == 0:
            out.append(ch)
    return "".join(out)


def _extract_leading_gate(clause: str) -> tuple[dict, str]:
    """Extract top-level leading condition prefix (`〜の時、`, `〜の場合、`, `・X属性：`) and return (gate_dict, body_after_gate)."""
    gate = {}
    body = clause
    # Handle bullet-point conditional prefixes (`・炎属性：...`, `・1種類以上：...`)
    if m_bsub := re.match(r"^\s*[・•](炎|水|雷|光|闇)属性[：:]\s*(.+)$", body):
        gate["partySubAttr"] = m_bsub.group(1)
        body = m_bsub.group(2)
    elif m_buni := re.match(r"^\s*[・•](\d+)種類以上[：:]\s*(.+)$", body):
        gate["minUnisonDistinctAttr"] = int(m_buni.group(1))
        body = m_buni.group(2)
    elif m_blv := re.match(r"^\s*[・•]LV(\d+)以上[：:]\s*(.+)$", body):
        gate["minBellLv"] = int(m_blv.group(1))
        body = m_blv.group(2)
    while True:
        m = re.match(r"^\s*([^/。]+?(?:の時|いる時|だった場合|の場合|ユニゾン時))[、,]\s*(.+)$", body)
        if not m:
            break
        cond = m.group(1)
        # Never split inside an unclosed parenthesis (e.g. `ノーツを前方に2～6（魔族の場合、4～8）移動`)
        if cond.count("（") + cond.count("(") != cond.count("）") + cond.count(")"):
            break
        # Never treat an effect phrase as a leading condition
        if re.search(r"行動CT|ノーツを|ATKを|EX消費量|EX上昇|移動", cond):
            break
        rest = m.group(2)
        if "フルオーバーヒール" in cond:
            gate["foh"] = True
        elif "オーバーヒール" in cond:
            gate["overheal"] = True
        if "ヒールドライブ" in cond:
            gate["healDrive"] = True
        if m_r := re.search(r"ラッシュ(\d+)以上", cond):
            gate["minRush"] = int(m_r.group(1))
        if m_u := re.search(r"(?:自身を含む)?([^、,]*?)の味方(?:と)?(\d+)体以上ユニゾン", cond):
            gate["minUnison"] = int(m_u.group(2))
            u_flt = _extract_filter(m_u.group(1))
            if u_flt:
                gate["unisonFilter"] = u_flt
        elif m_u := re.search(r"味方(?:と)?(\d+)体以上ユニゾン", cond):
            gate["minUnison"] = int(m_u.group(1))
        if m_ex := re.search(r"EXゲージが(\d+)以上の状態で使用", cond):
            gate["minEx"] = int(m_ex.group(1))
        if "左2レーンにいる味方2体のタイプが同じ" in cond:
            gate["left2SameProf"] = True
        if m_sub := re.search(r"サブ属性が付与されている味方が(\d+)体以上", cond):
            gate["minSubAttrAllies"] = int(m_sub.group(1))
        if m_st := re.search(r"スタンしている敵の数が(\d+)体以上", cond):
            gate["minStunnedEnemies"] = int(m_st.group(1))
        elif "敵スタンゲージ0" in cond:
            gate["minStunnedEnemies"] = 1
        if m_ac := re.search(r"([^、,]+?)の味方を(\d+)体以上編成", cond):
            flt = _extract_filter(m_ac.group(1))
            if flt:
                ac_obj = {"filter": flt, "min": int(m_ac.group(2))}
                if "かつ" in m_ac.group(1) and len(flt) >= 2:
                    ac_obj["matchAll"] = True
                gate["allyCount"] = ac_obj
        if m_dp := re.search(r"異なるタイプの味方を(\d+)体以上編成", cond):
            gate["minDistinctProf"] = int(m_dp.group(1))
        if m_da := re.search(r"異なる(?:メイン)?属性(?:の味方)?が(\d+)(?:体|種類)以上", cond):
            gate["minDistinctAttr"] = int(m_da.group(1))
        if m_tf := re.search(r"対象が([^、,]+?)(?:だった場合|の場合)", cond):
            tf = _extract_filter(m_tf.group(1))
            if tf:
                gate["targetFilter"] = tf
        if "チャージ状態" in cond:
            gate["charged"] = True
        if "ステルス状態" in cond:
            gate["stealth"] = True
        if "インフィニティ状態" in cond:
            gate["awake"] = True
        body = rest
    return gate, body


def _parse_target_scope(clause: str) -> dict:
    """Identify who an EX-loop clause targets, ignoring parenthesized bonus text & leading condition gates."""
    _, body = _extract_leading_gate(clause)
    c = _strip_balanced_parens(body)

    # Combined self + lane selectors (e.g. 自身と自身の右1レーンの味方)
    if m := re.search(r"自身と自身の右(\d+)レーン(?:にいる|の)((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)", c):
        return {"scope": "self_and_right", "lanes": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    if m := re.search(r"自身と自身の左(\d+)レーン(?:にいる|の)((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)", c):
        return {"scope": "self_and_left", "lanes": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    # Specific lane selectors (supports both `レーンにいる` and `レーンの`, and `のノーツ`)
    if m := re.search(r"自身の左右(\d+)レーン(?:にいる|の)((?:(?!(?:味方|キャラ|敵|ノーツ|/|、|。)).)*?)(?:味方|キャラ|ノーツ)", c):
        return {"scope": "around_self", "lanes": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    if m := re.search(r"自身の左(\d+)レーン(?:にいる|の)((?:(?!(?:味方|キャラ|敵|ノーツ|/|、|。)).)*?)(?:味方|キャラ|ノーツ)", c):
        return {"scope": "left_self", "lanes": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    if m := re.search(r"自身の右(\d+)レーン(?:にいる|の)((?:(?!(?:味方|キャラ|敵|ノーツ|/|、|。)).)*?)(?:味方|キャラ|ノーツ)", c):
        return {"scope": "right_self", "lanes": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    # Rightmost / Leftmost lane selectors (`一番右に配置されている味方(N体)?` / `一番左に配置されている味方(N体)?`)
    if m := re.search(r"一番右に配置されている((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)(?:(\d+)体)?", c):
        return {"scope": "rightmost_n", "lanes": int(m.group(2)) if m.group(2) else 1, "filter": _extract_filter(m.group(1))}
    if m := re.search(r"一番左に配置されている((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)(?:(\d+)体)?", c):
        return {"scope": "leftmost_n", "lanes": int(m.group(2)) if m.group(2) else 1, "filter": _extract_filter(m.group(1))}
    # Backmost (一番後方 / 最後方 / 一番後ろ) — check BEFORE front_nth so "一番後方の味方のノーツを前から2番目..." keeps backmost!
    if re.search(r"一番後方(?:にいる|の)|最後方(?:にいる|の)|一番後ろ(?:にいる|の)", c):
        m_bm = re.search(r"(?:一番後方|最後方|一番後ろ)(?:にいる|の)((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)", c)
        return {"scope": "backmost", "filter": _extract_filter(m_bm.group(1)) if m_bm else []}
    if m := re.search(r"前から(\d+)番目(?:以降)?(?:にいる|の)((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)(?:味方|キャラ)", c):
        scope = "front_from" if "以降" in m.group(0) else "front_nth"
        return {"scope": scope, "rank": int(m.group(1)), "filter": _extract_filter(m.group(2))}
    if re.search(r"最前方(?:にいる|の)|一番前(?:にいる|の)", c) and not re.search(r"敵", c.split("最前")[0] if "最前" in c else c.split("一番前")[0]):
        return {"scope": "frontmost", "filter": _extract_filter(c)}
    if re.search(r"ATKが一番低い味方", c):
        return {"scope": "lowest_atk", "filter": []}
    if re.search(r"固有ゲージを所持している味方", c):
        return {"scope": "has_unique_gauge", "filter": []}
    if re.search(r"ステルス状態の味方", c):
        return {"scope": "stealth_allies", "filter": []}
    if re.search(r"サブ属性が付与されている味方", c):
        return {"scope": "subattr_allies", "filter": []}
    if re.search(r"自身以外の味方|自身を除く味方", c):
        return {"scope": "allies_except_self", "filter": _extract_filter(c)}
    if re.search(r"ユニゾン参加者|参加した味方", c):
        return {"scope": "unison", "filter": _extract_filter(c)}
    if re.search(r"味方全体|全味方|味方全員", c):
        return {"scope": "all_allies", "filter": []}
    # Strip count & self-referenced trigger/stat phrases so they never hijack `self` targeting
    c_no_cnt = re.sub(r"を[^/。、×]*?(?:の味方)?の数×", "を", c)
    c_no_self_meta = re.sub(r"自身の(?:EXスキル\d?|アクティブスキル)の(?:使用|発動)[^。/]*", "", c_no_cnt)
    c_no_self_meta = re.sub(r"自身の(?:EXスキル\d?|アクティブスキル)[をが](?:使用|発動)[^。/]*", "", c_no_self_meta)
    c_no_self_meta = re.sub(r"自身の(?:基礎ATK|HP)\d+ごと×[^。、/]*", "", c_no_self_meta)
    c_no_self_meta = re.sub(r"自身を含む", "", c_no_self_meta)
    # Explicit ally filter omitting `味方` (e.g. `雷属性またはヒールタイプのノーツ`, `光属性または神族のATK`, `人間または闇属性のノーツ`)
    if m_nf := re.search(r"([^/。、]+?)の(?:ノーツ|ATK|行動CT|クリティカル|被ダメージ|EX)", c_no_self_meta):
        nf_flt = _extract_filter(m_nf.group(1))
        if nf_flt and not re.search(r"敵", m_nf.group(1)):
            return {"scope": "filtered_allies", "filter": nf_flt}
    # Self-targeted clause even when count expression mentions 味方の数×... (e.g. `自身のEX上昇をチーム内の神族の数×8アップ`)
    if re.search(r"自身(?:の|に|を|へ)", c_no_self_meta) and not re.search(r"味方", c_no_self_meta):
        return {"scope": "self", "filter": []}
    if re.search(r"味方", c_no_cnt):
        flt = _extract_filter(c_no_cnt)
        return {"scope": "filtered_allies" if flt else "all_allies", "filter": flt}
    return {"scope": "inherit", "filter": []}


def _extract_filter(text: str) -> list[str]:
    tags = []
    for attr in ("炎", "水", "雷", "光", "闇"):
        if f"{attr}属性" in text:
            tags.append(attr)
    for race in ("人間", "神族", "魔族"):
        if race in text:
            tags.append(race)
    for prof, alias in [
        ("ATK", "アタック"), ("DEF", "ディフェンス"), ("HEAL", "ヒール"),
        ("SPD", "スピード"), ("SUP", "サポート"),
    ]:
        if f"{alias}タイプ" in text or f"{prof}タイプ" in text:
            tags.append(alias)
    for atk in ("斬撃", "打撃", "魔法"):
        if atk in text:
            tags.append(atk)
    for bel in ("流星学園附属", "流星学園", "新星学園", "守護天使", "ネビュラ", "コラプサー", "極星学園"):
        if bel in text and bel not in tags:
            if bel == "流星学園" and "流星学園附属" in text:
                continue
            tags.append(bel)
    return tags


def parse_loop_effects(skill_label: str, text: str, is_sister: bool = False) -> dict:
    """Parse structured EX-loop & timeline effects from EX-accelerated Japanese skill text."""
    # Strip [通]xxx[EX]yyy -> keep yyy (EX-accelerated)
    clean = re.sub(r"\[通\][^\[/（）()、。\s]*\[EX\]", "", text or "")
    clean = clean.replace("[EX]", "").replace("[通]", "")

    # Determine base EX cost
    base_cost = 0
    consume_all = False
    min_ex_req = 0
    if not is_sister:
        if "EXゲージを全て消費" in clean or "EXゲージをすべて消費" in clean:
            consume_all = True
            m_req = re.search(r"最低EXゲージ(\d+)必要", clean)
            min_ex_req = int(m_req.group(1)) if m_req else 100
            base_cost = min_ex_req
        elif skill_label.startswith("EX2"):
            base_cost = 200
        elif skill_label.startswith("EX1"):
            base_cost = 100
        else:
            base_cost = 0

    clauses = [cl.strip() for cl in re.split(r"[/／\n]", clean) if cl.strip()]

    notes_advance = []
    ct_mods = []
    ex_up = []
    ex_gain = []
    ex_cost_reduce = []
    self_ex_reduce = []
    charge_grant = []
    rush_gain = []
    knockback = []
    return_pos = None
    grant_return_pos = []
    re_advent = None
    ally_warp = []
    charge_return_shorten = []
    move_speed_mod = []
    stealth_grant = []
    grants_stealth = bool(re.search(r"自身にステルス状態を付与", clean)) and "チャージ状態の時、自身にステルス状態を付与" not in clean

    # Re-advent / 再臨 (ルヴィネ EX2+: 自身に再臨を付与（2回発動まで）)
    if m_ra := re.search(r"自身に再臨を付与(?:[（(](\d+)回発動まで[）)])?", clean):
        re_advent = {
            "uses": int(m_ra.group(1)) if m_ra.group(1) else 2,
            "trigger": "diff_main_attr_arrive",
            "raw": m_ra.group(0),
        }

    immune_other_ex_reduce = "他星騎士から付与されたEX消費量減少の効果を受けない" in clean
    # Only set skill-local min_ex_floor when not solely describing another skill's blessing floor (e.g. セシア《前夜》 EX1's 万成の恩寵 for EX2)
    m_floor = re.search(r"EX消費量は(\d+)未満にはならない", clean)
    is_ex2_blessing_on_ex1 = skill_label.startswith("EX1") and "EXスキル2のEX消費量" in clean
    min_ex_floor = int(m_floor.group(1)) if (m_floor and not is_ex2_blessing_on_ex1) else 0

    # Parse skill-local independent EX cost reductions (apply to THIS skill itself)
    for m_sr in re.finditer(r"このEXスキルのEX消費量を([^\n/／。]+?)(?:減少|軽減)", clean):
        expr = m_sr.group(1).strip()
        m_cap = re.search(r"最大(\d+)", clean[m_sr.end(): m_sr.end() + 25])
        cap_val = int(m_cap.group(1)) if m_cap else 0
        if m_r := re.search(r"ラッシュ数×(\d+)", expr):
            self_ex_reduce.append({"kind": "rush", "coef": int(m_r.group(1)), "cap": cap_val, "raw": m_sr.group(0)})
        elif m_e1 := re.search(r"自身のEXスキル1の使用回数×(\d+)", expr):
            self_ex_reduce.append({"kind": "self_ex1_uses", "coef": int(m_e1.group(1)), "cap": cap_val, "raw": m_sr.group(0)})
        elif m_fe := re.search(r"(.+?)の味方のEXスキル使用回数×(\d+)", expr):
            self_ex_reduce.append({
                "kind": "filtered_ex_uses",
                "filter": _extract_filter(m_fe.group(1)),
                "coef": int(m_fe.group(2)),
                "cap": cap_val,
                "raw": m_sr.group(0),
            })
        elif m_ac := re.search(r"(.+?)の味方の数×(\d+)", expr):
            self_ex_reduce.append({
                "kind": "ally_count",
                "filter": _extract_filter(m_ac.group(1)),
                "coef": int(m_ac.group(2)),
                "cap": cap_val,
                "requireFoh": "フルオーバーヒール" in clean[: m_sr.start() + 10],
                "raw": m_sr.group(0),
            })
        elif m_st := re.search(r"スタンしている敵の数×(\d+)", expr):
            self_ex_reduce.append({"kind": "stunned_enemies", "coef": int(m_st.group(1)), "cap": cap_val, "raw": m_sr.group(0)})
        elif m_tr := re.search(r"移行回数×(\d+)", expr):
            self_ex_reduce.append({"kind": "state_transitions", "coef": int(m_tr.group(1)), "cap": cap_val, "raw": m_sr.group(0)})
        elif m_sg := re.search(r"減少している味方のスタンゲージ数×(\d+)", expr):
            self_ex_reduce.append({"kind": "ally_stun_loss", "coef": int(m_sg.group(1)), "cap": cap_val, "raw": m_sr.group(0)})

    # Special permanent EX2 cost reduction granted by EX1 (e.g. セシア《前夜》 万成の恩寵)
    if m_b := re.search(r"EXスキル2のEX消費量を自身のEXスキル1の使用回数×(\d+)減少", clean):
        ex_cost_reduce.append({
            "target": {"scope": "self", "filter": []},
            "kind": "ex2_per_ex1_use",
            "value": float(m_b.group(1)),
            "unit": "flat",
            "minFloor": min_ex_floor or 150,
            "uses": 0,
            "durationCt": 999,
            "raw": m_b.group(0),
        })

    last_target = {"scope": "all_allies", "filter": []}
    bullet_block_gate = {}

    for cl in clauses:
        # Ignore reactive on-hit / barrier-broken / enemy-action / rumble-win / counter triggers (not immediate on cast)
        if "バリアが削られる度に" in cl or "敵の行動終了後" in cl or "ランブルトリガー" in cl or "カウンター[" in cl:
            continue
        # Ignore note footnotes starting with ※ unless EX還元, 開花の恩寵, 激励 (returnPos), 螺旋の恩寵 (move speed), or 纏雷の恩寵
        if (
            cl.startswith("※")
            and "EX還元" not in cl
            and "EX消費量" not in cl
            and "ノーツ戻り位置" not in cl
            and "1CT経過ごとの通常ノーツ移動" not in cl
            and "纏雷の恩寵" not in cl
        ):
            bullet_block_gate = {}
            continue

        is_bullet = bool(re.match(r"^\s*[・•]", cl))
        cl_gate, cl_body = _extract_leading_gate(cl)
        if is_bullet and bullet_block_gate:
            merged_gate = dict(bullet_block_gate)
            merged_gate.update(cl_gate)
            cl_gate = merged_gate
        elif not is_bullet:
            if "以下の効果を適用する" in cl:
                bullet_block_gate = dict(cl_gate)
            else:
                bullet_block_gate = {}

        # Conditional upgrade clauses modifying an earlier notesAdvance value
        # (e.g. アポロ|プリティドール EX2+ `・炎属性：...ノーツ移動量を10～10に強化`, アム EX2 `3体以上ユニゾン時、...ノーツ移動量を10～10に強化`)
        if m_nupg := re.search(r"ノーツ移動量を(\d+(?:\.\d+)?)(?:[～〜~](\d+(?:\.\d+)?))?に強化", cl_body):
            if is_bullet and cl_gate.get("partySubAttr"):
                for prev_adv in reversed(notes_advance):
                    prev_adv["subAttrUpgrade"] = {
                        "attr": cl_gate["partySubAttr"],
                        "min": float(m_nupg.group(1)),
                        "max": float(m_nupg.group(2) or m_nupg.group(1)),
                        "raw": cl,
                    }
                    break
                continue
            elif cl_gate.get("minUnison"):
                for prev_adv in reversed(notes_advance):
                    prev_adv["unisonUpgrade"] = {
                        "minUnison": int(cl_gate["minUnison"]),
                        "min": float(m_nupg.group(1)),
                        "max": float(m_nupg.group(2) or m_nupg.group(1)),
                        "raw": cl,
                    }
                    break
                continue

        tgt = _parse_target_scope(cl)
        if tgt["scope"] == "inherit":
            tgt = dict(last_target)
        else:
            last_target = dict(tgt)
        # Apply `対象が<X>だった場合` filter onto the resolved/inherited target (e.g. アイリーン EX2)
        if cl_gate.get("targetFilter"):
            tgt = dict(tgt)
            tgt["filter"] = list(dict.fromkeys([*(tgt.get("filter") or []), *cl_gate["targetFilter"]]))
            cl_gate = {k: v for k, v in cl_gate.items() if k != "targetFilter"}

        # 0A. Self return-position overrides (clause-level gate so unrelated clauses don't pollute gate!)
        if "ノーツ戻り位置をタイムライン上1の位置にする" in cl:
            if cl.startswith("※激励") and "激励を付与" in clean:
                # ミルフィー EX2: grants 激励 to right-1 Light main-attr ally (NOT self!)
                grant_return_pos.append({
                    "target": {"scope": "right_self", "lanes": 1, "filter": ["光"], "mainAttrOnly": True},
                    "kind": "fixed_1",
                    "gate": {"minUnison": 3} if "3体以上ユニゾン時" in cl else None,
                    "uses": 1,
                    "label": "激励",
                    "raw": cl,
                })
            else:
                rp_gate = {}
                if "3体以上ユニゾン時" in cl:
                    rp_gate["minUnison"] = 3
                if "このEXスキルで敵をスタンさせた場合" in cl:
                    rp_gate["onEnemyStun"] = True
                if "ステルス状態の時" in cl or (cl.startswith("※開花の恩寵") and "ステルス状態の時" in clean):
                    rp_gate["stealth"] = True
                return_pos = {"kind": "fixed_1", "gate": rp_gate or None, "raw": cl}
        elif "ノーツ戻り位置を前から2番目の味方と同じ位置にする" in cl:
            rp_gate = {}
            if "3体以上ユニゾン時" in cl:
                rp_gate["minUnison"] = 3
            return_pos = {"kind": "match_front2", "gate": rp_gate or None, "raw": cl}

        # 0B. Ally elevator / warp to front-2 ally position (ネーゼマイン《悪戯》 EX1, アポロ|ナギサ, アナ|水着, ルルカ, etc.)
        if "ノーツを前から2番目の味方と同じ位置に移動" in cl and "戻り位置" not in cl:
            who = "backmost"
            if "行動CTが一番遅い味方" in cl:
                who = "slowest_ct"
            elif "前から3番目にいる味方" in cl:
                who = "front_3"
            elif tgt["scope"] == "backmost" or "一番後方の味方" in cl:
                who = "backmost"
            ally_warp.append({"who": who, "to": "front_2", "raw": cl})

        # 0C. Charge return shorten (エリス EX1, せつな EX1, ヘレナ(クルくる) EX1 99%短縮)
        if m_crs := re.search(r"チャージ時の戻り量を(\d+(?:\.\d+)?)[％%]短縮(?:[（(]([^）)]+)[）)])?", cl):
            crs_meta = m_crs.group(2) or ""
            crs_once = "1回まで" in crs_meta or "1回まで" in cl
            m_crs_d = re.search(r"(\d+)CT", crs_meta)
            charge_return_shorten.append({
                "target": {"scope": "self", "filter": []} if "自身のチャージ" in cl else tgt,
                "pct": float(m_crs.group(1)),
                "durationCt": int(m_crs_d.group(1)) if m_crs_d else (0 if crs_once else 30),
                "once": crs_once,
                "raw": cl,
            })

        # 0D. Per-1CT natural movement speed bonus (ヒルディオーネ《螺旋》 EX1 +1, クーシェン EX1 +2)
        if m_spd := re.search(r"1CT経過ごとの通常ノーツ移動の移動量が\+(\d+)増加(?:[（(](\d+)CT[）)])?", cl):
            spd_dur = int(m_spd.group(2)) if m_spd.group(2) else 10
            spd_gate = dict(cl_gate)
            if not spd_gate and "チーム内の異なる属性が3種類以上の時" in clean:
                spd_gate["minDistinctAttr"] = 3
            if "螺旋の恩寵" in clean and not m_spd.group(2):
                m_sd = re.search(r"螺旋の恩寵」の効果[（(](\d+)CT[）)]", clean)
                if m_sd:
                    spd_dur = int(m_sd.group(1))
            move_speed_mod.append({
                "target": {"scope": "self", "filter": []},
                "bonus": int(m_spd.group(1)),
                "durationCt": spd_dur,
                "gate": spd_gate or None,
                "raw": cl,
            })

        # 0E. Stealth grant (e.g. ジャクリーヌ EX2 自身と自身の左1レーン, ヒトリ EX1 自身の右1レーン, ミネコ EX1 チャージ時自身)
        if "ステルス状態を付与" in cl:
            m_sd = re.search(r"ステルス状態を付与[（(](\d+)CT[）)]", cl)
            stealth_grant.append({
                "target": tgt,
                "durationCt": int(m_sd.group(1)) if m_sd else 40,
                "gate": dict(cl_gate) if cl_gate else None,
                "raw": cl,
            })

        # 1. Notes advance (supports nested parens, optional `を`/`前方に`, `をNノーツ前方に`, and dual `移動し、さらに...`!)
        adv_subclauses = re.split(r"(?<=移動)し[、,]さらに", cl_body) if "移動し、さらに" in cl_body else [cl_body]
        for sub_cl in adv_subclauses:
            sub_tgt = _parse_target_scope(sub_cl) if len(adv_subclauses) > 1 else tgt
            if sub_tgt["scope"] == "inherit":
                sub_tgt = dict(tgt)
            sub_flat = _strip_balanced_parens(sub_cl)
            m_adv = re.search(
                r"ノーツ(?:を)?(?:さらに)?(?:前方[へに])?\s*(\d+(?:\.\d+)?)(?:[～〜~](\d+(?:\.\d+)?))?\s*(?:前方[へに])?(?:移動|前進|引き上げ)",
                sub_flat,
            )
            if not m_adv:
                m_adv = re.search(r"を\s*(\d+(?:\.\d+)?)\s*ノーツ前方[へに](?:移動|前進)", sub_flat)
            if not m_adv:
                m_adv = re.search(r"(?:前方[へに])\s*(\d+(?:\.\d+)?)(?:[～〜~](\d+(?:\.\d+)?))?\s*(?:ノーツ)?(?:移動|前進)", sub_flat)
            if m_adv and "敵" not in sub_flat[: max(1, m_adv.start())] and "後方に" not in sub_flat[m_adv.start(): m_adv.end() + 4]:
                vmin = float(m_adv.group(1))
                vmax = float(m_adv.group(2)) if (m_adv.lastindex and m_adv.lastindex >= 2 and m_adv.group(2)) else vmin
                cond_bonus = None
                hp_thresholds = None
                m_hp_multi = re.findall(r"(\d+)[％%]以下時は(\d+)(?:[～〜~](\d+))?", sub_cl)
                if m_hp_multi:
                    hp_thresholds = sorted(
                        [
                            {
                                "maxHpPct": int(hp_pct),
                                "min": float(hp_min),
                                "max": float(hp_max or hp_min),
                            }
                            for hp_pct, hp_min, hp_max in m_hp_multi
                        ],
                        key=lambda x: x["maxHpPct"],
                    )
                m_cb = re.search(r"[（(](.+?)(?:の?場合|の時)[、,]?\s*(\d+)(?:[～〜~](\d+))?[）)]", sub_cl)
                if m_cb and not hp_thresholds:
                    cond_txt = m_cb.group(1)
                    bmin = float(m_cb.group(2))
                    bmax = float(m_cb.group(3) or m_cb.group(2))
                    m_cb_rush = re.search(r"ラッシュ(\d+)以上", cond_txt)
                    cond_bonus = {
                        "conditionText": cond_txt,
                        "filter": _extract_filter(_strip_balanced_parens(cond_txt)),
                        "diffMainAttr": "自身とメイン属性が異なる" in cond_txt,
                        "diffAttackType": "自身と異なる攻撃タイプ" in cond_txt,
                        "hasSubAttr": "サブ属性が付与されている" in cond_txt,
                        "onFoh": "フルオーバーヒール" in cond_txt,
                        "onOverheal": ("オーバーヒール状態" in cond_txt and "フルオーバーヒール" not in cond_txt),
                        "onHealDrive": "ヒールドライブ状態" in cond_txt,
                        "onCharged": "チャージ状態" in cond_txt,
                        "onEnemyAtkDown": "ATKダウン" in cond_txt,
                        "onTargetStunned": "スタン中" in cond_txt,
                        "minRush": int(m_cb_rush.group(1)) if m_cb_rush else 0,
                        "min": bmin,
                        "max": bmax,
                    }
                adv_entry = {
                    "target": sub_tgt,
                    "min": vmin,
                    "max": vmax,
                    "condBonus": cond_bonus,
                    "chargedAllAllies": "チャージ状態の時、対象が味方全体となる" in sub_cl,
                    "gate": dict(cl_gate) if cl_gate else None,
                    "raw": cl,
                }
                if hp_thresholds:
                    adv_entry["hpThresholds"] = hp_thresholds
                notes_advance.append(adv_entry)

        # 2. Action CT shorten / delay (fixed %, dynamic distinct-main-attr %, parenthesized condBonus, EX-gauge gated, or one-shot)
        ct_min_ex = 0
        ct_ex_dur_bonus = None
        ct_idx = cl.find("行動CT")
        if ct_idx >= 0:
            if m_exg := re.search(r"EXゲージが(\d+)以上", cl[:ct_idx]):
                ct_min_ex = int(m_exg.group(1))
            if m_exd := re.search(r"[（(]EXゲージが(\d+)以上の状態で使用した時[、,]?\s*(\d+)CT[）)]", cl[ct_idx:]):
                ct_ex_dur_bonus = {"minEx": int(m_exd.group(1)), "durationCt": int(m_exd.group(2))}
        ct_once = "1回まで" in cl
        cl_flat = _strip_balanced_parens(cl)

        m_ct_dyn = re.search(r"行動CTをチーム内の異なるメイン属性の数×(\d+(?:\.\d+)?)[％%]短縮(?:[（(](\d+)CT[）)])?", cl)
        if m_ct_dyn:
            dur = int(m_ct_dyn.group(2)) if m_ct_dyn.group(2) else 10
            ct_mods.append({
                "mode": "shorten",
                "target": tgt,
                "pct": 0,
                "perDistinctMainAttr": float(m_ct_dyn.group(1)),
                "durationCt": dur,
                "minEx": ct_min_ex,
                "once": ct_once,
                "gate": dict(cl_gate) if cl_gate else None,
                "raw": cl,
            })
        else:
            m_ct_s = re.search(r"行動CT(?:を)?\s*(\d+(?:\.\d+)?)[％%]短縮", cl_flat)
            if m_ct_s and "敵" not in cl_flat[: m_ct_s.start()]:
                m_tail = re.search(r"短縮[（(](\d+)CT[）)]", cl)
                if not m_tail:
                    m_tail = re.search(r"短縮[^/]*?[（(](\d+)CT[）)]", cl)
                dur = int(m_tail.group(1)) if m_tail else (1 if ct_once else 10)
                ct_cb = None
                m_ct_p = re.search(r"行動CT(?:を)?\s*\d+(?:\.\d+)?[％%][（(]([^）)]+)[）)]短縮", cl)
                if m_ct_p:
                    pt = m_ct_p.group(1)
                    m_pv = re.search(r"(\d+(?:\.\d+)?)[％%]", pt)
                    if m_pv:
                        ct_cb = {"pct": float(m_pv.group(1)), "raw": pt}
                        if "チャージ状態" in pt:
                            ct_cb["onCharged"] = True
                        if "の場合" in pt:
                            ct_cb["filter"] = _extract_filter(pt)
                        if m_dp := re.search(r"異なるタイプの味方を(\d+)体以上", pt):
                            ct_cb["minDistinctProf"] = int(m_dp.group(1))
                        if m_mu := re.search(r"使用が(\d+)回目以下", pt):
                            ct_cb["maxSkillUses"] = int(m_mu.group(1))
                        if m_rm := re.search(r"新春晴餅が(\d+)以上", pt):
                            ct_cb["minSkillUses"] = int(m_rm.group(1))
                ct_mods.append({
                    "mode": "shorten",
                    "target": tgt,
                    "pct": float(m_ct_s.group(1)),
                    "condBonus": ct_cb,
                    "durationCt": dur,
                    "exDurationBonus": ct_ex_dur_bonus,
                    "minEx": ct_min_ex,
                    "once": ct_once,
                    "gate": dict(cl_gate) if cl_gate else None,
                    "raw": cl,
                })

        m_ct_d = re.search(r"行動CT(?:を)?\s*(\d+(?:\.\d+)?)[％%]遅延", cl_flat)
        if m_ct_d and "敵" not in cl_flat[: m_ct_d.start()]:
            m_tail = re.search(r"遅延[（(](\d+)CT[）)]", cl)
            dur = int(m_tail.group(1)) if m_tail else 10
            ct_cb = None
            m_ct_dp = re.search(r"行動CT(?:を)?\s*\d+(?:\.\d+)?[％%][（(]([^）)]+)[）)]遅延", cl)
            if m_ct_dp:
                pt = m_ct_dp.group(1)
                if m_he := re.search(r"ヒットした敵の数×(\d+(?:\.\d+)?)[％%]減少", pt):
                    ct_cb = {"reducePerHitEnemy": float(m_he.group(1)), "raw": pt}
            ct_mods.append({
                "mode": "delay",
                "target": tgt,
                "pct": float(m_ct_d.group(1)),
                "condBonus": ct_cb,
                "durationCt": dur,
                "raw": cl,
            })

        # 3. EX上昇アップ (with structured gate!)
        m_exu = re.search(r"EX上昇(?:を)?\s*(\d+(?:\.\d+)?)(?:アップ|上昇)(?:[（(](\d+)CT[）)])?", cl)
        if m_exu:
            dur = int(m_exu.group(2)) if m_exu.group(2) else 0
            if not dur:
                m_d = re.search(r"[（(](\d+)CT[）)]", cl[m_exu.end():])
                dur = int(m_d.group(1)) if m_d else 25
            ex_up.append({
                "target": tgt,
                "value": float(m_exu.group(1)),
                "durationCt": dur,
                "gate": dict(cl_gate) if cl_gate else None,
                "raw": cl,
            })

        # 4. EXゲージ direct gain / absorb (with exact recovery %!) / variable absorb / refund / unison bonus
        eg_gate = {}
        if m_r := re.search(r"ラッシュ(\d+)以上", cl):
            eg_gate["minRush"] = int(m_r.group(1))
        if "フルオーバーヒール" in cl:
            eg_gate["foh"] = True
        if "チャージ状態の時" in cl:
            eg_gate["charged"] = True
        if m_u := re.search(r"使用が(\d+)回目以降", cl):
            eg_gate["minSkillUse"] = int(m_u.group(1))
        if m_gcnt := re.search(r"([^、,]+?)の味方を(\d+)体以上編成", cl):
            eg_gate["allyCount"] = {"filter": _extract_filter(m_gcnt.group(1)), "min": int(m_gcnt.group(2))}
        if "このEXスキルで敵をスタンさせた場合" in cl:
            eg_gate["onEnemyStun"] = True
        if m_slv := re.search(r"元素の星紋がLV(\d+)以上", cl):
            eg_gate["minStarMarkLv"] = int(m_slv.group(1))

        m_rec_pct = re.search(r"(?:その内(?:の)?|そのうちの|減少させたEXゲージの内[、,]?)\s*(\d+)[％%]", cl)
        rec_pct = int(m_rec_pct.group(1)) if m_rec_pct else 100

        if "ユニゾン" in cl and re.search(r"EX(?:ゲージ)?(?:増加量|獲得量).*?(\d+)[％%]アップ", cl):
            m_ub = re.search(r"(\d+)[％%]アップ", cl)
            ex_gain.append({"kind": "unison_ex_pct", "value": float(m_ub.group(1)), "raw": cl})
        elif "味方のEXゲージを回復" in cl and (m_da := re.search(r"異なる属性の数×(\d+)吸収", cl)):
            # e.g. ルヴィネ EX2/EX2+: 元素の星紋LV4+ -> 異なる属性の数×20吸収 * 20% = attrCount * 4 EX!
            ex_gain.append({
                "kind": "absorb_distinct_attr",
                "coef": float(m_da.group(1)),
                "recoveryPct": rec_pct,
                "gate": eg_gate or None,
                "raw": cl,
            })
        elif "味方のEXゲージを回復" in cl and (m_aa := re.search(r"([^×、,]+?)の味方の数×(\d+)吸収", cl)):
            # e.g. レミカ (雷×40*50%), マリオン《葬礼》 (ネビュラ×16*100%)
            ex_gain.append({
                "kind": "absorb_ally_count",
                "filter": _extract_filter(m_aa.group(1)),
                "coef": float(m_aa.group(2)),
                "recoveryPct": rec_pct,
                "gate": eg_gate or None,
                "raw": cl,
            })
        elif "味方のEXゲージを回復" in cl and (m_ch := re.search(r"EXゲージを(\d+)減少.*?(\d+)[％%]味方のEXゲージを回復", cl)):
            # e.g. リア|騎士皇女 EX1: チャージ状態時 200減少 * 50% = +100 EX
            ex_gain.append({
                "kind": "absorb",
                "value": round(float(m_ch.group(1)) * int(m_ch.group(2)) / 100),
                "rawAbsorb": float(m_ch.group(1)),
                "recoveryPct": int(m_ch.group(2)),
                "gate": eg_gate or None,
                "raw": cl,
            })
        elif "味方のEXゲージを回復" in cl and (m_atk_ab := re.search(r"EXゲージを(\d+)\+自身の基礎ATK(\d+)ごと×(\d+)[（(]合計最大(\d+)[）)]吸収", cl)):
            # e.g. セーラ|マリンガンナー EX2: 20 + floor(baseAtk/150)*4 (max 80), 闇属性の味方のタイプが3タイプ以上
            m_dt = re.search(r"闇属性の味方のタイプが(\d+)タイプ以上", cl)
            atk_gate = dict(eg_gate)
            if m_dt:
                atk_gate["darkDistinctProfessions"] = int(m_dt.group(1))
            ex_gain.append({
                "kind": "absorb_atk_scaled",
                "base": float(m_atk_ab.group(1)),
                "stepAtk": float(m_atk_ab.group(2)),
                "coef": float(m_atk_ab.group(3)),
                "cap": float(m_atk_ab.group(4)),
                "recoveryPct": rec_pct,
                "gate": atk_gate or None,
                "raw": cl,
            })
        elif m_eg := re.search(r"味方のEXゲージ(?:を)?\s*(\d+(?:\.\d+)?)\s*(?:増加|回復|アップ)", cl):
            if "EX還元" in cl:
                m_r = re.search(r"ラッシュ数が(\d+)増加", cl)
                refund_gate = dict(eg_gate)
                if "minRush" not in refund_gate:
                    if m_ref_r := re.search(r"ラッシュ(\d+)以上の時[^/。]*EX還元を付与", full_text):
                        refund_gate["minRush"] = int(m_ref_r.group(1))
                ex_gain.append({
                    "kind": "ex_refund",
                    "value": float(m_eg.group(1)),
                    "rushThreshold": int(m_r.group(1)) if m_r else 30,
                    "gate": refund_gate or None,
                    "raw": cl,
                })
            else:
                ex_gain.append({"kind": "instant", "value": float(m_eg.group(1)), "gate": eg_gate or None, "raw": cl})
        elif m_eg2 := re.search(r"EXゲージ(?:を)?\s*(\d+(?:\.\d+)?)\s*(?:増加|回復|吸収)", cl):
            if "敵のEXゲージ" not in cl or "味方のEXゲージを回復" in cl:
                raw_v = float(m_eg2.group(1))
                eff_v = round(raw_v * rec_pct / 100) if "吸収" in cl else raw_v
                ex_gain.append({
                    "kind": "absorb" if "吸収" in cl else "instant",
                    "value": eff_v,
                    "rawAbsorb": raw_v if "吸収" in cl else None,
                    "recoveryPct": rec_pct if "吸収" in cl else 100,
                    "gate": eg_gate or None,
                    "raw": cl,
                })

        # 5. EX consumption reduction (skip skill-local `このEXスキルのEX消費量` already captured in self_ex_reduce)
        if "EX消費量" in cl and "このEXスキルのEX消費量" not in cl and "他星騎士から付与" not in cl and "EXスキル2のEX消費量" not in cl:
            # Determine exact target of EX cost reduction (prefer explicit `自身のEX消費量` -> self!)
            ecr_tgt = tgt
            if "自身のEX消費量" in cl:
                ecr_tgt = {"scope": "self", "filter": []}
            elif "一番右に配置されている味方2体のEX消費量" in cl:
                ecr_tgt = {"scope": "rightmost_n", "lanes": 2, "filter": []}
            elif m_rpos := re.search(r"自身の右(\d+)レーンにいる((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)味方のEX消費量", cl):
                ecr_tgt = {"scope": "right_self", "lanes": int(m_rpos.group(1)), "filter": _extract_filter(m_rpos.group(2))}
            elif m_lpos := re.search(r"自身の左(\d+)レーンにいる((?:(?!(?:味方|キャラ|敵|/|、|。)).)*?)味方のEX消費量", cl):
                ecr_tgt = {"scope": "left_self", "lanes": int(m_lpos.group(1)), "filter": _extract_filter(m_lpos.group(2))}
            elif "前から2番目にいる味方のEX消費量" in cl:
                ecr_tgt = {"scope": "front_nth", "rank": 2, "filter": []}

            # Parse optional gating condition on this reduction buff (inherit cl_gate for charged / partySubAttr / etc.)
            gate = dict(cl_gate) if cl_gate else {}
            if m_gcnt := re.search(r"([^、,]+?)の味方を(\d+)体以上編成している時", cl):
                flt = _extract_filter(m_gcnt.group(1))
                if flt:
                    ac_obj = {"filter": flt, "min": int(m_gcnt.group(2))}
                    if "かつ" in m_gcnt.group(1) and len(flt) >= 2:
                        ac_obj["matchAll"] = True
                    gate["allyCount"] = ac_obj
            if m_grush := re.search(r"ラッシュ(\d+)以上の時", cl):
                gate["minRush"] = int(m_grush.group(1))
            if m_gminu := re.search(r"使用が(\d+)回目以降", cl):
                gate["minSkillUse"] = int(m_gminu.group(1))
            if m_guni := re.search(r"味方(\d+)体以上ユニゾン時", cl):
                gate["minUnison"] = int(m_guni.group(1))
            if "フルオーバーヒール" in cl:
                gate["foh"] = True
            if "チャージ状態" in cl:
                gate["charged"] = True

            uses = 1 if "1回" in cl else (2 if "2回" in cl else 1)
            m_d = re.search(r"[（(](\d+)CT[）)]", cl)
            dur = int(m_d.group(1)) if m_d else 0

            # Multiplier form: EX消費量を<X>の数×<N>[%]減少
            m_mul = re.search(r"EX消費量を([^×]+?)×\s*(\d+(?:\.\d+)?)([％%]?)(?:減少|軽減)", cl)
            if m_mul:
                expr = m_mul.group(1)
                coef = float(m_mul.group(2))
                unit = "pct" if m_mul.group(3) else "flat"
                if "敵の数" in expr:
                    ex_cost_reduce.append({
                        "target": ecr_tgt, "kind": "enemy_count", "value": coef, "unit": unit,
                        "uses": uses, "durationCt": dur, "gate": gate or None, "raw": cl,
                    })
                else:
                    ex_cost_reduce.append({
                        "target": ecr_tgt, "kind": "ally_count", "countFilter": _extract_filter(expr),
                        "value": coef, "unit": unit, "uses": uses, "durationCt": dur, "gate": gate or None, "raw": cl,
                    })
            else:
                m_ecr = re.search(r"EX消費量(?:を)?\s*(\d+(?:\.\d+)?)([％%]?)(?:[（(]([^）)]+)[）)])?(?:減少|軽減)", cl)
                if m_ecr:
                    entry = {
                        "target": ecr_tgt,
                        "kind": "flat_or_pct",
                        "value": float(m_ecr.group(1)),
                        "unit": "pct" if m_ecr.group(2) else "flat",
                        "uses": uses,
                        "durationCt": dur,
                        "gate": gate or None,
                        "raw": cl,
                    }
                    paren_cond = m_ecr.group(3) or ""
                    if paren_cond:
                        if m_u2 := re.search(r"味方2体のみのユニゾン時[、,]?\s*(\d+)", paren_cond):
                            entry["exactUnison2Value"] = float(m_u2.group(1))
                        if m_u3 := re.search(r"使用が(\d+)回目以下の時[、,]?\s*(\d+)", paren_cond):
                            entry["maxSkillUsesCond"] = {"maxUses": int(m_u3.group(1)), "value": float(m_u3.group(2))}
                    ex_cost_reduce.append(entry)

        # 6. Charge / Super Charge grant (with full gate, action count & priority activation)
        if re.search(r"(?:スーパー)?チャージ(?:状態)?を付与", cl):
            is_super = "スーパーチャージ" in cl
            m_cuses = re.search(r"(\d+)回行動まで", cl)
            charge_grant.append({
                "target": tgt,
                "gate": dict(cl_gate) if cl_gate else None,
                "isSuperCharge": is_super,
                "uses": int(m_cuses.group(1)) if m_cuses else (2 if is_super else 1),
                "priority": "優先発動" in cl,
                "raw": cl,
            })

        # 7. Rush gain
        if m_rg := re.search(r"ラッシュ(?:数)?(?:が|を)?\s*(\d+)\s*(?:増加|アップ)", cl):
            if "EX還元" not in cl:
                rush_gain.append({"mode": "flat", "value": int(m_rg.group(1)), "raw": cl})
        elif "ラッシュ増加数が倍" in cl:
            m_d = re.search(r"[（(](\d+)CT[）)]", cl)
            rg_tgt = {"scope": "self", "filter": []} if "自身の通常攻撃" in cl_body else tgt
            rush_gain.append({
                "mode": "double",
                "target": rg_tgt,
                "value": 2,
                "durationCt": int(m_d.group(1)) if m_d else 5,
                "gate": dict(cl_gate) if cl_gate else None,
                "raw": cl,
            })

        # 8. Knockback & Forced Backward Move (exclude knockback immunity & warp-immunity notes)
        is_kb_immune = bool(re.search(r"ノックバック(?:を)?無効|強制移動は除く|強制移動無効対象外", cl))
        if not is_kb_immune:
            if m_kb := re.search(
                r"(?:\[通\]\d+)?(?:\[EX\])?(\d+)(?:[～〜~](?:\[通\]\d+)?(?:\[EX\])?(\d+))?(?:\s*[（(][^）)]*(?:[（(][^）)]*[）)][^）)]*)*[）)])?\s*ノックバック",
                cl,
            ):
                kb_entry = {
                    "min": int(m_kb.group(1)),
                    "max": int(m_kb.group(2) or m_kb.group(1)),
                    "moveType": "knockback",
                    "raw": cl,
                }
                if m_cond := re.search(r"[（(][^）)]*の時[、，]\s*(?:\[通\]\d+)?(?:\[EX\])?(\d+)(?:[～〜~](?:\[通\]\d+)?(?:\[EX\])?(\d+))?", cl):
                    kb_entry["condMin"] = int(m_cond.group(1))
                    kb_entry["condMax"] = int(m_cond.group(2) or m_cond.group(1))
                knockback.append(kb_entry)
            elif m_fm := re.search(
                r"(?:\[通\]\d+)?(?:\[EX\])?(\d+)(?:[～〜~](?:\[通\]\d+)?(?:\[EX\])?(\d+))?\s*後方に強制移動",
                cl,
            ):
                knockback.append({
                    "min": int(m_fm.group(1)),
                    "max": int(m_fm.group(2) or m_fm.group(1)),
                    "moveType": "forced_move",
                    "raw": cl,
                })

    return {
        "exCost": base_cost,
        "consumeAll": consume_all,
        "minExReq": min_ex_req,
        "minExFloor": min_ex_floor,
        "immuneOtherExReduce": immune_other_ex_reduce,
        "selfExReduce": self_ex_reduce,
        "notesAdvance": notes_advance,
        "ctMods": ct_mods,
        "exUp": ex_up,
        "exGain": ex_gain,
        "exCostReduce": ex_cost_reduce,
        "chargeGrant": charge_grant,
        "rushGain": rush_gain,
        "knockback": knockback,
        "returnPos": return_pos,
        "grantReturnPos": grant_return_pos,
        "grantsStealth": grants_stealth,
        "stealthGrant": stealth_grant,
        "allyWarp": ally_warp,
        "chargeReturnShorten": charge_return_shorten,
        "moveSpeedMod": move_speed_mod,
        "reAdvent": re_advent,
    }


def load_v215_workbook_extras():
    """Extract authoritative v2.1.5 角色库, 技能库, and シスター sheet metadata."""
    import openpyxl

    wb_path = ROOT / "クルスタ伤害计算器ver2.1.6.xlsx"
    wb = openpyxl.load_workbook(wb_path, data_only=True)
    wb_f = openpyxl.load_workbook(wb_path, data_only=False)

    # Role library (角色库): A=角色, B=卡面, C=键, D=编号, E=属性, F=阵营, G=类型, H=攻击类型, I=所属, J=定位, K=状态异常, L=固有/觉醒名, M=通常状态, N=觉醒状态/神属性?
    ws_role = wb["角色库"]
    role_headers = [nfc(ws_role.cell(3, c).value) for c in range(1, ws_role.max_column + 1)]
    cards_from_xl = {}
    for r in range(4, ws_role.max_row + 1):
        name = nfc(ws_role.cell(r, 1).value)
        title = nfc(ws_role.cell(r, 2).value)
        if not name or not title:
            continue
        row_dict = {role_headers[c - 1]: nfc(ws_role.cell(r, c).value) for c in range(1, len(role_headers) + 1) if role_headers[c - 1]}
        cards_from_xl[f"{name}|{title}"] = row_dict

    # Skill library (技能库)
    ws_sk = wb["技能库"]
    ws_sk_f = wb_f["技能库"]
    sk_headers = [nfc(ws_sk.cell(3, c).value) for c in range(1, ws_sk.max_column + 1)]
    skills_from_xl = {}
    for r in range(4, ws_sk.max_row + 1):
        a, b, c_name = nfc(ws_sk.cell(r, 1).value), nfc(ws_sk.cell(r, 2).value), nfc(ws_sk.cell(r, 3).value)
        if not a or not b or not c_name:
            continue
        key = f"{a}|{b}|{c_name}"
        row_vals = {}
        row_forms = {}
        for ci in range(1, len(sk_headers) + 1):
            h = sk_headers[ci - 1]
            if not h:
                continue
            row_vals[h] = nfc(ws_sk.cell(r, ci).value)
            fv = ws_sk_f.cell(r, ci).value
            if isinstance(fv, str) and fv.startswith("="):
                row_forms[h] = nfc(fv)
        skills_from_xl[key] = {"row": r, "vals": row_vals, "forms": row_forms}

    # Sister sheet (シスター)
    ws_sis = wb["シスター"]
    sis_headers = [nfc(ws_sis.cell(3, c).value) for c in range(1, ws_sis.max_column + 1)]
    sisters_from_xl = []
    for r in range(4, ws_sis.max_row + 1):
        nm = nfc(ws_sis.cell(r, 1).value)
        if not nm:
            continue
        sisters_from_xl.append({sis_headers[c - 1]: nfc(ws_sis.cell(r, c).value) for c in range(1, len(sis_headers) + 1) if sis_headers[c - 1]})

    # Default inputs snapshot from ver2.1.5 for reference / parity fixture
    wb.close()
    wb_f.close()
    return cards_from_xl, skills_from_xl, sisters_from_xl, role_headers, sk_headers


def main():
    wiki = fetch_wiki_char_stats(force=False)
    wiki_by_no = wiki["byNo"]
    wiki_max_records = {}
    if WIKI_MAX_CACHE.exists():
        wm_json = json.loads(WIKI_MAX_CACHE.read_text(encoding="utf-8"))
        wiki_max_records = wm_json.get("byKey") or wm_json.get("byNo") or {}

    # Build title+char index over wiki_max_records (NEVER join by 6-digit `no`, since las-ely.net and Wiki IDs diverge!)
    def _norm_title(s: str) -> str:
        return re.sub(r"[\s・･!！?？★☆♪♥♡～〜~「」『』\[\]［］()（）]", "", s or "").lower()

    wiki_max_by_title = {}
    wiki_max_by_ntitle = {}
    for wm in wiki_max_records.values():
        t = (wm.get("title") or "").strip()
        if t:
            wiki_max_by_title.setdefault(t, []).append(wm)
            wiki_max_by_ntitle.setdefault(_norm_title(t), []).append(wm)

    # Load Wiki unique accessories (Lv50 MAX) and index by title + normalized title
    wiki_acc = fetch_wiki_accessories(force=False)
    wiki_acc_by_title = {}
    wiki_acc_by_ntitle = {}
    for acc_rec in wiki_acc.get("items", []):
        t = (acc_rec.get("title") or "").strip()
        if t:
            wiki_acc_by_title.setdefault(t, []).append(acc_rec)
            wiki_acc_by_ntitle.setdefault(_norm_title(t), []).append(acc_rec)

    prof_to_norm = {
        "ATK": "アタック", "DEF": "ディフェンス", "HEAL": "ヒール",
        "SPD": "スピード", "SUP": "サポート",
    }

    catalog = json.loads((REF_DIR / "data" / "skill_catalog.json").read_text(encoding="utf-8"))
    chars_raw = json.loads((REF_DIR / "chars_all.json").read_text(encoding="utf-8"))
    chars_by_no = {c["no"]: c for c in chars_raw}
    sister_raw = json.loads((REF_DIR / "sister.json").read_text(encoding="utf-8"))

    # Load BWIKI Chinese names (302 cards + 77 sisters) & rewritten v2 skill translations (949 skills + 77 sisters)
    bwiki_names = {"chars": {}, "cards": {}, "sisters": {}}
    if BWIKI_NAMES_CACHE.exists():
        bwiki_names = json.loads(BWIKI_NAMES_CACHE.read_text(encoding="utf-8"))
    bwiki_chars_zh = nfc_dict(bwiki_names.get("chars") or {})
    bwiki_cards_zh = nfc_dict(bwiki_names.get("cards") or {})
    bwiki_sisters_zh = nfc_dict(bwiki_names.get("sisters") or {})

    skill_tr_v2 = {"skills": {}, "sisters": {}}
    if SKILL_TR_V2_CACHE.exists():
        skill_tr_v2 = json.loads(SKILL_TR_V2_CACHE.read_text(encoding="utf-8"))
    tr_v2_skills = nfc_dict(skill_tr_v2.get("skills") or {})
    tr_v2_sisters = nfc_dict(skill_tr_v2.get("sisters") or {})

    # Fallback legacy Chinese translations keyed by source text (only used if v2 missing)
    tr_path = ROOT / "kurusta-html" / "src" / "skill-translations.json"
    tr_by_source = {}
    if tr_path.exists():
        tr_data = json.loads(tr_path.read_text(encoding="utf-8-sig"))
        for entry in (tr_data.get("entries") or {}).values():
            src = (entry.get("source") or "").strip()
            zh = (entry.get("zh") or "").strip()
            if src and zh:
                tr_by_source[src] = zh

    wiki_ua_by_key = {}
    if WIKI_UA_CACHE.exists():
        try:
            ua_payload = json.loads(WIKI_UA_CACHE.read_text(encoding="utf-8"))
            wiki_ua_by_key = nfc_dict(ua_payload.get("byKey") or {})
        except Exception as exc:
            print(f"WARN: failed to load {WIKI_UA_CACHE}: {exc}")

    cards_xl, skills_xl, sisters_xl, role_headers, sk_headers = load_v215_workbook_extras()
    print(f"Loaded v2.1.5 workbook: cards={len(cards_xl)}, skills={len(skills_xl)}, sisters={len(sisters_xl)}")

    # Build unified cards list
    cards = []
    card_index = {}
    matched_wiki = 0
    mismatch_errors = []

    for card_key, rdata in cards_xl.items():
        name, title = card_key.split("|", 1)
        no = str(rdata.get("编号") or "").strip().lstrip("'")
        is_sister = (name == "シスター")
        attr_xl = rdata.get("属性") or ""
        prof_xl = rdata.get("类型") or ""
        prof_norm = prof_to_norm.get(prof_xl, prof_xl)

        w_max = None
        if not is_sister:
            cands = wiki_max_by_title.get(title) or wiki_max_by_ntitle.get(_norm_title(title)) or []
            if len(cands) == 1:
                w_max = cands[0]
            elif len(cands) > 1:
                base_nm = name.split("《")[0].split("(")[0].split("（")[0]
                for cand in cands:
                    if cand.get("char") == name or cand.get("baseChar") == base_nm or (cand.get("baseChar") and cand.get("baseChar") in name):
                        if prof_to_norm.get(cand.get("type"), cand.get("type")) == prof_norm:
                            w_max = cand
                            break
                if not w_max:
                    for cand in cands:
                        if cand.get("char") == name or (cand.get("baseChar") and cand.get("baseChar") in name):
                            w_max = cand
                            break
                if not w_max:
                    w_max = cands[0]

            if w_max:
                matched_wiki += 1
                w_prof_norm = prof_to_norm.get(w_max.get("type"), w_max.get("type"))
                if (prof_norm and w_prof_norm != prof_norm) or (attr_xl and w_max.get("attr") != attr_xl):
                    mismatch_errors.append(
                        f"Card {card_key} ({attr_xl}/{prof_norm}) mismatched Wiki {w_max.get('wikiNo')} {w_max.get('title')} ({w_max.get('attr')}/{w_prof_norm})"
                    )
            else:
                mismatch_errors.append(f"Card {card_key} ({attr_xl}/{prof_norm}) not found in wiki_char_max_stats.json")

        w_init = (w_max.get("init") if w_max else None) or None

        acc_match = None
        if not is_sister:
            acc_cands = wiki_acc_by_title.get(title) or wiki_acc_by_ntitle.get(_norm_title(title)) or []
            if len(acc_cands) == 1:
                acc_match = acc_cands[0]
            elif len(acc_cands) > 1:
                base_nm = name.split("《")[0].split("(")[0].split("（")[0]
                for cand in acc_cands:
                    if cand.get("char") == name or (base_nm and base_nm in (cand.get("char") or "")):
                        if prof_to_norm.get(cand.get("type"), cand.get("type")) == prof_norm:
                            acc_match = cand
                            break
                if not acc_match:
                    for cand in acc_cands:
                        if cand.get("char") == name or (base_nm and base_nm in (cand.get("char") or "")):
                            acc_match = cand
                            break
                if not acc_match:
                    acc_match = acc_cands[0]
            if not acc_match:
                mismatch_errors.append(f"Card {card_key} not found in wiki_accessories.json")

        # Attach Wiki star-level unique abilities (ユニークアビリティ) when present
        ua_rec = wiki_ua_by_key.get(card_key) or {}
        raw_uas = ua_rec.get("uniqueAbilities") or []
        parsed_uas = []
        for u in raw_uas:
            st_lbl = str(u.get("star") or "").strip()
            m_st = re.search(r"★(\d)", st_lbl)
            parsed_uas.append({
                "star": int(m_st.group(1)) if m_st else 0,
                "label": st_lbl or "★3",
                "text": str(u.get("text") or "").strip(),
            })

        # Resolve BWIKI Chinese name & card title
        if is_sister:
            card_name_zh = "Sister"
            card_title_zh = bwiki_sisters_zh.get(title) or ""
        else:
            c_zh_info = bwiki_cards_zh.get(card_key) or {}
            card_name_zh = c_zh_info.get("nameZh") or bwiki_chars_zh.get(name) or ""
            card_title_zh = c_zh_info.get("titleZh") or ""

        # Default card.stats uses MAX (LV100, 親愛度LV30, ★5, コアLV3) without equipment/accessory
        card_obj = {
            "key": card_key,
            "name": name,
            "nameZh": card_name_zh,
            "title": title,
            "titleZh": card_title_zh,
            "no": no,
            "wikiNo": w_max.get("wikiNo", "") if w_max else "",
            "isSister": is_sister,
            "attribute": attr_xl,
            "race": rdata.get("阵营") or rdata.get("种族") or "",
            "profession": prof_norm,
            "attackType": rdata.get("攻击类型") or "",
            "belonging": rdata.get("所属") or "",
            "roles": rdata.get("角色定位") or "",
            "badStatus": rdata.get("状态异常") or "",
            "uniqueName": rdata.get("固有／覚醒 名") or "",
            "normalState": rdata.get("通常状態") or "",
            "awakeState": rdata.get("覚醒状態") or "",
            "autoGod": (rdata.get("神属性") or "") == "神",
            "uniqueAbilities": parsed_uas if (not is_sister and parsed_uas) else [],
            "accessory": {
                "no": acc_match["no"],
                "name": acc_match["name"],
                "level": 60,
                "hp": acc_match["hp"],
                "atk": acc_match["atk"],
                "exInit": acc_match["exInit"],
                "exUp": acc_match["exUp"],
                "ctDelta": acc_match["ctDelta"],
                "firstCtDelta": acc_match["firstCtDelta"],
                "crit": acc_match["crit"],
                "ability": acc_match["ability"],
            } if acc_match else None,
            "stats": {
                "hp": w_max["hp"] if w_max else 0,
                "atk": w_max["atk"] if w_max else 0,
                "exInit": w_max["exInit"] if w_max else 40,
                "exUp": w_max["exUp"] if w_max else 100,
                "ctMin": w_max["ctMin"] if w_max else 15,
                "ctMax": w_max["ctMax"] if w_max else 19,
                "crit": w_max["crit"] if w_max else 6.0,
                "weight": w_max["weight"] if w_max else 30,
                "rarity": w_max.get("rarity", 3) if w_max else 3,
                "releaseDate": w_max.get("releaseDate", "") if w_max else "",
                "obtain": w_max.get("obtain", "") if w_max else "",
                "source": w_max.get("source", "wiki_max_core3") if w_max else "missing",
                "core3Corrected": w_max.get("core3Corrected", []) if w_max else [],
                "init": w_init,
            } if not is_sister else None,
        }
        card_index[card_key] = len(cards)
        cards.append(card_obj)

    if mismatch_errors:
        raise RuntimeError("Wiki card identity/profession mismatch:\n  " + "\n  ".join(mismatch_errors[:20]))

    # Authoritative Wiki individual-page errata where the summary table (シスタースキル効果一覧) had typos
    SISTER_PASSIVE_ERRATA = {
        "ネーゼマイン【悪戯】": (
            "闇属性または攻撃タイプ魔法の味方の基礎ATK5%アップ",
            "人間または神族の味方の基礎ATK5%アップ",
        ),
    }

    # Also build Sister details lookup (normalize newlines in names & look up race from dict)
    sisters = []
    races_map = sister_raw.get("races", {}) if isinstance(sister_raw.get("races"), dict) else {}
    for row in sister_raw.get("rows", []):
        if len(row) < 9:
            continue
        sis_name = re.sub(r"\s+", "", (row[1] or ""))
        passive_txt = (row[4] or "").strip()
        if sis_name in SISTER_PASSIVE_ERRATA:
            old_s, new_s = SISTER_PASSIVE_ERRATA[sis_name]
            passive_txt = passive_txt.replace(old_s, new_s)
        trigger_txt = (row[5] or "").strip()
        target_txt = (row[6] or "").strip()
        active_txt = (row[7] or "").strip()
        charge_speed = (row[8] or "").strip()
        sis_tr = tr_v2_sisters.get(sis_name) or {}
        sisters.append({
            "name": sis_name,
            "nameZh": bwiki_sisters_zh.get(sis_name) or "",
            "attribute": (row[2] or "").strip(),
            "type": (row[3] or "").strip(),
            "race": races_map.get(sis_name, ""),
            "passiveText": passive_txt,
            "passiveZh": sis_tr.get("passiveZh") or "",
            "trigger": trigger_txt,
            "triggerZh": sis_tr.get("triggerZh") or "",
            "activeTarget": target_txt,
            "activeTargetZh": sis_tr.get("activeTargetZh") or "",
            "activeText": active_txt,
            "activeZh": sis_tr.get("activeZh") or "",
            "chargeSpeed": charge_speed,
            "obtain": (row[9] or "").strip() if len(row) > 9 else "",
            "releaseDate": (row[10] or "").strip() if len(row) > 10 else "",
            "passiveLoop": parse_loop_effects("编队", passive_txt, is_sister=True),
            "activeLoop": parse_loop_effects("アクティブ", active_txt, is_sister=True),
        })

    # Map catalog records by legacy_key for structured metadata (NFC-normalized)
    cat_by_key = {nfc(rec["legacy_key"]): rec for rec in catalog["records"]}

    # Load authoritative Wiki EX skill costs (fixes 300-cost Guardian Angels & 0-cost skills)
    wiki_costs_path = ROOT / "kurusta-web" / "data" / "wiki_skill_costs.json"
    wiki_costs_by_card = {}
    if wiki_costs_path.exists():
        raw_wc = json.loads(wiki_costs_path.read_text(encoding="utf-8"))
        for wk, info in raw_wc.items():
            norm_wk = wk.replace("（", "(").replace("）", ")")
            wiki_costs_by_card[wk] = info.get("entries", [])
            wiki_costs_by_card[norm_wk] = info.get("entries", [])

    def lookup_wiki_ex_cost(title_s, name_s, sk_label_s, sk_name_s):
        wk1 = f"{title_s}|{name_s}"
        wk2 = wk1.replace("（", "(").replace("）", ")")
        ents = wiki_costs_by_card.get(wk1) or wiki_costs_by_card.get(wk2)
        if not ents:
            return None
        norm_target = re.sub(r"[\s・＋+]", "", sk_name_s or "")
        if norm_target:
            for e in ents:
                if isinstance(e.get("cost"), int):
                    if re.sub(r"[\s・＋+]", "", e.get("skillName", "")) == norm_target:
                        return e["cost"]
        int_ents = [e for e in ents if isinstance(e.get("cost"), int)]
        if len(int_ents) in (2, 3) and not (title_s == "流星ライダー" and name_s == "アポロ"):
            if sk_label_s.startswith("EX1"):
                return int_ents[0]["cost"]
            if sk_label_s.startswith("EX2+"):
                return int_ents[-1]["cost"]
            if sk_label_s.startswith("EX2"):
                return int_ents[1]["cost"]
        return None

    # Build unified skills list from v2.1.5 技能库 (preserving exact v2.1.5 records & order)
    skills = []
    loop_stats = {"notes": 0, "ct": 0, "exUp": 0, "exGain": 0, "exReduce": 0, "charge": 0, "trMatched": 0}

    # Locate special helper columns in 技能库 headers
    # In 技能库: columns 1..74 include 角色, 卡面, 技能, 键, 技能名, 倍率, 次数, 范围, 6x7 effects, 原文, 全文, var_type, var_coef, var_cap, extra_hits, subattr_*, heal_*, etc.
    for key, sinfo in skills_xl.items():
        vals = sinfo["vals"]
        forms = sinfo["forms"]
        cat = cat_by_key.get(key)
        name, title, skill_label = key.split("|", 2)
        is_sister = (name == "シスター")

        # Extract 6 effect slots directly from v2.1.5 Excel values (plus catalog structured fields where matching)
        effects = []
        for idx in range(1, 7):
            etype = vals.get(f"效果{idx}类型")
            if not etype or etype == "不使用":
                continue
            eval_num = vals.get(f"效果{idx}数值%")
            ecaliber = vals.get(f"效果{idx}口径") or ""
            eref_def = vals.get(f"效果{idx}参照数")
            ecap = vals.get(f"效果{idx}封顶")
            econd = vals.get(f"效果{idx}条件") or ""
            edur = vals.get(f"效果{idx}持续CT")

            # Check if v2.1.5 attached dynamic formulas (battle_conditions / enju_unison / player_inputs / fix_ixion_gate)
            f_val = forms.get(f"效果{idx}数值%")
            f_ref = forms.get(f"效果{idx}参照数")
            f_cond = forms.get(f"效果{idx}条件")

            cat_eff = None
            if cat and idx - 1 < len(cat.get("effects", [])):
                cat_eff = cat["effects"][idx - 1]

            # Recover original ungated base value when Excel cached 0 due to default-team gate
            base_val = float(eval_num) if isinstance(eval_num, (int, float)) else 0.0
            if f_val:
                m_orig = re.search(r",([0-9]+(?:\.[0-9]+)?),0\)$", f_val)
                if m_orig:
                    base_val = float(m_orig.group(1))
                elif cat_eff and isinstance(cat_eff.get("value"), (int, float)):
                    base_val = float(cat_eff["value"])

            effects.append({
                "slot": idx,
                "type": str(etype),
                "value": base_val,
                "caliber": str(ecaliber),
                "refDefault": float(eref_def) if isinstance(eref_def, (int, float)) else (1.0 if eref_def in (None, "") else 0.0),
                "cap": float(ecap) if isinstance(ecap, (int, float)) and ecap > 0 else 0.0,
                "condition": str(econd),
                "durationCt": float(edur) if isinstance(edur, (int, float)) else 0.0,
                "refKind": (cat_eff or {}).get("reference", {}).get("kind"),
                "refTags": (cat_eff or {}).get("reference", {}).get("tags", []),
                "dynamicFormula": {
                    "value": f_val,
                    "ref": f_ref,
                    "cond": f_cond,
                } if any((f_val, f_ref, f_cond)) else None,
            })

        full_text = str(vals.get("技能全文") or vals.get("效果原文（/ 分隔）") or "")
        effect_text = str(vals.get("效果原文（/ 分隔）") or "")
        if is_sister and title in SISTER_PASSIVE_ERRATA:
            old_s, new_s = SISTER_PASSIVE_ERRATA[title]
            full_text = full_text.replace(old_s, new_s)
            effect_text = effect_text.replace(old_s, new_s)
        # Fill missing RUSH cap values & conditional bonuses for Sister skills from authoritative text
        if is_sister:
            SISTER_SKILL_CAPS = {
                ("蘭美【Xmas】", "チームスキル", 2): 30.0,
                ("シノ", "チームスキル", 3): 30.0,
                ("ラクシャ", "チームスキル", 2): 30.0,
                ("ラクシャ", "アクティブ", 1): 250.0,
                ("パテル", "アクティブ", 1): 300.0,
                ("リーリア", "アクティブ", 1): 250.0,
                ("リィベル【中華】", "チームスキル", 2): 20.0,
            }
            for ef in effects:
                c_fix = SISTER_SKILL_CAPS.get((title, skill_label, ef["slot"]))
                if c_fix and ef["cap"] <= 0:
                    ef["cap"] = c_fix
            if title == "リィベル【中華】" and skill_label == "チームスキル" and not any(ef.get("condition") == "@SAME_MAIN3" for ef in effects):
                effects.append({
                    "slot": max((ef["slot"] for ef in effects), default=0) + 1,
                    "type": "属性伤害",
                    "value": 15.0,
                    "caliber": "单个·前提:同主属性≥3体",
                    "refDefault": 1.0,
                    "cap": 0.0,
                    "condition": "@SAME_MAIN3",
                    "durationCt": 0.0,
                    "refKind": "single",
                    "refTags": [],
                    "dynamicFormula": None,
                })
        zh_tr = tr_v2_skills.get(key) or tr_by_source.get(full_text.strip()) or tr_by_source.get(effect_text.strip()) or ""
        if zh_tr:
            loop_stats["trMatched"] += 1

        # Parse EX-loop structured effects
        loop_meta = parse_loop_effects(skill_label, full_text, is_sister=is_sister)
        if not is_sister and not loop_meta["consumeAll"] and (skill_label.startswith("EX1") or skill_label.startswith("EX2")):
            wc = lookup_wiki_ex_cost(title, name, skill_label, str(vals.get("技能名") or ""))
            if wc is not None:
                loop_meta["exCost"] = wc
        if loop_meta["notesAdvance"]: loop_stats["notes"] += 1
        if loop_meta["ctMods"]: loop_stats["ct"] += 1
        if loop_meta["exUp"]: loop_stats["exUp"] += 1
        if loop_meta["exGain"]: loop_stats["exGain"] += 1
        if loop_meta["exCostReduce"]: loop_stats["exReduce"] += 1
        if loop_meta["chargeGrant"]: loop_stats["charge"] += 1

        # Extract heal & subattr & extra hits metadata from 技能库 columns
        heal_base = vals.get("治療量・基数％（自动・勿删）") or 0
        heal_coef = vals.get("治療量・人数係数％（自动・勿删）") or 0
        heal_t1 = vals.get("治疗量・人数标签1（自动・勿删）") or ""
        heal_t2 = vals.get("治疗量・人数标签2（自动・勿删）") or ""

        raw_sub_self = str(vals.get("副属性（自身付与・自动・勿删）") or "").strip()
        # Only keep subAttrSelf when the skill text explicitly grants a sub-attribute (never on skills that merely require an existing sub-attribute!)
        has_explicit_sub_grant = bool(
            full_text and re.search(r"サブ属性[」」]?を付与|サブ属性[」」]?に付与|メイン属性と同じ「サブ属性」|コピーし", full_text)
        )
        sub_self = raw_sub_self if (raw_sub_self in ("炎", "水", "雷", "光", "闇") and has_explicit_sub_grant) else ""
        gv_self = vals.get("付与・自（自动・勿删）") or ""
        gv_others = []
        for gi in (1, 2, 3):
            ga = vals.get(f"付与・他{gi}属性（自动・勿删）")
            gw = vals.get(f"付与・他{gi}对象（自动・勿删）")
            gc = vals.get(f"付与・他{gi}条件（自动・勿删）")
            if ga and ga != "-":
                gv_others.append({"attr": str(ga), "who": str(gw or ""), "cond": str(gc or "")})

        rate_val = vals.get("技能倍率%")
        rate_f = forms.get("技能倍率%")
        base_rate = float(rate_val) if isinstance(rate_val, (int, float)) else 0.0
        if rate_f:
            m_rf = re.search(r",([0-9]+(?:\.[0-9]+)?),([0-9]+(?:\.[0-9]+)?)\)$", rate_f)
            if m_rf:
                # =IF(cond, boosted, base) or =IF(cond, orig, 0)
                base_rate = float(m_rf.group(1)) if float(m_rf.group(2)) == 0 else float(m_rf.group(2))
        hits_val = vals.get("攻击次数")
        extra_hits = vals.get("追加段数上限（自动・勿删）") or 0
        attr_cnt_val = vals.get("属性计数值（自动・勿删）") or 0

        raw_range = str(vals.get("攻击范围") or "单体")
        # Normalize incomplete Excel range labels ('レーン' / '其他（见原文）') from fullText
        if raw_range in ("レーン", "其他（见原文）") and full_text:
            m_lane = re.search(r"対象とその左右(\d+)レーン", full_text)
            if m_lane:
                raw_range = f"目标+左右{m_lane.group(1)}"
            elif raw_range == "其他（见原文）" and base_rate > 0:
                dmg_prefix = full_text.split("ダメージ")[0] if "ダメージ" in full_text else full_text
                if re.search(r"敵全体(?:に|の)", dmg_prefix):
                    raw_range = "全体"
                elif re.search(r"敵単体(?:に|の)", dmg_prefix):
                    raw_range = "单体"

        if is_sister:
            sk_name_zh = "Sister"
            sk_title_zh = bwiki_sisters_zh.get(title) or ""
        else:
            sk_c_zh = bwiki_cards_zh.get(f"{name}|{title}") or {}
            sk_name_zh = sk_c_zh.get("nameZh") or bwiki_chars_zh.get(name) or ""
            sk_title_zh = sk_c_zh.get("titleZh") or ""

        skills.append({
            "key": key,
            "id": cat["id"] if cat else f"skill:{key}",
            "cardKey": f"{name}|{title}",
            "name": name,
            "nameZh": sk_name_zh,
            "title": title,
            "titleZh": sk_title_zh,
            "skill": skill_label,
            "skillName": str(vals.get("技能名") or ""),
            "skillCategory": str(vals.get("技能分类") or ""),
            "isSister": is_sister,
            "rate": base_rate,
            "rateFormula": rate_f,
            "hits": int(hits_val) if isinstance(hits_val, (int, float)) else 0,
            "extraHitsDefault": int(extra_hits) if isinstance(extra_hits, (int, float)) else 0,
            "range": raw_range,
            "varType": str(vals.get("倍率変数（OH/EX/RUSH）") or ""),
            "varCoef": float(vals.get("倍率係数") or 0) if isinstance(vals.get("倍率係数"), (int, float)) else 0.0,
            "varCap": float(vals.get("倍率変数封顶") or 0) if isinstance(vals.get("倍率変数封顶"), (int, float)) else 0.0,
            "effects": effects,
            "effectText": effect_text,
            "fullText": full_text,
            "zhText": zh_tr,
            "heal": {
                "base": float(heal_base) if isinstance(heal_base, (int, float)) else 0.0,
                "coef": float(heal_coef) if isinstance(heal_coef, (int, float)) else 0.0,
                "tag1": str(heal_t1),
                "tag2": str(heal_t2),
            } if heal_base else None,
            "subAttrSelf": str(sub_self) if sub_self and sub_self != "-" else "",
            "grantSpec": {
                "self": str(gv_self) if gv_self and gv_self != "-" else "",
                "others": gv_others,
            } if (gv_self and gv_self != "-") or gv_others else None,
            "attrCountValue": int(attr_cnt_val) if isinstance(attr_cnt_val, (int, float)) else 0,
            "loop": loop_meta,
        })

    # Extract accessory attr-count+1 cards (from 01_head / 02_parse convention)
    acc_attr_count_cards = []
    for c in chars_raw:
        # Known cards whose accessory grants 属性计数+1 (ルヴィネ 新たなる女神の器, アポロ プリティドール, etc.)
        pass

    db = {
        "version": "3.2.2",
        "dataDate": "2026-12-21",
        "builtAt": date.today().isoformat(),
        "sources": {
            "excelBaseline": "クルスタ伤害计算器ver2.1.6.xlsx",
            "wikiStats": wiki["source"],
            "wikiStatsCount": wiki["count"],
        },
        "summary": {
            "totalCards": len(cards),
            "charCards": sum(1 for c in cards if not c["isSister"]),
            "sisterCards": sum(1 for c in cards if c["isSister"]),
            "wikiStatsMatched": matched_wiki,
            "totalSkills": len(skills),
            "loopCoverage": loop_stats,
        },
        "cards": cards,
        "skills": skills,
        "sisters": sisters,
    }

    OUT_DB.write_text(json.dumps(db, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_DB.stat().st_size / 1024
    print(f"Wrote {OUT_DB} ({size_kb:.1f} KB)")
    print("Summary:", json.dumps(db["summary"], ensure_ascii=False, indent=2))
    print("Skill headers sample:", sk_headers[:12], "...", sk_headers[-14:])


if __name__ == "__main__":
    main()
