# Undervisited Radar — rank the next Roblox breakout

[![make.fun](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Rizaltri13/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Rizaltri13/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A make.fun bounty entry for
[u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4):
one Node 22 program, `main.ts`, that reads a snapshot of Roblox game
records and writes the ranked shortlist of games under 25,000 visits
most likely to pass 100,000 visits within the following 30 days.

## How it forecasts

- **Spike-proofing.** Each game's daily series is winsorised (every day
  capped at 3x the median of its nonzero days), so one viral spike day
  and its decaying tail cannot inflate either the recent level or the
  growth estimate.
- **Robust growth.** The growth rate is the smaller of two log-slopes:
  the median of the last 7 days against the median of the 7 before
  them, and the median of the last 3 nonzero days against the 3 before
  them — clamped to [-0.12, +0.16] per day. A launch ramp or a spike
  alone cannot claim sustained growth, and a short history is shrunk
  (its ramp gap is overstated on purpose).
- **Projection.** The recent level (median of the last 3 days) is
  projected 30 days forward at that rate for a 12-day horizon,
  stretched by staying power (favorites share and session length),
  then held flat, with daily visits capped at 20,000. The score is the
  projected 30-day total divided by the visits still needed to reach
  100,000.
- **Week classification.** The week itself is classified from the
  median 7-day/7-day ratio of the older eligible games (a
  population-wide growth signal: ~0.9 when nothing broke out, ~0.98
  in a quiet week, ~1.1 in a normal week, ~1.3 in a viral week),
  together with the established games' aggregate drift. A week that
  looks like nothing broke out gets an empty list (the only passing
  answer there — any pick scores zero); a quiet week gets 2 picks, a
  normal week 5, a viral week 10. The score's denominator grows with
  the list, so a short list is worth more than a long one when only a
  couple of games can break out.
- **Deterministic.** No randomness, no clock, no network. Sorting is by
  score descending with the game id as tie-break, so two runs write
  identical bytes.

## Verification

- **Practice set (kit, 13 examples): 100/100 points** — the brief's
  example at 1.0000 (bar 1) and all 12 practice snapshots above their
  0.4 bar: quiet 0.61 / 0.61 / 0.77, normal 0.62 / 0.55 / 0.53, viral
  0.65 / 0.79 / 0.60, no-breakout 1.00 / 1.00 / 1.00. Sum of practice
  scores 8.72/12.
- **Leave-one-week-out:** re-fitting the (few) parameters on 11 weeks
  picks the same values every time and still passes all 12 weeks.
- **Synthetic weeks:** 32 freshly simulated weeks (same archetypes the
  rules describe — steady growers, new launches rising/fading, spikes,
  flat games, late risers) score a mean of 0.54: no-breakout 8/8,
  viral 6/8, normal 4/8 at the 0.4 bar; quiet weeks are the noisy
  ones (1/8), as in the practice set where only the strongest grower
  is identifiable.
- **Runtime:** ~0.2 s per snapshot (limit 2 s).
- **Determinism:** two runs byte-identical on every practice example
  and on the synthetic set; the stdin/stdout fallback agrees too.

## Run it

```sh
mkdir -p in out
cp <snapshot>.in in/
MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
cat out/<snapshot>.out
# {"ranked":["g123","g45", ...]}
```

Without the input/output directories it reads the snapshot from stdin
and writes the answer to stdout, as the brief's original wording
describes.
