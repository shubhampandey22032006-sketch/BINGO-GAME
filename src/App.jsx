import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { playCue, setSoundEnabled, isSoundEnabled, unlockAudio, chooseCue } from "./sound.js";
import {
  BOARD_SIZE, emptyBoard, isValidBoard, fillCell, undoFill, completedGroups,
  seatSlots, exitedPlayers, sanitizeName, sanitizeCode, statusLine,
} from "./game.js";
import { Header, Footer, Toast, ConfirmDialog, ReactionLayer } from "./ui/chrome.jsx";
import { HomeView } from "./ui/HomeView.jsx";
import { RoomView } from "./ui/RoomView.jsx";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

const PLAYER_KEY = "bingo_player_id";
const NAME_KEY = "bingo_name";
const LAST_ROOM_KEY = "bingo_last_room";
const HEARTBEAT_MS = 8000;
const POLL_MS = Number(import.meta.env.VITE_POLL_MS) || 12000;

// Works on http (LAN testing) as well as https, where crypto.randomUUID exists.
function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Storage can be blocked (private mode). The app still works without it.
function storage(action, key, value) {
  try {
    if (action === "get") return localStorage.getItem(key);
    if (action === "set") localStorage.setItem(key, value);
    if (action === "del") localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  return null;
}

function getPlayerId() {
  let id = storage("get", PLAYER_KEY);
  if (!id) {
    id = uuid();
    storage("set", PLAYER_KEY, id);
  }
  return id;
}
const playerId = getPlayerId();

const draftKey = roomId => `bingo_draft:${roomId}:${playerId}`;
function readDraft(roomId) {
  try {
    const v = JSON.parse(storage("get", draftKey(roomId)) || "null");
    return Array.isArray(v) && v.length === BOARD_SIZE ? v.map(x => String(x ?? "")) : emptyBoard();
  } catch {
    return emptyBoard();
  }
}
const writeDraft = (roomId, board) => storage("set", draftKey(roomId), JSON.stringify(board));
const clearDraft = roomId => { if (roomId) storage("del", draftKey(roomId)); };

// Every server write goes through a database function. Errors come back as { error } or as a thrown error.
async function call(fnName, params) {
  if (!supabase) throw new Error("Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
  const { data, error } = await supabase.rpc(fnName, params);
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data ?? {};
}

function friendly(err) {
  const msg = String(err?.message ?? err ?? "");
  if (/failed to fetch|network|load failed/i.test(msg)) {
    return "Connection problem. Check your internet and try again.";
  }
  return msg || "Something went wrong. Please try again.";
}

function mergeMove(list, move) {
  if (list.some(m => m.id === move.id)) return list;
  const confirmed = list.filter(m => !String(m.id).startsWith("pending-"));
  return [...confirmed, move].sort((a, b) => a.turn_no - b.turn_no);
}

export default function App() {
  const [name, setName] = useState(() => storage("get", NAME_KEY) || "");
  const [roomSize, setRoomSize] = useState(2);
  const [joinCode, setJoinCode] = useState("");
  const [inviteCode, setInviteCode] = useState(null);
  const [room, setRoom] = useState(null);
  const [players, setPlayers] = useState([]);
  const [moves, setMoves] = useState([]);
  const [chat, setChat] = useState([]);
  const [chatText, setChatText] = useState("");
  const [draft, setDraft] = useState(emptyBoard);
  const [pendingNumber, setPendingNumber] = useState(null);
  const [reactions, setReactions] = useState([]);
  const [reactionBusy, setReactionBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [soundOn, setSoundOn] = useState(isSoundEnabled);

  const roomIdRef = useRef(null);
  const soundSnapshot = useRef(null);
  const statusRef = useRef({ roomId: null, status: null });

  const roomId = room?.id ?? null;
  const roomCode = room?.code ?? null;

  // ---- Derived state ----------------------------------------------------
  const me = players.find(p => p.player_id === playerId) ?? null;
  const seated = Boolean(me && me.is_active !== false);
  const activePlayers = useMemo(() => players.filter(p => p.is_active !== false), [players]);
  const activeCount = activePlayers.length;
  const capacity = room?.min_players ?? roomSize;
  const isHost = Boolean(room && room.host_player_id === playerId);
  const hostName = players.find(p => p.player_id === room?.host_player_id)?.name;
  const playing = room?.status === "playing";
  const waiting = room?.status === "waiting";
  const finished = room?.status === "finished";
  const serverBoard = Array.isArray(me?.board) && me.board.length === BOARD_SIZE ? me.board : null;
  const locked = Boolean(waiting && me?.is_ready && serverBoard);
  const board = useMemo(() => {
    if (!room) return emptyBoard();
    if (waiting) return locked ? serverBoard.map(String) : draft;
    return serverBoard ?? emptyBoard();
  }, [room, waiting, locked, serverBoard, draft]);
  const called = useMemo(() => new Set(moves.map(m => Number(m.number))), [moves]);
  const lineGroups = useMemo(
    () => (playing || finished ? completedGroups(board, called) : []),
    [playing, finished, board, called],
  );
  const myTurn = Boolean(playing && room.current_player_id === playerId && seated);
  const currentName = players.find(p => p.player_id === room?.current_player_id)?.name;
  const winnerName = players.find(p => p.player_id === room?.winner_player_id)?.name;
  const allLocked = activePlayers.length > 0 && activePlayers.every(p => p.is_ready);
  const seats = useMemo(() => seatSlots(players, capacity), [players, capacity]);
  const exited = useMemo(() => exitedPlayers(players), [players]);
  const draftCount = draft.filter(Boolean).length;
  const turnId = playing ? (room.current_player_id || "") : "";
  const winnerId = room?.winner_player_id || "";
  const activeKey = activePlayers.map(p => p.player_id).sort().join("|");
  const statusHint = room
    ? statusLine({ status: room.status, isHost, myTurn, currentName, activeCount, capacity, allLocked })
    : "";

  // ---- Feedback ---------------------------------------------------------
  const notify = useCallback((kind, text) => setToast({ kind, text, id: uuid() }), []);
  const dismissToast = useCallback(() => setToast(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);

  const run = useCallback(async fn => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify("error", friendly(err));
    } finally {
      setBusy(false);
    }
  }, [notify]);

  // ---- Data -------------------------------------------------------------
  const loadRoom = useCallback(async (code, { withChat = true } = {}) => {
    if (!supabase || !code) return null;
    const { data: r, error } = await supabase.from("bingo_rooms").select("*").eq("code", code).maybeSingle();
    if (error) throw error;
    if (!r) {
      if (roomIdRef.current) notify("error", "This room was closed.");
      roomIdRef.current = null;
      storage("del", LAST_ROOM_KEY);
      setRoom(null); setPlayers([]); setMoves([]); setChat([]); setReactions([]); setPendingNumber(null);
      return null;
    }
    const [p, m] = await Promise.all([
      supabase.from("bingo_players").select("*").eq("room_id", r.id).order("joined_at").order("id"),
      supabase.from("bingo_moves").select("*").eq("room_id", r.id).order("turn_no"),
    ]);
    if (p.error) throw p.error;
    if (m.error) throw m.error;
    let messages = null;
    if (withChat) {
      const c = await supabase.from("bingo_chat").select("*").eq("room_id", r.id)
        .order("created_at", { ascending: false }).limit(60);
      if (c.error) throw c.error;
      messages = (c.data ?? []).reverse();
    }
    roomIdRef.current = r.id;
    setRoom(r);
    setPlayers(p.data ?? []);
    setMoves(m.data ?? []);
    if (messages) setChat(messages);
    return r;
  }, [notify]);

  // Join, rejoin or take over a seat. Used by the Join button, invite links, reloads and Rejoin.
  const attemptJoin = useCallback(async (rawCode, { quiet = false } = {}) => {
    const code = sanitizeCode(rawCode);
    const cleanName = sanitizeName(name);
    if (!cleanName) { if (!quiet) notify("error", "Enter your name first."); return false; }
    if (code.length !== 6) { if (!quiet) notify("error", "Enter the 6-character room code."); return false; }
    storage("set", NAME_KEY, cleanName);
    try {
      const res = await call("bingo_join_room", { p_code: code, p_player_id: playerId, p_name: cleanName });
      storage("set", LAST_ROOM_KEY, code);
      await loadRoom(code);
      setJoinCode("");
      const text = {
        joined: "You are in the lobby.",
        rejoined: "Welcome back. Your seat is yours again.",
        took_seat: "You took over an open seat, with its board.",
      }[res.state];
      if (text) notify("ok", text);
      if (res.state !== "seated") playCue("join");
      return true;
    } catch (err) {
      if (quiet) storage("del", LAST_ROOM_KEY);
      else notify("error", friendly(err));
      return false;
    }
  }, [name, loadRoom, notify]);

  async function createRoom() {
    const cleanName = sanitizeName(name);
    if (!cleanName) return notify("error", "Enter your name first.");
    storage("set", NAME_KEY, cleanName);
    await run(async () => {
      const res = await call("bingo_create_room", { p_player_id: playerId, p_name: cleanName, p_capacity: roomSize });
      storage("set", LAST_ROOM_KEY, res.code);
      await loadRoom(res.code);
      notify("ok", `Room ${res.code} is ready. Share the code with your friends.`);
      playCue("join");
    });
  }

  // ---- Restore on load: invite link, or the room you were in before a reload ----
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const invite = sanitizeCode(params.get("room") || "");
    if (invite.length === 6) {
      setInviteCode(invite);
      setJoinCode(invite);
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    const last = sanitizeCode(storage("get", LAST_ROOM_KEY) || "");
    if (last.length === 6 && sanitizeName(storage("get", NAME_KEY) || "")) {
      setBusy(true);
      attemptJoin(last, { quiet: true }).finally(() => setBusy(false));
    }
    // Runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An invite link joins automatically once a name is entered. One attempt per link.
  useEffect(() => {
    if (!inviteCode || room || busy || !sanitizeName(name)) return;
    const code = inviteCode;
    setInviteCode(null);
    run(() => attemptJoin(code));
  }, [inviteCode, name, room, busy, attemptJoin, run]);

  // Keep the local board draft tied to this room.
  useEffect(() => {
    setDraft(roomId ? readDraft(roomId) : emptyBoard());
  }, [roomId]);

  // When a finished or live game returns to the lobby, clear the old draft.
  useEffect(() => {
    const prev = statusRef.current;
    if (roomId && prev.roomId === roomId && prev.status && prev.status !== "waiting" && room?.status === "waiting") {
      clearDraft(roomId);
      setDraft(emptyBoard());
      setPendingNumber(null);
    }
    statusRef.current = { roomId, status: room?.status ?? null };
  }, [roomId, room?.status]);

  // ---- Realtime, with a polling fallback so a missed event never leaves stale seats ----
  useEffect(() => {
    if (!roomId || !supabase) return undefined;
    let timer = null;
    const refreshSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        loadRoom(roomCode, { withChat: false }).catch(err => notify("error", friendly(err)));
      }, 80);
    };
    const channel = supabase.channel(`bingo-room-${roomId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "bingo_rooms", filter: `id=eq.${roomId}` }, refreshSoon)
      .on("postgres_changes", { event: "*", schema: "public", table: "bingo_players", filter: `room_id=eq.${roomId}` }, refreshSoon)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "bingo_moves", filter: `room_id=eq.${roomId}` },
        payload => setMoves(old => mergeMove(old, payload.new)))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "bingo_chat", filter: `room_id=eq.${roomId}` },
        payload => setChat(old => [...old.filter(m => m.id !== payload.new.id), payload.new].slice(-60)))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "bingo_room_reactions", filter: `room_id=eq.${roomId}` },
        payload => receiveReaction(payload.new))
      .subscribe();
    // Polling also refreshes chat, so messages still arrive if the realtime socket drops.
    const poll = setInterval(() => {
      loadRoom(roomCode, { withChat: true }).catch(() => {});
    }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") refreshSoon(); };
    window.addEventListener("online", refreshSoon);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("online", refreshSoon);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
    // receiveReaction is a stable state setter wrapper; the channel must not depend on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, roomCode, loadRoom, notify]);

  // ---- Presence heartbeat: keeps your seat, frees seats of players who disappear ----
  useEffect(() => {
    if (!roomId || !seated || !supabase) return undefined;
    let stopped = false;
    let lastActive = null;
    const beat = async () => {
      const { data, error } = await supabase.rpc("bingo_ping_room", { p_room_id: roomId, p_player_id: playerId });
      if (stopped || error) return;
      if (data?.room_removed) {
        loadRoom(roomCode, { withChat: false }).catch(() => {});
        return;
      }
      if (data?.active_players !== lastActive) {
        if (lastActive !== null) loadRoom(roomCode, { withChat: false }).catch(() => {});
        lastActive = data?.active_players ?? null;
      }
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [roomId, roomCode, seated, loadRoom]);

  // ---- Sounds: one cue per change, decided in chooseCue ----
  useEffect(() => {
    if (!roomId) { soundSnapshot.current = null; return; }
    const next = {
      roomId,
      status: room.status,
      moves: moves.length,
      lines: playing ? lineGroups.length : 0,
      turn: turnId,
      winner: winnerId,
      active: activePlayers.map(p => p.player_id),
    };
    const cue = chooseCue(soundSnapshot.current, next, playerId);
    soundSnapshot.current = next;
    if (cue) playCue(cue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, room?.status, room?.current_player_id, room?.winner_player_id, moves.length, lineGroups.length, activeKey]);

  useEffect(() => {
    const unlock = () => unlockAudio();
    const events = ["pointerdown", "touchend", "keydown"];
    events.forEach(name => window.addEventListener(name, unlock));
    return () => events.forEach(name => window.removeEventListener(name, unlock));
  }, []);

  function toggleSound() {
    const next = !soundOn;
    setSoundEnabled(next);
    setSoundOn(next);
    if (next) playCue("call");
  }

  // ---- Actions ----------------------------------------------------------
  function updateDraft(next) {
    setDraft(next);
    if (roomId) writeDraft(roomId, next);
  }

  function fill(index) {
    if (!seated || locked || !waiting) return;
    updateDraft(fillCell(draft, index));
  }

  function undo() {
    if (locked) return;
    updateDraft(undoFill(draft));
  }

  async function lockBoard() {
    if (!isValidBoard(draft)) return notify("error", "Use every number from 1 to 25 exactly once.");
    await run(async () => {
      await call("bingo_save_board", { p_room_id: room.id, p_player_id: playerId, p_board: draft.map(Number) });
      clearDraft(room.id);
      await loadRoom(room.code);
      notify("ok", "Board locked. Waiting for the other players.");
    });
  }

  async function startGame() {
    await run(async () => {
      await call("bingo_start_game", { p_room_id: room.id, p_player_id: playerId });
      await loadRoom(room.code);
      notify("ok", "The match is live. Good luck!");
    });
  }

  async function pickNumber(n) {
    if (!myTurn || pendingNumber !== null) return;
    setPendingNumber(n);
    setMoves(old => [...old, { id: `pending-${n}`, number: n, player_id: playerId, turn_no: old.length + 1 }]);
    try {
      await call("bingo_choose_number", { p_room_id: room.id, p_player_id: playerId, p_number: n });
      await loadRoom(room.code, { withChat: false });
    } catch (err) {
      setMoves(old => old.filter(m => m.id !== `pending-${n}`));
      notify("error", friendly(err));
      loadRoom(room.code, { withChat: false }).catch(() => {});
    } finally {
      setPendingNumber(null);
    }
  }

  async function sendChat() {
    const text = chatText.trim();
    if (!text || !room || !seated) return;
    const { error } = await supabase.from("bingo_chat").insert({
      room_id: room.id, player_id: playerId, player_name: me.name, message: text,
    });
    if (error) throw error;
    setChatText("");
  }

  function receiveReaction(r) {
    setReactions(old => {
      const withoutLocal = r.player_id === playerId
        ? old.filter(x => !(String(x.id).startsWith("local-") && x.emoji === r.emoji))
        : old;
      if (withoutLocal.some(x => x.id === r.id)) return withoutLocal;
      return [...withoutLocal, { id: r.id, emoji: r.emoji, playerName: r.player_name }].slice(-18);
    });
  }

  async function sendReaction(emoji) {
    if (!room || !me || reactionBusy) return;
    const tempId = `local-${uuid()}`;
    setReactions(old => [...old, { id: tempId, emoji, playerName: me.name }].slice(-18));
    setReactionBusy(true);
    try {
      const { error } = await supabase.from("bingo_room_reactions").insert({
        room_id: room.id, player_id: playerId, player_name: me.name, emoji,
      });
      if (error) throw error;
    } catch (err) {
      setReactions(old => old.filter(x => x.id !== tempId));
      notify("error", friendly(err));
    } finally {
      setReactionBusy(false);
    }
  }

  function removeReaction(id) {
    setReactions(old => old.filter(x => x.id !== id));
  }

  function askReset() {
    setDialog({
      title: "Start a new round?",
      body: "Everyone keeps their seat. Boards are cleared and the room goes back to the lobby.",
      confirmLabel: "Reset game",
      onConfirm: () => { setDialog(null); run(resetGame); },
    });
  }

  async function resetGame() {
    await call("bingo_reset_game", { p_room_id: room.id, p_player_id: playerId });
    clearDraft(room.id);
    setDraft(emptyBoard());
    setPendingNumber(null);
    setReactions([]);
    await loadRoom(room.code);
    notify("ok", "New round. Everyone can set a fresh board.");
  }

  function askExit() {
    setDialog({
      title: "Leave this room?",
      body: "Others will see that you left. You can come back with the same code if your seat is still open.",
      confirmLabel: "Leave room",
      danger: true,
      onConfirm: () => { setDialog(null); run(leaveRoom); },
    });
  }

  async function leaveRoom() {
    const id = room?.id;
    roomIdRef.current = null; // set first, so the realtime refresh that follows is not reported as "closed"
    try {
      await call("bingo_leave_room", { p_room_id: id, p_player_id: playerId });
    } catch (err) {
      roomIdRef.current = id;
      throw err;
    }
    clearDraft(id);
    storage("del", LAST_ROOM_KEY);
    setRoom(null); setPlayers([]); setMoves([]); setChat([]); setReactions([]);
    setPendingNumber(null); setDraft(emptyBoard());
    notify("ok", "You left the room.");
  }

  function shareRoom() {
    if (!room) return;
    const url = `${window.location.origin}/?room=${encodeURIComponent(room.code)}`;
    const text = `🎮 Join my Bingo Arena game!\nRoom code: ${room.code}\nOpen game: ${url}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(room.code);
      notify("ok", "Room code copied.");
    } catch {
      notify("error", `Copy failed. The code is ${room.code}.`);
    }
  }

  // ---- Render -----------------------------------------------------------
  return (
    <div className="app">
      <Header soundOn={soundOn} onToggleSound={toggleSound} />
      <main id="main">
        {room ? (
          <RoomView
            room={room}
            me={me}
            isHost={isHost}
            seats={seats}
            exited={exited}
            activeCount={activeCount}
            capacity={capacity}
            board={board}
            locked={locked}
            called={called}
            lineGroups={lineGroups}
            lastCalled={moves.slice(-10).map(m => Number(m.number))}
            myTurn={myTurn}
            currentName={currentName}
            allLocked={allLocked}
            pendingNumber={pendingNumber}
            busy={busy}
            winnerName={winnerName}
            hostName={hostName}
            statusHint={statusHint}
            draftCount={draftCount}
            draftComplete={isValidBoard(draft)}
            actions={{
              copy: copyCode,
              share: shareRoom,
              reset: askReset,
              exit: askExit,
              fill,
              undo,
              lock: lockBoard,
              start: startGame,
              pick: pickNumber,
              rejoin: () => run(() => attemptJoin(room.code)),
            }}
            chat={{
              messages: chat,
              text: chatText,
              setText: setChatText,
              send: () => run(sendChat),
            }}
            reactions={{ send: sendReaction, busy: reactionBusy }}
          />
        ) : (
          <HomeView
            name={name}
            onName={setName}
            capacity={roomSize}
            onCapacity={setRoomSize}
            joinCode={joinCode}
            onJoinCode={v => setJoinCode(sanitizeCode(v))}
            busy={busy}
            inviteCode={inviteCode}
            onCreate={createRoom}
            onJoin={() => run(() => attemptJoin(joinCode))}
          />
        )}
      </main>
      <Footer />
      <ReactionLayer reactions={reactions} onDone={removeReaction} />
      <Toast toast={toast} onDismiss={dismissToast} />
      <ConfirmDialog dialog={dialog} onCancel={closeDialog} onConfirm={() => dialog?.onConfirm?.()} />
    </div>
  );
}
