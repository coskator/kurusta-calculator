"""Read-only workbook and cache joins used by the offline Web builder."""
import hashlib
import io
import re
from contextlib import closing

if __package__:
    from .data_io import indexed, insert_unique, nfc, read_json, require, same_keys
else:
    from data_io import indexed, insert_unique, nfc, read_json, require, same_keys

PROFESSIONS = {"ATK": "アタック", "DEF": "ディフェンス", "HEAL": "ヒール",
               "SPD": "スピード", "SUP": "サポート"}
ROLE_COLUMNS = {"角色", "卡面（称号）", "编号", "属性", "类型", "攻击类型", "所属",
                "状态异常", "固有／覚醒 名", "通常状態", "覚醒状態", "神属性"}
SKILL_COLUMNS = {
    "角色", "卡面（称号）", "技能", "技能分类", "技能名", "技能倍率%", "攻击次数", "攻击范围",
    "效果原文（/ 分隔）", "技能全文", "倍率変数（OH/EX/RUSH）", "倍率係数", "倍率変数封顶",
    "追加段数上限（自动・勿删）", "属性计数值（自动・勿删）", "副属性（自身付与・自动・勿删）",
    "付与・自（自动・勿删）", "治療量・基数％（自动・勿删）", "治療量・人数係数％（自动・勿删）",
    "治疗量・人数标签1（自动・勿删）", "治疗量・人数标签2（自动・勿删）",
    *(f"效果{i}{suffix}" for i in range(1, 7)
      for suffix in ("类型", "数值%", "口径", "参照数", "封顶", "条件", "持续CT")),
    *(f"付与・他{i}{suffix}（自动・勿删）" for i in range(1, 4) for suffix in ("属性", "对象", "条件")),
}


def library_rows(values, formulas, sheet, required, parts):
    rows = values[sheet].iter_rows(min_row=3)
    heads = [nfc(cell.value) for cell in next(rows)]
    names = [h for h in heads if h]
    require(len(names) == len(set(names)), f"{sheet}: duplicate header")
    require(required <= set(names), f"{sheet}: missing headers {sorted(required - set(names))}")
    if sheet == "角色库":
        require({"种族", "阵营"} & set(names), "角色库: missing race column")
    result = {}
    for row, (cells, originals) in enumerate(zip(rows, formulas[sheet].iter_rows(min_row=4), strict=True), 4):
        vals, forms = {}, {}
        for head, cell, original in zip(heads, cells, originals, strict=True):
            if not head:
                continue
            require(cell.data_type != "e", f"{sheet} row {row} {head}: {cell.value}")
            if original.data_type == "f":
                require(cell.value is not None, f"{sheet} row {row} {head}: missing recalculated cache")
                forms[head] = nfc(original.value)
            vals[head] = nfc(cell.value)
        fields = [vals[h] for h in parts]
        if not any(fields) and not any(vals.values()):
            continue
        require(all(isinstance(x, str) and x.strip() and "|" not in x for x in fields),
                f"{sheet} row {row}: invalid identity {fields}")
        key = "|".join(fields)  # literal columns, never the workbook's cached concatenation
        if sheet == "技能库":
            require(vals["技能名"] and vals["技能全文"], f"{key}: missing name or skill text")
            for h, v in vals.items():
                if h in ("技能倍率%", "攻击次数", "倍率係数", "倍率変数封顶", "追加段数上限（自动・勿删）",
                         "属性计数值（自动・勿删）", "治療量・基数％（自动・勿删）", "治療量・人数係数％（自动・勿删）") \
                        or re.fullmatch(r"效果[1-6](数值%|参照数|封顶|持续CT)", h):
                    require(v in (None, "") or type(v) in (int, float), f"{key}: invalid {h}={v!r}")
            for i in range(1, 7):
                if vals[f"效果{i}类型"] not in (None, "", "不使用") and vals[f"效果{i}数值%"] is None:
                    # A state descriptor with no numeric ATK in the source.
                    require(key == "アナ|賀正ウェルカム|賀正状態" and i == 1,
                            f"{key}: missing effect {i} value")
            item = {"vals": vals, "forms": forms}
        else:
            require(vals["属性"] and vals["类型"] and (vals.get("阵营") or vals.get("种族")),
                    f"{key}: missing attribute, profession or race")
            item = vals
        insert_unique(result, key, item, f"{sheet} row {row}")
    require(result, f"{sheet}: no data")
    return result


def load_workbook_libraries(path):
    import openpyxl

    # Both readers must see the same revision, even when WPS has the source open.
    content = path.read_bytes()
    with closing(openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)) as values, \
            closing(openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=False)) as forms:
        for sheet in ("角色库", "技能库"):
            require(sheet in values.sheetnames, f"{path}: missing {sheet}")
        cards = library_rows(values, forms, "角色库", ROLE_COLUMNS, ("角色", "卡面（称号）"))
        skills = library_rows(values, forms, "技能库", SKILL_COLUMNS, ("角色", "卡面（称号）", "技能"))
    same_keys(cards, {k.rsplit("|", 1)[0] for k in skills}, "workbook cards with skills")
    return cards, skills


def load_catalog(ref_dir, cards, skills):
    catalog = read_json(ref_dir / "data/skill_catalog.json")
    records = indexed(catalog["records"], "legacy_key", "catalog")
    indexed(catalog["records"], "id", "catalog skill id")
    same_keys(skills, records, "workbook / skill catalog")
    require(catalog["summary"]["record_count"] == len(records), "Stale skill_catalog record count")
    # The reference catalog records the exact snapshots it was made from.
    for source, file in (("characters", "chars_all.json"), ("sisters", "sister.json")):
        digest = hashlib.sha256((ref_dir / file).read_bytes()).hexdigest()
        require(digest == catalog["source_info"][source]["sha256"],
                f"{file}: source differs from skill_catalog.json. Refresh the reference snapshot first.")
    chars = indexed(read_json(ref_dir / "chars_all.json"), "no", "character number")
    for no, c in chars.items():
        key = nfc(f"{c['name']}|{c['title']}")
        require(key in cards and str(cards[key]["编号"]).lstrip("'") == no, f"Character number mismatch: {key}/{no}")
    # The workbook's auxiliary シスター sheet is not maintained for all releases.
    # Bind the canonical Sister rows to both the role list and the compiled skills.
    sisters = read_json(ref_dir / "sister.json")
    names = {}
    for row in sisters["rows"]:
        require(len(row) >= 9, f"Incomplete Sister row: {row[:2]}")
        name = nfc(re.sub(r"\s+", "", row[1]))
        insert_unique(names, name, row, "Sister row")
        card = cards.get(f"シスター|{name}")
        require(card and card["属性"] == row[2] and PROFESSIONS.get(row[3], row[3]) == card["类型"]
                and (card.get("阵营") or card.get("种族")) == sisters["races"].get(name),
                f"Sister identity mismatch: {name}")
    same_keys(names, sisters["races"], "Sister races")
    same_keys(cards, [nfc(f"{c['name']}|{c['title']}") for c in chars.values()]
              + [f"シスター|{name}" for name in names], "workbook / character and Sister snapshots")
    return records, sisters


# The EX-cost cache predates these releases. These are the reviewed Web prices, not Wiki rows.
WEB_EX_COSTS = {
    "大胆な晴れ着姿？|グロリア": {"ローペルス・ラ・ピエール": 100, "フォシューズ・フリュイド": 200},
    "楚々として艶やか|シノ": {"オーバーフルミネーション": 100, "エクスプロードランチャー": 200,
                         "サンライズカノン": 200},
}


def wiki_key(name, title):
    # Wiki/cache identities are title|character. A number alone is ambiguous (both クロト cards use 006001).
    name = name.replace("(ちぃ)", "（ちぃ）").replace("(クルくる)", "（クルくる）")
    if (name, title) == ("せつな", "桜花・紫桜忍軍"):
        name = "せつな《開花》"
    return f"{title}|{name}"


def cost_key(name):
    return re.sub(r"[\s・＋+]", "", nfc(name))


def build_cost_index(cache, panels):
    same_keys(panels, set(cache) | set(WEB_EX_COSTS), "Wiki / reviewed skill costs")
    prices = {}
    for key in panels:
        if key in cache:
            record = cache[key]
            require(not record.get("error") and record["entries"], f"{key}: failed Wiki EX cost cache")
            entries = [(e["skillName"], e["cost"]) for e in record["entries"]]
        else:
            entries = WEB_EX_COSTS[key].items()
        costs = {}
        for skill, price in entries:
            label = cost_key(skill)
            require(label and (price == "ALL" or type(price) is int and price >= 0),
                    f"{key}: invalid EX cost for {skill}")
            # Wiki includes duplicate headers for アポロ; equivalent prices do not conflict.
            require(label not in costs or costs[label] == price, f"{key}: conflicting EX costs for {skill}")
            costs[label] = price
        if key in WEB_EX_COSTS:
            require(costs == {cost_key(k): v for k, v in WEB_EX_COSTS[key].items()},
                    f"{key}: Wiki and reviewed Web costs differ. Review WEB_EX_COSTS.")
        prices[key] = costs
    return prices


def load_caches(data_dir, cards):
    names = read_json(data_dir / "bwiki_zh_names.json")
    stats = read_json(data_dir / "wiki_char_stats.json")
    panel_cache = read_json(data_dir / "wiki_char_max_stats.json")
    panels = panel_cache["byKey"]
    equipment = read_json(data_dir / "wiki_accessories.json")
    abilities = read_json(data_dir / "wiki_unique_abilities.json")
    costs = read_json(data_dir / "wiki_skill_costs.json")
    chars = {k: c for k, c in cards.items() if not k.startswith("シスター|")}
    sisters = {k.split("|", 1)[1] for k in cards if k.startswith("シスター|")}
    for field, expected in (("cards", chars), ("sisters", sisters), ("chars", {k.split("|")[0] for k in chars})):
        same_keys(expected, names[field], f"Chinese {field}")
        require(names["counts"][field] == len(names[field]), f"Incorrect {field} count in Chinese names")
    require(stats["source"] and stats["count"] == len(stats["byNo"]), "Invalid Wiki roster cache")
    require(panel_cache["total"] == panel_cache["wikiMaxCount"] == len(panels)
            and panel_cache["formulaFallbackCount"] == 0
            and panel_cache["core3CorrectedCount"] == sum(bool(p["core3Corrected"]) for p in panels.values()),
            "Invalid MAX cache counts or degraded MAX rows")
    require(equipment["level"] == 60 and equipment["count"] == len(equipment["items"]), "Invalid Lv60 cache")
    require(not abilities["failedKeys"] and abilities["totalCards"] == abilities["okCount"] == len(abilities["byKey"])
            and abilities["withUniqueAbilityCount"] == sum(bool(a["uniqueAbilities"]) for a in abilities["byKey"].values()),
            "Incomplete unique abilities cache")
    same_keys(chars, abilities["byKey"], "unique abilities")
    accessories = {}
    for a in equipment["items"]:
        insert_unique(accessories, f"{a['title']}|{a['char']}", a, "accessories")
    same_keys(panels, accessories, "MAX / accessories")
    same_keys({x["wikiNo"] for x in panels.values()}, stats["byNo"], "MAX / Wiki roster numbers")
    same_keys(stats["byNo"], panel_cache["byNo"], "MAX byNo")
    for no, row in panel_cache["byNo"].items():
        require(row["wikiNo"] == no == stats["byNo"][no]["no"] and row == panels.get(f"{row['title']}|{row['char']}"),
                f"Conflicting MAX compatibility index: {no}")

    mapped = {}
    for card_key, c in chars.items():
        key = wiki_key(*card_key.split("|"))
        insert_unique(mapped, key, card_key, "Wiki mapping")
        require(key in panels, f"{card_key}: missing MAX panel {key}")
        panel, acc, ua = panels[key], accessories[key], abilities["byKey"][card_key]
        require(key == f"{panel['title']}|{panel['char']}" and panel["attr"] == c["属性"]
                and PROFESSIONS.get(panel["type"], panel["type"]) == c["类型"]
                and panel["wikiNo"] == acc["no"] == ua["wikiNo"] and panel["type"] == acc["type"]
                and nfc(ua["key"]) == card_key and ua["no"] == str(c["编号"]).lstrip("'"),
                f"{card_key}: identity/attribute/profession mismatch")
        require(ua["ok"] and isinstance(ua["uniqueAbilities"], list) and acc["level"] == 60
                and panel["source"] == "wiki_max_core3" and not panel.get("fetchError")
                and panel["hp"] > 0 and panel["atk"] > 0 and 0 < panel["ctMin"] <= panel["ctMax"]
                and panel["init"]["atk"] > 0 and panel["init"]["hp"] > 0,
                f"{card_key}: missing or downgraded MAX / equipment / abilities")
    same_keys(mapped, panels, "Web cards / Wiki MAX")
    sources = {
        "wikiStats": stats["source"], "wikiStatsCount": len(stats["byNo"]),
        "wikiMaxStats": "wiki_char_max_stats.json#byKey", "wikiMaxStatsCount": len(panels),
        "wikiMaxUniqueNos": len(panel_cache["byNo"]),
        "wikiCostCards": len(costs), "webCostCards": len(set(panels) - set(costs)),
    }
    return names, panels, accessories, abilities["byKey"], build_cost_index(costs, panels), sources
