import { test } from "node:test";
import assert from "node:assert/strict";
import * as g from "../src/game.js";

const ordered = Array.from({ length: 25 }, (_, i) => String(i + 1));

test("isValidBoard accepts a permutation of 1..25 and rejects everything else", () => {
  assert.equal(g.isValidBoard(ordered), true);
  assert.equal(g.isValidBoard(g.emptyBoard()), false);
  assert.equal(g.isValidBoard([...ordered.slice(0, 24), "24"]), false);      // duplicate
  assert.equal(g.isValidBoard(["0", ...ordered.slice(1)]), false);            // out of range
  assert.equal(g.isValidBoard(["1.5", ...ordered.slice(1)]), false);          // decimal
  assert.equal(g.isValidBoard(ordered.slice(0, 24)), false);                  // too short
});

test("fillCell uses the smallest free number and ignores filled cells", () => {
  let b = g.emptyBoard();
  b = g.fillCell(b, 7);
  b = g.fillCell(b, 0);
  assert.equal(b[7], "1");
  assert.equal(b[0], "2");
  assert.equal(g.fillCell(b, 7), b);
});

test("undoFill removes the largest placed number", () => {
  let b = g.emptyBoard();
  b = g.fillCell(b, 3); b = g.fillCell(b, 9); b = g.fillCell(b, 1);
  b = g.undoFill(b);
  assert.equal(b.filter(Boolean).length, 2);
  assert.equal(b[1], "");
  assert.equal(g.undoFill(g.emptyBoard()).filter(Boolean).length, 0);
});

test("completedGroups finds rows, columns and diagonals", () => {
  const called = new Set([1, 2, 3, 4, 5]);
  const rows = g.completedGroups(ordered, called).map(x => x.id);
  assert.deepEqual(rows, ["row-0"]);
  const diag = new Set([1, 7, 13, 19, 25]);
  assert.deepEqual(g.completedGroups(ordered, diag).map(x => x.id), ["diag-main"]);
  const anti = new Set([5, 9, 13, 17, 21]);
  assert.deepEqual(g.completedGroups(ordered, anti).map(x => x.id), ["diag-anti"]);
  assert.equal(g.completedGroups(g.emptyBoard(), new Set([1, 2, 3, 4, 5])).length, 0);
});

test("seatSlots always has exactly capacity entries, active players first in join order", () => {
  const players = [
    { player_id: "a", is_active: true },
    { player_id: "b", is_active: false },
    { player_id: "c", is_active: true },
  ];
  const slots = g.seatSlots(players, 3);
  assert.equal(slots.length, 3);
  assert.equal(slots[0].player_id, "a");
  assert.equal(slots[1].player_id, "c");
  assert.equal(slots[2], null);
  assert.equal(g.seatSlots([], 5).length, 5);
});

test("sanitizers trim, cap length and keep only valid code characters", () => {
  assert.equal(g.sanitizeName("   Priya   Sharma   "), "Priya Sharma");
  assert.equal(g.sanitizeName("x".repeat(40)).length, g.MAX_NAME);
  assert.equal(g.sanitizeCode(" ab-7 kq2zz "), "AB7KQ2");
});

test("initials and avatar tone are stable", () => {
  assert.equal(g.initialsOf("priya sharma"), "PS");
  assert.equal(g.initialsOf(""), "?");
  assert.equal(g.avatarTone("abc"), g.avatarTone("abc"));
});

test("statusLine reflects seats, locks and turn", () => {
  const base = { isHost: false, myTurn: false, currentName: "Bee", activeCount: 1, capacity: 2, allLocked: false };
  assert.equal(g.statusLine({ ...base, status: "waiting" }), "Waiting for 1 more player");
  assert.equal(g.statusLine({ ...base, status: "waiting", activeCount: 2 }), "Everyone must lock their board to start");
  assert.equal(g.statusLine({ ...base, status: "playing", activeCount: 2 }), "Bee's turn");
  assert.equal(g.statusLine({ ...base, status: "playing", activeCount: 2, myTurn: true }), "Your turn");
  assert.equal(g.statusLine({ ...base, status: "finished", activeCount: 2 }), "Game over");
});
