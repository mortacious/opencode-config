#!/usr/bin/env python3
"""Measure prose rhythm and flag common AI writing tells.

Standalone stdlib tool for the write-like-me skill. Reads one file (or stdin
with "-") and prints a human summary, or JSON with --json. It never writes
files and never uses the network.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys

# ---------------------------------------------------------------------------
# Word lists. German umlauts are kept as escapes so this file stays ASCII.
# ---------------------------------------------------------------------------

EN_STOPWORDS = frozenset(
    """
    a about after again against all almost also although always am among an and another any
    are around as at back be because been before being below between both but by can cannot
    could did do does doing done down during each either else enough even ever every few
    first for from further get got had has have having he her here hers herself him himself
    his how however i if in into is it its itself just keep know last least less like little
    long made make many may maybe me might more most mostly much must my myself near need
    never new next no none nor not now of off often on once one only or other our ours
    ourselves out over own past perhaps put quite rather really right said same say see seem
    seemed seems several she should since so some still such take than that the their theirs
    them themselves then there these they thing think this those though through thus to too
    toward under until up upon us use used very want was way we well were what when where
    whether which while who whom why will with within without would yet you your yours
    yourself
    """.split()
)

DE_STOPWORDS = frozenset(
    """
    aber alle allem allen aller alles als also am an andere anderen auch auf aus bei beim bin
    bis bist da damit dann das dass dasselbe davon dazu dein deine dem den denn der des dessen
    dich die dies diese diesem diesen dieser dieses dir doch dort du durch ein eine einem
    einen einer eines er es etwas euch euer eure fuer gegen gewesen hab habe haben hat hatte
    hatten hier hin hinter ich ihm ihn ihnen ihr ihre ihrem ihren ihrer ihres im in indem ins
    ist jede jedem jeden jeder jedes kein keine keinem keinen keiner keines koennen koennte
    machen man mehr mein meine mit muss musste nach nicht nichts noch nun nur ob oder ohne
    sehr sein seine seinem seinen seiner seines sich sie sind so sollen sollte sondern sonst
    ueber um und uns unser unsere unter viel vom von vor waehrend war waren warst was weil
    weiter welche welchem welchen welcher wenn werde werden wie wieder will wir wird wirst wo
    wollen wollte worden wurde wurden zu zum zur zwar zwischen
    """.split()
    + [
        "\u00fcber",
        "\u00fcber",
        "\u00fcberaus",
        "f\u00fcr",
        "k\u00f6nnen",
        "k\u00f6nnte",
        "m\u00fcssen",
        "w\u00e4hrend",
        "w\u00e4re",
        "h\u00e4tte",
    ]
)

ALL_STOPWORDS = EN_STOPWORDS | DE_STOPWORDS

FIRST_PERSON = frozenset(
    """
    i me my mine we us our ours ich mich mir mein meine wir uns unser unsere
    """.split()
)

WORD_RE = re.compile(r"[^\W\d_]+(?:['\u2019-][^\W\d_]+)*", re.UNICODE)
SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
ABBREVIATION_RE = re.compile(
    r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|"
    r"e\.g|i\.e|z\.B|d\.h)\.(?=\s|$)",
    re.IGNORECASE,
)
ABBREVIATION_SENTINEL = "\x01"
CONTRACTION_RE = re.compile(
    r"\b[^\W\d_]+(?:['\u2019](?:t|s|re|ve|ll|d|m))\b", re.IGNORECASE
)
TRIAD_RE = re.compile(
    r"\b[^\W\d_]+,\s+[^\W\d_]+,?\s+(?:and|und)\s+[^\W\d_]+\b", re.IGNORECASE
)
LIST_LINE_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
HEADING_LINE_RE = re.compile(r"^\s*#{1,6}\s+")
BOLD_LEADIN_RE = re.compile(r"^\s*\*\*[^*]+\*\*")
EMPTY_LINE_RE = re.compile(r"^\s*$")
SPACED_HYPHEN_RE = re.compile(r"(?<=\s)-\s|^-\s", re.MULTILINE)

EM_DASH = "\u2014"
EN_DASH = "\u2013"
CURLY_OPEN = "\u201c"
CURLY_CLOSE = "\u201d"

# (id, human label, regex). Patterns are case-insensitive.
PHRASES = [
    ("delve", "delve", r"\bdelv(?:e|es|ed|ing)\b"),
    ("tapestry", "tapestry", r"\btapestr(?:y|ies)\b"),
    ("seamless", "seamless", r"\bseamless(?:ly)?\b"),
    ("robust", "robust", r"\brobust(?:ly|ness)?\b"),
    ("leverage", "leverage", r"\bleverag(?:e|es|ed|ing)\b"),
    ("furthermore", "furthermore", r"\bfurthermore\b"),
    ("moreover", "moreover", r"\bmoreover\b"),
    ("worth-noting", "it's worth noting", r"\bit['\u2019]s worth noting\b"),
    ("in-todays", "in today's", r"\bin today['\u2019]s\b"),
    ("in-conclusion", "in conclusion", r"\bin conclusion\b"),
    ("key-takeaways", "key takeaways", r"\bkey takeaways?\b"),
    ("lets-dive", "let's dive", r"\blet['\u2019]s dive\b"),
    ("heres-the-thing", "here's the thing", r"\bhere['\u2019]s the thing\b"),
    ("nicht-nur", "nicht nur", r"\bnicht nur\b"),
    ("in-der-heutigen", "in der heutigen", r"\bin der heutigen\b"),
    ("es-ist-wichtig", "es ist wichtig", r"\bes ist wichtig\b"),
    ("zusammenfassend", "zusammenfassend", r"\bzusammenfassend\b"),
    ("darueber-hinaus", "darueber hinaus", r"\bdar(?:ue|\u00fc)ber hinaus\b"),
    ("nahtlos", "nahtlos", r"\bnahtlos(?:e|en|er|es)?\b"),
    ("beleuchten", "beleuchten", r"\bbeleucht(?:en|e|et|ete|eten)\b"),
]

PATTERNS = [
    (
        "not-just-but",
        "not just X but Y",
        r"\bnot just\b[^.!?\n]{1,80}\bbut\b",
    ),
    (
        "nicht-nur-sondern",
        "nicht nur ... sondern",
        r"\bnicht nur\b[^.!?\n]{1,80}\bsondern\b",
    ),
]

OPENING_RE = re.compile(
    r"^(?:in this (?:article|guide|post|piece|essay|section)|in today['\u2019]s|"
    r"this (?:article|guide|post|piece|essay)|im folgenden|in diesem (?:artikel|beitrag)|"
    r"dieser (?:artikel|beitrag))",
    re.IGNORECASE,
)
CLOSING_RE = re.compile(
    r"^(?:in conclusion|in summary|to sum up|overall|ultimately|"
    r"zusammenfassend|abschliessend|insgesamt)",
    re.IGNORECASE,
)


def tokenize(text):
    """Return lowercase word tokens (letters plus internal apostrophes/hyphens)."""
    return [match.group(0).lower() for match in WORD_RE.finditer(text)]


def split_sentences(text):
    """Split into sentence units; headings and bullets are whole units.

    Each line is a boundary, so a markdown heading never merges with the next
    line. Known abbreviations keep their period instead of splitting. Empty
    pieces and lines without letters are dropped.
    """
    units = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if HEADING_LINE_RE.match(line):
            line = HEADING_LINE_RE.sub("", line, count=1)
            line = re.sub(r"\s*#+\s*$", "", line).strip()
            if WORD_RE.search(line):
                units.append(line)
            continue
        if LIST_LINE_RE.match(line):
            line = LIST_LINE_RE.sub("", line, count=1)
            if WORD_RE.search(line):
                units.append(line.strip())
            continue
        protected = ABBREVIATION_RE.sub(
            lambda match: match.group(0)[:-1] + ABBREVIATION_SENTINEL, line
        )
        for piece in SENTENCE_SPLIT_RE.split(protected):
            piece = piece.replace(ABBREVIATION_SENTINEL, ".").strip()
            if WORD_RE.search(piece):
                units.append(piece)
    return units


def language_is_confident(text):
    """True when the stopword evidence is strong enough to trust detection."""
    tokens = tokenize(text)
    if len(tokens) < 8:
        return False
    en_ratio = sum(1 for token in tokens if token in EN_STOPWORDS) / len(tokens)
    de_ratio = sum(1 for token in tokens if token in DE_STOPWORDS) / len(tokens)
    return max(en_ratio, de_ratio) >= 0.05 and abs(en_ratio - de_ratio) >= 0.02


def detect_language(text):
    """Pick en or de from the stopword ratio; default to en when unclear."""
    tokens = tokenize(text)
    if not tokens:
        return "en"
    en_ratio = sum(1 for token in tokens if token in EN_STOPWORDS) / len(tokens)
    de_ratio = sum(1 for token in tokens if token in DE_STOPWORDS) / len(tokens)
    if de_ratio > en_ratio and de_ratio >= 0.02:
        return "de"
    return "en"


def _rate(count, words):
    if words <= 0:
        return 0.0
    return round(count / words * 100.0, 2)


def _mean(values):
    return round(statistics.mean(values), 2) if values else 0.0


def _median(values):
    return round(statistics.median(values), 2) if values else 0.0


def _stdev(values):
    return round(statistics.pstdev(values), 2) if len(values) > 1 else 0.0


def _trim(text, limit=160):
    text = re.sub(r"\s+", " ", text.strip())
    if len(text) > limit:
        return text[: limit - 3].rstrip() + "..."
    return text


def _examples_for(regex, text, limit=2):
    examples = []
    for line in text.splitlines():
        if regex.search(line):
            examples.append(_trim(line))
            if len(examples) >= limit:
                break
    return examples


def _count_emoji(text):
    count = 0
    seen = []
    for char in text:
        code = ord(char)
        if (
            0x1F300 <= code <= 0x1FAFF
            or 0x2600 <= code <= 0x27BF
            or code in (0x2B50, 0x2B55, 0x2705, 0x2764)
        ):
            count += 1
            if char not in seen:
                seen.append(char)
    return count, seen[:5]


def _content_lines(text):
    return [line for line in text.splitlines() if not EMPTY_LINE_RE.match(line)]


def scan_text(text, lang=None):
    """Return a metrics + tells report for one piece of prose."""
    language = lang or detect_language(text)
    words = tokenize(text)
    word_count = len(words)
    sentences = split_sentences(text)
    sentence_lengths = [
        len(tokenize(sentence)) for sentence in sentences if tokenize(sentence)
    ]
    sentence_mean = _mean(sentence_lengths)
    sentence_stdev = _stdev(sentence_lengths)
    burstiness = round(sentence_stdev / sentence_mean, 2) if sentence_mean else 0.0
    cv = burstiness

    paragraphs = [
        block.strip()
        for block in re.split(r"\n\s*\n", text.strip())
        if block.strip()
    ]
    paragraph_lengths = [len(tokenize(block)) for block in paragraphs]

    lines = _content_lines(text)
    list_lines = [line for line in lines if LIST_LINE_RE.match(line)]
    heading_lines = [line for line in lines if HEADING_LINE_RE.match(line)]
    bold_lines = [line for line in lines if BOLD_LEADIN_RE.match(line)]

    comma = text.count(",")
    semicolon = text.count(";")
    colon = max(0, text.count(":") - 2 * text.count("://"))
    dash = (
        text.count(EM_DASH)
        + text.count(EN_DASH)
        + len(SPACED_HYPHEN_RE.findall(text))
        + text.count("--")
    )
    exclamation = text.count("!")
    question = text.count("?")
    quotes = text.count('"') + text.count(CURLY_OPEN) + text.count(CURLY_CLOSE)
    contractions = len(CONTRACTION_RE.findall(text))
    first_person = sum(1 for token in words if token in FIRST_PERSON)
    all_caps = sum(
        1
        for match in WORD_RE.finditer(text)
        if len(match.group(0)) >= 2
        and match.group(0).isalpha()
        and match.group(0).isupper()
    )

    raw = {
        "words": word_count,
        "sentences": len(sentence_lengths),
        "paragraphs": len(paragraph_lengths),
        "content_lines": len(lines),
        "list_lines": len(list_lines),
        "heading_lines": len(heading_lines),
        "bold_lines": len(bold_lines),
        "comma": comma,
        "semicolon": semicolon,
        "colon": colon,
        "dash": dash,
        "exclamation": exclamation,
        "question": question,
        "quotes": quotes,
        "contractions": contractions,
        "first_person": first_person,
        "all_caps": all_caps,
        "triads": len(TRIAD_RE.findall(text)),
    }

    rates = {
        "comma": _rate(comma, word_count),
        "semicolon": _rate(semicolon, word_count),
        "colon": _rate(colon, word_count),
        "dash": _rate(dash, word_count),
        "exclamation": _rate(exclamation, word_count),
        "question": _rate(question, word_count),
        "quotes": _rate(quotes, word_count),
        "contractions": _rate(contractions, word_count),
        "first_person": _rate(first_person, word_count),
    }

    phrase_tells = []
    for tell_id, label, pattern in PHRASES:
        regex = re.compile(pattern, re.IGNORECASE)
        count = len(regex.findall(text))
        if count:
            phrase_tells.append(
                {
                    "id": tell_id,
                    "label": label,
                    "count": count,
                    "examples": _examples_for(regex, text),
                }
            )

    pattern_tells = []
    for tell_id, label, pattern in PATTERNS:
        regex = re.compile(pattern, re.IGNORECASE)
        count = len(regex.findall(text))
        if count:
            pattern_tells.append(
                {
                    "id": tell_id,
                    "label": label,
                    "count": count,
                    "examples": _examples_for(regex, text),
                }
            )

    structural = []
    if len(sentence_lengths) >= 5 and cv < 0.25:
        structural.append(
            {
                "id": "uniform-sentences",
                "label": "sentence length CV below 0.25",
                "count": 1,
                "detail": "cv=" + str(cv),
                "examples": [_trim(sentences[0])] if sentences else [],
            }
        )

    triad_count = raw["triads"]
    if triad_count >= 2 and triad_count / max(1, len(sentence_lengths)) >= 0.2:
        structural.append(
            {
                "id": "triad-density",
                "label": "X, Y and Z triad density",
                "count": triad_count,
                "detail": "triads/sentences="
                + str(round(triad_count / max(1, len(sentence_lengths)), 2)),
                "examples": _examples_for(TRIAD_RE, text),
            }
        )

    if lines:
        body_lines = [line for line in lines if not HEADING_LINE_RE.match(line)]
        if body_lines:
            first_line = re.sub(r"^[#*\s]+", "", body_lines[0])
            last_line = re.sub(r"^[#*\s]+", "", body_lines[-1])
            sandwich = []
            if OPENING_RE.match(first_line):
                sandwich.append(_trim(body_lines[0]))
            if CLOSING_RE.match(last_line):
                sandwich.append(_trim(body_lines[-1]))
            if sandwich:
                structural.append(
                    {
                        "id": "summary-sandwich",
                        "label": "summary-sandwich opening or closing",
                        "count": len(sandwich),
                        "detail": "opening/closing boilerplate",
                        "examples": sandwich,
                    }
                )

    question_sentences = [
        sentence for sentence in sentences if sentence.rstrip().endswith("?")
    ]
    max_run = 0
    run = 0
    for sentence in sentences:
        if sentence.rstrip().endswith("?"):
            run += 1
            max_run = max(max_run, run)
        else:
            run = 0
    if max_run >= 2:
        structural.append(
            {
                "id": "question-run",
                "label": "rhetorical-question run",
                "count": max_run,
                "detail": "consecutive questions",
                "examples": [_trim(sentence) for sentence in question_sentences[:2]],
            }
        )

    if len(list_lines) >= 5 and len(list_lines) / max(1, len(lines)) >= 0.4:
        structural.append(
            {
                "id": "bullet-heavy",
                "label": "bullet-heavy layout",
                "count": len(list_lines),
                "detail": "list lines share="
                + str(round(len(list_lines) / max(1, len(lines)), 2)),
                "examples": [_trim(line) for line in list_lines[:2]],
            }
        )

    if len(heading_lines) >= 4 and len(heading_lines) / max(1, len(lines)) >= 0.3:
        structural.append(
            {
                "id": "heading-heavy",
                "label": "heading-heavy layout",
                "count": len(heading_lines),
                "detail": "heading share="
                + str(round(len(heading_lines) / max(1, len(lines)), 2)),
                "examples": [_trim(line) for line in heading_lines[:2]],
            }
        )

    if len(bold_lines) >= 3:
        structural.append(
            {
                "id": "bold-leadins",
                "label": "bold lead-in lines",
                "count": len(bold_lines),
                "detail": "bold-first lines",
                "examples": [_trim(line) for line in bold_lines[:2]],
            }
        )

    em_dash_count = text.count(EM_DASH) + text.count(EN_DASH)
    if em_dash_count >= 2 and _rate(em_dash_count, word_count) >= 1.5:
        structural.append(
            {
                "id": "em-dash-density",
                "label": "high em-dash density",
                "count": em_dash_count,
                "detail": "per 100 words="
                + str(_rate(em_dash_count, word_count)),
                "examples": _examples_for(re.compile(EM_DASH + "|" + EN_DASH), text),
            }
        )

    emoji_count, emoji_examples = _count_emoji(text)
    if emoji_count:
        structural.append(
            {
                "id": "emoji",
                "label": "emoji in prose",
                "count": emoji_count,
                "detail": "unicode emoji",
                "examples": [" ".join(emoji_examples)],
            }
        )

    flags = []
    for tell in phrase_tells:
        flags.append("phrase: " + tell["label"] + " x" + str(tell["count"]))
    for tell in pattern_tells:
        flags.append("pattern: " + tell["label"] + " x" + str(tell["count"]))
    for tell in structural:
        flags.append(tell["label"] + " (" + str(tell["count"]) + ")")

    return {
        "language": language,
        "sentences": len(sentence_lengths),
        "words": word_count,
        "sentence_length": {
            "mean": sentence_mean,
            "median": _median(sentence_lengths),
            "stdev": sentence_stdev,
            "min": min(sentence_lengths) if sentence_lengths else 0,
            "max": max(sentence_lengths) if sentence_lengths else 0,
        },
        "burstiness": burstiness,
        "sentence_cv": cv,
        "paragraphs": {
            "count": len(paragraph_lengths),
            "mean_words": _mean(paragraph_lengths),
            "median_words": _median(paragraph_lengths),
            "min_words": min(paragraph_lengths) if paragraph_lengths else 0,
            "max_words": max(paragraph_lengths) if paragraph_lengths else 0,
        },
        "rates_per_100_words": rates,
        "counts": {
            "list_lines": len(list_lines),
            "heading_lines": len(heading_lines),
            "bold_lines": len(bold_lines),
            "content_lines": len(lines),
            "all_caps_words": all_caps,
        },
        "tells": {
            "phrases": phrase_tells,
            "patterns": pattern_tells,
            "structural": structural,
        },
        "flags": flags,
        "raw": raw,
        "_sentences": sentences,
        "_sentence_lengths": sentence_lengths,
        "_paragraph_lengths": paragraph_lengths,
        "_lists": list_lines,
        "_headings": heading_lines,
    }


def public_report(report):
    """Drop internal lists so JSON output stays a stable interface."""
    return {key: value for key, value in report.items() if not key.startswith("_")}


def format_human(report):
    """Render a compact human summary."""
    lines = []
    lines.append("Language: " + report["language"])
    lines.append(
        "Words: {words} | Sentences: {sentences} | Paragraphs: {paragraphs}".format(
            words=report["words"],
            sentences=report["sentences"],
            paragraphs=report["paragraphs"]["count"],
        )
    )
    sl = report["sentence_length"]
    lines.append(
        "Sentence length: mean {mean}, median {median}, stdev {stdev} "
        "(min {min}, max {max}) | burstiness {burst}".format(
            mean=sl["mean"],
            median=sl["median"],
            stdev=sl["stdev"],
            min=sl["min"],
            max=sl["max"],
            burst=report["burstiness"],
        )
    )
    para = report["paragraphs"]
    lines.append(
        "Paragraph words: mean {mean}, median {median} (min {min}, max {max})".format(
            mean=para["mean_words"],
            median=para["median_words"],
            min=para["min_words"],
            max=para["max_words"],
        )
    )
    rates = report["rates_per_100_words"]
    lines.append(
        "Per 100 words: comma {comma}, semicolon {semicolon}, colon {colon}, "
        "dash {dash}, ! {exclamation}, ? {question}, quotes {quotes}".format(
            **rates
        )
    )
    lines.append(
        "Contractions: {contractions} | First person: {first_person} "
        "(per 100 words)".format(**rates)
    )
    counts = report["counts"]
    lines.append(
        "Lines: {content} (lists {lists}, headings {headings}, bold lead-ins "
        "{bold}) | all-caps words {caps}".format(
            content=counts["content_lines"],
            lists=counts["list_lines"],
            headings=counts["heading_lines"],
            bold=counts["bold_lines"],
            caps=counts["all_caps_words"],
        )
    )
    lines.append("")
    if report["tells"]["phrases"] or report["tells"]["patterns"] or report["tells"]["structural"]:
        lines.append("AI tells:")
        for group in ("phrases", "patterns", "structural"):
            for tell in report["tells"][group]:
                label = tell["label"]
                detail = " x" + str(tell["count"])
                if tell.get("detail"):
                    detail += " (" + tell["detail"] + ")"
                lines.append("- " + label + detail)
                for example in tell["examples"][:2]:
                    lines.append('  example: "' + example + '"')
    else:
        lines.append("AI tells: none found.")
    return "\n".join(lines)


def read_input(path):
    if path == "-":
        return sys.stdin.read()
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Measure prose rhythm and flag common AI writing tells."
    )
    parser.add_argument("path", help='file to scan, or "-" for stdin')
    parser.add_argument("--json", action="store_true", help="print JSON instead of a summary")
    args = parser.parse_args(argv)

    try:
        text = read_input(args.path)
    except (OSError, UnicodeDecodeError) as error:
        print(
            "error: cannot read " + args.path + " (" + str(error) + ")",
            file=sys.stderr,
        )
        return 2
    if not text.strip():
        print("error: empty input", file=sys.stderr)
        return 2

    report = scan_text(text)
    if args.json:
        print(json.dumps(public_report(report), indent=2, ensure_ascii=False))
    else:
        print(format_human(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
