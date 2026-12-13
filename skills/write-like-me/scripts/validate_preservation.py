#!/usr/bin/env python3
"""Preservation gate for rewrites: facts must survive the edit.

Extracts protected items from an original text and a rewrite, then reports what
the rewrite dropped and added. Dates are compared as normalized (year, month,
day) values and removed from the number stream, so a reformatted date passes
while a changed one fails. Currency, signs, negations, and hedges are part of
the protected state. Exit 1 when any original item is missing or when a
count-balanced category (negations, hedges) changes count in either direction.
Stdlib only, no network.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

CATEGORIES = ("numbers", "dates", "links", "quotes", "names", "negations", "hedges")
COUNT_BALANCED = frozenset(("negations", "hedges"))

MONTHS = {
    "january": 1,
    "february": 2,
    "march": 3,
    "april": 4,
    "may": 5,
    "june": 6,
    "july": 7,
    "august": 8,
    "september": 9,
    "october": 10,
    "november": 11,
    "december": 12,
    "januar": 1,
    "februar": 2,
    "m\u00e4rz": 3,
    "mai": 5,
    "juni": 6,
    "juli": 7,
    "oktober": 10,
    "dezember": 12,
}

EN_MONTHS = (
    "January|February|March|April|May|June|July|August|September|October|"
    "November|December"
)
DE_MONTHS = (
    "Januar|Februar|M\u00e4rz|April|Mai|Juni|Juli|August|September|Oktober|"
    "November|Dezember"
)

ISO_DATE_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
EN_MONTH_DAY_RE = re.compile(
    r"\b(" + EN_MONTHS + r")\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b",
    re.IGNORECASE,
)
EN_DAY_MONTH_RE = re.compile(
    r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(" + EN_MONTHS + r")(?:,?\s+(\d{4}))?\b",
    re.IGNORECASE,
)
EN_MONTH_YEAR_RE = re.compile(
    r"\b(" + EN_MONTHS + r")\s+(\d{4})\b", re.IGNORECASE
)
DE_DAY_MONTH_RE = re.compile(
    r"\b(\d{1,2})\.?\s+(" + DE_MONTHS + r")\s+(\d{4})\b", re.IGNORECASE
)
DE_MONTH_YEAR_RE = re.compile(
    r"\b(" + DE_MONTHS + r")\s+(\d{4})\b", re.IGNORECASE
)

NUMBER_RE = re.compile(
    r"(?<![\w])[+-]?"
    r"(?:(?:(?:[$\u20ac\u00a3\u00a5])|(?:EUR|USD|GBP|CHF|JPY))\s*)?"
    r"\d+(?:[.,]\d+)*(?:\s?(?:%|EUR|USD|GBP|CHF|JPY))?",
    re.IGNORECASE,
)

URL_RE = re.compile(r"https?://[^\s<>\"']+|www\.[^\s<>\"']+")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")

QUOTE_RES = [
    re.compile(r'"([^"\n]{1,400})"'),
    re.compile(r"\u201c([^\u201d\n]{1,400})\u201d"),
    re.compile(r"(?<![\w])'([^'\n]{1,400})'(?![\w])"),
    re.compile(r"\u201e([^\u201c\n]{1,400})\u201c"),
]

CAPITALIZED = r"[A-Z\u00c4\u00d6\u00dc][^\W\d_'-]*(?:[-'][^\W\d_]+)*"
NAME_RE = re.compile(
    r"\b"
    + CAPITALIZED
    + r"(?:\s+(?:of|de|van|von|der|den|die|das|la|le|the)\s+"
    + CAPITALIZED
    + r"|\s+"
    + CAPITALIZED
    + r")+\b"
)

STARTERS = frozenset(
    """
    the a an this that these those in on at by for with from our your my his her their its it
    we i you they he she when if after before but and or as to not no here there
    """.split()
)

NEGATION_RE = re.compile(
    r"(?<![\w'])(?:not|never|no|none|cannot|can't|without|hardly|barely|"
    r"kein(?:e|en|em|er|es)?|nicht|nie|niemals|ohne|nichts|kaum|"
    r"[^\W\d_]+n't)(?![\w'])",
    re.IGNORECASE,
)

HEDGE_WORDS = (
    "approximately",
    "probably",
    "perhaps",
    "likely",
    "roughly",
    "might",
    "could",
    "may",
    "about",
    "eventuell",
    "vielleicht",
    "etwa",
    "ungefaehr",
    "ungef\u00e4hr",
    "wahrscheinlich",
    "moeglicherweise",
    "m\u00f6glicherweise",
)
HEDGE_RE = re.compile(
    r"(?<![\w'])("
    + "|".join(sorted((re.escape(word) for word in HEDGE_WORDS), key=len, reverse=True))
    + r")(?![\w'])",
    re.IGNORECASE,
)


def _normalize_space(text):
    return re.sub(r"\s+", " ", text).strip()


def _apostrophes(text):
    return text.replace("\u2019", "'")


def _normalize_number(raw):
    text = re.sub(r"\s+", "", raw.lower())
    # Treat 1,200 as 1200, but keep 1,20 (possible decimal comma) intact.
    text = re.sub(r"(?<=\d),(?=\d{3}(?:\D|$))", "", text)
    return text


def _normalize_link(raw):
    return raw.rstrip(".,;:!?)]}")


def _normalize_quote(raw):
    return _normalize_space(raw)


def _normalize_name(raw):
    words = raw.split()
    while words and words[0].lower() in STARTERS:
        # Keep a leading "The" when only one content word follows: "The Beatles".
        if words[0].lower() == "the" and len(words) < 3:
            break
        words = words[1:]
    if len(words) < 2:
        return None
    return _normalize_space(" ".join(words))


def _date_key(year, month, day):
    return "{:04d}-{:02d}-{:02d}".format(int(year or 0), int(month), int(day))


def _parse_iso(match):
    return _date_key(match.group(1), match.group(2), match.group(3))


def _parse_en_month_day(match):
    return _date_key(match.group(3), MONTHS[match.group(1).lower()], match.group(2))


def _parse_en_day_month(match):
    return _date_key(match.group(3), MONTHS[match.group(2).lower()], match.group(1))


def _parse_en_month_year(match):
    return _date_key(match.group(2), MONTHS[match.group(1).lower()], 0)


def _parse_de_day_month(match):
    return _date_key(match.group(3), MONTHS[match.group(2).lower()], match.group(1))


def _parse_de_month_year(match):
    return _date_key(match.group(2), MONTHS[match.group(1).lower()], 0)


DATE_SPECS = (
    (ISO_DATE_RE, _parse_iso),
    (EN_MONTH_DAY_RE, _parse_en_month_day),
    (EN_DAY_MONTH_RE, _parse_en_day_month),
    (EN_MONTH_YEAR_RE, _parse_en_month_year),
    (DE_DAY_MONTH_RE, _parse_de_day_month),
    (DE_MONTH_YEAR_RE, _parse_de_month_year),
)


def _dates(text):
    """Return (date counter, spans). Longest/earliest matches win."""
    found = []
    for regex, parser in DATE_SPECS:
        for match in regex.finditer(text):
            start, end = match.span()
            if any(not (end <= used_start or start >= used_end) for used_start, used_end in found):
                continue
            found.append((start, end))
    found.sort()
    counter = Counter()
    for start, end in found:
        raw = text[start:end]
        for regex, parser in DATE_SPECS:
            match = regex.fullmatch(raw)
            if match:
                counter[parser(match)] += 1
                break
    return counter, [(start, end) for start, end in found]


def _blank_spans(text, spans):
    if not spans:
        return text
    chars = list(text)
    for start, end in spans:
        for index in range(start, end):
            chars[index] = " "
    return "".join(chars)


def _keyword_counter(text, regex, key):
    count = len(regex.findall(_apostrophes(text)))
    return Counter({key: count}) if count else Counter()


def extract(text):
    """Return category -> Counter of normalized protected items."""
    extracted = {}
    dates, date_spans = _dates(text)
    extracted["dates"] = dates

    numbers = Counter()
    number_text = _blank_spans(text, date_spans)
    for match in NUMBER_RE.findall(number_text):
        key = _normalize_number(match)
        if key:
            numbers[key] += 1
    extracted["numbers"] = numbers

    links = Counter()
    for match in URL_RE.findall(text):
        key = _normalize_link(match)
        if key:
            links[key] += 1
    for match in EMAIL_RE.findall(text):
        key = _normalize_link(match)
        if key:
            links["mailto:" + key] += 1
    extracted["links"] = links

    quotes = Counter()
    for regex in QUOTE_RES:
        for match in regex.findall(text):
            key = _normalize_quote(match)
            if key:
                quotes[key] += 1
    extracted["quotes"] = quotes

    names = Counter()
    for match in NAME_RE.findall(text):
        key = _normalize_name(match)
        if key:
            names[key] += 1
    extracted["names"] = names

    extracted["negations"] = _keyword_counter(text, NEGATION_RE, "negation")
    extracted["hedges"] = _keyword_counter(text, HEDGE_RE, "hedge")
    return extracted


def compare(original_text, rewritten_text):
    """Report missing/added protected items; missing or count changes fail."""
    original = extract(original_text)
    rewritten = extract(rewritten_text)
    missing = {}
    added = {}
    count_changes = {}
    for category in CATEGORIES:
        lost = original[category] - rewritten[category]
        gained = rewritten[category] - original[category]
        if lost:
            missing[category] = [
                {"item": item, "count": count} for item, count in sorted(lost.items())
            ]
        if gained:
            added[category] = [
                {"item": item, "count": count} for item, count in sorted(gained.items())
            ]
        if category in COUNT_BALANCED:
            before = sum(original[category].values())
            after = sum(rewritten[category].values())
            if before != after:
                count_changes[category] = {"original": before, "rewritten": after}
    return {
        "ok": not missing and not count_changes,
        "missing": missing,
        "added": added,
        "count_changes": count_changes,
        "original_counts": {
            category: sum(original[category].values()) for category in CATEGORIES
        },
        "rewritten_counts": {
            category: sum(rewritten[category].values()) for category in CATEGORIES
        },
    }


def format_human(result):
    lines = []
    if result["missing"]:
        lines.append("MISSING from the rewrite (preservation gate fails):")
        for category in CATEGORIES:
            for item in result["missing"].get(category, []):
                suffix = " x" + str(item["count"]) if item["count"] > 1 else ""
                lines.append("- " + category + ": " + item["item"] + suffix)
    else:
        lines.append("Preservation gate: all original items present.")
    if result["count_changes"]:
        lines.append("")
        lines.append("COUNT CHANGES (preservation gate fails):")
        for category in CATEGORIES:
            change = result["count_changes"].get(category)
            if change:
                lines.append(
                    "- "
                    + category
                    + ": expected "
                    + str(change["original"])
                    + ", got "
                    + str(change["rewritten"])
                )
    if result["added"]:
        lines.append("")
        lines.append("Added by the rewrite (check these are intentional):")
        for category in CATEGORIES:
            for item in result["added"].get(category, []):
                suffix = " x" + str(item["count"]) if item["count"] > 1 else ""
                lines.append("- " + category + ": " + item["item"] + suffix)
    lines.append("")
    lines.append("Result: " + ("FAIL (exit 1)" if not result["ok"] else "PASS (exit 0)"))
    return "\n".join(lines)


def read_text(path):
    if path == "-":
        return sys.stdin.read()
    return Path(path).expanduser().read_text(encoding="utf-8", errors="replace")


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Check that a rewrite preserved facts, names, and negations."
    )
    parser.add_argument("original", help='original file, or "-" for stdin')
    parser.add_argument("rewritten", help="rewritten file to compare")
    parser.add_argument("--json", action="store_true", help="print JSON")
    args = parser.parse_args(argv)

    if args.original == "-" and args.rewritten == "-":
        print("error: only one input may be stdin", file=sys.stderr)
        return 2

    try:
        original = read_text(args.original)
        rewritten = read_text(args.rewritten)
    except OSError as error:
        print("error: " + str(error), file=sys.stderr)
        return 2

    result = compare(original, rewritten)
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print(format_human(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
