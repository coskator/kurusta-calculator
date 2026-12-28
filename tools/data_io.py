"""Shared, offline-only Web data I/O. Paths never depend on the caller's cwd."""
import json
import os
import pathlib
import re
import tempfile
import unicodedata
from datetime import date

WEB_DIR = pathlib.Path(__file__).resolve().parents[1]
ROOT = WEB_DIR.parent
DATA_DIR = WEB_DIR / "data"
REF_DIR = ROOT / ".クルスタ_简化版.ref"
OFFICIAL_NAME = re.compile(r"クルスタ伤害计算器ver(\d+)\.(\d+)\.(\d+)\.xlsx")


def nfc(value):
    return unicodedata.normalize("NFC", value) if isinstance(value, str) else value


def require(condition, message):
    if not condition:
        raise ValueError(message)


def insert_unique(index, key, value, label):
    key = nfc(key)
    require(isinstance(key, str) and key.strip(), f"{label}: missing key")
    require(key not in index, f"{label}: duplicate key {key!r} (NFC)")
    index[key] = value


def indexed(rows, key, label):
    result = {}
    for item in rows:
        insert_unique(result, item[key], item, label)
    require(result, f"{label}: empty input")
    return result


def same_keys(expected, actual, label):
    missing = set(expected) - set(actual)
    extra = set(actual) - set(expected)
    require(not missing and not extra,
            f"{label}: missing {len(missing)} {sorted(missing)[:5]}, unexpected {len(extra)} {sorted(extra)[:5]}")


def read_json(path):
    # object_pairs_hook runs before the JSON parser can silently discard duplicate keys.
    def check_pairs(pairs):
        result = {}
        for key, value in pairs:
            insert_unique(result, key, value, path.name)
        return result

    def reject_number(value):
        raise ValueError(f"{path}: invalid JSON number {value}")

    return json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=check_pairs,
                      parse_constant=reject_number)


def choose_workbook(workbook=None, root=ROOT):
    if workbook is not None:
        path = pathlib.Path(workbook).expanduser().resolve(strict=True)
        require(path.is_file() and path.suffix.lower() == ".xlsx" and not path.name.startswith("~$"),
                f"Expected an .xlsx workbook, got {path}")
        return path

    versions = {}
    for path in root.iterdir():
        match = OFFICIAL_NAME.fullmatch(path.name)
        if match and path.is_file():
            version = tuple(map(int, match.groups()))
            require(version not in versions, f"Ambiguous release version {version}: {path.name}")
            versions[version] = path
    require(versions, f"No official クルスタ伤害计算器verX.Y.Z.xlsx in {root}")
    return versions[max(versions)]


def project_metadata(web=WEB_DIR):
    version = read_json(web / "package.json")["version"]
    constants = (web / "src/engine/constants.js").read_text(encoding="utf-8")
    changelog = (web / "src/changelog.js").read_text(encoding="utf-8")

    def constant(name):
        values = re.findall(rf"""^export\s+const\s+{name}\s*=\s*['"]([^'"]+)['"]""", constants, re.M)
        require(len(values) == 1, f"Expected one {name} in constants.js")
        return values[0]

    require(re.fullmatch(r"\d+\.\d+\.\d+", version) and version == constant("APP_VERSION"),
            "package.json and APP_VERSION do not match")
    data_date = date.fromisoformat(constant("DATA_DATE"))
    # The release date is reproducible. Re-running on a later day must not change the file.
    latest = re.search(r"""CHANGELOG_ENTRIES\s*=\s*\[\s*\{\s*version:\s*['"]([^'"]+)['"],\s*date:\s*['"]([^'"]+)['"]""",
                       changelog)
    require(latest and latest[1] == version, "Changelog and package version do not match")
    release = date.fromisoformat(latest[2])
    require(release >= data_date, "DATA_DATE is after the release date")
    return {"version": version, "dataDate": data_date.isoformat(), "builtAt": release.isoformat()}


def write_candidate(path, value, *, pretty=False):
    """Publish only isolated JSON candidates, leaving inputs and old outputs intact on failure."""
    path = pathlib.Path(path).expanduser().resolve()
    require(path.suffix.lower() == ".json", f"Expected an isolated .json output: {path}")
    require(not path.is_relative_to(WEB_DIR) and not path.is_relative_to(REF_DIR)
            and (not path.is_relative_to(ROOT) or path.is_relative_to(ROOT / "outputs")),
            f"Refusing to overwrite project files. Use {ROOT / 'outputs'} or an external directory: {path}")
    write_json_atomic(path, value, pretty=pretty)


def write_json_atomic(path, value, *, pretty=False):
    formatted = json.dumps(value, ensure_ascii=False, allow_nan=False,
                           indent=2 if pretty else None, separators=None if pretty else (",", ":"))
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as tmp:
        temporary = pathlib.Path(tmp.name)
    try:
        temporary.write_bytes(formatted.encode("utf-8"))
        require(read_json(temporary) == value, f"JSON round-trip check failed: {path}")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Wrote {path} ({path.stat().st_size:,} bytes)")
