// Bingo Arena sound engine.
// Every cue is synthesized with the Web Audio API, so no audio files are downloaded or hosted.
// Each connected device plays the cue that matches the realtime game change it just received.

const SOUND_KEY = "bingo_sound";
let enabled = readPreference();
let ctx = null;
let voiceBus = null;
let noiseBuffer = null;

const VIBRATION = { turn: [70, 50, 70], line: [30], win: [120, 60, 120, 60, 200] };

function readPreference() {
  try { return localStorage.getItem(SOUND_KEY) !== "off"; } catch { return true; }
}

export function isSoundEnabled() {
  return enabled;
}

export function setSoundEnabled(on) {
  enabled = !!on;
  try { localStorage.setItem(SOUND_KEY, enabled ? "on" : "off"); } catch {}
  if (enabled) unlockAudio();
}

// Browsers only allow audio after a user gesture, so call this from pointer, touch and key handlers.
export function unlockAudio() {
  try {
    const context = getContext();
    if (context && context.state === "suspended") context.resume().catch(() => {});
  } catch {}
}

export function playCue(kind) {
  if (!enabled || !CUES[kind]) return;
  try {
    const context = getContext();
    if (!context) return;
    const queuedAt = performance.now();
    const render = () => {
      // If the audio device woke up too late, the moment has passed. Skip it instead of playing it out of place.
      if (performance.now() - queuedAt > 1200) return;
      CUES[kind](context, context.currentTime + 0.02);
    };
    if (context.state === "running") render();
    else context.resume().then(render).catch(() => {});
    if (VIBRATION[kind]) navigator.vibrate?.(VIBRATION[kind]);
  } catch {}
}

// Decides which single cue (if any) a change in game state should play on this device.
// `prev` and `next` are snapshots of { roomId, status, moves, lines, turn, winner, active }.
export function chooseCue(prev, next, playerId) {
  // The first look at a room (joining, rejoining, reloading mid-game) stays silent.
  if (!prev || prev.roomId !== next.roomId) return null;
  if (next.winner && next.winner !== prev.winner) return "win";
  if (next.status === "playing" && next.lines > prev.lines) return "line";
  if (next.status === "playing" && next.turn === playerId && prev.turn !== playerId) return "turn";
  if (next.active.some(id => !prev.active.includes(id))) return "join";
  if (next.moves > prev.moves) return "call";
  return null;
}

function getContext() {
  if (ctx) return ctx;
  const AudioCtor = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
  if (!AudioCtor) return null;
  ctx = new AudioCtor();

  // Master bus with a gentle limiter so layered chords never clip or get harsh on phone speakers.
  const master = ctx.createGain();
  master.gain.value = 0.9;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.knee.value = 10;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.2;
  master.connect(limiter);
  limiter.connect(ctx.destination);

  // Every cue goes to voiceBus. From there it reaches the dry path and a short generated room reverb.
  voiceBus = ctx.createGain();
  voiceBus.gain.value = 1;
  voiceBus.connect(master);
  const reverb = ctx.createConvolver();
  reverb.buffer = roomImpulse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.2;
  voiceBus.connect(reverb);
  reverb.connect(wet);
  wet.connect(master);
  return ctx;
}

function roomImpulse(context) {
  const seconds = 1.4;
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
  }
  return buffer;
}

function getNoise(context) {
  if (!noiseBuffer) {
    noiseBuffer = context.createBuffer(1, Math.floor(context.sampleRate * 0.2), context.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noiseBuffer;
}

// One oscillator with its own amplitude envelope. Everything else is built from these.
function tone(context, when, { freq, dur, vol, type = "sine", attack = 0.004, detune = 0, glide, filter }) {
  const osc = context.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(glide ? glide.from : freq, when);
  if (glide) osc.frequency.exponentialRampToValueAtTime(freq, when + glide.time);
  osc.detune.setValueAtTime(detune, when);

  const amp = context.createGain();
  amp.gain.setValueAtTime(0.0001, when);
  amp.gain.exponentialRampToValueAtTime(vol, when + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);

  let source = osc;
  if (filter) {
    // A sweeping lowpass gives brass its "bloom" on the attack and a darker tail.
    const lp = context.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.value = filter.q;
    lp.frequency.setValueAtTime(filter.start, when);
    lp.frequency.exponentialRampToValueAtTime(filter.peak, when + attack * 3);
    lp.frequency.exponentialRampToValueAtTime(filter.end, when + dur);
    osc.connect(lp);
    source = lp;
  }
  source.connect(amp);
  amp.connect(voiceBus);
  osc.start(when);
  osc.stop(when + dur + 0.05);
}

// Glass-like bell: inharmonic partials with a faint detuned octave for shimmer.
function bell(context, when, freq, { vol = 0.16, dur = 1 } = {}) {
  tone(context, when, { freq, dur, vol });
  tone(context, when, { freq: freq * 2.756, dur: dur * 0.32, vol: vol * 0.2, attack: 0.002 });
  tone(context, when, { freq: freq * 5.404, dur: dur * 0.12, vol: vol * 0.07, attack: 0.002 });
  tone(context, when, { freq: freq * 2, dur: dur * 0.55, vol: vol * 0.12, detune: 5 });
}

// Wooden mallet: a warm triangle body with a short xylophone-style overtone.
function mallet(context, when, freq, { vol = 0.18, dur = 0.5 } = {}) {
  tone(context, when, { freq, dur, vol, type: "triangle", attack: 0.002, glide: { from: freq * 1.03, time: 0.03 } });
  tone(context, when, { freq: freq * 4, dur: dur * 0.12, vol: vol * 0.18, attack: 0.001 });
}

// Brass-like stab: two slightly detuned saws through a sweeping lowpass.
function brass(context, when, freq, { vol = 0.1, dur = 0.4 } = {}) {
  const filter = { start: 500, peak: 2200, end: 900, q: 2.5 };
  tone(context, when, { freq, dur, vol, type: "sawtooth", attack: 0.025, filter });
  tone(context, when, { freq, dur, vol: vol * 0.55, type: "square", attack: 0.03, detune: -8, filter });
}

// Short bandpassed noise burst, used as the physical "tok" of a ball landing.
function click(context, when, { freq, q = 1, vol = 0.2, dur = 0.03 }) {
  const src = context.createBufferSource();
  src.buffer = getNoise(context);
  const bp = context.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = q;
  const amp = context.createGain();
  amp.gain.setValueAtTime(vol, when);
  amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  src.connect(bp);
  bp.connect(amp);
  amp.connect(voiceBus);
  src.start(when, 0, dur + 0.01);
}

const CUES = {
  // A number was called: a wooden "tok" like a bingo ball dropping onto the board.
  call(c, t) {
    click(c, t, { freq: 2600, q: 1.2, vol: 0.16, dur: 0.028 });
    mallet(c, t, 784, { vol: 0.2, dur: 0.3 });
  },
  // A player joined: a friendly two-note bell chime.
  join(c, t) {
    bell(c, t, 659.25, { vol: 0.15, dur: 0.7 });
    bell(c, t + 0.1, 987.77, { vol: 0.17, dur: 1 });
  },
  // Your board completed a line: a quick rising bell arpeggio.
  line(c, t) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(c, t + i * 0.07, f, { vol: 0.16, dur: 0.9 }));
  },
  // It is your turn: two bright mallet hits, higher and more urgent than the call sound.
  turn(c, t) {
    mallet(c, t, 1046.5, { vol: 0.2, dur: 0.4 });
    mallet(c, t + 0.13, 1318.5, { vol: 0.22, dur: 0.7 });
  },
  // Someone won: a brass fanfare that resolves into a bell-sparkle chord.
  win(c, t) {
    brass(c, t, 261.63, { dur: 0.15 });
    brass(c, t + 0.15, 392.0, { dur: 0.15 });
    brass(c, t + 0.3, 523.25, { dur: 0.15 });
    const chord = t + 0.46;
    [523.25, 659.25, 783.99].forEach(f => brass(c, chord, f, { dur: 1.5, vol: 0.085 }));
    [1046.5, 1318.5, 1567.98].forEach((f, i) => bell(c, chord + i * 0.05, f, { vol: 0.13, dur: 1.6 }));
  },
};
