# Research questions

## RQ1. Python sorted() latency on 100k floats

**Question**: On this machine (Linux, CPython 3.14.10, 16 logical CPUs), is the
median wall-clock time of `sorted()` over a fixed list of 100,000 uniform random
floats below 50 ms across 5 repetitions?
**Status**: answered
**Answer**: Yes - E1 median 9.895 ms (range 9.692-11.253 ms) is below 50 ms.
**Evidence**: [[EXP-001-sorted-latency]]
