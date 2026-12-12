#!/usr/bin/env python3
"""EXP-001: median wall-clock time of sorted() on 100k uniform random floats."""

import hashlib
import json
import os
import platform
import random
import statistics
import sys
import time
from datetime import datetime, timezone

N = 100_000
REPS = 5
SEED = 20261211
THRESHOLD_MS = 50.0

rng = random.Random(SEED)
data = [rng.random() for _ in range(N)]
input_sha256 = hashlib.sha256(repr(data).encode("ascii")).hexdigest()


def run_once():
    start = time.perf_counter()
    ordered = sorted(data)
    elapsed = (time.perf_counter() - start) * 1000.0
    assert len(ordered) == N
    assert ordered[0] <= ordered[-1]
    return elapsed


warmup_ms = run_once()
samples_ms = [run_once() for _ in range(REPS)]
median_ms = statistics.median(samples_ms)

result = {
    "experiment": "EXP-001",
    "timestamp_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    "python": sys.version.split()[0],
    "platform": platform.platform(),
    "cpu_count": os.cpu_count(),
    "n": N,
    "seed": SEED,
    "reps": REPS,
    "input_sha256_repr": input_sha256,
    "warmup_ms": round(warmup_ms, 3),
    "samples_ms": [round(value, 3) for value in samples_ms],
    "median_ms": round(median_ms, 3),
    "threshold_ms": THRESHOLD_MS,
    "below_threshold": median_ms < THRESHOLD_MS,
}

print(json.dumps(result, indent=2))
