"""Bounded, read-only local suggestions for explicit exclusion choices.

No Library construction, schema migration, model, network or resident catalog.
Short Chinese queries use the existing popularity index and an explicit time
budget; partial results are honest about that budget, not a complete search.
"""
import json
from pathlib import Path
import re
import sqlite3
import time


_QUERY_BUDGET_SECONDS = .2
_MAX_CANDIDATES = 200
_BASE = "SELECT t.name,t.cn_name,t.post_count,'' AS note FROM tags t"
_ANNOTATED = """SELECT t.name,
    COALESCE(NULLIF(CASE WHEN json_valid(a.payload) THEN json_extract(a.payload,'$.cn_name') END,''),t.cn_name,'') AS cn_name,
    t.post_count,
    CASE WHEN json_valid(a.payload) THEN substr(COALESCE(json_extract(a.payload,'$.note'),''),1,240) ELSE '' END AS note
    FROM tags t LEFT JOIN annotations a ON a.name=t.name AND a.status='approved'"""
_CONTAINS = """ WHERE t.deprecated=0 AND
    (t.name LIKE ? ESCAPE '!' OR t.cn_name LIKE ? ESCAPE '!')
    ORDER BY t.post_count DESC LIMIT ?"""
_ANNOTATED_CONTAINS = """ WHERE t.deprecated=0 AND
    (t.name LIKE ? ESCAPE '!' OR t.cn_name LIKE ? ESCAPE '!'
     OR CASE WHEN json_valid(a.payload) THEN json_extract(a.payload,'$.cn_name') ELSE '' END LIKE ? ESCAPE '!'
     OR CASE WHEN json_valid(a.payload) THEN json_extract(a.payload,'$.note') ELSE '' END LIKE ? ESCAPE '!')
    ORDER BY t.post_count DESC LIMIT ?"""
_GROUP_TITLES = """SELECT DISTINCT title FROM group_links
    WHERE name IN (SELECT value FROM json_each(?)) ORDER BY title LIMIT 4"""
_GROUP_ITEMS = """SELECT t.name,t.cn_name,t.post_count,'' AS note
    FROM group_links g JOIN tags t ON t.name=g.name
    WHERE g.title=? AND t.deprecated=0 ORDER BY g.name LIMIT ?"""


def _pattern(value):
    return "%" + value.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


def _prefix_end(value):
    for position in range(len(value) - 1, -1, -1):
        code = ord(value[position])
        if code < 0x10ffff:
            return value[:position] + chr(code + 1)
    return None


def suggest_exclusion_tags(db_path, query, limit=12):
    """Return a small, ranked page without changing or creating the source DB."""
    if (not isinstance(query, str) or len(query) > 100
            or any(ord(char) < 32 and char not in "\t\n\r" for char in query)):
        raise ValueError("联想关键词需要是最多 100 字符的文本。")
    if type(limit) is not int or limit < 1:
        raise ValueError("联想数量需要是正整数。")
    limit = min(30, limit)
    result = {"items": [], "partial": False, "source": "local_db"}
    query = query.strip()
    if not query:
        return result
    try:
        query.encode("utf-8")
        path = Path(db_path).resolve()
        if not path.is_file():
            raise OSError()
    except (OSError, TypeError, ValueError, UnicodeError):
        return {**result, "partial": True, "error": "database_unavailable"}
    if _QUERY_BUDGET_SECONDS <= 0:
        return {**result, "partial": True}

    start = time.monotonic()
    end = start + _QUERY_BUDGET_SECONDS
    active_deadline = end
    canonical = re.sub(r"\s+", "_", query.lower())
    candidates = {}
    db = None

    def read(sql, parameters=(), *, deadline=None):
        nonlocal active_deadline
        active_deadline = end if deadline is None else min(end, deadline)
        if time.monotonic() >= active_deadline:
            result["partial"] = True
            return []
        found = []
        cursor = None
        try:
            cursor = db.execute(sql, parameters)
            for row in cursor:
                found.append(dict(row))
        except sqlite3.OperationalError as error:
            if "interrupt" not in str(error).lower() and "locked" not in str(error).lower():
                raise
            result["partial"] = True
        finally:
            if cursor is not None:
                cursor.close()
        return found

    def add(rows, related=False):
        for row in rows:
            tag = row.get("name")
            if not isinstance(tag, str) or not tag or tag in candidates:
                continue
            if len(candidates) >= _MAX_CANDIDATES:
                result["partial"] = True
                break
            translation = row.get("cn_name") if isinstance(row.get("cn_name"), str) else ""
            note = row.get("note") if isinstance(row.get("note"), str) else ""
            if related:
                rank, matched = 7, "related_group"
            elif tag == canonical:
                rank, matched = 0, "exact"
            elif translation == query:
                rank, matched = 1, "translation"
            elif tag.startswith(canonical):
                rank, matched = 2, "prefix"
            elif translation.startswith(query):
                rank, matched = 3, "translation"
            elif canonical in tag:
                rank, matched = 4, "contains"
            elif query.lower() in translation.lower():
                rank, matched = 5, "translation"
            else:
                rank, matched = 6, "note"
            count = row.get("post_count")
            count = count if type(count) is int else 0
            candidates[tag] = ({"tag": tag, "translation": translation,
                                **({"note": note[:160]} if note else {}), "matched_by": matched},
                               rank, count)

    try:
        db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=min(.04, _QUERY_BUDGET_SECONDS))
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.set_progress_handler(lambda: int(time.monotonic() >= active_deadline), 1000)
        tables = {row["name"] for row in read("SELECT name FROM sqlite_master WHERE type='table'")}
        columns = {row["name"] for row in read("PRAGMA table_info(tags)")}
        if not {"name", "cn_name", "post_count", "deprecated"}.issubset(columns):
            return {**result, "partial": True, "error": "database_unavailable"}
        annotated = "annotations" in tables
        select = _ANNOTATED if annotated else _BASE
        add(read(select + " WHERE t.name=? AND t.deprecated=0 LIMIT 1", (canonical,)))
        prefix_end = _prefix_end(canonical)
        if prefix_end is not None:
            add(read(select + " WHERE t.name>=? AND t.name<? AND t.deprecated=0 ORDER BY t.name LIMIT 60",
                     (canonical, prefix_end)))

        # LIMIT 1 commits the first matching row to Python before a subsequent
        # scan can exhaust its budget (sqlite cursors step ahead when fetching).
        scan_end = start + _QUERY_BUDGET_SECONDS * .75
        parameters = (_pattern(canonical), _pattern(query))
        if annotated:
            parameters += (_pattern(query), _pattern(query))
        contains = select + (_ANNOTATED_CONTAINS if annotated else _CONTAINS)
        add(read(contains, (*parameters, 1), deadline=scan_end))
        add(read(contains, (*parameters, 120), deadline=scan_end))

        # Wiki groups are contextual links, not aliases or proof of synonymy.
        if "group_links" in tables and candidates and len(candidates) < _MAX_CANDIDATES:
            seeds = [row[0]["tag"] for row in sorted(candidates.values(), key=lambda row: (row[1], -row[2], row[0]["tag"]))[:3]]
            titles = read(_GROUP_TITLES, (json.dumps(seeds, ensure_ascii=False),))
            for row in titles:
                add(read(_GROUP_ITEMS, (row["title"], min(20, _MAX_CANDIDATES - len(candidates)))), related=True)
        ordered = sorted(candidates.values(), key=lambda row: (row[1], -row[2], row[0]["tag"]))
        result["items"] = [row[0] for row in ordered[:limit]]
        return result
    except (OSError, sqlite3.DatabaseError, ValueError, UnicodeError):
        if candidates:
            result["items"] = [row[0] for row in sorted(candidates.values(), key=lambda row: (row[1], -row[2], row[0]["tag"]))[:limit]]
            return {**result, "partial": True}
        return {**result, "partial": True, "error": "database_unavailable"}
    finally:
        if db is not None:
            db.set_progress_handler(None, 0)
            db.close()
