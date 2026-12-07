// main.ts — Rubik's cube solver, two-phase (Kociemba) with a combined
// twist+flip pruning table and a fixed per-cube node budget.
//
// Reads /input/<id>/cube.txt (54 facelets, Kociemba order U,R,F,D,L,B)
// and writes /output/<id>/solution.txt (space-separated moves, UTF-8).
// Input/output dirs come from MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR,
// defaulting to /input and /output.
//
// The search is fully deterministic: the only limiter is a node counter,
// never the wall clock, so two runs produce byte-identical output.
//
// Written from scratch for the make.fun rubiks-cube-solver-01-run-20261206
// competition. The algorithm is the classic two-phase method:
//   phase 1: reach the subgroup <U,D,R2,F2,L2,B2> (oriented corners and
//            edges, slice edges inside the middle slice);
//   phase 2: solve inside that subgroup.
// Pruning uses admissible tables: sliceTwist, sliceFlip, twistFlip
// (phase 1) and sliceURFtoDLFParity, sliceURtoDFParity (phase 2).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------
//
// Corners (position order): 0 URF, 1 UFL, 2 ULB, 3 UBR,
//                            4 DFR, 5 DLF, 6 DBL, 7 DRB
// Edges   (position order): 0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                            8 FR, 9 FL, 10 BL, 11 BR
//
// A state is four flat arrays: cp[8] (which corner cubie sits at each
// position), co[8] (its orientation 0..2), ep[12], eo[12] (0..1).
// A move is encoded as face*3 + power, face 0..5 = U,R,F,D,L,B,
// power 0 = quarter turn, 1 = half turn, 2 = counter-quarter turn.

type Cube = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };

function solvedCube(): Cube {
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) cp[i] = i;
  for (let i = 0; i < 12; i++) ep[i] = i;
  return { cp, co, ep, eo };
}

// Quarter-turn tables, transcribed from the standard Kociemba move data.
// For face f, FACE_CP[f][to] = the cubie that moves into position `to`,
// FACE_CO[f][to] = the orientation added to that cubie.
const FACE_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const FACE_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const FACE_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const FACE_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

const FACE_NAMES = ['U', 'R', 'F', 'D', 'L', 'B'];

function moveName(m: number): string {
  const p = m % 3;
  return FACE_NAMES[(m / 3) | 0] + (p === 0 ? '' : p === 1 ? '2' : "'");
}

// Apply one clockwise quarter turn of `face` to the state, in place.
function turnFace(c: Cube, face: number): void {
  const cp = FACE_CP[face];
  const co = FACE_CO[face];
  const ep = FACE_EP[face];
  const eo = FACE_EO[face];
  const oldCp = c.cp.slice();
  const oldCo = c.co.slice();
  const oldEp = c.ep.slice();
  const oldEo = c.eo.slice();
  for (let i = 0; i < 8; i++) {
    c.cp[i] = oldCp[cp[i]];
    c.co[i] = (oldCo[cp[i]] + co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    c.ep[i] = oldEp[ep[i]];
    c.eo[i] = (oldEo[ep[i]] + eo[i]) % 2;
  }
}

// Apply move m (face*3+power): quarter turn applied power+1 times.
function applyMove(c: Cube, m: number): void {
  const face = (m / 3) | 0;
  const reps = (m % 3) + 1;
  for (let i = 0; i < reps; i++) turnFace(c, face);
}

// ---------------------------------------------------------------------------
// Facelet parsing
// ---------------------------------------------------------------------------
//
// Facelet index = face*9 + position (row-major), faces U,R,F,D,L,B.
// Each corner position lists its three facelets; each edge its two.

const CORNER_FACELETS: number[][] = [
  [8, 9, 20], // URF: U8 R0 F2
  [6, 18, 38], // UFL: U6 F0 L2
  [0, 36, 47], // ULB: U0 L0 B2
  [2, 45, 11], // UBR: U2 B0 R2
  [29, 26, 15], // DFR: D2 F8 R6
  [27, 44, 24], // DLF: D0 L8 F6
  [33, 53, 42], // DBL: D6 B8 L6
  [35, 17, 51], // DRB: D8 R8 B6
];
const EDGE_FACELETS: number[][] = [
  [5, 10], // UR
  [7, 19], // UF
  [3, 37], // UL
  [1, 46], // UB
  [32, 16], // DR
  [28, 25], // DF
  [30, 43], // DL
  [34, 52], // DB
  [23, 12], // FR
  [21, 41], // FL
  [50, 39], // BL
  [48, 14], // BR
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c: Cube): string {
  const out = new Array<string>(54).fill('');
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE_NAMES[i];
  for (let i = 0; i < 8; i++) {
    const colors = CORNER_COLORS[c.cp[i]];
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELETS[i][(n + c.co[i]) % 3]] = colors[n];
    }
  }
  for (let i = 0; i < 12; i++) {
    const colors = EDGE_COLORS[c.ep[i]];
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELETS[i][(n + c.eo[i]) % 2]] = colors[n];
    }
  }
  return out.join('');
}

function parseFacelets(s: string): Cube | null {
  if (s.length !== 54 || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_NAMES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fs = CORNER_FACELETS[i];
    // Find the U/D facelet; the orientation is its index. The cubie is
    // identified by the three colours read cyclically from there.
    let ori = 0;
    while (ori < 3 && s[fs[ori]] !== 'U' && s[fs[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const triple = s[fs[ori]] + s[fs[(ori + 1) % 3]] + s[fs[(ori + 2) % 3]];
    const idx = CORNER_COLORS.indexOf(triple);
    if (idx < 0 || seenC.has(idx)) return null;
    seenC.add(idx);
    c.cp[i] = idx;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const fs = EDGE_FACELETS[i];
    const a = s[fs[0]];
    const b = s[fs[1]];
    // The pair (a, b) matches when the primary sticker sits on the
    // position's primary facelet; otherwise the edge is flipped.
    let idx = EDGE_COLORS.indexOf(a + b);
    let o = 0;
    if (idx < 0) {
      idx = EDGE_COLORS.indexOf(b + a);
      o = 1;
    }
    if (idx < 0 || seenE.has(idx)) return null;
    seenE.add(idx);
    c.ep[i] = idx;
    c.eo[i] = o;
  }
  // Round-trip safety net: an inconsistent parse never reaches the solver.
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Combinatorics helpers
// ---------------------------------------------------------------------------

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function fact(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

// Colex combination rank of ascending positions p[0..m-1]:
// sum_i C(p[i], i+1). rank 0 = positions {0..m-1}.
function combRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += cnk(pos[i], i + 1);
  return r;
}

// Inverse: given a colex rank, recover the ascending positions.
function combUnrank(rank: number, m: number, n: number): number[] {
  const pos = new Array<number>(m).fill(0);
  let rest = rank;
  let hi = n - 1;
  for (let i = m - 1; i >= 0; i--) {
    let p = i;
    while (p + 1 <= hi && cnk(p + 1, i + 1) <= rest) p++;
    pos[i] = p;
    rest -= cnk(p, i + 1);
    hi = p - 1;
  }
  return pos;
}

// Lehmer-code rank of `vals` (distinct values lo..lo+m-1, in position order).
function permRank(vals: number[], lo: number): number {
  const m = vals.length;
  const used = new Array<boolean>(m).fill(false);
  let rank = 0;
  for (let i = 0; i < m; i++) {
    const v = vals[i] - lo;
    let smaller = 0;
    for (let u = 0; u < v; u++) if (!used[u]) smaller++;
    rank = rank * (m - i) + smaller;
    used[v] = true;
  }
  return rank;
}

// Inverse: factorial number system unranking.
function permUnrank(rank: number, m: number, lo: number): number[] {
  const pool: number[] = [];
  for (let i = 0; i < m; i++) pool.push(lo + i);
  const vals = new Array<number>(m).fill(0);
  let rest = rank;
  for (let i = 0; i < m; i++) {
    const f = fact(m - 1 - i);
    const k = (rest / f) | 0;
    vals[i] = pool[k];
    pool.splice(k, 1);
    rest -= k * f;
  }
  return vals;
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
//
// Each coordinate is an index into a move table; index 0 is the solved
// state. The index combines a combination part (which positions hold the
// tracked cubies) and a permutation part (their order, Lehmer code).
//
//   twist     : co[0..6] as a base-3 number, 0..2186
//   flip      : eo[0..10] as bits, 0..2047
//   frToBr    : slice edges (8..11) among 12 positions, reversed-colex so
//               that solved = 0; idx = comb*24 + perm, 0..11879.
//               slice = floor(idx/24) (0..494), slicePerm = idx%24.
//   urfToDlf  : corners 0..5 among 8 positions, idx = comb*720 + perm,
//               0..20159
//   urToDf    : edges 0..5 among 12 positions, idx = comb*720 + perm.
//               Only the G1 part (comb < 28, idx < 20160) is tabulated.
//   urToUl    : edges 0..2 among 12 positions, idx = comb*6 + perm, 0..1319
//   ubToDf    : edges 3..5 among 12 positions, idx = comb*6 + perm, 0..1319

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_SLICE2 = 24;
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

function twistOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + c.co[i];
  return v;
}

function setTwist(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    sum += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}

function flipOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + c.eo[i];
  return v;
}

function setFlip(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    sum += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = sum % 2;
}

// Generic subset coordinate over an edge or corner permutation array.
// `perm` is the cube's cp or ep array; tracked values lo..hi; `reversed`
// selects the reversed-colex combination scheme (only frToBr uses it).
function subsetOf(perm: Int8Array, n: number, lo: number, hi: number, reversed: boolean): number {
  const m = hi - lo + 1;
  const pos: number[] = [];
  const vals: number[] = [];
  for (let j = 0; j < n; j++) {
    const v = perm[j];
    if (v >= lo && v <= hi) {
      pos.push(j);
      vals.push(v);
    }
  }
  let comb: number;
  if (reversed) {
    // Reverse the positions: q[i] = n-1-pos[m-1-i], then plain colex.
    const q: number[] = [];
    for (let i = 0; i < m; i++) q.push(n - 1 - pos[m - 1 - i]);
    comb = combRank(q);
  } else {
    comb = combRank(pos);
  }
  return comb * fact(m) + permRank(vals, lo);
}

function subsetSet(perm: Int8Array, n: number, lo: number, hi: number, reversed: boolean, index: number): void {
  const m = hi - lo + 1;
  const f = fact(m);
  const comb = (index / f) | 0;
  const prank = index % f;
  const vals = permUnrank(prank, m, lo);
  let pos: number[];
  if (reversed) {
    const q = combUnrank(comb, m, n);
    pos = [];
    for (let i = 0; i < m; i++) pos.push(n - 1 - q[m - 1 - i]);
  } else {
    pos = combUnrank(comb, m, n);
  }
  for (let j = 0; j < n; j++) perm[j] = -1;
  for (let i = 0; i < m; i++) perm[pos[i]] = vals[i];
}

function frToBrOf(c: Cube): number {
  return subsetOf(c.ep, 12, 8, 11, true);
}
function setFrToBr(c: Cube, v: number): void {
  subsetSet(c.ep, 12, 8, 11, true, v);
  c.eo.fill(0);
}

function urfToDlfOf(c: Cube): number {
  return subsetOf(c.cp, 8, 0, 5, false);
}
function setUrfToDlf(c: Cube, v: number): void {
  subsetSet(c.cp, 8, 0, 5, false, v);
  c.co.fill(0);
}

function urToDfOf(c: Cube): number {
  return subsetOf(c.ep, 12, 0, 5, false);
}
function setUrToDf(c: Cube, v: number): void {
  subsetSet(c.ep, 12, 0, 5, false, v);
  c.eo.fill(0);
}

function urToUlOf(c: Cube): number {
  return subsetOf(c.ep, 12, 0, 2, false);
}
function setUrToUl(c: Cube, v: number): void {
  subsetSet(c.ep, 12, 0, 2, false, v);
  c.eo.fill(0);
}

function ubToDfOf(c: Cube): number {
  return subsetOf(c.ep, 12, 3, 5, false);
}
function setUbToDf(c: Cube, v: number): void {
  subsetSet(c.ep, 12, 3, 5, false, v);
  c.eo.fill(0);
}

// Corner permutation parity (0 even, 1 odd), from cp alone.
function parityOf(c: Cube): number {
  let inv = 0;
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      if (c.cp[i] > c.cp[j]) inv++;
    }
  }
  return inv % 2;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

let T_twist: Int32Array;
let T_flip: Int32Array;
let T_frToBr: Int32Array;
let T_urfToDlf: Int32Array;
let T_urToDf: Int32Array;
let T_urToUl: Int32Array;
let T_ubToDf: Int32Array;
let T_slice: Int32Array; // slice move table: 495 x 18
let T_merge: Int32Array; // 336 x 336 -> urToDf
let P_sliceTwist: Uint8Array;
let P_sliceFlip: Uint8Array;
let P_twistFlip: Uint8Array;
let P_sliceUrf: Uint8Array; // (urfToDlf*24 + slicePerm)*2 + parity
let P_sliceUr: Uint8Array; // (urToDf*24 + slicePerm)*2 + parity

function buildMoveTable(
  size: number,
  setFn: (c: Cube, v: number) => void,
  getFn: (c: Cube) => number,
): Int32Array {
  const t = new Int32Array(size * 18);
  const c = solvedCube();
  // One scratch cube, reset by copying the four arrays (no allocation
  // per move — building the tables touches ~1.5M state/move pairs).
  const c2 = solvedCube();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let m = 0; m < 18; m++) {
      c2.cp.set(c.cp);
      c2.co.set(c.co);
      c2.ep.set(c.ep);
      c2.eo.set(c.eo);
      applyMove(c2, m);
      t[i * 18 + m] = getFn(c2);
    }
  }
  return t;
}

// Breadth-first search over a coordinate graph. `size` states, `moves`
// legal moves, `next(state, m)` the transition. Returns a distance table
// with table[0] = 0 (solved) and 255 for unreachable states.
function bfsTable(size: number, moves: number[], next: (s: number, m: number) => number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = next(s, m);
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

const MOVES_ALL: number[] = [];
for (let m = 0; m < 18; m++) MOVES_ALL.push(m);
// Phase-2 moves: U,U2,U',R2,F2,D,D2,D',L2,B2
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// Move order restrictions. After face `last` (0..5, 6 = start), the next
// face may not be `last` itself, nor the opposite face with the lower
// index (last-3 when last >= 3); this keeps opposite-face pairs in a
// fixed order and kills duplicate sequences.
function nextMoves(last: number, moves: number[]): number[] {
  if (last === 6) return moves;
  const out: number[] = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (f === last || f === last - 3) continue;
    out.push(m);
  }
  return out;
}
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last < 7; last++) {
  NEXT1.push(nextMoves(last, MOVES_ALL));
  NEXT2.push(nextMoves(last, MOVES2));
}

// Is this move a phase-2 move? (Used to avoid a phase-1 tail that could
// equally well belong to phase 2, which would duplicate solutions.)
const IS_MOVE2 = new Array<boolean>(18).fill(false);
for (const m of MOVES2) IS_MOVE2[m] = true;

function parityAfter(parity: number, m: number): number {
  // Quarter turns flip corner parity; half turns do not.
  return m % 3 === 1 ? parity : parity ^ 1;
}

function initTables(): void {
  T_twist = buildMoveTable(N_TWIST, setTwist, twistOf);
  T_flip = buildMoveTable(N_FLIP, setFlip, flipOf);
  T_frToBr = buildMoveTable(N_FRTOBR, setFrToBr, frToBrOf);
  T_urfToDlf = buildMoveTable(N_URFTODLF, setUrfToDlf, urfToDlfOf);
  T_urToDf = buildMoveTable(N_URTODF, setUrToDf, urToDfOf);
  T_urToUl = buildMoveTable(N_URTOUL, setUrToUl, urToUlOf);
  T_ubToDf = buildMoveTable(N_UBTODF, setUbToDf, ubToDfOf);

  // Slice-only move table (495 x 18): the slice transition depends only
  // on which positions hold the slice edges, so the representative with
  // permutation 0 is enough.
  T_slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) {
      T_slice[s * 18 + m] = (T_frToBr[s * 24 * 18 + m] / 24) | 0;
    }
  }

  // Merge table: (urToUl, ubToDf) -> urToDf, valid on G1 states where the
  // two edge triples occupy disjoint positions among 0..7 (336 values).
  T_merge = new Int32Array(336 * 336).fill(-1);
  const ca = solvedCube();
  const cb = solvedCube();
  const merged = solvedCube();
  for (let x = 0; x < 336; x++) {
    setUrToUl(ca, x);
    for (let y = 0; y < 336; y++) {
      setUbToDf(cb, y);
      let ok = true;
      for (let j = 0; j < 12; j++) {
        const a = ca.ep[j];
        const b = cb.ep[j];
        if (a >= 0 && b >= 0) {
          ok = false;
          break;
        }
        merged.ep[j] = a >= 0 ? a : b;
      }
      if (ok) T_merge[x * 336 + y] = urToDfOf(merged);
    }
  }

  // Phase-1 pruning tables.
  P_sliceTwist = bfsTable(N_TWIST * N_SLICE, MOVES_ALL, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T_twist[twist * 18 + m] * N_SLICE + T_slice[slice * 18 + m];
  });
  P_sliceFlip = bfsTable(N_FLIP * N_SLICE, MOVES_ALL, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T_flip[flip * 18 + m] * N_SLICE + T_slice[slice * 18 + m];
  });
  P_twistFlip = bfsTable(N_TWIST * N_FLIP, MOVES_ALL, (i, m) => {
    const flip = i % N_FLIP;
    const twist = (i / N_FLIP) | 0;
    return T_twist[twist * 18 + m] * N_FLIP + T_flip[flip * 18 + m];
  });

  // Phase-2 pruning tables (index = (coord*24 + slicePerm)*2 + parity).
  P_sliceUrf = bfsTable(N_URFTODLF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    // In G1 the slice combination is 0, so the full frToBr index is
    // just the slice permutation.
    return (T_urfToDlf[c * 18 + m] * N_SLICE2 + (T_frToBr[slice * 18 + m] % N_SLICE2)) * 2 + parityAfter(parity, m);
  });
  P_sliceUr = bfsTable(N_URTODF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T_urToDf[c * 18 + m] * N_SLICE2 + (T_frToBr[slice * 18 + m] % N_SLICE2)) * 2 + parityAfter(parity, m);
  });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Fixed node budget per cube. Deterministic (counts nodes, never time),
// and large enough that every practice cube is solved well inside it.
const NODE_BUDGET = 10_000_000;
const MAX_LEN = 22;

let spent = 0;
let stopSearch = false;
let bestMoves: number[] | null = null;
let bestLen = MAX_LEN + 1;
const path = new Int8Array(64);

function dist1(flip: number, twist: number, slice: number): number {
  const a = P_sliceFlip[flip * N_SLICE + slice];
  const b = P_sliceTwist[twist * N_SLICE + slice];
  const c = P_twistFlip[twist * N_FLIP + flip];
  return Math.max(a, b, c);
}

function dist2(urToDf: number, urfToDlf: number, frToBr: number, parity: number): number {
  const slice = frToBr % N_SLICE2;
  const a = P_sliceUr[(urToDf * N_SLICE2 + slice) * 2 + parity];
  const b = P_sliceUrf[(urfToDlf * N_SLICE2 + slice) * 2 + parity];
  return Math.max(a, b);
}

function phase2(
  depth: number,
  togo: number,
  urToDf: number,
  urfToDlf: number,
  frToBr: number,
  parity: number,
  last: number,
): boolean {
  if (stopSearch) return false;
  spent++;
  // The budget only stops us once a solution exists; a first solution is
  // always found, however long that takes.
  if (spent > NODE_BUDGET && bestMoves !== null) {
    stopSearch = true;
    return false;
  }
  const d = dist2(urToDf, urfToDlf, frToBr, parity);
  if (togo === 0) return d === 0;
  if (d > togo) return false;
  for (const m of NEXT2[last]) {
    path[depth] = m;
    if (
      phase2(
        depth + 1,
        togo - 1,
        T_urToDf[urToDf * 18 + m],
        T_urfToDlf[urfToDlf * 18 + m],
        T_frToBr[frToBr * 18 + m],
        parityAfter(parity, m),
        (m / 3) | 0,
      )
    ) {
      return true;
    }
    if (stopSearch) return false;
  }
  return false;
}

function startPhase2(d1: number, init: {
  urfToDlf: number;
  frToBr: number;
  parity: number;
  urToUl: number;
  ubToDf: number;
}): void {
  let urfToDlf = init.urfToDlf;
  let frToBr = init.frToBr;
  let parity = init.parity;
  let urToUl = init.urToUl;
  let ubToDf = init.ubToDf;
  for (let i = 0; i < d1; i++) {
    const m = path[i];
    urfToDlf = T_urfToDlf[urfToDlf * 18 + m];
    frToBr = T_frToBr[frToBr * 18 + m];
    parity = parityAfter(parity, m);
    urToUl = T_urToUl[urToUl * 18 + m];
    ubToDf = T_ubToDf[ubToDf * 18 + m];
  }
  const urToDf = T_merge[urToUl * 336 + ubToDf];
  if (urToDf < 0) return;
  const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  const d2min = dist2(urToDf, urfToDlf, frToBr, parity);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (phase2(d1, d2, urToDf, urfToDlf, frToBr, parity, last)) {
      bestMoves = Array.from(path.subarray(0, d1 + d2));
      bestLen = d1 + d2;
      return;
    }
    if (stopSearch) return;
  }
}

function phase1(
  depth: number,
  togo: number,
  flip: number,
  twist: number,
  slice: number,
  last: number,
  init: { urfToDlf: number; frToBr: number; parity: number; urToUl: number; ubToDf: number },
): void {
  if (stopSearch) return;
  spent++;
  if (spent > NODE_BUDGET && bestMoves !== null) {
    stopSearch = true;
    return;
  }
  if (togo === 0) {
    if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IS_MOVE2[path[depth - 1]])) {
      startPhase2(depth, init);
    }
    return;
  }
  if (dist1(flip, twist, slice) > togo) return;
  for (const m of NEXT1[last]) {
    path[depth] = m;
    phase1(
      depth + 1,
      togo - 1,
      T_flip[flip * 18 + m],
      T_twist[twist * 18 + m],
      T_slice[slice * 18 + m],
      (m / 3) | 0,
      init,
    );
    if (stopSearch) return;
  }
}

function solveCube(c: Cube): number[] {
  spent = 0;
  stopSearch = false;
  bestMoves = null;
  bestLen = MAX_LEN + 1;
  const init = {
    urfToDlf: urfToDlfOf(c),
    frToBr: frToBrOf(c),
    parity: parityOf(c),
    urToUl: urToUlOf(c),
    ubToDf: ubToDfOf(c),
  };
  const flip0 = flipOf(c);
  const twist0 = twistOf(c);
  const slice0 = (frToBrOf(c) / 24) | 0;
  for (let d1 = 0; d1 < bestLen && !stopSearch; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6, init);
  }
  if (bestMoves === null) {
    // Should not happen (the budget never cuts the first solution), but
    // never return nothing: fall back to a plain first-solution search.
    stopSearch = false;
    bestLen = MAX_LEN + 1;
    for (let d1 = 0; d1 < bestLen && bestMoves === null; d1++) {
      phase1(0, d1, flip0, twist0, slice0, 6, init);
    }
  }
  return bestMoves ?? [];
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(facelets);
    if (cube === null) throw new Error(`cannot parse cube ${id}: ${facelets}`);
    const moves = solveCube(cube);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
