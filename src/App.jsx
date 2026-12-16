import React, { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Copy, Users, Trophy, ArrowLeft, Share2, Crown, Zap } from "lucide-react";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const savedIdKey = "bingo_player_id";
const getPlayerId = () => {
  let id = localStorage.getItem(savedIdKey);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(savedIdKey, id); }
  return id;
};
const playerId = getPlayerId();
const makeCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const emptyBoard = () => Array(25).fill("");
const validBoard = (board) => board.length === 25 && board.every(v => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 25) && new Set(board.map(Number)).size === 25;
const reactionChoices = ["👍", "❤️", "😂", "🔥", "👏", "🎉"];
let sharedAudioContext = null;
function unlockGameAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!sharedAudioContext) sharedAudioContext = new AudioContextClass();
    if (sharedAudioContext.state === "suspended") sharedAudioContext.resume();
  } catch {}
}
function playGameSound(kind = "tap") {
  try {
    unlockGameAudio();
    const ctx = sharedAudioContext;
    if (!ctx || ctx.state !== "running") return;
    const patterns = {
      tap: [[660, 0, .08, "sine", .035]],
      join: [[523, 0, .10, "sine", .045], [659, .10, .12, "sine", .045]],
      line: [[660, 0, .12, "triangle", .055], [784, .12, .13, "triangle", .055], [988, .25, .20, "sine", .06]],
      win: [[523, 0, .18, "triangle", .06], [659, .16, .18, "triangle", .06], [784, .32, .18, "triangle", .06], [1047, .50, .42, "sine", .07]]
    };
    for (const [frequency, delay, duration, type, volume] of patterns[kind] || patterns.tap) {
      const oscillator = ctx.createOscillator(); const gain = ctx.createGain();
      oscillator.type = type; oscillator.frequency.setValueAtTime(frequency, ctx.currentTime + delay);
      gain.gain.setValueAtTime(.0001, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(volume, ctx.currentTime + delay + .015);
      gain.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + delay + duration);
      oscillator.connect(gain); gain.connect(ctx.destination);
      oscillator.start(ctx.currentTime + delay); oscillator.stop(ctx.currentTime + delay + duration + .02);
    }
  } catch {}
}

export default function App() {
  const [name, setName] = useState(localStorage.getItem("bingo_name") || "");
  const [roomCode, setRoomCode] = useState("");
  const [room, setRoom] = useState(null);
  const [players, setPlayers] = useState([]);
  const [moves, setMoves] = useState([]);
  const [board, setBoard] = useState(emptyBoard());
  const [screen, setScreen] = useState("home");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [chatMessages, setChatMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [floatingReactions, setFloatingReactions] = useState([]);
  const [pendingNumber, setPendingNumber] = useState(null);
  const [reactionBusy, setReactionBusy] = useState(false);
  const [minPlayers, setMinPlayers] = useState(2);
  const [invitePending, setInvitePending] = useState(false);
  const previousMoveCount = useRef(null);
  const previousLineCount = useRef(0);
  const previousWinner = useRef(null);
  const previousActivePlayers = useRef(null);

  const me = players.find(p => p.player_id === playerId);
  const currentTurn = room && players.length ? players.find(p => p.player_id === room.current_player_id) : null;
  const called = useMemo(() => new Set(moves.map(m => Number(m.number))), [moves]);
  const myTurn = room?.status === "playing" && room?.current_player_id === playerId;
  const completedLines = useMemo(() => {
    if (!me?.board) return [];
    const b = me.board.map(Number);
    const groups = [];
    for (let r=0;r<5;r++) groups.push({type:"row", index:r, cells:Array.from({length:5},(_,c)=>r*5+c)});
    for (let c=0;c<5;c++) groups.push({type:"col", index:c, cells:Array.from({length:5},(_,r)=>r*5+c)});
    groups.push({type:"diag",index:0,cells:[0,6,12,18,24]},{type:"diag",index:1,cells:[4,8,12,16,20]});
    return groups.filter(g=>g.cells.every(i=>called.has(b[i])));
  }, [me, called]);
  const lines = completedLines.length;
  const bingoLetters = ["B","I","N","G","O"];
  const isHost = room?.host_player_id === playerId;
  const winner = room?.winner_player_id ? players.find(p=>p.player_id===room.winner_player_id) : null;

  async function refresh(code = roomCode, loadExtras = true) {
    if (!supabase || !code) return;
    const { data: r, error: re } = await supabase.from("bingo_rooms").select("*").eq("code", code).maybeSingle();
    if (re) throw re;
    if (!r) return;
    const [{data:p,error:pe},{data:m,error:me2}] = await Promise.all([
      supabase.from("bingo_players").select("*").eq("room_id",r.id).order("joined_at"),
      supabase.from("bingo_moves").select("*").eq("room_id",r.id).order("turn_no")
    ]);
    if (pe) throw pe; if (me2) throw me2;
    setRoom(r); setPlayers(p || []); setMoves(m || []);
    const mine = (p || []).find(x=>x.player_id===playerId);
    const roomChanged = room?.id !== r.id;
    const justRematched = r.status === "waiting" && room?.status === "finished";
    // Never overwrite a board being filled locally when another player updates their status.
    // A new room or a finished -> waiting transition must start with 25 fresh empty cells.
    if (roomChanged || justRematched) {
      setBoard(emptyBoard());
      previousMoveCount.current = 0;
      previousLineCount.current = 0;
      previousWinner.current = null;
    }
    // Preserve the in-progress local draft during presence/chat/other-player realtime refreshes.
    // A normal refresh must never replace locally entered cells with the old server board.
    setScreen("room");
    if (loadExtras) {
      // Chat history is fetched on room entry, not after each move.
      const {data:c,error:ce} = await supabase.from("bingo_chat").select("*").eq("room_id",r.id).order("created_at").limit(60);
      if (ce) throw ce;
      setChatMessages(c || []);
    }
  }

  async function run(fn) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch(e) { setError(e.message || "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function createRoom() {
    if (!supabase) throw new Error("Supabase is not configured. Add your project URL and anon key first.");
    if (!name.trim()) throw new Error("Enter your name first.");
    localStorage.setItem("bingo_name",name.trim());
    const code = makeCode();
    const {data:r,error:e} = await supabase.from("bingo_rooms").insert({code,host_player_id:playerId,status:"waiting",current_player_id:null,min_players:minPlayers}).select().single();
    if (e) throw e;
    const {error:pe} = await supabase.from("bingo_players").insert({room_id:r.id,player_id:playerId,name:name.trim(),board:emptyBoard(),is_ready:false});
    if (pe) throw pe;
    setRoomCode(code); await refresh(code);
  }

  async function joinRoom() {
    if (!supabase) throw new Error("Supabase is not configured. Add your project URL and anon key first.");
    if (!name.trim() || !roomCode.trim()) throw new Error("Enter your name and room code.");
    localStorage.setItem("bingo_name",name.trim());
    const {data:r,error:e} = await supabase.from("bingo_rooms").select("*").eq("code",roomCode.trim().toUpperCase()).maybeSingle();
    if (e) throw e; if (!r) throw new Error("Room not found.");
    const {data:existing,error:existingErr} = await supabase.from("bingo_players").select("*").eq("room_id",r.id).eq("player_id",playerId).maybeSingle();
    if (existingErr) throw existingErr;
    if (existing && existing.is_active === false) {
      const {data:activeNow,error:activeErr} = await supabase.from("bingo_players").select("id").eq("room_id",r.id).eq("is_active",true);
      if (activeErr) throw activeErr;
      if ((activeNow||[]).length >= (r.min_players || 2)) throw new Error("This room is full now. Your previous seat has already been taken.");
      const {error:rejoinErr} = await supabase.from("bingo_players").update({is_active:true,name:name.trim(),last_seen_at:new Date().toISOString()}).eq("room_id",r.id).eq("player_id",playerId);
      if (rejoinErr) throw rejoinErr;
    } else if (!existing) {
      const {data:all,error:ae} = await supabase.from("bingo_players").select("id").eq("room_id",r.id).eq("is_active",true);
      if (ae) throw ae;
      if ((all||[]).length >= (r.min_players || 2)) throw new Error(`This room is full (maximum ${r.min_players || 2} active players).`);
      let replacementBoard = emptyBoard();
      let replacementReady = false;
      if (r.status === "playing") {
        const {data:vacant,error:ve} = await supabase.from("bingo_players").select("board,is_ready").eq("room_id",r.id).eq("is_active",false).order("joined_at",{ascending:false}).limit(1).maybeSingle();
        if (ve) throw ve;
        if (!vacant || !Array.isArray(vacant.board) || vacant.board.length!==25) throw new Error("There is no vacant player seat to take over right now.");
        replacementBoard = vacant.board;
        replacementReady = true;
      } else if (r.status !== "waiting") throw new Error("This game has finished. Wait for the host to reset it.");
      const {error:pe} = await supabase.from("bingo_players").insert({room_id:r.id,player_id:playerId,name:name.trim(),board:replacementBoard,is_ready:replacementReady,is_active:true});
      if (pe) throw pe;
    }
    await refresh(r.code);
    if (!existing && r.status === "playing") setNotice("You joined an open seat · The previous board is yours to continue");
    else if (existing && existing.is_active === false) setNotice("Welcome back · You rejoined the room");
  }

  async function saveBoard() {
    if (!validBoard(board)) throw new Error("Use every number from 1 to 25 exactly once.");
    const {error:e} = await supabase.from("bingo_players").update({board:board.map(Number),is_ready:true}).eq("room_id",room.id).eq("player_id",playerId);
    if (e) throw e;
    setNotice("Board saved · You’re ready to play"); await refresh(room.code);
  }

  async function startGame() {
    const activePlayers = players.filter(p=>p.is_active !== false);
    if (activePlayers.length < (room.min_players || 2)) throw new Error(`At least ${room.min_players || 2} active players are required to start.`);
    if (activePlayers.some(p=>!p.is_ready)) throw new Error("Every player must lock their board first.");
    const {data,error:e} = await supabase.rpc("bingo_start_game",{p_room_id:room.id});
    if (e) throw e; if (data?.error) throw new Error(data.error);
    setNotice("The match is live · Good luck!"); await refresh(room.code);
  }

  async function chooseNumber(n) {
    if (!myTurn || pendingNumber !== null) return;
    // Optimistic mark: the tapped cell responds immediately while the server confirms the turn.
    setPendingNumber(n);
    const optimistic = {id:`pending-${n}`,number:n,player_id:playerId,turn_no:moves.length+1};
    setMoves(old=>[...old,optimistic]);
    const activePlayers = players.filter(p=>p.is_active !== false);
    const next = activePlayers[(activePlayers.findIndex(p=>p.player_id===playerId)+1)%activePlayers.length];
    setRoom(old=>old?{...old,current_player_id:next?.player_id ?? null}:old);
    try {
      const {data,error:e} = await supabase.rpc("bingo_choose_number",{p_room_id:room.id,p_player_id:playerId,p_number:n});
      if (e) throw e; if (data?.error) throw new Error(data.error);
      await refresh(room.code, false);
    } catch (e) {
      setMoves(old=>old.filter(m=>m.id!==`pending-${n}`));
      await refresh(room.code).catch(()=>{});
      throw e;
    } finally { setPendingNumber(null); }
  }

  async function sendChat() {
    const message = chatText.trim();
    if (!message || !room || !me) return;
    const {error:e} = await supabase.from("bingo_chat").insert({room_id:room.id,player_id:playerId,player_name:me.name,message});
    if (e) throw e;
    setChatText("");
  }


  function addFloatingReaction(emoji, playerName, id) {
    setFloatingReactions(old => [...old, { id, emoji, playerName }].slice(-18));
  }

  function receiveRoomReaction(reaction) {
    setFloatingReactions(old => {
      const withoutPending = reaction.player_id === playerId
        ? old.filter(x => !(String(x.id).startsWith("local-") && x.emoji === reaction.emoji && x.playerName === reaction.player_name))
        : old;
      if (withoutPending.some(x => x.id === reaction.id)) return withoutPending;
      return [...withoutPending, { id: reaction.id, emoji: reaction.emoji, playerName: reaction.player_name }].slice(-18);
    });
  }

  async function sendRoomReaction(emoji) {
    if (!room || !me || reactionBusy) return;
    setReactionBusy(true);
    const tempId = `local-${Date.now()}-${playerId}`;
    addFloatingReaction(emoji, me.name, tempId);
    try {
      const { error: e } = await supabase.from("bingo_room_reactions").insert({ room_id: room.id, player_id: playerId, player_name: me.name, emoji });
      if (e) throw e;
      // The realtime INSERT broadcasts the reaction to every player, including this sender.
    } catch (e) {
      setFloatingReactions(old => old.filter(x => x.id !== tempId));
      throw e;
    } finally { setReactionBusy(false); }
  }

  async function resetGame() {
    if (!room || !isHost) throw new Error("Only the host can reset this game.");
    if (!window.confirm("Reset this room now? All active players will get a fresh board and the match will return to the lobby.")) return;
    const {data,error:e} = await supabase.rpc("bingo_reset_game",{p_room_id:room.id,p_player_id:playerId});
    if (e) throw e; if (data?.error) throw new Error(data.error);
    setMoves([]); setBoard(emptyBoard()); setFloatingReactions([]); setPendingNumber(null);
    await refresh(room.code);
    setNotice("New round created · Everyone can set a fresh board");
  }

  async function leaveRoom() {
    if (!room) return;
    if (!window.confirm("Leave this room? Everyone will see that you exited. You can rejoin with the same room code.")) return;
    const {data,error:e} = await supabase.rpc("bingo_leave_room",{p_room_id:room.id,p_player_id:playerId});
    if (e) throw e; if (data?.error) throw new Error(data.error);
    setRoom(null); setPlayers([]); setMoves([]); setBoard(emptyBoard()); setScreen("home");
    setRoomCode(""); setNotice("You left the room · Rejoin any time with its code");
  }

  function shareRoom() {
    if (!room) return;
    const inviteUrl = `${window.location.origin}/?room=${encodeURIComponent(room.code)}`;
    const message = `🎮 Join my Bingo Arena game!\nRoom code: ${room.code}\nOpen game: ${inviteUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
  }

  function fillCell(i) {
    if (me?.is_ready || room?.status !== "waiting" || board[i]) return;
    const used = new Set(board.filter(Boolean).map(Number));
    let next = 1; while (used.has(next) && next <= 25) next++;
    if (next <= 25) setBoard(old=>old.map((x,j)=>j===i?String(next):x));
  }
  function undoLastNumber() {
    if (me?.is_ready || room?.status !== "waiting") return;
    const last = Math.max(0,...board.map(Number));
    if (last) setBoard(old=>old.map(v=>Number(v)===last?"":v));
  }

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("room");
    if (code) {
      setRoomCode(code.toUpperCase());
      setInvitePending(true);
      const savedName = localStorage.getItem("bingo_name");
      if (savedName) setName(savedName);
    }
  }, []);
  useEffect(() => {
    if (!invitePending || !name.trim() || !roomCode || screen !== "home") return;
    setInvitePending(false);
    run(joinRoom);
    // Auto-join once an invite link is opened, using the saved player name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invitePending, name, roomCode, screen]);

  useEffect(() => {
    if (!room?.id || !supabase) return;
    let refreshTimer;
    const queueRefresh = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => refresh(room.code, false).catch(e => setError(e.message || "Live update failed.")), 80);
    };
    const channel = supabase.channel("bingo-room-" + room.id)
      .on("postgres_changes",{event:"*",schema:"public",table:"bingo_rooms",filter:`id=eq.${room.id}`},queueRefresh)
      .on("postgres_changes",{event:"*",schema:"public",table:"bingo_players",filter:`room_id=eq.${room.id}`},queueRefresh)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"bingo_moves",filter:`room_id=eq.${room.id}`},payload=>setMoves(old=>old.some(x=>x.id===payload.new.id)?old:[...old.filter(x=>!String(x.id).startsWith("pending-")),payload.new].sort((a,b)=>a.turn_no-b.turn_no)))
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"bingo_chat",filter:`room_id=eq.${room.id}`},payload=>setChatMessages(old=>[...old.filter(x=>x.id!==payload.new.id),payload.new].slice(-60)))
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"bingo_room_reactions",filter:`room_id=eq.${room.id}`},payload=>receiveRoomReaction(payload.new))
      .subscribe();
    return () => { clearTimeout(refreshTimer); supabase.removeChannel(channel); };
  }, [room?.id]);

  useEffect(() => {
    if (!room?.id || !supabase || !me || me.is_active===false) return;
    const ping = () => supabase.rpc("bingo_ping_room",{p_room_id:room.id,p_player_id:playerId}).then(({error:e})=>{if(e) console.warn("Room presence ping failed",e.message);}).catch(()=>{});
    ping();
    const heartbeat = window.setInterval(ping,8000);
    return () => window.clearInterval(heartbeat);
  }, [room?.id,me?.is_active]);

  // Sound is synthesized locally on every connected device from the same realtime game events.
  useEffect(() => {
    if (!room?.id) return;
    if (previousMoveCount.current === null) previousMoveCount.current = moves.length;
    else if (moves.length > previousMoveCount.current) playGameSound("tap");
    previousMoveCount.current = moves.length;
  }, [room?.id, moves.length]);

  // Line-complete sound is private to this player's board. Other players' lines
  // do not change `lines` on this device, so they won't hear this cue.
  useEffect(() => {
    if (!room?.id) return;
    if (room.status !== "playing") {
      previousLineCount.current = lines;
      return;
    }
    if (lines > previousLineCount.current) playGameSound("line");
    previousLineCount.current = lines;
  }, [room?.id, room?.status, lines]);

  useEffect(() => {
    if (!room?.id) return;
    const winnerId = room.winner_player_id || null;
    if (winnerId && previousWinner.current !== winnerId) playGameSound("win");
    previousWinner.current = winnerId;
  }, [room?.id, room?.winner_player_id]);

  useEffect(() => {
    if (!room?.id) return;
    const activeIds = players.filter(p=>p.is_active!==false).map(p=>p.player_id).sort().join("|");
    if (previousActivePlayers.current !== null && activeIds !== previousActivePlayers.current) {
      const before = previousActivePlayers.current ? previousActivePlayers.current.split("|").filter(Boolean) : [];
      const after = activeIds ? activeIds.split("|").filter(Boolean) : [];
      if (after.some(id=>!before.includes(id))) playGameSound("join");
    }
    previousActivePlayers.current = activeIds;
  }, [room?.id, players]);

  useEffect(() => {
    const unlock = () => unlockGameAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, []);

  return <main className="app">
    <header className="siteHeader"><div className="brandMark" aria-label="Bingo Arena logo"><span>B</span><i>✦</i></div><div className="headerTitle">BINGO <em>ARENA</em></div><div className="headerRight"><span className="online"><i/> LIVE</span></div></header>
    <div className="floatingReactionLayer" aria-live="polite" aria-label="Live reactions">{floatingReactions.map((r,i)=><div key={r.id} className={`floatingReaction floatVariant${i%5}`} onAnimationEnd={()=>setFloatingReactions(old=>old.filter(x=>x.id!==r.id))}><span>{r.emoji}</span><small>{r.playerName}</small></div>)}</div>
    {screen==="home" ? <section className="hero">
      <div className="eyebrow">✦ PLAY TOGETHER, LIVE</div><h1>Ready to call<br/><em>BINGO?</em></h1>
      <p>Create a room, invite your friends and compete to complete five lines first.</p>
      <div className="panel homePanel">
        <label>Your player name</label><input value={name} onChange={e=>setName(e.target.value)} placeholder="Enter your name" maxLength={20}/>
        <label className="minPlayerLabel">Players per room (maximum)</label>
        <div className="playerOptions">{[2,3,4,5].map(n=><button type="button" key={n} onClick={()=>setMinPlayers(n)} className={minPlayers===n?"selected":""}>{n}<small>{n===2?"Quick":n===5?"Full room":"Players"}</small></button>)}</div>
        <button className="primary createButton" disabled={busy} onClick={()=>run(createRoom)}>＋ Create new room</button>
        <div className="or"><span/> OR JOIN A ROOM <span/></div>
        {invitePending&&<div className="inviteNotice">Invite link detected · Enter your name to join this room</div>}
        <div className="joinRow"><input value={roomCode} onChange={e=>setRoomCode(e.target.value.toUpperCase())} placeholder="ROOM CODE" maxLength={6}/><button disabled={busy} onClick={()=>run(joinRoom)}>Join</button></div>
      </div>
      <div className="features"><span>✓ Custom number boards</span><span>✓ Live multiplayer</span><span>✓ Instant reactions</span></div>
    </section> : <section className="game">
      <div className="gameTop"><button className="back" onClick={()=>run(leaveRoom)}><ArrowLeft size={16}/> Home</button><div className="roomTag"><span>ROOM</span><button className="codeShare" title="Tap to share this room on WhatsApp" onClick={shareRoom}>{room?.code}</button><button title="Copy room code" onClick={()=>navigator.clipboard?.writeText(room?.code||"")}><Copy size={14}/></button><button className="shareButton" title="Share on WhatsApp" onClick={shareRoom}><Share2 size={14}/> Share</button>{isHost&&room?.status!=="finished"&&<button className="resetMini" title="Reset game" onClick={()=>run(resetGame)}>↻ Reset Game</button>}<button className="leaveButton" title="Exit room" onClick={()=>run(leaveRoom)}>⇥ Exit Room</button></div></div>
      <div className="gameHeading"><div><div className="eyebrow">{room?.status==="waiting"?"WAITING LOBBY":room?.status==="playing"?"GAME IN PROGRESS":"GAME FINISHED"}</div><h2>{room?.status==="waiting"?"Set your board":room?.status==="playing"?"Let’s play Bingo!":"Game over!"}</h2></div><div className="playerCount"><Users size={16}/>{players.filter(p=>p.is_active !== false).length}/{room?.min_players || 2}</div></div>
      <div className="players">{players.map(p=><div className={`playerChip ${p.is_active===false?"exited":""} ${p.player_id===room?.current_player_id?"active":""}`} key={p.id}><span className="avatar">{p.name.slice(0,1).toUpperCase()}</span><div><b>{p.name}{p.player_id===playerId?" (You)":""}</b><small>{p.is_active===false?"EXITED":p.is_ready?"Board locked":room?.status==="playing"?"Playing":"Choosing numbers"}</small></div>{p.player_id===room?.host_player_id&&<span className="host"><Crown size={12}/></span>}</div>)}</div>
      {me?.is_active===false&&<div className="panel rejoinPanel"><b>You are currently marked EXITED</b><p>Rejoin with this room code if your seat is still available.</p><button className="primary" onClick={()=>run(joinRoom)} disabled={busy}>↻ Rejoin room</button></div>}

      {me?.is_active!==false&&room?.status==="waiting" && <div className="panel boardPanel"><div className="sectionTitle"><div><h3>Your 5×5 board</h3><p>Khali box par tap karo — numbers 1 se 25 tak khud aayenge.</p></div><span className="progress">{board.filter(Boolean).length}/25</span></div><div className="board editBoard">{board.map((v,i)=><button type="button" key={i} disabled={!!me?.is_ready||!!v} onClick={()=>fillCell(i)} className={v?"filled":""}>{v||"＋"}</button>)}</div>{!me?.is_ready?<><button className="secondary full undoButton" disabled={busy||!board.some(Boolean)} onClick={undoLastNumber}>↶ Undo last number</button><button className="primary full" disabled={busy||!validBoard(board)} onClick={()=>run(saveBoard)}>Lock my board</button></>:<div className="success">✓ BOARD READY · Waiting for the other players</div>}{isHost&&<div className="hostStart"><p>Starts when {room.min_players||2} players have joined and locked boards.</p><button className="primary full" disabled={busy||players.filter(p=>p.is_active!==false).length<(room.min_players||2)||players.filter(p=>p.is_active!==false).some(p=>!p.is_ready)} onClick={()=>run(startGame)}>Start game · {players.filter(p=>p.is_active!==false).length}/{room.min_players||2}</button></div>}</div>}

      {me?.is_active!==false&&room?.status==="playing" && <div className="playLayout"><div className="turnBanner"><span className="turnPulse"/><span>{myTurn?"YOUR TURN":`${currentTurn?.name||"Player"}'S TURN`}</span><b>{myTurn?"Pick a number from your grid":"Waiting for player to pick"}</b></div><div className="panel boardPanel playBoardPanel"><div className="sectionTitle"><div><h3>Your board</h3><p>Tap an unmarked number when it’s your turn.</p></div><span className="progress">{lines}/5 lines</span></div><div className="bingoLetters">{bingoLetters.map((letter,i)=><span key={letter} className={i<Math.min(lines,5)?"earned":""}>{i<Math.min(lines,5)?letter:"·"}</span>)}</div><div className="boardWrap"><div className="board displayBoard">{me?.board?.map((n,i)=><button type="button" key={i} disabled={!myTurn||called.has(Number(n))||pendingNumber!==null} onClick={()=>run(()=>chooseNumber(Number(n)))} className={called.has(Number(n))?"marked":""}>{n}</button>)}</div><svg className="lineOverlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{completedLines.map((g,i)=>{const coords=g.type==="row"?[2,10+g.index*20,98,10+g.index*20]:g.type==="col"?[10+g.index*20,2,10+g.index*20,98]:g.index===0?[2,2,98,98]:[98,2,2,98];return <line key={i} x1={coords[0]} y1={coords[1]} x2={coords[2]} y2={coords[3]}/>})}</svg></div><div className="lineMeter">{Array.from({length:5},(_,i)=><span key={i} className={i<lines?"done":""}/>)}</div><div className="calledStrip"><b>Called</b>{moves.slice(-10).map(m=><span key={m.id}>{m.number}</span>)}</div></div>
        <div className="panel chatPanel"><div className="chatHeader"><div><h3>Room chat <span className="chatLiveDot"/></h3><p>Messages & reactions for everyone</p><div className="quickReactions">{reactionChoices.map(emoji=><button type="button" key={emoji} onClick={()=>run(()=>sendRoomReaction(emoji))} disabled={reactionBusy}>{emoji}</button>)}</div></div><span className="chatCount"><Users size={13}/>{players.filter(p=>p.is_active!==false).length} active</span></div><div className="chatMessages">{chatMessages.length?chatMessages.slice(-12).map(msg=>{return <div className={`chatMessage ${msg.player_id===playerId?"mine":""}`} key={msg.id}><div className="chatMeta"><b>{msg.player_name}</b><small>{new Date(msg.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</small></div><div className="chatBubble">{msg.message}</div></div>}) : <div className="chatEmpty"><span>💬</span><b>No messages yet</b><small>Say hello to your fellow players!</small></div>}</div><form className="chatComposer" onSubmit={e=>{e.preventDefault();run(sendChat);}}><input value={chatText} onChange={e=>setChatText(e.target.value)} placeholder="Type a message..." maxLength={300} disabled={room?.status==="finished"}/><button type="submit" className="sendButton" disabled={busy||!chatText.trim()||room?.status==="finished"}>Send</button></form></div></div>}

      {room?.status==="finished"&&<div className="panel winnerPanel"><Trophy size={44}/><h2>🏆 {(winner?.name||"A PLAYER").toUpperCase()} WINS!</h2><div className="winnerBingo">BINGO</div><p>Completed five Bingo lines.</p><button className="primary rematchButton" disabled={busy||!isHost} onClick={()=>run(resetGame)}>↻ Reset game</button>{!isHost&&<p className="rematchHint">Waiting for {players.find(p=>p.player_id===room.host_player_id)?.name||"host"} to open a fresh round.</p>}</div>}
      {room?.status!=="playing"&&<div className="panel chatPanel lobbyChat"><div className="chatHeader"><div><h3>Room chat <span className="chatLiveDot"/></h3><p>Messages & reactions for everyone</p><div className="quickReactions">{reactionChoices.map(emoji=><button type="button" key={emoji} onClick={()=>run(()=>sendRoomReaction(emoji))} disabled={reactionBusy}>{emoji}</button>)}</div></div></div><div className="chatMessages">{chatMessages.slice(-8).map(msg=>{return <div className="chatMessage" key={msg.id}><div className="chatMeta"><b>{msg.player_name}</b></div><div className="chatBubble">{msg.message}</div></div>})}</div><form className="chatComposer" onSubmit={e=>{e.preventDefault();run(sendChat);}}><input value={chatText} onChange={e=>setChatText(e.target.value)} placeholder="Type a message..." maxLength={300}/><button className="sendButton" disabled={busy||!chatText.trim()}>Send</button></form></div>}
    </section>}
    {(error||notice)&&<div className={`statusToast ${error?"error":"success"}`} role="status"><span className="statusToastIcon">{error?"!":"✓"}</span><span>{error||notice}</span><button aria-label="Dismiss notification" onClick={()=>{setError("");setNotice("");}}>×</button></div>}
    <footer>MADE WITH ♡ BY <strong>SHUBHAM KUMAR PANDEY</strong></footer>
  </main>;
}
