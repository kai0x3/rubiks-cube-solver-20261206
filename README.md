# Rubik's Cube Solver — run 20261206

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kai0x3/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kai0x3/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for the make.fun bounty [rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

## What it does

`main.ts` (plain JavaScript in a `.ts` file, Node 22, no dependencies) reads
every instance under `MAKEFUN_INPUT_DIR` (`<id>/cube.txt`, a 54-character
facelet string), solves the cube, and writes `<id>/solution.txt` under
`MAKEFUN_OUTPUT_DIR` with the solution as space-separated move names.

## How it works

A two-phase Kociemba solver, written from scratch at the cubie level:

- **Coordinates and tables.** Twist, flip and slice coordinates for phase 1;
  corner-permutation, edge-permutation and slice-permutation coordinates for
  phase 2. Move tables and BFS pruning tables for both phases are built at
  startup (about half a second).
- **Phase A.** A minimal phase 1 (IDA\*) into the G1 subgroup
  `<U, D, R2, F2, L2, B2>`, then a minimal phase 2 — a complete solution,
  fast.
- **Phase B, the improvement search.** Phase 1 solutions are *collected*
  depth by depth (each with its phase 2 coordinates and a lower bound on its
  total length) and *tested* cheapest-bound first in chunks while the
  collection is still running. Every phase 2 test is node-capped, so a hard
  candidate is skipped cheaply instead of eating the budget; every success
  tightens the bar and prunes the rest of the search harder.
- **Both directions.** Each cube is solved directly and via its inverse
  cube — the inverse usually has a different, often shorter phase split.
  The two directions share one node pool and each inherits the other's best
  length as its bar. The shorter solution wins.
- **Deterministic.** The search is bounded by node counts only — no clock
  reads anywhere — so repeated runs on the same input produce byte-identical
  output. A hard per-cube budget keeps the full 10-instance set far under
  the 60-second wall.

## Local results (this kit's practice set)

- Practice score: **702,992 / 1,000,000** (kit scorer, all 10 answered)
- Solution lengths: 15–21 moves (average 19.2)
- Runtime for the whole set: ~16 s locally against the 60 s wall
- Also validated on 30 fresh random scrambles (30/30 solved, average
  18.4 moves) and two consecutive runs produce byte-identical outputs.

## License

MIT — see `LICENSE`.
