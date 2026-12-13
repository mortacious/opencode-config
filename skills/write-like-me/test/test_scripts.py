#!/usr/bin/env python3
"""Stdlib tests for the write-like-me helper scripts. No network."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import build_profile  # noqa: E402
import check_style  # noqa: E402
import style_scan  # noqa: E402
import validate_preservation  # noqa: E402

STYLE_SCAN = SCRIPTS / "style_scan.py"
BUILD = SCRIPTS / "build_profile.py"
CHECK = SCRIPTS / "check_style.py"
PRESERVE = SCRIPTS / "validate_preservation.py"

ENV = dict(os.environ)
ENV["PYTHONDONTWRITEBYTECODE"] = "1"

HUMAN_EN = """I write to think, and then I rewrite to be understood. Short sentences help. When a paragraph runs long, I cut it in half and check whether the point survived; usually it did not, so the cut stays.

We shipped the small tool on Monday. It was rough, but it worked, and the team liked it. I spent the rest of the week fixing the edges: the empty state, the error message, the one button that nobody could find. Not glamorous work. Necessary work. It's the kind of detail that decides whether people trust the thing.

My rule is simple - say the thing, then stop. If a sentence needs a second clause, I ask what the first clause was doing. Most of the time the answer is nothing, so I delete the clause and keep the sentence. That's the whole trick.

I don't trust writing that sounds pleased with itself. I trust a paragraph that admits what it doesn't know. When I'm stuck, I read the draft out loud. The ear catches what the eye forgives.
"""

HUMAN_DE = """Ich schreibe zuerst, um zu denken, und dann \u00fcberarbeite ich, damit es verst\u00e4ndlich wird. Kurze S\u00e4tze helfen. Wenn ein Absatz zu lang wird, teile ich ihn und pr\u00fcfe, ob der Punkt \u00fcberlebt hat; meistens nicht, also bleibt die K\u00fcrzung.

Wir haben das kleine Werkzeug am Montag ausgeliefert. Es war rau, aber es funktionierte, und dem Team gefiel es. Den Rest der Woche habe ich die R\u00e4nder repariert: den leeren Zustand, die Fehlermeldung, den einen Knopf, den niemand fand. Keine glamour\u00f6se Arbeit. N\u00f6tige Arbeit.

Meine Regel ist einfach - sag die Sache, dann h\u00f6r auf. Wenn ein Satz einen zweiten Nebensatz braucht, frage ich, was der erste Teil macht. Meistens nichts, also streiche ich ihn. Das ist der ganze Trick.

Ich traue Texten nicht, die mit sich selbst zufrieden klingen. Ich traue einem Absatz, der zugibt, was er nicht wei\u00df. Wenn ich feststecke, lese ich den Entwurf laut vor. Das Ohr h\u00f6rt, was das Auge verzeiht.
"""

AI_DRAFT = """In today's fast-paced world, it's worth noting that effective communication is a seamless tapestry of ideas and insights. Our robust platform leverages cutting-edge technology to deliver value, clarity, and impact for every team. Furthermore, we must delve into the key takeaways that matter most. Moreover, the solution is not just powerful but also simple to use. It is important to note that teams need alignment, focus, and momentum. The tool helps people write better, think clearer, and move faster. In conclusion, let's dive into the future of work together.
"""

RATE_DRAFT = """I walked home through the rain and thought about the budget. My coat was soaked. Tea and a biscuit helped. I sat by the window until the streetlights came on and the room grew quiet. Nothing else happened that day.
"""

BULLET_SAMPLE = """# Errands

- Buy milk.
- Call the bank.
- Fix the lamp.
- Walk the dog.
- Book the train.

The list was short because the day was full.

I finished everything before noon.
"""

VARIED_SAMPLE = """One. Two words. Then a much longer sentence that keeps going and going until it finally ends. Short again.
"""

UNIFORM_SAMPLE = """The room was quiet. The tea was warm. The chair was old. The lamp was bright.
"""

NGRAM_A = "Velvet otters juggle quartz lanterns."
NGRAM_B = "Copper badgers navigate frozen tunnels."

ORIGINAL_FACTS = (
    "The launch on 2024-03-05 shipped 1,200 units at 15% margin for Acme Corp. "
    "We will not lower the price, and the docs link is https://example.com/launch."
)


def run(script, *args, stdin_text=None):
    return subprocess.run(
        [sys.executable, "-B", str(script), *args],
        capture_output=True,
        text=True,
        input=stdin_text,
        timeout=60,
        env=ENV,
    )


class ScanTests(unittest.TestCase):
    def test_detect_language_english(self):
        self.assertEqual(style_scan.detect_language(HUMAN_EN), "en")

    def test_detect_language_german(self):
        self.assertEqual(style_scan.detect_language(HUMAN_DE), "de")

    def test_metrics_sane(self):
        report = style_scan.scan_text(HUMAN_EN)
        self.assertEqual(report["language"], "en")
        self.assertGreater(report["words"], 50)
        self.assertGreaterEqual(report["sentences"], 5)
        self.assertGreater(report["sentence_length"]["mean"], 0)
        self.assertGreater(report["burstiness"], 0)
        self.assertGreaterEqual(report["paragraphs"]["count"], 2)
        self.assertGreater(report["rates_per_100_words"]["comma"], 0)
        self.assertGreater(report["rates_per_100_words"]["contractions"], 0)
        self.assertGreater(report["rates_per_100_words"]["first_person"], 0)

    def test_ai_tells_positive(self):
        report = style_scan.scan_text(AI_DRAFT)
        phrase_ids = {tell["id"] for tell in report["tells"]["phrases"]}
        pattern_ids = {tell["id"] for tell in report["tells"]["patterns"]}
        structural_ids = {tell["id"] for tell in report["tells"]["structural"]}
        self.assertIn("delve", phrase_ids)
        self.assertIn("seamless", phrase_ids)
        self.assertIn("in-conclusion", phrase_ids)
        self.assertIn("not-just-but", pattern_ids)
        self.assertIn("uniform-sentences", structural_ids)
        self.assertIn("summary-sandwich", structural_ids)
        self.assertTrue(all(tell["examples"] for tell in report["tells"]["phrases"]))

    def test_ai_tells_negative(self):
        report = style_scan.scan_text(HUMAN_EN)
        self.assertEqual(report["tells"]["phrases"], [])
        self.assertEqual(report["tells"]["patterns"], [])
        self.assertNotIn(
            "summary-sandwich", [tell["id"] for tell in report["tells"]["structural"]]
        )

    def test_all_caps_counts_original_case(self):
        report = style_scan.scan_text("NASA and ESA sent a probe.")
        self.assertEqual(report["counts"]["all_caps_words"], 2)

    def test_abbreviation_stays_in_sentence(self):
        units = style_scan.split_sentences(
            "Dr. Smith arrived at nine. We talked until noon."
        )
        self.assertEqual(len(units), 2)
        self.assertTrue(units[0].startswith("Dr. Smith"))

    def test_heading_is_a_unit_and_does_not_merge(self):
        units = style_scan.split_sentences("# Title\n\nBody sentence.")
        self.assertEqual(units, ["Title", "Body sentence."])

    def test_in_this_case_is_not_a_summary_opening(self):
        report = style_scan.scan_text("In this case we waited. The rest was quiet.")
        self.assertNotIn(
            "summary-sandwich", [tell["id"] for tell in report["tells"]["structural"]]
        )

    def test_missing_scan_file_exits_2_without_traceback(self):
        result = run(STYLE_SCAN, "/nonexistent/write-like-me-missing.txt")
        self.assertEqual(result.returncode, 2)
        combined = result.stdout + result.stderr
        self.assertIn("cannot read", combined)
        self.assertNotIn("Traceback", combined)

    def test_non_utf8_scan_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.md"
            path.write_bytes(b"\xff\xfe\x00bad")
            result = run(STYLE_SCAN, str(path))
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("Traceback", result.stdout + result.stderr)


class BuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.samples = self.root / "samples"
        self.out = self.root / "style"
        self.samples.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def write_samples(self):
        (self.samples / "human-en.md").write_text(HUMAN_EN, encoding="utf-8")
        (self.samples / "human-de.md").write_text(HUMAN_DE, encoding="utf-8")

    def build(self):
        result = run(BUILD, "--samples", str(self.samples), "--out", str(self.out))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads((self.out / "profile.en.json").read_text(encoding="utf-8"))

    def test_build_creates_profiles_and_refuses_overwrite(self):
        self.write_samples()
        data = self.build()
        de_json = self.out / "profile.de.json"
        self.assertTrue((self.out / "profile.en.json").is_file())
        self.assertTrue((self.out / "profile.en.md").is_file())
        self.assertTrue(de_json.is_file())
        self.assertTrue((self.out / "profile.de.md").is_file())
        self.assertEqual(data["profile_version"], 1)
        self.assertEqual(data["sample_count"], 2)
        self.assertEqual(data["language_sample_count"], 1)
        self.assertIn("built_at", data)
        self.assertRegex(data["samples_sha256"], r"^[0-9a-f]{16}$")

        second = run(BUILD, "--samples", str(self.samples), "--out", str(self.out))
        self.assertNotEqual(second.returncode, 0)
        combined = second.stdout + second.stderr
        self.assertIn("--force", combined)
        self.assertIn("built_at=", combined)
        self.assertIn("samples_sha256=", combined)

        forced = run(
            BUILD, "--samples", str(self.samples), "--out", str(self.out), "--force"
        )
        self.assertEqual(forced.returncode, 0, forced.stdout + forced.stderr)

    def test_missing_profile_refuses_with_build_hint(self):
        draft = self.root / "draft.md"
        draft.write_text(HUMAN_EN, encoding="utf-8")
        result = run(CHECK, str(self.out / "profile.en.json"), str(draft))
        self.assertNotEqual(result.returncode, 0)
        combined = result.stdout + result.stderr
        self.assertIn("build_profile.py", combined)
        self.assertIn("no style profile", combined)

    def test_check_reuses_existing_profile_without_rebuild(self):
        self.write_samples()
        self.build()
        profile_path = self.out / "profile.en.json"
        before = profile_path.read_bytes()
        draft = self.root / "draft.md"
        draft.write_text(HUMAN_EN, encoding="utf-8")

        first = run(CHECK, str(profile_path), str(draft))
        second = run(CHECK, str(profile_path), str(draft))
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        self.assertEqual(profile_path.read_bytes(), before)

    def test_check_flags_ai_draft(self):
        self.write_samples()
        self.build()
        draft = self.root / "ai.md"
        draft.write_text(AI_DRAFT, encoding="utf-8")
        result = run(CHECK, str(self.out / "profile.en.json"), str(draft))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("OFF PROFILE", result.stdout)
        self.assertIn("AI tells:", result.stdout)

    def test_rate_only_deviation_exits_1(self):
        self.write_samples()
        profile = self.build()
        rates = profile["thresholds"]["rates"]
        self.assertGreaterEqual(rates["comma_min"], 0.5)
        self.assertGreaterEqual(rates["contractions_min"], 0.5)
        draft = self.root / "rate.md"
        draft.write_text(RATE_DRAFT, encoding="utf-8")
        result = run(CHECK, str(self.out / "profile.en.json"), str(draft))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("comma rate", result.stdout)
        self.assertIn("contractions rate", result.stdout)
        self.assertIn("AI tells: none.", result.stdout)
        self.assertIn("2 strong deviations", result.stdout)

    def test_profile_consistent_tell_is_not_scored(self):
        profile, _ = build_profile.build_profile([BULLET_SAMPLE], "en", 1, 1)
        result = check_style.evaluate(profile, BULLET_SAMPLE)
        bullet = [
            tell
            for tell in result["ai_tells"]
            if tell["group"] == "structural" and "bullet" in tell["label"]
        ]
        self.assertEqual(len(bullet), 1)
        self.assertTrue(bullet[0]["profile_consistent"])
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual(result["strong_signals"], 0)

    def test_burstiness_is_mean_of_document_cvs(self):
        profile, _ = build_profile.build_profile(
            [VARIED_SAMPLE, UNIFORM_SAMPLE], "en", 2, 2
        )
        cvs = [
            style_scan.scan_text(VARIED_SAMPLE)["burstiness"],
            style_scan.scan_text(UNIFORM_SAMPLE)["burstiness"],
        ]
        self.assertEqual(profile["metrics"]["burstable_documents"], 2)
        self.assertEqual(profile["metrics"]["burstiness"], round(sum(cvs) / 2, 2))

    def test_no_recurring_ngrams_returns_empty(self):
        profile, markdown = build_profile.build_profile(
            [NGRAM_A, NGRAM_B], "en", 2, 2
        )
        self.assertEqual(profile["lexicon"]["ngrams"], [])
        self.assertIn("none repeated", markdown)

    def test_corrupt_profile_exits_2_with_build_hint(self):
        self.write_samples()
        self.build()
        path = self.out / "profile.en.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["skill"] = "something-else"
        path.write_text(json.dumps(data), encoding="utf-8")
        draft = self.root / "draft.md"
        draft.write_text(HUMAN_EN, encoding="utf-8")
        result = run(CHECK, str(path), str(draft))
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        combined = result.stdout + result.stderr
        self.assertIn("invalid style profile", combined)
        self.assertIn("build_profile.py", combined)

    def test_missing_draft_exits_2_without_traceback(self):
        self.write_samples()
        self.build()
        result = run(CHECK, str(self.out / "profile.en.json"), "/nonexistent/draft.md")
        self.assertEqual(result.returncode, 2)
        combined = result.stdout + result.stderr
        self.assertIn("/nonexistent/draft.md", combined)
        self.assertNotIn("Traceback", combined)

    def test_empty_draft_exits_2(self):
        self.write_samples()
        self.build()
        draft = self.root / "empty.md"
        draft.write_text("", encoding="utf-8")
        result = run(CHECK, str(self.out / "profile.en.json"), str(draft))
        self.assertEqual(result.returncode, 2)
        self.assertIn("empty draft", result.stderr)

    def test_non_utf8_draft_exits_2(self):
        self.write_samples()
        self.build()
        draft = self.root / "bad.md"
        draft.write_bytes(b"\xff\xfe\x00bad")
        result = run(CHECK, str(self.out / "profile.en.json"), str(draft))
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stdout + result.stderr)

    def test_short_german_draft_trusts_profile_or_explicit_lang(self):
        self.write_samples()
        self.build()
        profile = str(self.out / "profile.en.json")
        draft = self.root / "short-de.md"
        draft.write_text("Ich bin.", encoding="utf-8")

        trusted = run(CHECK, profile, str(draft))
        self.assertNotEqual(trusted.returncode, 2, trusted.stdout + trusted.stderr)
        self.assertIn("trusting the profile language", trusted.stderr)

        forced = run(CHECK, profile, str(draft), "--lang", "de")
        self.assertEqual(forced.returncode, 2, forced.stdout + forced.stderr)
        self.assertIn("does not match draft language", forced.stderr)


class PreservationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def compare(self, original, rewritten):
        original_path = self.root / "original.md"
        rewritten_path = self.root / "rewritten.md"
        original_path.write_text(original, encoding="utf-8")
        rewritten_path.write_text(rewritten, encoding="utf-8")
        return run(PRESERVE, str(original_path), str(rewritten_path))

    def test_preservation_dropped_number(self):
        result = self.compare(
            ORIGINAL_FACTS,
            "The launch shipped units at 15% margin for Acme Corp. "
            "We will not lower the price, and the docs link is https://example.com/launch.",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("1200", result.stdout)

    def test_preservation_dropped_negation(self):
        result = self.compare(
            "We will not ship without approval.",
            "We will ship without approval.",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("negations:", result.stdout)

    def test_preservation_changed_name(self):
        result = self.compare(
            "Ada Lovelace led the project.",
            "Ada King led the project.",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("Ada Lovelace", result.stdout)

    def test_preservation_unchanged_copy_passes(self):
        result = self.compare(ORIGINAL_FACTS, ORIGINAL_FACTS)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS", result.stdout)

    def test_sign_is_preserved(self):
        result = self.compare("The delta is -5.", "The delta is 5.")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("-5", result.stdout)

    def test_currency_symbol_is_preserved(self):
        result = self.compare("The price is $5.", "The price is 5.")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("$5", result.stdout)

    def test_currency_symbol_is_not_exchanged_for_code(self):
        result = self.compare("The price is $5.", "The price is EUR 5.")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("$5", result.stdout)

    def test_contraction_is_same_polarity(self):
        result = self.compare(
            "We do not ship on Sunday.", "We don't ship on Sunday."
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_added_negation_fails(self):
        result = self.compare("The system works.", "The system does not work.")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("negations", result.stdout)

    def test_added_hedge_fails(self):
        result = self.compare("This may work.", "This works.")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("hedges", result.stdout)

    def test_the_beatles_stays_protected(self):
        result = self.compare(
            "The Beatles recorded it.", "Beatles recorded it."
        )
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("The Beatles", result.stdout)

    def test_german_quote_is_preserved(self):
        result = self.compare(
            "Er sagte: \u201eDas ist wichtig.\u201c Danach ging er.",
            "Er sagte: \u201eDas war wichtig.\u201c Danach ging er.",
        )
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("Das ist wichtig", result.stdout)

    def test_date_reformat_passes(self):
        result = self.compare(
            "The review is on 2024-03-05.",
            "The review is on 5 March 2024.",
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_changed_date_fails(self):
        result = self.compare(
            "The review is on 2024-03-05.",
            "The review is on 6 March 2024.",
        )
        self.assertEqual(result.returncode, 1, result.stdout)


if __name__ == "__main__":
    unittest.main()
