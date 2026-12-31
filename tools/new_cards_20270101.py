"""Web New Year additions pending synchronization of the formal workbook and its catalog."""
import re

if __package__:
    from .data_io import indexed, read_json, require, same_keys
    from .data_sources import cost_key, wiki_key
else:
    from data_io import indexed, read_json, require, same_keys
    from data_sources import cost_key, wiki_key


SNAPSHOT = "new_cards_20270101.json"
PATEL = "パテル|死神の謹賀新年"
KOUREI = "煌嶺|女帝新春モード"
CARDS = {
    PATEL: ("079003", "神族", "アタック", "打撃", "淘春状態", 12, "流星学園附属/守護天使"),
    KOUREI: ("146002", "魔族", "サポート", "斬撃", "剣舞状態", 0, "所属なし"),
}
# Same bit order as parts/01_head.py. The category is card-wide, shared by all three EX skills.
ROLES = {
    "6149": "アタッカー(単体) / ATKアップ / 被ダメ増加(全体) / 弱点属性付与",
    "53": "アタッカー(単体) / ATKアップ / クリダメ加算 / CT短縮",
}
EX_SLOTS = (("ex1", "EX1"), ("ex2", "EX2"), ("ex2p", "EX2+"))


def plain_text(raw):
    """Keep both accessory tiers in the same format as the workbook's Japanese source."""
    text = raw.replace('<span class="noacce">', "[通]").replace('<span class="acce">', "[EX]")
    text = text.replace("</span>", "").replace("\r", "").strip()
    require(text and "<" not in text and ">" not in text, f"Unexpected markup in {SNAPSHOT}")
    return text


def add_new_year_cards(cards, data_dir):
    snapshot = read_json(data_dir / SNAPSHOT)
    rows = indexed(snapshot["cards"], "no", SNAPSHOT)
    same_keys({info[0] for info in CARDS.values()}, rows, SNAPSHOT)
    used = {str(row["编号"]).lstrip("'") for row in cards.values()}
    for key, (no, race, profession, attack, state, affiliation, belonging) in CARDS.items():
        row = rows[no]
        require(key not in cards and no not in used,
                f"{key}/{no}: workbook already contains this card. Review {SNAPSHOT} before merging.")
        require(f"{row['name']}|{row['title']}" == key and row["attribute"] == "水"
                and row["race"] == race and row["type"] == profession and row["attack_type"] == attack
                and row["belong"] == affiliation and row["unique_skill_name"] == state
                and row["role"] == ("6149" if key == PATEL else "53") and not row["bad_status"]
                and not row["ex1p_id"] and not row["ex1p_description"], f"{key}: recheck card source")
        normal = plain_text(row["normal_state"])
        if key == PATEL:
            # Official notice 27010104: the opening boundary depends on star rank,
            # despite las-ely marking 20/16 with the same tags as accessory bonuses.
            require("［[通]20[EX]16～最後方］" in normal, f"{key}: recheck opening 墨染 range")
            normal = normal.replace("［[通]20[EX]16～最後方］", "［20～最後方］（★4で18～、★5以上で16～）")
        cards[key] = {
            "编号": no, "属性": row["attribute"], "种族": race, "类型": profession, "攻击类型": attack,
            "所属": belonging, "固有／覚醒 名": state, "通常状態": normal,
            "覚醒状態": plain_text(row["unique_state"]),
        }
    return snapshot


def effects_for(key, label):
    """The engine applies threshold effects at cast time, before the skill's resource gain."""
    tags = ["水", CARDS[key][1]]
    group = "/".join(tags)
    effects = []

    def add(kind, value, ct, *, per_member=False, threshold=""):
        caliber = f"每数·人数:{group}" if per_member else "单个"
        effects.append({
            "slot": len(effects) + 1, "type": kind, "value": value,
            "caliber": caliber + (f"·前提:{threshold}" if threshold else ""), "refDefault": 1, "cap": 0,
            "condition": "全/@ALL" if kind == "易伤" else group, "durationCt": ct,
            "refKind": "team_count" if per_member else "single",
            "refTags": tags if per_member else [], "dynamicFormula": None,
        })

    if label == "EX1":
        if key == KOUREI:
            add("加攻", 300, 30)
    elif key == PATEL:
        add("易伤", 16 if label == "EX2+" else 12, 20, per_member=True)
        add("加攻", 90, 30, per_member=True)
        add("加攻", 300, 30, threshold="墨染LV30以上")
    else:
        add("加攻", 90, 30, per_member=True)
        add("暴伤", 12, 25, per_member=True)
        add("加攻", 300, 30, threshold="練気25以上")
        add("暴伤", 20, 25, threshold="練気50以上")
    return effects


def add_new_year_skills(snapshot, cards, skills, costs, parse_loop):
    for row in snapshot["cards"]:
        key = f"{row['name']}|{row['title']}"
        card = cards[key]
        prices = costs[wiki_key(card["name"], card["title"])]
        group = []
        for index, (prefix, label) in enumerate(EX_SLOTS, 1):
            skill_key = f"{key}|{label}"
            skill_id, name = row[f"{prefix}_id"], row[f"{prefix}_name"]
            text = plain_text(row[f"{prefix}_description"])
            require(skill_id == f"{card['no']}{index:02d}" and name, f"{skill_key}: recheck EX identity")
            price = prices.get(cost_key(name))
            require(price == (100 if label == "EX1" else 200),
                    f"{skill_key}: missing EX cost or conflict with notice 27010104 for {name}")
            loop = parse_loop(label, text)
            loop["exCost"] = price
            # Generic parsing lacks stun and resource gates. The runtime applies these
            # on the appropriate cast only, including LV90 absorption and next-turn discounts.
            loop["returnPos"] = None
            loop["exGain"] = []
            loop["exCostReduce"] = []
            # Kōrei EX2+ attacks once at current 練気 × 60%. Zero is its flat component.
            hit = key == PATEL or label == "EX2+"
            rate = {"EX1": 900, "EX2": 2400, "EX2+": 3600}[label] if key == PATEL else 0
            clauses = [c.strip() for c in re.split(r"[/\n]", text) if c.strip()]
            if hit:
                damage = clauses.pop(0)
                factor = f"[EX]{rate}％" if key == PATEL else "練気×[通]40％[EX]60％"
                require(damage.startswith("敵単体に") and factor in damage, f"{skill_key}: recheck damage")
            group.append({
                "key": skill_key, "id": f"skill:{skill_id}", "cardKey": key,
                **{field: card[field] for field in ("name", "nameZh", "title", "titleZh", "isSister")},
                "skill": label, "skillName": name, "skillCategory": ROLES[row["role"]],
                "rate": rate, "rateFormula": None, "hits": int(hit), "extraHitsDefault": 0,
                "range": "单体" if hit else "无", "varType": "", "varCoef": 0, "varCap": 0,
                "effects": effects_for(key, label), "effectText": " ／ ".join(clauses),
                "fullText": text, "zhText": "", "heal": None, "subAttrSelf": "",
                "grantSpec": None, "attrCountValue": 0, "loop": loop,
            })
        # Group with the last card of this character without rearranging any existing rows.
        pos = max(i for i, skill in enumerate(skills, 1) if skill["name"] == card["name"])
        skills[pos:pos] = group
