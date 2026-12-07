[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/aurahyper0-bit/makefun-rubiks-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/aurahyper0-bit/makefun-rubiks-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

A two-phase (Kociemba) Rubik's cube solver in a single TypeScript file, no dependencies. It reads ten scrambled cubes and writes a short solution for each.

`main.ts` builds its own move tables and pruning tables at start-up (twist, flip, slice, and the corner/edge coordinates of both phases, plus an extra twist+flip table that sharpens the phase-1 heuristic), then runs an IDA* search in each phase under a fixed per-cube node budget — deterministic, so two runs produce byte-identical output.

On the practice set it averages 19.7 moves per cube (total score 667,388), against 21.7 moves (585,405) for the house two-phase baseline on the same set.

Run it with:

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt` (or the directories in `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`).

<sub>Entered on [make.fun](https://make.fun/?ref=f1prcb7t&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
