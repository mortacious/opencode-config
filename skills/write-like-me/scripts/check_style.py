#!/usr/bin/env python3
"""Compare a draft against a taught, persistent style profile.

The profile is never rebuilt here: it is loaded unchanged from disk and reused.
Exit 0 when the draft fits, 1 when it is clearly off, 2 when the profile for the
draft's language is missing (the "taught" gate). Stdlib only, no network.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import style_scan  # noqa: E402

BUILD_COMMAND = (
    "python3 ~/.config/opencode/skills/write-like-me/scripts/build_profile.py"
)

REQUIRED_TOP_KEYS = ("skill", "profile_version", "language", "metrics", "thresholds")
REQUIRED_THRESHOLD_KEYS = (
    "sentence_mean_min",
    "sentence_mean_max",
    "burstiness_min",
    "list_share_max",
    "heading_share_max",
)
REQUIRED_RATE_KEYS = (
    "comma_min",
    "comma_max",
    "semicolon_min",
    "contractions_min",
    "first_person_min",
    "dash_max",
    "exclamation_max",
    "question_max",
)


def profile_problem(profile):
    """Return a human message when the profile is not usable, else None."""
    if not isinstance(profile, dict):
        return "profile is not a JSON object"
    for key in REQUIRED_TOP_KEYS:
        if key not in profile:
            return "missing key '" + key + "'"
    if profile.get("skill") != "write-like-me":
        return "skill is not 'write-like-me'"
    if profile.get("profile_version") != 1:
        return "profile_version is not 1"
    if not isinstance(profile.get("language"), str) or not profile["language"]:
        return "language is missing or empty"
    if not isinstance(profile.get("metrics"), dict):
        return "metrics is not an object"
    thresholds = profile.get("thresholds")
    if not isinstance(thresholds, dict):
        return "thresholds is not an object"
    for key in REQUIRED_THRESHOLD_KEYS:
        if key not in thresholds:
            return "missing threshold '" + key + "'"
        if not isinstance(thresholds[key], (int, float)):
            return "threshold '" + key + "' is not numeric"
    rates = thresholds.get("rates")
    if not isinstance(rates, dict):
        return "thresholds.rates is not an object"
    for key in REQUIRED_RATE_KEYS:
        if key not in rates:
            return "missing threshold 'rates." + key + "'"
        if not isinstance(rates[key], (int, float)):
            return "threshold 'rates." + key + "' is not numeric"
    return None


def _longest_sentence(scan):
    sentences = scan.get("_sentences") or []
    if not sentences:
        return None
    return max(sentences, key=lambda sentence: len(style_scan.tokenize(sentence)))


def _first_line(items):
    if not items:
        return None
    return str(items[0]).strip()


def _deviation(metric, expected, actual, strong, example=None):
    return {
        "metric": metric,
        "expected": expected,
        "actual": actual,
        "strong": strong,
        "example": example,
    }


def _rate_checks(scan, thresholds, deviations, example):
    rates = scan["rates_per_100_words"]
    floors = thresholds.get("rates", {})
    checks = [
        ("comma", "comma", "comma_min", "comma_max", True),
        ("semicolon", "semicolon", "semicolon_min", None, False),
        ("contractions", "contractions", "contractions_min", None, True),
        ("first person", "first_person", "first_person_min", None, True),
        ("dash", "dash", None, "dash_max", False),
        ("exclamation", "exclamation", None, "exclamation_max", False),
        ("question", "question", None, "question_max", False),
    ]
    for label, key, min_key, max_key, strong_when_low in checks:
        actual = rates[key]
        low = floors.get(min_key) if min_key else None
        high = floors.get(max_key) if max_key else None
        if low is not None and actual < low:
            strong = strong_when_low and low >= 0.5
            deviations.append(
                _deviation(label + " rate", ">= " + str(low), actual, strong, example)
            )
        if high is not None and actual > high:
            deviations.append(
                _deviation(label + " rate", "<= " + str(high), actual, False, example)
            )


def _tell_is_profile_consistent(tell, profile):
    """True when the taught profile itself exhibits this structural tell."""
    metrics = profile.get("metrics", {})
    habits = profile.get("habits", {})
    counts = metrics.get("counts", {})
    rates = metrics.get("rates_per_100_words", {})
    tell_id = tell["id"]
    if tell_id == "em-dash-density":
        return rates.get("dash", 0) >= 1.5
    if tell_id == "bullet-heavy":
        return habits.get("list_share", 0) >= 0.4 and counts.get("list_lines", 0) >= 5
    if tell_id == "triad-density":
        sentences = max(1, metrics.get("sentences", 0))
        triad_density = counts.get("triads", 0) / sentences
        return counts.get("triads", 0) >= 2 and triad_density >= 0.2
    if tell_id == "heading-heavy":
        return habits.get("heading_share", 0) >= 0.3 and counts.get("heading_lines", 0) >= 4
    if tell_id == "bold-leadins":
        return counts.get("bold_lines", 0) >= 3
    return False


def evaluate(profile, text, lang=None):
    """Return deviations, AI tells, and the exit code for one draft."""
    scan = style_scan.scan_text(text, lang=lang)
    thresholds = profile.get("thresholds", {})
    deviations = []
    example = _longest_sentence(scan)

    sentence_mean = scan["sentence_length"]["mean"]
    low = thresholds.get("sentence_mean_min")
    high = thresholds.get("sentence_mean_max")
    if low is not None and sentence_mean < low:
        deviations.append(
            _deviation("sentence length mean", ">= " + str(low), sentence_mean, True, example)
        )
    if high is not None and sentence_mean > high:
        deviations.append(
            _deviation("sentence length mean", "<= " + str(high), sentence_mean, True, example)
        )

    burst_min = thresholds.get("burstiness_min")
    profile_burst = profile.get("metrics", {}).get("burstiness")
    if burst_min is not None and isinstance(profile_burst, (int, float)):
        burst_min = min(burst_min, profile_burst)
    if burst_min is not None and scan["burstiness"] < burst_min:
        deviations.append(
            _deviation(
                "burstiness",
                ">= " + str(burst_min),
                scan["burstiness"],
                True,
                example,
            )
        )

    _rate_checks(scan, thresholds, deviations, example)

    counts = scan["counts"]
    content_lines = max(1, counts["content_lines"])
    list_share = round(counts["list_lines"] / content_lines, 2)
    heading_share = round(counts["heading_lines"] / content_lines, 2)
    list_max = thresholds.get("list_share_max")
    if list_max is not None and list_share > list_max:
        deviations.append(
            _deviation(
                "list-line share",
                "<= " + str(list_max),
                list_share,
                True,
                _first_line(scan.get("_lists")),
            )
        )
    heading_max = thresholds.get("heading_share_max")
    if heading_max is not None and heading_share > heading_max:
        deviations.append(
            _deviation(
                "heading-line share",
                "<= " + str(heading_max),
                heading_share,
                True,
                _first_line(scan.get("_headings")),
            )
        )

    ai_tells = []
    for group in ("phrases", "patterns", "structural"):
        for tell in scan["tells"][group]:
            ai_tells.append(
                {
                    "group": group,
                    "label": tell["label"],
                    "count": tell["count"],
                    "detail": tell.get("detail"),
                    "examples": tell["examples"],
                    "profile_consistent": bool(
                        _tell_is_profile_consistent(tell, profile)
                    ),
                }
            )

    strong_deviations = sum(1 for item in deviations if item["strong"])
    scored_tells = [tell for tell in ai_tells if not tell["profile_consistent"]]
    strong_signals = strong_deviations + len(scored_tells)
    return {
        "language": scan["language"],
        "scan": scan,
        "deviations": deviations,
        "ai_tells": ai_tells,
        "strong_deviations": strong_deviations,
        "strong_signals": strong_signals,
        "exit_code": 1 if strong_signals >= 2 else 0,
    }


def format_human(profile, result):
    lines = []
    lines.append(
        "Profile: "
        + str(profile.get("language", "?"))
        + " (built "
        + str(profile.get("built_at", "unknown"))
        + ", hash "
        + str(profile.get("samples_sha256", "unknown"))
        + ")"
    )
    scan = result["scan"]
    lines.append(
        "Draft: "
        + scan["language"]
        + " | sentences "
        + str(scan["sentences"])
        + " | mean "
        + str(scan["sentence_length"]["mean"])
        + " | burstiness "
        + str(scan["burstiness"])
    )
    lines.append("")
    if result["deviations"]:
        lines.append("Deviations:")
        for item in result["deviations"]:
            mark = "strong" if item["strong"] else "minor"
            line = (
                "- "
                + item["metric"]
                + ": expected "
                + item["expected"]
                + ", got "
                + str(item["actual"])
                + " ["
                + mark
                + "]"
            )
            lines.append(line)
            if item["example"]:
                lines.append('  example: "' + style_scan._trim(item["example"]) + '"')
    else:
        lines.append("Deviations: none.")
    lines.append("")
    if result["ai_tells"]:
        lines.append("AI tells:")
        for tell in result["ai_tells"]:
            line = "- " + tell["label"] + " x" + str(tell["count"])
            if tell["detail"]:
                line += " (" + tell["detail"] + ")"
            if tell["profile_consistent"]:
                line += " [profile-consistent]"
            lines.append(line)
            for example in tell["examples"][:2]:
                lines.append('  example: "' + example + '"')
    else:
        lines.append("AI tells: none.")
    consistent = sum(1 for tell in result["ai_tells"] if tell["profile_consistent"])
    lines.append("")
    lines.append(
        "Summary: "
        + str(result["strong_deviations"])
        + " strong deviations, "
        + str(len(result["ai_tells"]))
        + " AI tells ("
        + str(consistent)
        + " profile-consistent) -> "
        + ("OFF PROFILE (exit 1)" if result["exit_code"] == 1 else "ON PROFILE (exit 0)")
    )
    return "\n".join(lines)


def _refuse_missing(path):
    print("error: no style profile found at " + str(path) + ".", file=sys.stderr)
    print("The profile is taught once and reused; build it explicitly:", file=sys.stderr)
    print("  " + BUILD_COMMAND, file=sys.stderr)
    return 2


def _refuse_invalid(profile_path, problem):
    print(
        "error: invalid style profile at " + str(profile_path) + ": " + problem + ".",
        file=sys.stderr,
    )
    print("The profile is taught once and reused; rebuild it explicitly:", file=sys.stderr)
    print("  " + BUILD_COMMAND + " --force", file=sys.stderr)
    return 2


def _refuse_language(profile_path, profile_language, draft_language):
    sibling = profile_path.with_name("profile." + draft_language + ".json")
    print(
        "error: profile language '"
        + str(profile_language)
        + "' does not match draft language '"
        + draft_language
        + "'.",
        file=sys.stderr,
    )
    print("No silent fallback: use the profile for the draft's language.", file=sys.stderr)
    if sibling.exists():
        print("  matching profile: " + str(sibling), file=sys.stderr)
        print("  rerun with: check_style.py " + str(sibling) + " <draft>", file=sys.stderr)
    else:
        print("  build it first: " + BUILD_COMMAND + " --lang " + draft_language, file=sys.stderr)
    return 2


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Compare a draft against a persistent style profile."
    )
    parser.add_argument("profile", help="profile.<lang>.json to reuse unchanged")
    parser.add_argument("path", help='draft file to check, or "-" for stdin')
    parser.add_argument(
        "--lang",
        choices=("en", "de"),
        help="force the draft language instead of auto-detecting it",
    )
    args = parser.parse_args(argv)

    profile_path = Path(args.profile).expanduser()
    if not profile_path.is_file():
        return _refuse_missing(profile_path)
    try:
        profile = json.loads(profile_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print("error: cannot read profile " + str(profile_path) + " (" + str(error) + ")", file=sys.stderr)
        return 2

    problem = profile_problem(profile)
    if problem:
        return _refuse_invalid(profile_path, problem)
    profile_language = profile["language"]

    try:
        text = style_scan.read_input(args.path)
    except (OSError, UnicodeDecodeError) as error:
        print(
            "error: cannot read draft " + args.path + " (" + str(error) + ")",
            file=sys.stderr,
        )
        return 2
    if not text.strip():
        print("error: empty draft", file=sys.stderr)
        return 2

    detected_language = style_scan.detect_language(text)
    if args.lang:
        draft_language = args.lang
    elif (
        detected_language != profile_language
        and not style_scan.language_is_confident(text)
    ):
        print(
            "warning: short or mixed draft; trusting the profile language '"
            + profile_language
            + "' (use --lang to override)",
            file=sys.stderr,
        )
        draft_language = profile_language
    else:
        draft_language = detected_language

    if draft_language != profile_language:
        return _refuse_language(profile_path, profile_language, draft_language)

    result = evaluate(profile, text, lang=draft_language)
    print(format_human(profile, result))
    return result["exit_code"]


if __name__ == "__main__":
    sys.exit(main())
