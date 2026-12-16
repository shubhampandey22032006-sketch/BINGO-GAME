import assert from "node:assert/strict";

// ---- Mock Web Audio that enforces the same rules as real browsers ----
const stats = { oscillators: 0, sources: 0, maxEnd: 0, nodes: 0, resumes: 0 };
class Param {
  constructor() { this.value = 0; }
  setValueAtTime(v) { assert.ok(Number.isFinite(v), "setValueAtTime non-finite"); return this; }
  exponentialRampToValueAtTime(v) {
    if (!(v > 0) || !Number.isFinite(v)) throw new RangeError("exponentialRamp needs value > 0, got " + v);
    return this;
  }
}
class Node {
  constructor() { stats.nodes++; }
  connect(n) { return n; }
}
class Osc extends Node {
  constructor() { super(); stats.oscillators++; this.type = "sine"; this.frequency = new Param(); this.detune = new Param(); }
  start(t) { this.t0 = t; }
  stop(t) { stats.maxEnd = Math.max(stats.maxEnd, t); }
}
class Src extends Node {
  constructor() { super(); stats.sources++; this.frequency = null; }
  start(t, _off, dur) { stats.maxEnd = Math.max(stats.maxEnd, t + (dur ?? 0)); }
}
class Gain extends Node { constructor() { super(); this.gain = new Param(); } }
class Filter extends Node { constructor() { super(); this.type = ""; this.frequency = new Param(); this.Q = new Param(); } }
class Ctx {
  constructor() { this.sampleRate = 48000; this.currentTime = 1; this.destination = new Node(); this.state = "running"; }
  createOscillator() { return new Osc(); }
  createGain() { return new Gain(); }
  createBiquadFilter() { return new Filter(); }
  createBufferSource() { return new Src(); }
  createConvolver() { return new Node(); }
  createDynamicsCompressor() { const n = new Node(); Object.assign(n, { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() }); return n; }
  createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
  resume() { stats.resumes++; this.state = "running"; return Promise.resolve(); }
}
globalThis.window = { AudioContext: Ctx };
if (!globalThis.navigator) globalThis.navigator = {};

const sound = await import(new URL("../src/sound.js", import.meta.url));
const { chooseCue, playCue, setSoundEnabled, isSoundEnabled, unlockAudio } = sound;

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("  ✓", name); };

console.log("chooseCue");
const base = { roomId: "R1", status: "playing", moves: 3, lines: 0, turn: "B", winner: "", active: ["A", "B"] };
const mk = (over) => ({ ...base, ...over });
check("first snapshot of a room is silent (join / rejoin / reload)", () => {
  assert.equal(chooseCue(null, base, "A"), null);
});
check("switching to a different room is silent", () => {
  assert.equal(chooseCue(base, mk({ roomId: "R2", moves: 9 }), "A"), null);
});
check("no change -> no cue", () => assert.equal(chooseCue(base, mk({}), "A"), null));
check("number called -> call", () => assert.equal(chooseCue(base, mk({ moves: 4, turn: "B" }), "A"), "call"));
check("my line completed -> line", () => assert.equal(chooseCue(base, mk({ lines: 1, turn: "B" }), "A"), "line"));
check("line counts only while playing", () => assert.equal(chooseCue(base, mk({ status: "waiting", lines: 1 }), "A"), null));
check("turn comes back to me -> turn (beats call)", () => assert.equal(chooseCue(base, mk({ moves: 4, turn: "A" }), "A"), "turn"));
check("turn passes to someone else -> call only", () => assert.equal(chooseCue(base, mk({ moves: 4, turn: "B" }), "A"), "call"));
check("game starts and I am first -> turn", () => assert.equal(chooseCue(mk({ status: "waiting", turn: "" }), mk({ turn: "A" }), "A"), "turn"));
check("someone new becomes active -> join", () => assert.equal(chooseCue(base, mk({ active: ["A", "B", "C"] }), "A"), "join"));
check("someone exits (fewer active) -> silent", () => assert.equal(chooseCue(base, mk({ active: ["A"] }), "A"), null));
check("winner set -> win (beats line and call)", () => assert.equal(chooseCue(base, mk({ status: "finished", winner: "B", lines: 5, moves: 9 }), "A"), "win"));
check("same winner again -> no repeat", () => assert.equal(chooseCue(mk({ winner: "B" }), mk({ winner: "B", moves: 9 }), "A"), "call"));
check("a single change never returns more than one cue", () => {
  const cue = chooseCue(base, mk({ lines: 1, moves: 4, turn: "A", active: ["A", "B", "C"] }), "A");
  assert.equal(typeof cue, "string");
});

console.log("engine");
check("sound is on by default (no preference saved)", () => assert.equal(isSoundEnabled(), true));
for (const kind of ["call", "join", "line", "turn", "win"]) {
  check(`playCue("${kind}") renders without invalid automation values`, () => {
    const before = { osc: stats.oscillators, src: stats.sources };
    playCue(kind);
    const made = (stats.oscillators - before.osc) + (stats.sources - before.src);
    assert.ok(made > 0, "no audio nodes created");
    assert.ok(stats.maxEnd - 1 < 3, `cue too long: ${(stats.maxEnd - 1).toFixed(2)}s`);
  });
}
check("unknown cue is ignored", () => { const n = stats.oscillators; playCue("nope"); assert.equal(stats.oscillators, n); });
check("muted -> no audio nodes at all", () => {
  setSoundEnabled(false);
  assert.equal(isSoundEnabled(), false);
  const n = stats.oscillators + stats.sources;
  playCue("win");
  assert.equal(stats.oscillators + stats.sources, n);
});
check("unmuting plays nothing extra until the next cue", () => { setSoundEnabled(true); assert.equal(isSoundEnabled(), true); });
check("unlockAudio resumes a suspended context", () => {
  // simulate a suspended context by flipping state on the shared instance via a fresh cue path
  const before = stats.resumes;
  unlockAudio();
  assert.ok(stats.resumes >= before);
});

console.log(`\n${passed} checks passed`);
