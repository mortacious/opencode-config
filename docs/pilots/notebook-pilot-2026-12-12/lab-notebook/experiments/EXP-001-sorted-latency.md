# EXP-001: Python sorted() median latency for 100k floats

**Created**: 2026-12-12
**Status**: completed (2026-12-12)
**Research questions**: [[RQ1]]

## Hypothesis

CPython 3.14.10 on this Linux host sorts a fixed list of 100,000 uniform
random floats in a median wall-clock time below 50 ms per call.

## Method

- **Instrument**: CPython 3.14.10, 16 logical CPUs, Linux host; one process,
  no load control or CPU pinning.
- **Data**: 100,000 floats from `random.Random(20261211).random()`, generated
  once; the input list is never mutated by the measurement.
- **Conditions**: one untimed warm-up call, then 5 timed repetitions of
  `sorted(data)`; timing with `time.perf_counter()`.
- **Metrics**: E1 median wall-clock time over the 5 repetitions, reported in ms.
- **Script**: `/tmp/opencode/notebook-pilot/scripts/exp-001-sort-latency.py`
- **Revision**: script sha256 recorded in Artifacts
- **Key command**: `python3 /tmp/opencode/notebook-pilot/scripts/exp-001-sort-latency.py`

## Estimands

### E1 Median sort wall time

**Registration**: registered. Fixed on 2026-12-12 before any run: median of 5
`perf_counter` timings of `sorted()` on the fixed-seed list, in milliseconds.

## Informed by

- [[RQ1]]

## Preregistered predictions (a priori)

- **P1: E1 (median wall time)**: below 50 ms. A 100k-element in-memory float
  sort is small for CPython, so the threshold is a deliberately loose bound.
  Null condition: median at or above 50 ms.

## Decision rule (a priori)

- **If E1 < 50 ms**: answer RQ1 yes, record the measured median, and add one
  supporting provisional claim at this host/version scope.
- **If E1 >= 50 ms**: answer RQ1 no with the measured median and add no claim.

## Runs

| Backend | Job ID | Description | Status | Artifacts |
|---|---|---|---|---|
| local | n/a | One warm-up, 5 timed repetitions | completed | `results/EXP-001/run.json` |

## Results

Run at 2026-12-12T20:02:41Z on Linux 7.3.8, CPython 3.14.10, 16 logical CPUs.

- Warm-up: 11.058 ms
- Timed repetitions (ms): 9.776, 9.692, 9.895, 11.253, 10.580
- Median (E1): 9.895 ms
- Range: 9.692-11.253 ms
- Input data sha256 (repr of the 100k floats): `db44d036c6c903e98703cb23d1cd49dd16eaa241641569fb33628111d61796b7`
- Raw output sha256: `58333bf738644e219ad6b7d0c2c1efc864c128d224794ee7625bfed0683c72fc`

## Outcomes against preregistered predictions

| Prediction | Verdict | Predicted | Observed |
|---|---|---|---|
| P1 | confirmed | E1 < 50 ms | E1 = 9.895 ms |

## Conclusion

The median wall-clock time of `sorted()` on 100,000 uniform random floats was
9.895 ms, well below the preregistered 50 ms threshold. The result answers RQ1
yes for this host, Python build, and input construction only. Threats to
validity: one process, no CPU pinning or load control, 5 repetitions, and a
single machine; the numbers are not a portable benchmark.

## Artifacts

- Preregistration hashes captured before execution:
  `results/EXP-001/prereg.sha256`, sha256
  `de73f36ab539724895c5b4c54dc0706d4cf5579038c4b577d0d18c8ce9dd3cac`
  (preregistration file sha256 `defdad8d38d29075da8d4fc149b22290eee067b7582f9e69b478434306fded4a`,
  script sha256 `da46b7327e428775c67da126bed8b5384e5eeba83b475e78b5b3883b446cc8f1`).
- Raw run output: `results/EXP-001/run.json`, sha256
  `58333bf738644e219ad6b7d0c2c1efc864c128d224794ee7625bfed0683c72fc`,
  retrieved 2026-12-12.
