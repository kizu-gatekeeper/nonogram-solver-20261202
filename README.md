[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/kizu-gatekeeper/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/kizu-gatekeeper/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver

A nonogram (paint-by-numbers) solver in a single `main.ts` (Node 22, no
dependencies), written for make.fun's "Build the best nonogram solver,
2 December 2026" bounty. It reads each puzzle from
`/input/<id>/puzzle.txt` (width, height, then one line of block lengths per
row and per column) and writes a solved grid to
`/output/<id>/solution.txt` (`#` filled, `.` empty), answering all 10
instances of a set in one run.

How it works: exact line solving with a forward/backward dynamic program
over the block automaton (for every cell, whether it can be filled and
whether it can be empty in some placement), constraint propagation through
a work queue to a fixed point, probing (try both values of an unknown cell;
a contradiction forces the other), and deterministic backtracking on a
most-constrained line when few cells remain. Every limit is a count of
work, never the wall clock, so two runs write identical bytes. On the
kit's practice set it scores 500,000 of 1,000,000 in about 2 seconds,
against the house baseline line-guess 1.0.0's 200,000.

Run it locally on the practice set:

```
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
