"""Official Lv10 Sister notices pending inclusion in the workbook and reference catalog."""
import re

if __package__:
    from .data_io import indexed, insert_unique, read_json, require, same_keys
else:
    from data_io import indexed, insert_unique, read_json, require, same_keys


SNAPSHOT = "new_sisters_20270101.json"
PATEL = "パテル【新春】"
KOUREI = "煌嶺【新春】"
NOTICES = {
    PATEL: ("27010115", "神族", "アタック", "ATK", "ハネツキ・フェスタ", "デス・インクバースト"),
    KOUREI: ("27010116", "魔族", "サポート", "SUP", "宝剣日和", "双華の舞"),
}


def add_new_year_sisters(cards, names, data_dir):
    """Join after validating the original caches. Never update the reference files in place."""
    snapshot = read_json(data_dir / SNAPSHOT)
    entries = indexed(snapshot["sisters"], "name", SNAPSHOT)
    same_keys(NOTICES, entries, SNAPSHOT)
    require(snapshot["date"] == "2027-01-01", f"Unexpected date in {SNAPSHOT}")
    for name, (notice, race, profession, _, team, active) in NOTICES.items():
        row = entries[name]
        url = "https://prod-dmmpcr.twinkle-star-knights.com/proxy/bottom/info/detail?game_token=&info_id=" + notice
        require(row["notice"] == url and row["attribute"] == "水" and row["race"] == race
                and row["profession"] == profession and row["teamSkill"] == team and row["activeSkill"] == active
                and row["obtain"] and row["trigger"].endswith("に発動"), f"{name}: check official notice {notice}")
        # Keep the in-game profession and conditional base ATK in sync with the source.
        group = f"{race}または水属性の味方"
        require(row["baseAtk"] == "味方全体の基礎ATK20％アップ" and row["limitBreak"] == group + "の基礎ATK5％アップ"
                and all(group in row[k] for k in ("passive", "awaken", "active"))
                and f"{group}の数×20％アップ" in row["passive"] and f"{group}の数×3％加算" in row["passive"],
                f"{name}: recheck formation effects against {notice}")
        key = f"シスター|{name}"
        require(key not in cards, f"{key}: workbook already contains this Sister. Review {SNAPSHOT}.")
        cards[key] = {"属性": row["attribute"], "种族": race, "类型": profession}
        # Use the existing localized Sister name, not a claim of new BWIKI coverage.
        insert_unique(names, name, names[name.removesuffix("【新春】")] + "【新春】", SNAPSHOT)
    return entries


def sister_rows(entries):
    """Convert to the same columns as the original Sister source, with unknown charge left blank."""
    for name, row in entries.items():
        passive = f"{row['baseAtk']}/〔緑〕{row['limitBreak']}\n{row['passive']}\n〔赤〕{row['awaken']}"
        target = f"{row['race']}または水属性の味方"
        if name == KOUREI:
            target = "攻撃対象となった敵単体\n" + target
        yield ["", name, row["attribute"], NOTICES[name][3], passive, row["trigger"].removesuffix("に発動"),
               target, row["active"], "", row["obtain"], "2027/01/01"]


def effects_for(row, passive):
    """Read value and duration pairs from reviewed clauses; runtime handles the conditional scaling."""
    name = row["name"]
    condition = "水/" + NOTICES[name][1]
    effects = []

    def numbers(field, pattern):
        match = re.search(pattern, row[field])
        require(match, f"{name}: recheck Lv10 {field} against {row['notice']}")
        return tuple(map(int, match.groups()))

    def add(kind, value, duration=0, *, caliber="单个", ref=1, cap=0):
        effects.append({
            "slot": len(effects) + 1, "type": kind, "value": value, "caliber": caliber, "refDefault": ref,
            "cap": cap, "condition": "" if kind == "易伤" else condition, "durationCt": duration,
            "refKind": "variable" if caliber.startswith("每数") else "single", "refTags": [], "dynamicFormula": None,
        })

    if passive:
        # Runtime adds the matching member count and Pater's four-profession bonus to slots 1 and 2.
        add("加攻", *numbers("passive", r"味方のATK(\d+)％アップ"))
        add("属性伤害", *numbers("awaken", r"味方の有利属性ダメージ倍率(\d+)％加算"))
        if name == KOUREI:
            value, cap = numbers("awaken", r"2回目以降.*相手スタン時のダメージ倍率を(\d+)％ずつ加算する（最大(\d+)％）")
            add("眩晕加算", value, caliber="每数·累加型·自身のアクティブスキルが2回目以降", ref=0, cap=cap)
        else:
            require("異なるタイプの味方を4体以上" in row["awaken"] and "倍率15％加算" in row["awaken"],
                    f"{name}: check four-profession bonus")
    elif name == PATEL:
        add("加攻", *numbers("active", r"^神族または水属性の味方のATK(\d+)％アップ（(\d+)CT）"))
        add("暴伤", *numbers("active", r"クリティカル時のダメージ倍率を(\d+)％加算（(\d+)CT）"))
        add("加攻", *numbers("active", r"敵のスタンゲージが0になった回数が5回以上の時、さらに神族または水属性の味方のATK(\d+)％アップ（(\d+)CT）"),
            caliber="单个·前提:敌方眩晕槽归零累计次数≥5", ref=0)
    else:
        add("易伤", *numbers("active", r"攻撃対象となった敵単体の被ダメージを異なるタイプの味方の数×(\d+)％増加（(\d+)CT）"),
            caliber="每数·異なるタイプの味方の数")
        add("加攻", *numbers("active", r"魔族または水属性の味方のATK(\d+)％アップ（(\d+)CT）"))
    return effects


def add_new_year_sister_skills(entries, cards, sisters, skills):
    details = indexed(sisters, "name", "Sister details")
    for name, row in entries.items():
        key = f"シスター|{name}"
        card, sister = cards[key], details[name]
        slug = name.removesuffix("【新春】") + "_新春"
        for label, field, name_field in (("チームスキル", "passive", "teamSkill"), ("アクティブ", "active", "activeSkill")):
            text = sister[field + "Text"]
            skills.append({
                "key": f"{key}|{label}", "id": f"sister:{slug}:skill:{label}", "cardKey": key,
                **{k: card[k] for k in ("name", "nameZh", "title", "titleZh", "isSister")},
                "skill": label, "skillName": row[name_field], "skillCategory": "シスター",
                "rate": 0, "rateFormula": None, "hits": 0, "extraHitsDefault": 0,
                "range": "单体", "varType": "", "varCoef": 0, "varCap": 0,
                "effects": effects_for(row, field == "passive"), "effectText": text.replace("\n", " / "),
                "fullText": text, "zhText": "", "heal": None, "subAttrSelf": "", "grantSpec": None,
                "attrCountValue": 0, "loop": sister[field + "Loop"],
            })
