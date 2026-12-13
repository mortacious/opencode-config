#!/usr/bin/env python3
"""Build a reusable style profile from the user's own writing samples.

The profile is a persistent, taught artifact: build it once (or on an explicit
refresh) and later checks/rewrites reuse the existing files unchanged. Samples
and profiles live outside the public repo by default and are never uploaded.
Stdlib only, no network.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import style_scan  # noqa: E402

DEFAULT_BASE = Path.home() / ".config" / "opencode" / "style"
DEFAULT_SAMPLES = DEFAULT_BASE / "samples"
PROFILE_VERSION = 1
BUILD_COMMAND = (
    "python3 ~/.config/opencode/skills/write-like-me/scripts/build_profile.py"
)

LANGUAGES = ("en", "de")


def sample_files(samples_dir):
    """Return readable .md/.txt sample files in stable path order."""
    if not samples_dir.is_dir():
        return []
    files = [
        path
        for path in sorted(samples_dir.rglob("*"), key=lambda item: str(item))
        if path.is_file()
        and path.suffix.lower() in (".md", ".txt")
        and not path.name.startswith(".")
    ]
    return files


def corpus_hash(texts):
    """Short stable hash over the sorted sample texts (file names excluded)."""
    digest = hashlib.sha256()
    for text in sorted(texts):
        digest.update(text.encode("utf-8", errors="replace"))
        digest.update(b"\n\0\n")
    return digest.hexdigest()[:16]


def _mean(values):
    return round(sum(values) / len(values), 2) if values else 0.0


def _first_words(sentence, limit=12):
    words = sentence.split()
    text = " ".join(words[:limit])
    if len(words) > limit:
        text += "..."
    return text


def _top_strings(counter, limit=5, minimum=1):
    items = [
        {"text": text, "count": count}
        for text, count in counter.items()
        if count >= minimum
    ]
    items.sort(key=lambda item: (-item["count"], item["text"]))
    return items[:limit]


def _ngrams(texts, top=12):
    """Recurring 3-5 word windows of contiguous non-stopword tokens.

    Windows are formed before filtering, so a window that contains a stopword
    is dropped instead of gluing distant words together. Only windows seen at
    least twice are returned; a corpus with no recurring phrase returns [].
    """
    counter = Counter()
    for text in texts:
        for sentence in style_scan.split_sentences(text):
            tokens = style_scan.tokenize(sentence)
            for size in (3, 4, 5):
                for index in range(len(tokens) - size + 1):
                    window = tokens[index : index + size]
                    if any(
                        token in style_scan.ALL_STOPWORDS or len(token) <= 2
                        for token in window
                    ):
                        continue
                    counter[" ".join(window)] += 1
    repeated = [(phrase, count) for phrase, count in counter.items() if count >= 2]
    repeated.sort(key=lambda item: (-item[1], item[0]))
    return [{"text": phrase, "count": count} for phrase, count in repeated[:top]]


def aggregate(scans, texts):
    """Combine per-document scans into corpus metrics."""
    sentence_lengths = []
    paragraph_lengths = []
    raw = Counter()
    for scan in scans:
        sentence_lengths.extend(scan["_sentence_lengths"])
        paragraph_lengths.extend(scan["_paragraph_lengths"])
        for key, value in scan["raw"].items():
            raw[key] += value

    words = raw["words"]
    mean = _mean(sentence_lengths)
    stdev = (
        round(style_scan._stdev(sentence_lengths), 2)
        if len(sentence_lengths) > 1
        else 0.0
    )
    document_cvs = [scan["burstiness"] for scan in scans]
    burstiness = round(style_scan._mean(document_cvs), 2)
    burstiness_median = round(style_scan._median(document_cvs), 2)
    rates = {
        key: round(raw[key] / words * 100.0, 2) if words else 0.0
        for key in (
            "comma",
            "semicolon",
            "colon",
            "dash",
            "exclamation",
            "question",
            "quotes",
            "contractions",
            "first_person",
        )
    }
    document_count = max(1, len(scans))
    lists = sum(len(scan["_lists"]) for scan in scans)
    headings = sum(len(scan["_headings"]) for scan in scans)
    content_lines = max(1, raw["content_lines"])

    metrics = {
        "sentences": len(sentence_lengths),
        "words": words,
        "sentence_length": {
            "mean": mean,
            "median": round(style_scan._median(sentence_lengths), 2),
            "stdev": stdev,
            "min": min(sentence_lengths) if sentence_lengths else 0,
            "max": max(sentence_lengths) if sentence_lengths else 0,
        },
        "burstiness": burstiness,
        "burstiness_median": burstiness_median,
        "sentence_cv": burstiness,
        "burstable_documents": len(document_cvs),
        "triad_density": round(raw["triads"] / max(1, len(sentence_lengths)), 2),
        "paragraphs": {
            "count": len(paragraph_lengths),
            "mean_words": round(style_scan._mean(paragraph_lengths), 2),
            "median_words": round(style_scan._median(paragraph_lengths), 2),
            "min_words": min(paragraph_lengths) if paragraph_lengths else 0,
            "max_words": max(paragraph_lengths) if paragraph_lengths else 0,
        },
        "rates_per_100_words": rates,
        "counts": {
            "list_lines": lists,
            "heading_lines": headings,
            "bold_lines": raw["bold_lines"],
            "content_lines": raw["content_lines"],
            "all_caps_words": raw["all_caps"],
            "triads": raw["triads"],
        },
    }
    habits = {
        "paragraphs_per_document": round(len(paragraph_lengths) / document_count, 2),
        "list_lines_per_document": round(lists / document_count, 2),
        "heading_lines_per_document": round(headings / document_count, 2),
        "list_share": round(lists / content_lines, 2),
        "heading_share": round(headings / content_lines, 2),
    }
    thresholds = {
        "sentence_mean_min": round(max(3.0, mean * 0.65), 1),
        "sentence_mean_max": round(mean * 1.45 + 1.0, 1),
        "burstiness_min": round(max(0.15, burstiness * 0.5), 2),
        "rates": {
            "comma_min": round(max(0.0, rates["comma"] * 0.5), 2),
            "comma_max": round(rates["comma"] * 1.8 + 1.0, 2),
            "semicolon_min": round(max(0.0, rates["semicolon"] * 0.5), 2),
            "contractions_min": round(max(0.0, rates["contractions"] * 0.5), 2),
            "first_person_min": round(max(0.0, rates["first_person"] * 0.5), 2),
            "dash_max": round(rates["dash"] * 2.0 + 0.5, 2),
            "exclamation_max": round(rates["exclamation"] * 2.0 + 0.5, 2),
            "question_max": round(rates["question"] * 2.0 + 0.5, 2),
        },
        "list_share_max": round(max(0.15, habits["list_share"] * 2.0 + 0.05), 2),
        "heading_share_max": round(
            max(0.15, habits["heading_share"] * 2.0 + 0.05), 2
        ),
    }
    return metrics, habits, thresholds


def build_profile(texts, language, lang_files, total_files):
    """Return (profile dict, markdown draft) for one language group."""
    scans = [style_scan.scan_text(text, lang=language) for text in texts]
    metrics, habits, thresholds = aggregate(scans, texts)

    openings = Counter()
    closings = Counter()
    for text in texts:
        sentences = style_scan.split_sentences(text)
        if not sentences:
            continue
        openings[_first_words(sentences[0])] += 1
        closings[_first_words(sentences[-1])] += 1

    profile = {
        "skill": "write-like-me",
        "profile_version": PROFILE_VERSION,
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "language": language,
        "sample_count": total_files,
        "language_sample_count": lang_files,
        "samples_sha256": corpus_hash(texts),
        "metrics": metrics,
        "thresholds": thresholds,
        "habits": habits,
        "lexicon": {
            "ngrams": _ngrams(texts),
            "openings": _top_strings(openings),
            "closings": _top_strings(closings),
        },
        "notes": [
            "Descriptive, not prescriptive: tendencies, not rules.",
            "Private artifact: never commit style/ or its samples.",
        ],
    }
    return profile, render_markdown(profile)


def _join(items, key="text"):
    return "; ".join('"' + item[key] + '"' for item in items)


def _join_edges(items):
    parts = []
    for item in items:
        label = '"' + item["text"] + '"'
        if item["count"] == 1:
            label += " (single occurrence)"
        parts.append(label)
    return "; ".join(parts)


def render_markdown(profile):
    """Draft the human-readable profile; snippets stay at 12 words or less."""
    language = profile["language"]
    metrics = profile["metrics"]
    rates = metrics["rates_per_100_words"]
    habits = profile["habits"]
    lexicon = profile["lexicon"]

    ngrams = _join(lexicon["ngrams"]) if lexicon["ngrams"] else "none repeated"
    openings = (
        _join_edges(lexicon["openings"])
        if lexicon["openings"]
        else "none repeated"
    )
    closings = (
        _join_edges(lexicon["closings"])
        if lexicon["closings"]
        else "none repeated"
    )

    lines = [
        "# Writing style profile (" + language + ")",
        "",
        "Built: " + profile["built_at"],
        "Profile version: " + str(profile["profile_version"]),
        "Samples: "
        + str(profile["sample_count"])
        + " files total, "
        + str(profile["language_sample_count"])
        + " in this language, "
        + str(metrics["words"])
        + " words",
        "Corpus hash: " + profile["samples_sha256"],
        "",
        "Private draft. Descriptive, not prescriptive - reproduce the patterns below "
        "instead of describing them, and never commit this file or the samples.",
        "",
        "## Register",
        "",
        "- User-facing prose written in " + language + "; match this register only "
        "when the target text is user-facing.",
        "- First person: " + str(rates["first_person"]) + " per 100 words.",
        "- Contractions: " + str(rates["contractions"]) + " per 100 words.",
        "",
        "## Rhythm",
        "",
        "- Sentence length: mean "
        + str(metrics["sentence_length"]["mean"])
        + ", median "
        + str(metrics["sentence_length"]["median"])
        + ", stdev "
        + str(metrics["sentence_length"]["stdev"])
        + " words.",
        "- Burstiness (stdev/mean): " + str(metrics["burstiness"]) + ".",
        "- Paragraph length: mean "
        + str(metrics["paragraphs"]["mean_words"])
        + " words; "
        + str(habits["paragraphs_per_document"])
        + " paragraphs per sample.",
        "",
        "## Lexicon",
        "",
        "- Recurring 3-5 word phrases: " + ngrams + ".",
        "- Let these emerge; do not paste them into every draft.",
        "",
        "## Punctuation",
        "",
        "- Per 100 words: comma "
        + str(rates["comma"])
        + ", semicolon "
        + str(rates["semicolon"])
        + ", colon "
        + str(rates["colon"])
        + ", dash "
        + str(rates["dash"])
        + ", question "
        + str(rates["question"])
        + ", exclamation "
        + str(rates["exclamation"])
        + ", quotes "
        + str(rates["quotes"])
        + ".",
        "",
        "## Structure",
        "",
        "- Lists: "
        + str(habits["list_lines_per_document"])
        + " list lines per sample (share "
        + str(habits["list_share"])
        + " of content lines).",
        "- Headings: "
        + str(habits["heading_lines_per_document"])
        + " heading lines per sample (share "
        + str(habits["heading_share"])
        + ").",
        "",
        "## Openings and closings",
        "",
        "- Openings: " + openings + ".",
        "- Closings: " + closings + ".",
        "- Single occurrence means the snippet appeared once; it is an example, not a characteristic habit.",
        "",
        "## Examples",
        "",
        "Short snippets only; file names are removed on purpose. Keep them private.",
        "",
    ]
    for item in lexicon["openings"][:2]:
        lines.append('- Opening: "' + item["text"] + '"')
    for item in lexicon["closings"][:2]:
        lines.append('- Closing: "' + item["text"] + '"')
    if not lexicon["openings"] and not lexicon["closings"]:
        lines.append("- No repeated edge sentences in this corpus.")
    lines.append("")
    return "\n".join(lines)


def existing_summary(path):
    """Load the metadata of an existing profile for the refusal message."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {
        "built_at": data.get("built_at", "unknown"),
        "profile_version": data.get("profile_version", "unknown"),
        "sample_count": data.get("sample_count", "unknown"),
        "language_sample_count": data.get("language_sample_count", "unknown"),
        "samples_sha256": data.get("samples_sha256", "unknown"),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Build a reusable writing-style profile from local samples."
    )
    parser.add_argument(
        "--samples",
        default=str(DEFAULT_SAMPLES),
        help="directory with .md/.txt samples (default: %(default)s)",
    )
    parser.add_argument(
        "--out",
        default=str(DEFAULT_BASE),
        help="directory for profile.<lang>.json/.md (default: %(default)s)",
    )
    parser.add_argument(
        "--lang",
        default="auto",
        choices=("auto", "en", "de"),
        help="force one language instead of detecting per file",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="overwrite an existing profile (an explicit refresh)",
    )
    args = parser.parse_args(argv)

    samples_dir = Path(args.samples).expanduser()
    out_dir = Path(args.out).expanduser()
    samples_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    files = sample_files(samples_dir)
    if not files:
        print(
            "No samples found. Drop .md or .txt files into " + str(samples_dir) + " and rerun."
        )
        return 0

    texts = []
    for path in files:
        try:
            texts.append(path.read_text(encoding="utf-8", errors="replace"))
        except OSError as error:
            print("warning: skipping " + str(path) + " (" + str(error) + ")", file=sys.stderr)
    texts = [text for text in texts if text.strip()]
    if not texts:
        print("No readable samples found in " + str(samples_dir) + ".")
        return 0

    groups = {}
    for text in texts:
        language = args.lang if args.lang != "auto" else style_scan.detect_language(text)
        groups.setdefault(language, []).append(text)

    targets = []
    for language in sorted(groups):
        targets.append((language, out_dir / ("profile." + language + ".json")))
        targets.append((language, out_dir / ("profile." + language + ".md")))
    if not args.force:
        existing = [path for _, path in targets if path.exists()]
        if existing:
            for path in existing:
                print("refusing to overwrite existing profile: " + str(path), file=sys.stderr)
                data = existing_summary(path) if path.suffix == ".json" else None
                if data:
                    print(
                        "existing built_at="
                        + str(data["built_at"])
                        + " profile_version="
                        + str(data["profile_version"])
                        + " sample_count="
                        + str(data["sample_count"])
                        + " language_sample_count="
                        + str(data["language_sample_count"])
                        + " samples_sha256="
                        + str(data["samples_sha256"]),
                        file=sys.stderr,
                    )
            print("rerun with --force to rebuild explicitly.", file=sys.stderr)
            return 1

    total_files = len(texts)
    for language in sorted(groups):
        language_texts = groups[language]
        profile, markdown = build_profile(
            language_texts, language, len(language_texts), total_files
        )
        json_path = out_dir / ("profile." + language + ".json")
        md_path = out_dir / ("profile." + language + ".md")
        json_path.write_text(
            json.dumps(profile, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        md_path.write_text(markdown, encoding="utf-8")
        print(
            "Wrote "
            + str(json_path)
            + " and "
            + str(md_path)
            + " ("
            + str(len(language_texts))
            + " samples, "
            + str(profile["metrics"]["words"])
            + " words)"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
