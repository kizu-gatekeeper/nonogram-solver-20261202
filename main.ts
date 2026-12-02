// Nonogram solver — exact line solving, constraint propagation, probing and
// deterministic backtracking. Node 22, no dependencies, no clock reads:
// every limit is a count of work, so two runs write identical bytes.
//
// Reads /input/<id>/puzzle.txt ("<width> <height>", then one line of block
// lengths per row, then per column; an empty clue is "0") and writes
// /output/<id>/solution.txt ('#' filled, '.' empty, one line per row).
//
// Method
// ------
// * Line solve: for one line, a forward/backward dynamic program over the
//   automaton (block index, cells placed in the open block) lists, for every
//   cell, whether it can be filled and whether it can be empty in some
//   placement consistent with the cells already known. A cell with only one
//   possibility is forced. This is exact: a line is solved as far as its own
//   clue and known cells allow.
// * Propagation: forced cells are applied and the crossing lines re-solved,
//   through a work queue, to a fixed point. A trial changes one cell, so it
//   only re-solves that cell's row and column first and lets the queue carry
//   the cascade.
// * Probing: for an unknown cell, try both values with propagation; if one
//   contradicts, the other is forced. Repeats to a fixed point.
// * Backtracking: only when few cells are still unknown; branch on an
//   unknown cell of a most-constrained line, filled first, recurse with
//   propagation. A node budget bounds the search.
// * A puzzle the search cannot finish is answered with its propagated grid
//   and the unknowns empty, so every instance is always answered in the
//   stated format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budgets (counts, never wall time, so runs are deterministic).
const PROBE_TRIES_PER_PUZZLE = 800;
const SEARCH_NODES_PER_PUZZLE = 3000;
// Search only runs when propagation + probing left at most this many cells.
const SEARCH_MAX_UNKNOWN = 300;

// ---------------------------------------------------------------------------
// Line solving
// ---------------------------------------------------------------------------

// Precomputed per-clue data: the automaton states (b, t) that can occur,
// where b is the index of the block being placed (m = all placed) and t the
// cells placed in the open block (0 = between blocks). next0/next1 are the
// state after an empty / filled cell, or -1 when the value cannot follow.
interface ClueInfo {
  clue: number[];
  m: number;
  maxBlock: number;
  width: number; // t stride = maxBlock + 1
  stateCount: number; // (m + 1) * width
  states: Int32Array; // state ids b * width + t, valid ones only
  next0: Int32Array; // per state id: next state on an empty cell, -1 if impossible
  next1: Int32Array; // per state id: next state on a filled cell, -1 if impossible
}

function makeClueInfo(clue: number[]): ClueInfo {
  const m = clue.length;
  let maxBlock = 0;
  for (const c of clue) if (c > maxBlock) maxBlock = c;
  const width = maxBlock + 1;
  const stateCount = (m + 1) * width;
  const states: number[] = [];
  const next0 = new Int32Array(stateCount).fill(-1);
  const next1 = new Int32Array(stateCount).fill(-1);
  for (let b = 0; b <= m; b++) {
    const tMax = b < m ? clue[b]! : 0;
    for (let t = 0; t <= tMax; t++) {
      const id = b * width + t;
      states.push(id);
      // Empty cell: stay between blocks, or close a finished block.
      if (t === 0) next0[id] = b * width;
      else if (t === clue[b]!) next0[id] = (b + 1) * width;
      // Filled cell: open the next block, or extend the open one.
      if (t === 0 && b < m) next1[id] = b * width + 1;
      else if (t > 0 && t < clue[b]!) next1[id] = b * width + t + 1;
    }
  }
  return {
    clue, m, maxBlock, width, stateCount,
    states: Int32Array.from(states), next0, next1,
  };
}

// Solve one line exactly. `cells` holds -1 unknown, 0 empty, 1 filled.
// Writes forced values into `forced` (-1 = not forced, else 0/1).
// Returns false when no placement fits the known cells (contradiction).
// `fwd`/`bwd` are scratch buffers of at least (n + 1) * info.stateCount bytes.
function solveLine(
  cells: ArrayLike<number>, info: ClueInfo,
  fwd: Uint8Array, bwd: Uint8Array, forced: Int8Array,
): boolean {
  const n = cells.length;
  const S = info.stateCount;
  const W = info.width;
  const m = info.m;
  const next0 = info.next0;
  const next1 = info.next1;
  const states = info.states;
  fwd.fill(0, 0, (n + 1) * S);
  bwd.fill(0, 0, (n + 1) * S);
  fwd[0] = 1; // state (0, 0) before any cell
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const nbase = (i + 1) * S;
    const cell = cells[i]!;
    for (let k = 0; k < states.length; k++) {
      const id = states[k]!;
      if (!fwd[base + id]) continue;
      if (cell !== 1) {
        const nx = next0[id]!;
        if (nx >= 0) fwd[nbase + nx] = 1;
      }
      if (cell !== 0) {
        const nx = next1[id]!;
        if (nx >= 0) fwd[nbase + nx] = 1;
      }
    }
  }
  // Accepting states after the last cell: all blocks placed and closed, or
  // the final block ending exactly on the last cell.
  bwd[n * S + m * W] = 1;
  if (m > 0) bwd[n * S + (m - 1) * W + info.clue[m - 1]!] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const nbase = (i + 1) * S;
    const cell = cells[i]!;
    for (let k = 0; k < states.length; k++) {
      const id = states[k]!;
      let ok = false;
      if (cell !== 1) {
        const nx = next0[id]!;
        if (nx >= 0 && bwd[nbase + nx]) ok = true;
      }
      if (!ok && cell !== 0) {
        const nx = next1[id]!;
        if (nx >= 0 && bwd[nbase + nx]) ok = true;
      }
      if (ok) bwd[base + id] = 1;
    }
  }
  for (let p = 0; p < n; p++) {
    let canEmpty = false;
    let canFill = false;
    const fbase = p * S;
    const bbase = (p + 1) * S;
    const cell = cells[p]!;
    for (let k = 0; k < states.length; k++) {
      const id = states[k]!;
      if (!fwd[fbase + id]) continue;
      if (cell !== 1) {
        const nx = next0[id]!;
        if (nx >= 0 && bwd[bbase + nx]) canEmpty = true;
      }
      if (cell !== 0) {
        const nx = next1[id]!;
        if (nx >= 0 && bwd[bbase + nx]) canFill = true;
      }
      if (canEmpty && canFill) break;
    }
    if (!canEmpty && !canFill) return false;
    forced[p] = canFill && !canEmpty ? 1 : !canFill && canEmpty ? 0 : -1;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Whole-puzzle propagation
// ---------------------------------------------------------------------------

interface Puzzle {
  w: number;
  h: number;
  rowInfo: ClueInfo[];
  colInfo: ClueInfo[];
  // scratch, sized to the largest line of this puzzle
  fwd: Uint8Array;
  bwd: Uint8Array;
  forced: Int8Array;
  colCells: Int8Array;
  queue: Int32Array;
  inQueue: Uint8Array;
}

function makePuzzle(w: number, h: number, rows: number[][], cols: number[][]): Puzzle {
  const rowInfo = rows.map(makeClueInfo);
  const colInfo = cols.map(makeClueInfo);
  const maxN = Math.max(w, h);
  let maxS = 0;
  for (const info of [...rowInfo, ...colInfo]) {
    if (info.stateCount > maxS) maxS = info.stateCount;
  }
  return {
    w, h, rowInfo, colInfo,
    fwd: new Uint8Array((maxN + 1) * maxS),
    bwd: new Uint8Array((maxN + 1) * maxS),
    forced: new Int8Array(maxN),
    colCells: new Int8Array(maxN),
    queue: new Int32Array(h + w + w * h + 8),
    inQueue: new Uint8Array(h + w),
  };
}

// Propagate `grid` (Int8Array of -1/0/1, length w*h) to a fixed point.
// Returns false on contradiction. `unknown` is { n: number } and is updated.
// With `seeds`, only those lines (rows 0..h-1, columns h..h+w-1) are solved
// first — for a grid already at a fixed point with one cell changed, only
// the changed cell's row and column can gain new information.
function propagate(p: Puzzle, grid: Int8Array, unknown: { n: number }, seeds?: number[]): boolean {
  const { w, h } = p;
  const total = h + w;
  const queue = p.queue;
  const inQueue = p.inQueue;
  inQueue.fill(0);
  let head = 0;
  let tail = 0;
  if (seeds) {
    for (const s of seeds) { queue[tail++] = s; inQueue[s] = 1; }
  } else {
    for (let i = 0; i < total; i++) { queue[tail++] = i; inQueue[i] = 1; }
  }
  while (head < tail) {
    const id = queue[head++]!;
    inQueue[id] = 0;
    if (id < h) {
      // row id
      const row = grid.subarray(id * w, id * w + w);
      if (!solveLine(row, p.rowInfo[id]!, p.fwd, p.bwd, p.forced)) return false;
      for (let x = 0; x < w; x++) {
        const f = p.forced[x]!;
        if (f >= 0 && grid[id * w + x] === -1) {
          grid[id * w + x] = f;
          unknown.n--;
          const cid = h + x;
          if (!inQueue[cid]) { queue[tail++] = cid; inQueue[cid] = 1; }
        }
      }
    } else {
      // column id - h
      const c = id - h;
      for (let y = 0; y < h; y++) p.colCells[y] = grid[y * w + c]!;
      if (!solveLine(p.colCells.subarray(0, h), p.colInfo[c]!, p.fwd, p.bwd, p.forced)) return false;
      for (let y = 0; y < h; y++) {
        const f = p.forced[y]!;
        if (f >= 0 && grid[y * w + c] === -1) {
          grid[y * w + c] = f;
          unknown.n--;
          if (!inQueue[y]) { queue[tail++] = y; inQueue[y] = 1; }
        }
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

// Try both values of unknown cells with propagation; a value that
// contradicts forces the other. Returns false on contradiction of the grid
// itself, true when no probe forces anything more. `budget` counts tries.
function probe(p: Puzzle, grid: Int8Array, unknown: { n: number }, budget: { n: number }): boolean {
  const { w, h } = p;
  for (;;) {
    if (!propagate(p, grid, unknown)) return false;
    if (unknown.n === 0) return true;
    let forcedAny = false;
    for (let idx = 0; idx < w * h && !forcedAny; idx++) {
      if (grid[idx] !== -1) continue;
      for (const v of [1, 0]) {
        if (budget.n <= 0) return true;
        budget.n--;
        const trial = grid.slice();
        trial[idx] = v;
        const trialUnknown = { n: unknown.n - 1 };
        // Only the changed cell's row and column can gain information.
        if (!propagate(p, trial, trialUnknown, [Math.floor(idx / w), h + (idx % w)])) {
          grid[idx] = 1 - v;
          unknown.n--;
          forcedAny = true;
          break;
        }
      }
    }
    if (!forcedAny) return true;
  }
}

// ---------------------------------------------------------------------------
// Backtracking search
// ---------------------------------------------------------------------------

type SearchResult = 'solved' | 'unsat' | 'abort';

function search(
  p: Puzzle, grid: Int8Array, unknown: { n: number },
  budget: { n: number }, seeds?: number[],
): SearchResult {
  if (!propagate(p, grid, unknown, seeds)) return 'unsat';
  if (unknown.n === 0) return 'solved';
  if (budget.n <= 0) return 'abort';
  budget.n--;
  const { w, h } = p;
  // Branch on an unknown cell of a most-constrained line: fewest unknowns,
  // rows before columns, lowest index first — fully deterministic.
  let bestIdx = -1;
  let bestUnknowns = Infinity;
  for (let y = 0; y < h; y++) {
    let u = 0;
    let first = -1;
    for (let x = 0; x < w; x++) {
      if (grid[y * w + x] === -1) { u++; if (first < 0) first = y * w + x; }
    }
    if (u > 0 && u < bestUnknowns) { bestUnknowns = u; bestIdx = first; }
    if (bestUnknowns === 1) break;
  }
  if (bestUnknowns > 1) {
    for (let x = 0; x < w; x++) {
      let u = 0;
      let first = -1;
      for (let y = 0; y < h; y++) {
        if (grid[y * w + x] === -1) { u++; if (first < 0) first = y * w + x; }
      }
      if (u > 0 && u < bestUnknowns) { bestUnknowns = u; bestIdx = first; }
      if (bestUnknowns === 1) break;
    }
  }
  for (const v of [1, 0]) {
    const trial = grid.slice();
    trial[bestIdx] = v;
    const trialUnknown = { n: unknown.n - 1 };
    const r = search(p, trial, trialUnknown, budget, [Math.floor(bestIdx / w), h + (bestIdx % w)]);
    if (r === 'solved') { grid.set(trial); unknown.n = 0; return 'solved'; }
    if (r === 'abort') return 'abort';
  }
  return 'unsat';
}

// ---------------------------------------------------------------------------
// One puzzle
// ---------------------------------------------------------------------------

function solvePuzzle(p: Puzzle): Int8Array {
  const grid = new Int8Array(p.w * p.h).fill(-1);
  const unknown = { n: p.w * p.h };
  probe(p, grid, unknown, { n: PROBE_TRIES_PER_PUZZLE });
  if (unknown.n > 0 && unknown.n <= SEARCH_MAX_UNKNOWN) {
    const r = search(p, grid, unknown, { n: SEARCH_NODES_PER_PUZZLE });
    if (r === 'abort' || r === 'unsat') {
      // Best effort: unknowns stay empty. The grid is still in format.
      for (let i = 0; i < grid.length; i++) if (grid[i] === -1) grid[i] = 0;
    }
  } else if (unknown.n > 0) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === -1) grid[i] = 0;
  }
  return grid;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function parsePuzzle(text: string): { w: number; h: number; rows: number[][]; cols: number[][] } {
  const lines = text.split('\n');
  const [w, h] = lines[0]!.trim().split(/\s+/).map(Number);
  const parseClue = (line: string | undefined): number[] => {
    const s = (line ?? '').trim();
    if (s === '' || s === '0') return [];
    return s.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < h!; y++) rows.push(parseClue(lines[1 + y]));
  for (let x = 0; x < w!; x++) cols.push(parseClue(lines[1 + h! + x]));
  return { w: w!, h: h!, rows, cols };
}

for (const id of readdirSync(INPUT).sort()) {
  const text = readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8');
  const { w, h, rows, cols } = parsePuzzle(text);
  const puzzle = makePuzzle(w, h, rows, cols);
  const grid = solvePuzzle(puzzle);
  const outLines: string[] = [];
  for (let y = 0; y < h; y++) {
    let line = '';
    for (let x = 0; x < w; x++) line += grid[y * w + x] === 1 ? '#' : '.';
    outLines.push(line);
  }
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), outLines.join('\n') + '\n');
}
