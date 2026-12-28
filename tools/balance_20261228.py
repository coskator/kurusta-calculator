"""Web-only las-ely / official balance snapshot pending Excel and Wiki synchronization."""
if __package__:
    from .data_io import indexed, read_json, require
else:
    from data_io import indexed, read_json, require


SNAPSHOT = "balance_20261228.json"


def check_source(current, before, after, key, *intermediate):
    # An upstream refresh may already contain a change. Never add a bonus twice
    # or silently replace a different correction (including an Excel formula).
    require(current in (before, after, *intermediate),
            f"{key}: upstream data changed. Review both values in data/{SNAPSHOT} "
            "against the new source before rebuilding.")


def effect_clauses(key, text, has_damage):
    # Excel omits damage and trailing footnotes. Marion applies weight down first.
    clauses = text.splitlines()[0].split("/")
    if has_damage:
        clauses.pop(1 if key == "マリオン|ドールズマスター|EX1" else 0)
    return clauses


def apply_balance(cards, skills, data_dir, parse_loop):
    snapshot = read_json(data_dir / SNAPSHOT)
    require(len(snapshot["skills"]) == 22 and len(snapshot["accessories"]) == 6,
            f"Incomplete 2026-12-28 balance snapshot: {SNAPSHOT}")
    card_index = indexed(cards, "key", "Web balance cards")
    skill_index = indexed(skills, "key", "Web balance skills")
    for key, patch in snapshot["accessories"].items():
        accessory = card_index.get(key, {}).get("accessory")
        require(accessory and accessory["name"] == patch["name"],
                f"Recheck accessory identity in {SNAPSHOT}: {key}")
        check_source(accessory["ability"], patch["before"], patch["after"], key)
        accessory["ability"] = patch["after"]

    for key, patch in snapshot["skills"].items():
        require(key in skill_index, f"Recheck skill identity in {SNAPSHOT}: {key}")
        skill = skill_index[key]
        before, after = patch["before"], patch["after"]
        require(set(before) == set(after) and "fullText" in after and set(after) <= {
            "fullText", "skillCategory", "rate", "notesRate", "heal", "effects",
        }, f"Recheck balance fields in {SNAPSHOT}: {key}")
        for field, value in after.items():
            check_source(skill.get(field), before[field], value, f"{key}/{field}")
        skill.update(after)

        old = effect_clauses(key, before["fullText"], skill["rate"])
        clauses = effect_clauses(key, after["fullText"], skill["rate"])
        # Sasha's source closes the damage parenthesis after knockback.
        summary = " ／ ".join(clauses)
        if key == "サーシャ|夏のお姉ちゃん♪|EX2":
            clauses[0] = clauses[0].removesuffix("）")
        revised = " ／ ".join(clauses)
        check_source(skill["effectText"], " ／ ".join(old), revised, f"{key}/effectText", summary)
        skill["effectText"] = revised

        # Keep the cost cache and unrelated Web overrides. Only these effects
        # changed. Replacing each entire list also removes obsolete charge gates.
        previous = parse_loop(skill["skill"], before["fullText"])
        raw = parse_loop(skill["skill"], after["fullText"])
        parsed = raw.copy()
        if key == "アナ|狙い撃ちサマー|EX1":
            parsed["ctMods"] = [{**raw["ctMods"][0], "target": {"scope": "slowest_ct", "filter": []}}]
        elif key == "キリカ|マスターメイド|EX1":
            parsed["exUp"] = [{
                "target": {"scope": "self", "filter": []}, "value": 12,
                "perAlly": ["人間"], "durationCt": 25, "gate": None, "raw": clauses[1],
            }]
        for field in ("notesAdvance", "ctMods", "chargeGrant", "exCostReduce", "exUp"):
            check_source(skill["loop"][field], previous[field], parsed[field], f"{key}/loop/{field}", raw[field])
            skill["loop"][field] = parsed[field]

    return snapshot["source"]
