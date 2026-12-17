// Pure game rules and view helpers. No React, no network: safe to unit test.

export const BOARD_SIZE = 25;
export const MAX_NAME = 20;
export const ROOM_SIZES = [2, 3, 4, 5];

// The 12 lines that can win: 5 rows, 5 columns and 2 diagonals, as board indexes.
export const LINE_GROUPS = (() => {
  const groups = [];
  for (let r = 0; r < 5; r++) groups.push({ id: `row-${r}`, cells: [0, 1, 2, 3, 4].map(c => r * 5 + c) });
  for (let c = 0; c < 5; c++) groups.push({ id: `col-${c}`, cells: [0, 1, 2, 3, 4].map(r => r * 5 + c) });
  groups.push({ id: "diag-main", cells: [0, 6, 12, 18, 24] });
  groups.push({ id: "diag-anti", cells: [4, 8, 12, 16, 20] });
  return groups;
})();

export const emptyBoard = () => Array(BOARD_SIZE).fill("");

// A locked board must hold each of 1..25 exactly once.
export function isValidBoard(board) {
  if (!Array.isArray(board) || board.length !== BOARD_SIZE) return false;
  const numbers = board.map(v => (v === "" || v === null ? NaN : Number(v)));
  return numbers.every(n => Number.isInteger(n) && n >= 1 && n <= BOARD_SIZE) &&
    new Set(numbers).size === BOARD_SIZE;
}

// Lines fully covered by called numbers. `called` is a Set of numbers.
export function completedGroups(board, called) {
  if (!Array.isArray(board) || board.length !== BOARD_SIZE) return [];
  return LINE_GROUPS.filter(g => g.cells.every(i => called.has(Number(board[i]))));
}

// Tap-to-fill: the tapped cell gets the smallest number not used yet.
export function fillCell(board, index) {
  if (board[index]) return board;
  const used = new Set(board.filter(Boolean).map(Number));
  let next = 1;
  while (used.has(next)) next++;
  if (next > BOARD_SIZE) return board;
  return board.map((v, i) => (i === index ? String(next) : v));
}

// Removes the largest number placed so far.
export function undoFill(board) {
  const filled = board.filter(Boolean).map(Number);
  if (filled.length === 0) return board;
  const last = Math.max(...filled);
  return board.map(v => (Number(v) === last ? "" : v));
}

// Seat layout for the lobby: exactly `capacity` slots, active players first in join order.
export function seatSlots(players, capacity) {
  const active = players.filter(p => p.is_active !== false);
  return Array.from({ length: capacity }, (_, i) => active[i] ?? null);
}

// Players who left a live game and whose seat is waiting for a replacement.
export function exitedPlayers(players) {
  return players.filter(p => p.is_active === false);
}

export function sanitizeName(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
}

export function sanitizeCode(raw) {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}

export function initialsOf(name) {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  const letters = parts.map(w => w[0]).join("").slice(0, 2).toUpperCase();
  return letters || "?";
}

// Stable colour family per player, so the same person always looks the same.
export function avatarTone(id) {
  let hash = 0;
  for (const ch of String(id ?? "")) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 5;
}

// The lobby / game shows one short line under the seat strip.
export function statusLine({ status, isHost, myTurn, currentName, activeCount, capacity, allLocked }) {
  if (status === "finished") return "Game over";
  if (status === "playing") return myTurn ? "Your turn" : `${currentName || "Player"}'s turn`;
  if (activeCount < capacity) return `Waiting for ${capacity - activeCount} more ${capacity - activeCount === 1 ? "player" : "players"}`;
  if (!allLocked) return "Everyone must lock their board to start";
  return isHost ? "All set. Start the game when you are ready" : "Waiting for the host to start";
}
