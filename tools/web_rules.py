"""Reviewed Web rules that Excel does not express. See the cited release notes in src/changelog.js."""
from copy import deepcopy

if __package__:
    from .data_io import indexed, require
else:
    from data_io import indexed, require


def replace_fields(key, record, expected, **changes):
    """Check every replaced field, including its original value, to detect upstream conflicts."""
    require(set(changes) <= set(expected), f"{key}: unguarded correction")
    for field, value in expected.items():
        require(field in record and record[field] == value,
                f"{key}: recheck Web correction for {field}, expected {value!r}, got {record.get(field)!r}")
    record.update(changes)


def effect(skill, slot):
    matches = [e for e in skill["effects"] if e["slot"] == slot]
    require(len(matches) == 1, f"{skill['key']}: expected effect slot {slot}")
    return matches[0]


def move_card_after(skills, card, anchor):
    """Keep the Web release order for cards moved by workbook regrouping."""
    moved = [s for s in skills if s["cardKey"] == card]
    rest = [s for s in skills if s["cardKey"] != card]
    require(moved, f"Missing Web card {card}")
    pos = [s["key"] for s in rest].index(anchor) + 1
    skills[:] = rest[:pos] + moved + rest[pos:]


def apply_web_rules(cards, skills, sisters):
    by_card = indexed(cards, "key", "Web card")
    by_skill = indexed(skills, "key", "Web input skill")
    by_sister = indexed(sisters, "name", "Web Sister")

    # Mark audit: Natasha's enhanced variant has its own key, ID and translation.
    base = by_skill["ナターシャ|シーエージェント|EX2"]
    enhanced = deepcopy(base)
    key = base["key"] + "（强化）"
    require(key not in by_skill and "帯電が付与されている敵が4体以上の場合、60％" in base["fullText"],
            f"{key}: review new variant or changed source")
    enhanced.update(key=key, id=base["id"] + ":enh", skill=base["skill"] + "（强化）")
    replace_fields(key, effect(enhanced, 1), {"type": "易伤", "value": 40, "caliber": "单个"},
                   value=60, caliber="单个·强化变体(帯電敌≥4时60%易伤)")
    skills.insert(skills.index(base) + 1, enhanced)

    for label in ("EX2（强化）", "EX2+（强化）"):
        key = f"マハムート|降誕の聖夜竜|{label}"
        replace_fields(key, effect(by_skill[key], 2),
                       {"type": "标记", "condition": "雷/@MK_帯電", "caliber": "单个·目标ノーツ≥23·限雷属性攻击"},
                       caliber="单个·强化变体默认触发帯電(基础版需目标ノーツ≥23)")
    key = "リーエン|皇妃に仕える剣|EX2"
    require("炎属性の味方が4体以上の時" in by_skill[key]["fullText"], key)
    replace_fields(key, effect(by_skill[key], 1),
                   {"type": "标记", "caliber": "单个·无条件", "condition": "@MK_標的"},
                   caliber="单个·前提:炎属性の味方が4体以上の時", condition="@G炎N4/@MK_標的")
    for label in ("百合の蕾", "百合の花"):
        for suffix in ("", "（EX2+用）"):
            key = f"ラファエロ|カリスマ藝術家|{label}{suffix}"
            replace_fields(key, effect(by_skill[key], 1),
                           {"type": "标记", "caliber": "单体", "condition": f"@MK_{label}"},
                           type="不使用", caliber="倍率差分用状态(非全队标记易伤，已由EX2/EX2+自身倍率结算)")

    # v3.2.6: the target is defined by 竜灯状態, not the short state description.
    card = "リィベル|書を照らす光"
    key = card + "|オーバーラッシュ"
    require("光属性または自身に付与されたサブ属性と同じ属性の味方にオーバーラッシュ" in by_card[card]["awakeState"], key)
    replace_fields(key, effect(by_skill[key], 1), {"type": "别枠乘算", "condition": ""}, condition="光/@SUBATTR")

    # v3.3.0: distinguish the 40CT shield from the triggered 30CT buff and restrict Sister targeting.
    key = "クーシェン|空神メイド化計画|EX2"
    require("375％アップ（30CT）" in by_skill[key]["fullText"], key)
    replace_fields(key, effect(by_skill[key], 1), {"type": "加攻", "durationCt": 40}, durationCt=30)
    key = "シスター|イクシリオン【チョコ】|アクティブ"
    require(by_sister["イクシリオン【チョコ】"]["activeTarget"] == "神族または水属性の味方", key)
    replace_fields(key, effect(by_skill[key], 1), {"type": "加攻", "condition": ""}, condition="神族/水")

    # v3.2.3: keep the original case-sensitive Web IDs and the five-member / unison effects.
    xmas = "シスター|ヴィーナス【Xmas】"
    for label in ("チームスキル", "アクティブ"):
        key = f"{xmas}|{label}"
        replace_fields(key, by_skill[key], {"id": f"sister:ヴィーナス_xmas:skill:{label}"},
                       id=f"sister:ヴィーナス_Xmas:skill:{label}")
    team = by_skill[xmas + "|チームスキル"]
    gate = "神族または雷属性の味方を5体以上編成している時"
    require(len(team["effects"]) == 2 and gate in team["fullText"]
            and "相手スタン時のダメージ倍率を15%加算" in team["fullText"], team["key"])
    team["effects"].append({
        "slot": 3, "type": "眩晕加算", "value": 15, "caliber": f"单个·前提:{gate}",
        "refDefault": 1, "cap": 0, "condition": "雷/神族", "durationCt": 0,
        "refKind": "single", "refTags": [], "dynamicFormula": None,
    })
    active = by_skill[xmas + "|アクティブ"]
    require("ユニゾン体数×5%加算" in active["fullText"], active["key"])
    replace_fields(active["key"], effect(active, 1),
                   {"type": "暴伤", "value": 5, "caliber": "单个", "refDefault": 1, "refKind": "single"},
                   caliber="按合击体数×5%", refDefault=2, refKind="unison_count")

    # v3.3.1: pure support EX2s have no attack range. The Web Shino buff uses base ATK directly.
    for card in ("グロリア|大胆な晴れ着姿？", "シノ|楚々として艶やか"):
        key = card + "|EX2"
        replace_fields(key, by_skill[key], {"hits": 0, "rate": 0, "range": "单体"}, range="无")
    for label in ("EX1", "EX2", "EX2+"):
        key = f"シノ|楚々として艶やか|{label}"
        buff = effect(by_skill[key], 2)
        formula = buff["dynamicFormula"]
        require(buff["caliber"] == "每数·基础ATK÷200" and buff["refDefault"] == 16 and formula
                and formula["ref"] and "INDEX(" in formula["ref"] and formula["ref"].endswith(",16),16)")
                and not formula["value"] and not formula["cond"], f"Recheck Shino ATK reference: {key}")
        buff["dynamicFormula"] = None

    # The Sister text and its skill differ only in the width of the percent sign in this CT label.
    for name, sister in by_sister.items():
        active = by_skill.get(f"シスター|{name}|アクティブ")
        if active and sister["activeLoop"] != active["loop"]:
            original = deepcopy(sister["activeLoop"])
            for modifier in original["ctMods"]:
                modifier["raw"] = modifier["raw"].replace("%", "％")
            require(original == active["loop"], f"{name}: inconsistent Sister active skill")
            sister["activeLoop"] = original

    cards.sort(key=lambda c: (c["isSister"], c["no"]))
    skills.sort(key=lambda s: s["isSister"])  # stable within each block
    move_card_after(skills, "ヴィーナス|祝祭のフィクサー", "セシア《前夜》|夜明けにみるユメ|EX2（强化）")
    move_card_after(skills, xmas, "シスター|ナターシャ【HW】|アクティブ")
