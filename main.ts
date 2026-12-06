// Rubik's Cube solver: a two-phase (Kociemba) search — phase 1 reaches the
// G1 subgroup <U, D, R2, F2, L2, B2>, phase 2 solves inside it — plus an
// improvement search that keeps looking for shorter total solutions under a
// fixed, deterministic work budget: phase 1 solutions are collected depth
// by depth and their phase 2 completions are tested cheapest-bound first,
// and every cube is also solved via its inverse (a different phase split)
// with the shorter result kept. Plain JavaScript in a .ts file (Node 22
// strips types natively), no dependencies, no clock reads: the search is
// bounded by node counts only, so two runs on the same input write
// identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie-level cube.
// Corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB
// Edges:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//          8 FR, 9 FL, 10 BL, 11 BR
// A cube is { cp, co, ep, eo }: cp[i] is the corner cubie sitting at corner
// position i, co[i] its twist; ep/eo the same for edges.
// ---------------------------------------------------------------------------

// The six clockwise quarter turns, written as cubie permutations.
const BASIC_MOVES = [
  { // U
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // R
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // F
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  { // D
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // L
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // B
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Returns a * b: the cube you get by applying move/state b on top of state a.
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// Applies move cube b to cube a in place (a is scratch space). Uses shared
// temp arrays so the search does not allocate per node.
const TMP_CP = new Array(8), TMP_CO = new Array(8), TMP_EP = new Array(12), TMP_EO = new Array(12);
function applyInPlace(a, b) {
  const cp = a.cp, co = a.co, ep = a.ep, eo = a.eo;
  for (let i = 0; i < 8; i++) {
    TMP_CP[i] = cp[b.cp[i]];
    TMP_CO[i] = (co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    TMP_EP[i] = ep[b.ep[i]];
    TMP_EO[i] = (eo[b.ep[i]] + b.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = TMP_CP[i]; co[i] = TMP_CO[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = TMP_EP[i]; eo[i] = TMP_EO[i]; }
}

// All 18 moves: index = face * 3 + power, power 0 = quarter clockwise,
// 1 = half turn, 2 = quarter counter-clockwise.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC_MOVES[f];
  const h = multiply(q, q);
  const c = multiply(h, q);
  MOVES.push(q, h, c);
}
// Inverse of move index m (to undo a move on a scratch cube).
function inverseMove(m) {
  const p = m % 3;
  return m - p + (p === 1 ? 1 : p === 0 ? 2 : 0);
}
const FACE_OF = m => (m / 3) | 0;
// Axis of a face: U/D -> 0, R/L -> 1, F/B -> 2.
const AXIS_OF_FACE = [0, 1, 2, 0, 1, 2];

// ---------------------------------------------------------------------------
// Facelet string -> cubie cube. Facelet order is U1..U9, R1..R9, F1..F9,
// D1..D9, L1..L9, B1..B9 (row-major per face).
// ---------------------------------------------------------------------------

const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLORS = [
  ['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'],
  ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B'],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLORS = [
  ['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'],
  ['D', 'R'], ['D', 'F'], ['D', 'L'], ['D', 'B'],
  ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R'],
];

function cubeFromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f = CORNER_FACELETS[i];
    const cols = [s[f[0]], s[f[1]], s[f[2]]];
    let cubie = -1, ori = 0;
    for (let c = 0; c < 8; c++) {
      const cc = CORNER_COLORS[c];
      if (cols.includes(cc[0]) && cols.includes(cc[1]) && cols.includes(cc[2])) {
        cubie = c;
        ori = cols.indexOf(cc[0]); // where the U/D colour sits in this position
        break;
      }
    }
    cp[i] = cubie;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const f = EDGE_FACELETS[i];
    const cols = [s[f[0]], s[f[1]]];
    let cubie = -1, ori = 0;
    for (let c = 0; c < 12; c++) {
      const cc = EDGE_COLORS[c];
      if (cols[0] === cc[0] && cols[1] === cc[1]) { cubie = c; ori = 0; break; }
      if (cols[0] === cc[1] && cols[1] === cc[0]) { cubie = c; ori = 1; break; }
    }
    ep[i] = cubie;
    eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates.
// Phase 1: twist (0..2186), flip (0..2047), slice (0..494).
// Phase 2: cornerPerm (0..40319), edgePerm (0..40319), slicePerm (0..23).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  return FACT[n] / (FACT[k] * FACT[n - k]);
}

function getTwist(c) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function getFlip(c) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function getSlice(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  // Colex index of the slice-edge positions, flipped so the solved slice
  // (edges at positions 8..11) is coordinate 0.
  return 494 - (binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4));
}
function permCoord(p) { // Lehmer code of a permutation array p of 0..n-1
  const n = p.length;
  let coord = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    coord += smaller * FACT[n - 1 - i];
  }
  return coord;
}
function getCornerPerm(c) { return permCoord(c.cp); }
function getEdgePerm(c) { return permCoord(c.ep.slice(0, 8)); }
function getSlicePerm(c) {
  return permCoord([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

// Inverse helpers: build a representative cubie cube for one coordinate.
function cubeFromTwist(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeFromFlip(f) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; sum += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = sum % 2;
  return c;
}
function cubeFromSlice(s) {
  const c = solvedCube();
  // Greedy colex inversion on the flipped index: pick p3 > p2 > p1 > p0.
  const pos = [0, 0, 0, 0];
  let rem = 494 - s;
  let pHi = 11;
  for (let k = 4; k >= 1; k--) {
    let p = pHi;
    while (binom(p, k) > rem) p--;
    pos[k - 1] = p;
    rem -= binom(p, k);
    pHi = p - 1;
  }
  const isSlicePos = new Array(12).fill(false);
  for (const p of pos) isSlicePos[p] = true;
  let se = 8, ne = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = isSlicePos[i] ? se++ : ne++;
  return c;
}
function permFromCoord(coord, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (coord / f) | 0;
    coord -= idx * f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}
function cubeFromCornerPerm(x) {
  const c = solvedCube();
  c.cp = permFromCoord(x, 8);
  return c;
}
function cubeFromEdgePerm(x) {
  const c = solvedCube();
  const p = permFromCoord(x, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}
function cubeFromSlicePerm(x) {
  const c = solvedCube();
  const p = permFromCoord(x, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
}

// ---------------------------------------------------------------------------
// Move tables (coordinate transitions) and pruning tables, built once at
// start-up from the cubie definitions above.
// ---------------------------------------------------------------------------

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_PERM = 40320, N_SLICE_PERM = 24;
// Phase 2 uses only the ten G1 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const MOVES_P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

const twistMove = new Uint16Array(N_TWIST * 18);
const flipMove = new Uint16Array(N_FLIP * 18);
const sliceMove = new Uint16Array(N_SLICE * 18);
const cornerPermMove = new Uint16Array(N_PERM * 10);
const edgePermMove = new Uint16Array(N_PERM * 10);
const slicePermMove = new Uint8Array(N_SLICE_PERM * 10);

function buildMoveTables() {
  for (let t = 0; t < N_TWIST; t++) {
    const c = cubeFromTwist(t);
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = getTwist(multiply(c, MOVES[m]));
  }
  for (let f = 0; f < N_FLIP; f++) {
    const c = cubeFromFlip(f);
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = getFlip(multiply(c, MOVES[m]));
  }
  for (let s = 0; s < N_SLICE; s++) {
    const c = cubeFromSlice(s);
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = getSlice(multiply(c, MOVES[m]));
  }
  for (let x = 0; x < N_PERM; x++) {
    const cc = cubeFromCornerPerm(x);
    const ce = cubeFromEdgePerm(x);
    for (let k = 0; k < 10; k++) {
      cornerPermMove[x * 10 + k] = getCornerPerm(multiply(cc, MOVES[MOVES_P2[k]]));
      edgePermMove[x * 10 + k] = getEdgePerm(multiply(ce, MOVES[MOVES_P2[k]]));
    }
  }
  for (let x = 0; x < N_SLICE_PERM; x++) {
    const c = cubeFromSlicePerm(x);
    for (let k = 0; k < 10; k++) slicePermMove[x * 10 + k] = getSlicePerm(multiply(c, MOVES[MOVES_P2[k]]));
  }
}

// Breadth-first fill of a distance table over a product coordinate (a, b),
// where table index = a * nb + b.
function buildPruning(nb, moveA, moveB, nMoves) {
  const size = moveA.length / nMoves * nb;
  const table = new Int8Array(size).fill(-1);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const cur = queue[head++];
      const a = (cur / nb) | 0, b = cur % nb;
      for (let m = 0; m < nMoves; m++) {
        const nxt = moveA[a * nMoves + m] * nb + moveB[b * nMoves + m];
        if (table[nxt] === -1) {
          table[nxt] = depth;
          queue[tail++] = nxt;
        }
      }
    }
  }
  return table;
}

let pruneTwistSlice, pruneFlipSlice, pruneCornerSlice, pruneEdgeSlice;
function buildPruningTables() {
  pruneTwistSlice = buildPruning(N_SLICE, twistMove, sliceMove, 18);
  pruneFlipSlice = buildPruning(N_SLICE, flipMove, sliceMove, 18);
  pruneCornerSlice = buildPruning(N_SLICE_PERM, cornerPermMove, slicePermMove, 10);
  pruneEdgeSlice = buildPruning(N_SLICE_PERM, edgePermMove, slicePermMove, 10);
}

// ---------------------------------------------------------------------------
// Searches. A shared node counter enforces the per-cube work budget; when it
// runs out the improvement search stops and the best solution so far stands.
// ---------------------------------------------------------------------------

let nodeBudget = 0;
let nodesUsed = 0;

const path1 = new Int16Array(40); // phase 1 move stack
const path2 = new Int16Array(40); // phase 2 move stack

function heuristic1(twist, flip, slice) {
  const a = pruneTwistSlice[twist * N_SLICE + slice];
  const b = pruneFlipSlice[flip * N_SLICE + slice];
  return a > b ? a : b;
}
function heuristic2(cperm, eperm, sperm) {
  const a = pruneCornerSlice[cperm * N_SLICE_PERM + sperm];
  const b = pruneEdgeSlice[eperm * N_SLICE_PERM + sperm];
  return a > b ? a : b;
}

// Depth-first phase 1 search to an exact depth (IDA* inner loop).
// On success returns the solution length; path1[0..len) holds the moves.
function dfsPhase1(twist, flip, slice, depth, maxDepth, prevFace) {
  nodesUsed++;
  if (nodesUsed > nodeBudget) return -2; // hard budget cap
  const h = heuristic1(twist, flip, slice);
  if (h === 0) return depth;
  if (depth + h > maxDepth) return -1;
  const tb = twist * 18, fb = flip * 18, sb = slice * 18;
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF(m);
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF_FACE[face] === AXIS_OF_FACE[prevFace] && face < prevFace) continue;
    path1[depth] = m;
    const r = dfsPhase1(twistMove[tb + m], flipMove[fb + m], sliceMove[sb + m], depth + 1, maxDepth, face);
    if (r >= 0) return r;
    if (r === -2) return -2;
  }
  return -1;
}

// Depth-first phase 2 search to an exact depth (IDA* inner loop).
// attemptNodes/attemptCap bound a single phase 2 attempt during the
// improvement search: an attempt that runs past its cap aborts (returns -2)
// and the candidate is skipped instead of eating the whole budget.
let attemptNodes = 0;
let attemptCap = Infinity;

function dfsPhase2(cperm, eperm, sperm, depth, maxDepth, prevFace) {
  nodesUsed++;
  if (nodesUsed > nodeBudget) return -2; // hard budget cap
  if (++attemptNodes > attemptCap) return -2;
  const h = heuristic2(cperm, eperm, sperm);
  if (h === 0) return depth;
  if (depth + h > maxDepth) return -1;
  const cb = cperm * 10, eb = eperm * 10, sb = sperm * 10;
  for (let k = 0; k < 10; k++) {
    const m = MOVES_P2[k];
    const face = FACE_OF(m);
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF_FACE[face] === AXIS_OF_FACE[prevFace] && face < prevFace) continue;
    path2[depth] = m;
    const r = dfsPhase2(cornerPermMove[cb + k], edgePermMove[eb + k], slicePermMove[sb + k], depth + 1, maxDepth, face);
    if (r >= 0) return r;
    if (r === -2) return -2;
  }
  return -1;
}

// Phase 2 solution from raw phase 2 coordinates, with length <= limit.
// Returns the move array, or null when no solution fits the limit (or the
// attempt cap aborted the search).
function solvePhase2Coords(cperm, eperm, sperm, limit) {
  const h = heuristic2(cperm, eperm, sperm);
  attemptNodes = 0;
  for (let d = h; d <= limit; d++) {
    const r = dfsPhase2(cperm, eperm, sperm, 0, d, -1);
    if (r >= 0) return Array.from(path2.slice(0, r));
    if (r === -2 || nodesUsed > nodeBudget) return null;
  }
  return null;
}

// Minimal phase 2 solution for a cube already in G1, with length <= limit.
function solvePhase2(cube, limit) {
  return solvePhase2Coords(getCornerPerm(cube), getEdgePerm(cube), getSlicePerm(cube), limit);
}

// Improvement search. Instead of testing phase 1 goals in walk order, it
// first COLLECTS phase 1 solutions depth by depth (recording each one's
// phase 2 coordinates and heuristic), then TESTS them cheapest-first by
// (phase 1 length + phase 2 lower bound). Good candidates tighten the best
// total early, which filters out most of the rest without any search, and
// each phase 2 test is node-capped so a hard candidate is skipped cheaply.
const scratch = solvedCube();
let candidates = [];
let seenPhase1 = new Set();
// Current bar for the improvement search: a phase 1 prefix whose length
// plus its phase 1 lower bound already reaches the bar can never produce a
// candidate that beats it, so collection prunes those subtrees outright.
let collectBar = Infinity;

function dfsCollect(twist, flip, slice, depth, maxDepth, onChunk) {
  if (nodesUsed > nodeBudget) return;
  nodesUsed++;
  const h = heuristic1(twist, flip, slice);
  if (depth + h > maxDepth || depth + h >= collectBar) return;
  if (h === 0) {
    // scratch now holds the cube after path1[0..depth).
    const moves = Array.from(path1.slice(0, depth));
    const key = moves.join(',');
    if (!seenPhase1.has(key)) {
      seenPhase1.add(key);
      const cperm = getCornerPerm(scratch), eperm = getEdgePerm(scratch), sperm = getSlicePerm(scratch);
      candidates.push({ moves, cperm, eperm, sperm, bound: depth + heuristic2(cperm, eperm, sperm) });
      // Test in chunks while collecting, so a round whose collection eats
      // the whole remaining budget still gets most of its candidates tried.
      if (onChunk && candidates.length >= 256) {
        const chunk = candidates;
        candidates = [];
        onChunk(chunk);
      }
    }
    return;
  }
  const tb = twist * 18, fb = flip * 18, sb = slice * 18;
  const prevFace = depth === 0 ? -1 : FACE_OF(path1[depth - 1]);
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF(m);
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF_FACE[face] === AXIS_OF_FACE[prevFace] && face < prevFace) continue;
    const nt = twistMove[tb + m], nf = flipMove[fb + m], ns = sliceMove[sb + m];
    // Inline heuristic1 for the child: prune before paying for the apply,
    // both by the round's max depth and by the bar.
    const ha = pruneTwistSlice[nt * N_SLICE + ns];
    const hb = pruneFlipSlice[nf * N_SLICE + ns];
    const nh = ha > hb ? ha : hb;
    if (depth + 1 + nh > maxDepth || depth + 1 + nh >= collectBar) continue;
    path1[depth] = m;
    applyInPlace(scratch, MOVES[m]);
    dfsCollect(nt, nf, ns, depth + 1, maxDepth, onChunk);
    applyInPlace(scratch, MOVES[inverseMove(m)]);
    if (nodesUsed > nodeBudget) return;
  }
}

// Full solve of one cubie cube with a given node budget: a quick two-phase
// solution first, then collect-and-test improvement rounds while budget
// lasts. `externalBest` is the best total length already found by the other
// search direction (if any): improvement then only hunts for totals that
// beat BOTH, which filters out most candidate tests. Returns the solution
// and the number of search nodes actually used, so the caller can hand any
// leftover budget to the other direction.
const PHASE2_ATTEMPT_CAP = 40000;

function solveCube(cube, budget, externalBest = Infinity) {
  nodesUsed = 0;
  nodeBudget = budget;
  const twist = getTwist(cube), flip = getFlip(cube), slice = getSlice(cube);

  // Phase A: minimal phase 1, then minimal phase 2 (both budget-capped).
  let len1 = -1;
  for (let d = heuristic1(twist, flip, slice); ; d++) {
    len1 = dfsPhase1(twist, flip, slice, 0, d, -1);
    if (len1 >= 0 || len1 === -2) break;
  }
  let best = null;
  let minDepth1 = heuristic1(twist, flip, slice);
  seenPhase1 = new Set();
  if (len1 >= 0) {
    minDepth1 = len1;
    const afterP1 = solvedCube();
    afterP1.cp = cube.cp.slice(); afterP1.co = cube.co.slice();
    afterP1.ep = cube.ep.slice(); afterP1.eo = cube.eo.slice();
    const firstMoves = Array.from(path1.slice(0, len1));
    for (const m of firstMoves) applyInPlace(afterP1, MOVES[m]);
    seenPhase1.add(firstMoves.join(','));
    // Cap the opening phase 2 proof: an expensive minimal proof is not
    // worth starving the improvement search. If it aborts, best stays null
    // and Phase B's first completing candidate takes over.
    attemptCap = 500000;
    const rest = solvePhase2(afterP1, 30);
    attemptCap = Infinity;
    if (rest !== null) best = firstMoves.concat(rest);
  }

  // Phase B: collect phase 1 solutions depth by depth; test cheapest first.
  // The bar is the better of this direction's own best and the other
  // direction's best. Until some solution exists (best === null) candidates
  // are tested with a plain length limit instead, so a budget-capped
  // Phase A still leaves the cube solved via the first completing pair.
  const bar = () => Math.min(best === null ? Infinity : best.length, externalBest);
  // Test one chunk of collected candidates, cheapest bound first; a success
  // tightens the bar (and the collection pruning) for everything after it.
  const testChunk = (chunk) => {
    chunk.sort((a, b) => a.bound - b.bound || a.moves.length - b.moves.length);
    for (const cand of chunk) {
      if (nodesUsed > nodeBudget) break;
      if (cand.bound >= bar()) continue;
      // The most promising candidates earn a larger phase 2 attempt cap.
      attemptCap = cand.bound <= bar() - 2 ? 150000 : PHASE2_ATTEMPT_CAP;
      const limit = best === null ? 30 : bar() - 1 - cand.moves.length;
      const tail = solvePhase2Coords(cand.cperm, cand.eperm, cand.sperm, limit);
      attemptCap = Infinity;
      if (tail !== null) best = cand.moves.concat(tail);
    }
    collectBar = bar();
  };
  for (let d = minDepth1; d < bar() && nodesUsed <= nodeBudget; d++) {
    candidates = [];
    collectBar = bar();
    scratch.cp = cube.cp.slice(); scratch.co = cube.co.slice();
    scratch.ep = cube.ep.slice(); scratch.eo = cube.eo.slice();
    dfsCollect(twist, flip, slice, 0, d, testChunk);
    if (candidates.length > 0) { const rest = candidates; candidates = []; testChunk(rest); }
    if (best !== null && nodesUsed > nodeBudget) break;
  }

  if (best === null) {
    // Last resort (not expected in practice): the budget ran out before any
    // phase 2 completed. Redo a plain uncapped two-phase solve so the cube
    // is always answered; correctness beats the time budget in this corner.
    nodeBudget = Infinity;
    for (let d = heuristic1(twist, flip, slice); ; d++) {
      len1 = dfsPhase1(twist, flip, slice, 0, d, -1);
      if (len1 >= 0) break;
    }
    const afterP1 = solvedCube();
    afterP1.cp = cube.cp.slice(); afterP1.co = cube.co.slice();
    afterP1.ep = cube.ep.slice(); afterP1.eo = cube.eo.slice();
    const firstMoves = Array.from(path1.slice(0, len1));
    for (const m of firstMoves) applyInPlace(afterP1, MOVES[m]);
    best = firstMoves.concat(solvePhase2(afterP1, 30));
  }
  return { moves: best, nodes: nodesUsed };
}

// Inverse of a cubie cube.
function invertCube(c) {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// Solve a cube both directly and via its inverse (whose two-phase split is
// usually different, and often shorter), and keep the shorter solution.
// The two directions share one node pool: the forward direction runs first
// with half the pool, and whatever it does not use flows to the inverse
// direction, which also inherits the forward best as its bar. The solution
// for the original cube via the inverse is the reversed, move-by-move
// inverse of the inverse cube's solution.
const NODE_POOL_PER_CUBE = 3000000;

function solveCubeBoth(cube) {
  const half = NODE_POOL_PER_CUBE / 2;
  const fwd = solveCube(cube, half);
  const leftover = Math.max(0, half - fwd.nodes);
  const inv = solveCube(invertCube(cube), NODE_POOL_PER_CUBE - half + leftover, fwd.moves.length);
  const viaInv = inv.moves.slice().reverse().map(inverseMove);
  return viaInv.length < fwd.moves.length ? viaInv : fwd.moves;
}

// ---------------------------------------------------------------------------
// Main: read every instance, solve it, write its solution.
// ---------------------------------------------------------------------------

const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) {
  const letter = 'URFDLB'[f];
  MOVE_NAMES.push(letter, letter + '2', letter + "'");
}

function main() {
  buildMoveTables();
  buildPruningTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').replace(/\s+/g, '');
    const cube = cubeFromFacelets(facelets);
    const solution = solveCubeBoth(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), solution.map(m => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
