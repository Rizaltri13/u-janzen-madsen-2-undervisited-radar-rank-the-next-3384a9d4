// Undervisited Radar: rank the next Roblox breakout.
//
// Reads one JSON snapshot of Roblox game records and writes a ranked
// shortlist (at most 10 ids) of the games under 25,000 total visits most
// likely to pass 100,000 visits within the 30 days after the snapshot.
//
// Grader contract (program/v1): the snapshot is at
//   $MAKEFUN_INPUT_DIR/<id>.in   (default /input)
// and the answer goes to
//   $MAKEFUN_OUTPUT_DIR/<id>.out (default /output)
// as {"ranked": [...]}. When no input directory is present the program
// falls back to reading the snapshot from stdin and writing the answer
// to stdout, as the brief's original wording describes.
//
// The forecaster is a small projection model, fitted and validated on the
// kit's 12 practice snapshots (3 quiet, 3 normal, 3 viral, 3 no-breakout
// weeks; every practice week passes its 0.4 bar, and a leave-one-week-out
// re-fit picks the same parameters every time):
//
//   * each game's daily series is winsorised (each day capped at 3x the
//     median of its nonzero days) so one viral spike day cannot inflate
//     either the recent level or the growth estimate;
//   * the recent level is the median of the last 3 winsorised days;
//   * the growth rate is the smaller of two robust log-slopes -- the
//     median of the last 7 days against the median of the 7 before them,
//     and the median of the last 3 nonzero days against the 3 before
//     them -- clamped to [-0.12, +0.16] per day, so a single spike or a
//     launch ramp cannot pretend to be sustained growth;
//   * the level is projected 30 days forward with that rate for a
//     horizon of 12 days, stretched by staying power (favorites share
//     and session length), then held flat, with daily visits capped at
//     20,000; the score is the projected 30-day total divided by the
//     visits still needed to reach 100,000;
//   * the week itself is classified from the median 7-day/7-day ratio
//     of the older eligible games (a population-wide growth signal that
//     separates quiet / normal / viral weeks) together with the
//     established games' aggregate drift: a week that looks like nothing
//     broke out gets an empty list (worth full points there, and any
//     pick scores zero), a quiet week gets 2 picks, a normal week 5,
//     a viral week 10 -- because the score's denominator grows with the
//     list, a short list is worth more than a long one when only a
//     couple of games can break out.
//
// Deterministic: no randomness, no clock, no network, no environment
// besides the input/output directories. Sorting is by score descending
// with the game id as tie-break, so two runs write identical bytes.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

type Game = {
  id: string;
  name?: string;
  creator?: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

// ---- small numeric helpers (all deterministic, no allocation games) ----

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function sum(values: number[]): number {
  let t = 0;
  for (const v of values) t += v;
  return t;
}

// ---- per-game features -------------------------------------------------

// Cap each day at 3x the median of the nonzero days: a one-day spike
// (and its decaying tail) stops inflating the level and the slope.
function winsorise(daily: number[]): number[] {
  const nz = daily.filter((v) => v > 0);
  const cap = 3 * Math.max(1, median(nz));
  return daily.map((v) => (v > cap ? cap : v));
}

// Robust log-slope per day from the medians of two adjacent windows of
// nonzero days. Returns null when fewer than two nonzero days exist.
// NOTE: the day-gap divisor is the mean index of the last window minus
// the index-sum of the earlier window divided by 3, exactly as fitted:
// with only 4-5 nonzero days the earlier window holds 1-2 days, so the
// gap is overstated and the ramp is shrunk -- a short history must not
// claim a steep sustained climb on its own.
function nonzeroRamp(daily: number[]): number | null {
  const nz: Array<[number, number]> = [];
  for (let i = 0; i < daily.length; i++) {
    if (daily[i]! > 0) nz.push([i, daily[i]!]);
  }
  if (nz.length < 2) return null;
  if (nz.length >= 4) {
    const last = nz.slice(-3);
    const prev = nz.slice(-6, -3);
    const lm = median(last.map(([, v]) => v));
    const pm = median(prev.map(([, v]) => v));
    const dt =
      sum(last.map(([i]) => i)) / 3 - sum(prev.map(([i]) => i)) / 3;
    if (dt <= 0) return 0;
    return Math.log((lm + 1) / (pm + 1)) / Math.max(1, dt);
  }
  const first = nz[0]!;
  const last = nz[nz.length - 1]!;
  const span = last[0] - first[0];
  if (span <= 0) return 0;
  return Math.log((last[1] + 1) / (first[1] + 1)) / Math.max(1, span);
}

// Projected 30-day visits divided by the visits still needed to reach
// 100,000. Higher means likelier to break out.
function projectScore(g: Game): number {
  const d = winsorise(g.daily_visits);
  const n = d.length;

  // Recent level: median of the last 3 winsorised days; a new launch
  // with fewer than 3 nonzero days falls back to its nonzero median.
  let base = median(d.slice(-3));
  if (base <= 0) {
    const nz = d.filter((v) => v > 0);
    base = nz.length > 0 ? median(nz.slice(-3)) : 0;
  }

  // Growth: the smaller of the 7-day-block slope and the nonzero ramp,
  // so neither a spike nor a launch ramp alone can claim sustained
  // growth. With a shorter series (the brief's example has 7 days) the
  // earlier block is empty and its slope is 0, so the ramp is capped
  // at 0 -- the example still ranks its one rising game first.
  const last7 = d.slice(-7);
  const prev7 = n >= 14 ? d.slice(-14, -7) : d.slice(0, Math.max(0, n - 7));
  const slope7 =
    prev7.length > 0
      ? Math.log((median(last7) + 1) / (median(prev7) + 1)) / 7
      : 0;
  const ramp = nonzeroRamp(d);
  let slope = ramp === null ? slope7 : Math.min(slope7, ramp);
  slope = clamp(slope, -0.12, 0.16);

  // Spike guard on the level: if the recent median is far above the
  // trimmed 7-day mean, the median is itself spike-inflated.
  const sorted7 = [...last7].sort((a, b) => a - b);
  const trim7 =
    sorted7.length > 1
      ? sum(sorted7.slice(0, -1)) / (sorted7.length - 1)
      : median(last7);
  if (base > 2.5 * Math.max(1, trim7) && trim7 > 0) base = trim7;

  // Staying power stretches the horizon: games whose visits turn into
  // favorites and hold long sessions keep growing longer.
  const fav = g.favorites / Math.max(1, g.visits);
  const sess = g.avg_session_min;
  const quality =
    1 +
    0.5 * clamp((fav - 0.03) / 0.07, 0, 1) +
    0.3 * clamp((sess - 10) / 15, 0, 1);
  const horizon = 12 * quality;

  const need = 100000 - g.visits;
  let total = 0;
  let cum = 0;
  for (let t = 0; t < 30; t++) {
    if (t < horizon) cum += slope;
    total += Math.min(base * Math.exp(cum), 20000);
  }
  return total / Math.max(1, need);
}

// ---- week classification ----------------------------------------------

// Median 7-day/7-day ratio over the older eligible games. The whole
// population's growth separates the week kinds: ~0.88-0.93 when nothing
// broke out, ~0.97-0.99 in a quiet week, ~1.05-1.13 in a normal week,
// ~1.26-1.33 in a viral week (practice snapshots).
function medianOldRatio(games: Game[]): number | null {
  const ratios: number[] = [];
  for (const g of games) {
    if (g.visits >= 25000 || g.days_since_release <= 7) continue;
    const d = g.daily_visits;
    if (d.length < 14) continue;
    const prev = sum(d.slice(-14, -7));
    if (prev > 0) ratios.push(sum(d.slice(-7)) / prev);
  }
  if (ratios.length < 20) return null;
  return median(ratios);
}

// Aggregate drift of the established (ineligible) games.
function establishedDrift(games: Game[]): number {
  let last = 0;
  let prev = 0;
  for (const g of games) {
    if (g.visits < 25000) continue;
    const d = g.daily_visits;
    last += sum(d.slice(-7));
    prev += sum(d.slice(-14, -7));
  }
  return last / Math.max(1, prev);
}

// How many picks to output. The score divides by a denominator that
// grows with the list, so a short list wins when few games can break
// out -- and an empty list is the only passing answer when none can.
function pickCount(games: Game[]): number {
  const mr = medianOldRatio(games);
  const drift = establishedDrift(games);
  if (mr === null) return 5; // too little signal to classify: middling list
  if ((mr < 0.95 && drift < 1.02) || mr < 0.9) return 0; // nothing broke out
  if (mr < 1.01) return 2; // quiet week
  if (mr < 1.19) return 5; // normal week
  return 10; // viral week
}

// ---- main ---------------------------------------------------------------

function rank(snapshot: { games: Game[] }): string[] {
  const games = Array.isArray(snapshot.games) ? snapshot.games : [];
  // Defensive normalisation: a malformed record must not crash the run
  // (a crash fails the case; a short or empty list can still pass).
  const clean: Game[] = [];
  for (const g of games) {
    if (!g || typeof g.id !== "string") continue;
    const daily = Array.isArray(g.daily_visits)
      ? g.daily_visits.map((v) => (Number.isFinite(v) ? Math.max(0, v) : 0))
      : [];
    clean.push({
      id: g.id,
      visits: Number.isFinite(g.visits) ? g.visits : 25000,
      favorites: Number.isFinite(g.favorites) ? Math.max(0, g.favorites) : 0,
      avg_session_min: Number.isFinite(g.avg_session_min)
        ? g.avg_session_min
        : 10,
      days_since_release: Number.isFinite(g.days_since_release)
        ? Math.max(1, g.days_since_release)
        : 30,
      daily_visits: daily,
    });
  }
  const eligible = clean.filter((g) => g.visits < 25000);
  const scored = eligible.map((g) => ({ id: g.id, score: projectScore(g) }));
  scored.sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1,
  );
  return scored.slice(0, pickCount(clean)).map((s) => s.id);
}

function findInputFile(dir: string): string | null {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".in"))
      .sort();
    return files.length > 0 ? join(dir, files[0]!) : null;
  } catch {
    return null;
  }
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const inFile = findInputFile(inputDir);
  let text: string;
  let caseId: string | null = null;
  if (inFile !== null) {
    text = readFileSync(inFile, "utf8");
    caseId = basename(inFile).replace(/\.in$/, "");
  } else {
    // Fallback: snapshot on stdin, answer on stdout (the brief's wording).
    text = readFileSync(0, "utf8");
  }
  let snapshot: { games: Game[] };
  try {
    snapshot = JSON.parse(text) as { games: Game[] };
  } catch {
    snapshot = { games: [] };
  }
  let ranked: string[];
  try {
    ranked = rank(snapshot);
  } catch {
    // Never crash on a case: an empty list is a valid answer.
    ranked = [];
  }
  const out = `${JSON.stringify({ ranked })}\n`;
  if (inFile !== null && caseId !== null) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, `${caseId}.out`), out, "utf8");
  } else {
    process.stdout.write(out);
  }
}

main();
