import React, { useEffect, useMemo, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Copy, Users, Trophy, ArrowLeft, RefreshCw } from "lucide-react";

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
  const [showEmoji, setShowEmoji] = useState(false);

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

  async function refresh(code = roomCode) {
    if (!supabase || !code) return;
    const { data: r, error: re } = await supabase.from("bingo_rooms").select("*").eq("code", code).maybeSingle();
    if (re) throw re;
    if (!r) return;
    setRoom(r);
    const [{data:p,error:pe},{data:m,error:me2},{data:c,error:ce}] = await Promise.all([
      supabase.from("bingo_players").select("*").eq("room_id",r.id).order("joined_at"),
      supabase.from("bingo_moves").select("*").eq("room_id",r.id).order("turn_no"),
      supabase.from("bingo_chat").select("*").eq("room_id",r.id).order("created_at").limit(100)
    ]);
    if (pe) throw pe; if (me2) throw me2; if (ce) throw ce;
    setPlayers(p || []); setMoves(m || []); setChatMessages(c || []);
    const mine = (p || []).find(x=>x.player_id===playerId);
    if (mine?.board) setBoard(mine.board.map(String));
    setScreen("room");
  }

  useEffect(() => {
    if (!room?.id || !supabase) return;
    const channel = supabase.channel("bingo-room-" + room.id)
      .on("postgres_changes",{event:"*",schema:"public",table:"bingo_rooms",filter:`id=eq.${room.id}`},()=>refresh(room.code))
      .on("postgres_changes",{event:"*",schema:"public",table:"bingo_players",filter:`room_id=eq.${room.id}`},()=>refresh(room.code))
      .on("postgres_changes",{event:"*",schema:"public",table:"bingo_moves",filter:`room_id=eq.${room.id}`},()=>refresh(room.code))
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"bingo_chat",filter:`room_id=eq.${room.id}`},(payload)=>setChatMessages(old=>[...old.filter(x=>x.id!==payload.new.id),payload.new].slice(-100)))
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [room?.id]);

  async function run(fn) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch(e) { setError(e.message || "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function createRoom() {
    if (!supabase) throw new Error("Supabase is not configured. Add your project URL and anon key in .env first.");
    if (!name.trim()) throw new Error("Enter your name first.");
    localStorage.setItem("bingo_name",name.trim());
    let code = makeCode();
    let {data:r,error:e} = await supabase.from("bingo_rooms").insert({code,host_player_id:playerId,status:"waiting",current_player_id:null}).select().single();
    if (e) throw e;
    const {error:pe} = await supabase.from("bingo_players").insert({room_id:r.id,player_id:playerId,name:name.trim(),board:emptyBoard(),is_ready:false});
    if (pe) throw pe;
    setRoomCode(code); await refresh(code);
  }

  async function joinRoom() {
    if (!supabase) throw new Error("Supabase is not configured. Add your project URL and anon key in .env first.");
    if (!name.trim() || !roomCode.trim()) throw new Error("Enter your name and room code.");
    localStorage.setItem("bingo_name",name.trim());
    const {data:r,error:e} = await supabase.from("bingo_rooms").select("*").eq("code",roomCode.trim().toUpperCase()).maybeSingle();
    if (e) throw e; if (!r) throw new Error("Room not found.");
    const {data:existing} = await supabase.from("bingo_players").select("*").eq("room_id",r.id).eq("player_id",playerId).maybeSingle();
    if (!existing) {
      const {data:all,error:ae} = await supabase.from("bingo_players").select("id").eq("room_id",r.id);
      if (ae) throw ae; if ((all||[]).length >= 5) throw new Error("This room is full (maximum 5 players).");
      if (r.status !== "waiting") throw new Error("This game has already started.");
      const {error:pe} = await supabase.from("bingo_players").insert({room_id:r.id,player_id:playerId,name:name.trim(),board:emptyBoard(),is_ready:false});
      if (pe) throw pe;
    }
    await refresh(r.code);
  }

  async function saveBoard() {
    if (!validBoard(board)) throw new Error("Use every number from 1 to 25 exactly once.");
    const {error:e} = await supabase.from("bingo_players").update({board:board.map(Number),is_ready:true}).eq("room_id",room.id).eq("player_id",playerId);
    if (e) throw e;
    setNotice("Your board is locked and ready!");
    await refresh(room.code);
  }

  async function startGame() {
    if (players.length < 2) throw new Error("At least 2 players are required.");
    if (players.some(p=>!p.is_ready)) throw new Error("Every player must lock their board first.");
    const {data,error:e} = await supabase.rpc("bingo_start_game",{p_room_id:room.id});
    if (e) throw e;
    setNotice("Game started!");
    await refresh(room.code);
  }

  async function chooseNumber(n) {
    if (!myTurn) throw new Error("It's not your turn.");
    const {data,error:e} = await supabase.rpc("bingo_choose_number",{p_room_id:room.id,p_player_id:playerId,p_number:n});
    if (e) throw e;
    if (data?.error) throw new Error(data.error);
    await refresh(room.code);
  }

  async function sendChat(messageOverride) {
    const message = (typeof messageOverride === "string" ? messageOverride : chatText).trim();
    if (!message || !room || !me) return;
    const {error:e} = await supabase.from("bingo_chat").insert({
      room_id: room.id, player_id: playerId, player_name: me.name, message
    });
    if (e) throw e;
    if (typeof messageOverride !== "string") setChatText("");
    setShowEmoji(false);
  }

  function fillCell(i) {
    if (me?.is_ready || room?.status !== "waiting" || board[i]) return;
    const used = new Set(board.filter(Boolean).map(Number));
    let next = 1;
    while (used.has(next) && next <= 25) next++;
    if (next <= 25) setBoard(old=>old.map((x,j)=>j===i?String(next):x));
  }

  function undoLastNumber() {
    if (me?.is_ready || room?.status !== "waiting") return;
    const last = Math.max(0,...board.map(Number));
    if (last) setBoard(old=>old.map(v=>Number(v)===last?"":v));
  }

  const isHost = room?.host_player_id === playerId;
  const winner = room?.winner_player_id ? players.find(p=>p.player_id===room.winner_player_id) : null;

  return <main className="app">
    <header><div className="brand"><span className="brandIcon">B</span><div><b>BINGO ARENA</b><small>5 players · 1–25 · Live multiplayer</small></div></div><span className="online"><i/> LIVE ROOM GAME</span></header>
    {screen==="home" ? <section className="hero">
      <div className="eyebrow">✦ PLAY TOGETHER, LIVE</div><h1>Ready to call<br/><em>BINGO?</em></h1>
      <p>Create a room, invite your friends and compete to complete five lines first.</p>
      <div className="panel homePanel">
        <label>Your player name</label><input value={name} onChange={e=>setName(e.target.value)} placeholder="Enter your name" maxLength={20}/>
        <button className="primary" disabled={busy} onClick={()=>run(createRoom)}>＋ Create new room</button>
        <div className="or"><span/> OR JOIN A ROOM <span/></div>
        <div className="joinRow"><input value={roomCode} onChange={e=>setRoomCode(e.target.value.toUpperCase())} placeholder="ROOM CODE" maxLength={6}/><button disabled={busy} onClick={()=>run(joinRoom)}>Join</button></div>
      </div>
      <div className="features"><span>✓ Custom number boards</span><span>✓ Turn-based picks</span><span>✓ Automatic line count</span></div>
    </section> : <section className="game">
      <div className="gameTop"><button className="back" onClick={()=>{setScreen("home");setRoom(null);setError("");}}> <ArrowLeft size={16}/> Home</button><div className="roomTag">ROOM <b>{room?.code}</b><button title="Copy room code" onClick={()=>navigator.clipboard?.writeText(room?.code||"")}><Copy size={14}/></button></div></div>
      <div className="gameHeading"><div><div className="eyebrow">{room?.status==="waiting"?"WAITING LOBBY":room?.status==="playing"?"GAME IN PROGRESS":"GAME FINISHED"}</div><h2>{room?.status==="waiting"?"Set your board":room?.status==="playing"?"Your move. Make it count.":"Game over!"}</h2></div><div className="playerCount"><Users size={16}/>{players.length}/5</div></div>
      <div className="players">{players.map((p,i)=><div className={`playerChip ${p.player_id===room?.current_player_id?"active":""}`} key={p.id}><span className="avatar">{p.name.slice(0,1).toUpperCase()}</span><div><b>{p.name}{p.player_id===playerId?" (You)":""}</b><small>{p.is_ready?"Board locked":room?.status==="playing"?"Playing":"Choosing numbers"}</small></div>{p.player_id===room?.host_player_id&&<span className="host">HOST</span>}</div>)}</div>

      {room?.status==="waiting" && <div className="panel boardPanel"><div className="sectionTitle"><div><h3>Your 5×5 board</h3><p>Khali box par tap karo — numbers 1 se 25 tak khud aayenge.</p></div><span className="progress">{board.filter(Boolean).length}/25</span></div><div className="board editBoard">{board.map((v,i)=><button type="button" key={i} aria-label={`Cell ${i+1}${v?`, number ${v}`:""}`} disabled={!!me?.is_ready || !!v} onClick={()=>fillCell(i)} className={v?"filled":""}>{v||"＋"}</button>)}</div>{!me?.is_ready?<><button className="secondary full undoButton" disabled={busy||!board.some(Boolean)} onClick={undoLastNumber}>↶ Undo last number</button><button className="primary full" disabled={busy || !validBoard(board)} onClick={()=>run(saveBoard)}>Lock my board</button></>:<div className="success">✓ Your board is locked. Waiting for everyone.</div>}{isHost&&<button className="secondary full" disabled={busy||players.length<2||players.some(p=>!p.is_ready)} onClick={()=>run(startGame)}>Start game</button>}</div>}

      {room?.status==="playing" && <div className="playLayout"><div className="panel boardPanel"><div className="sectionTitle"><div><h3>Your board</h3><p>{myTurn?"Apne grid ke kisi bhi uncalled number par tap karo.":"Dusre player ki turn hai — wait karo."}</p></div><span className="progress">{lines}/5 lines</span></div><div className="bingoLetters">{bingoLetters.map((letter,i)=><span key={letter} className={i<Math.min(lines,5)?"earned":""}>{i<Math.min(lines,5)?letter:"·"}</span>)}</div><div className="boardWrap"><div className="board displayBoard">{me?.board?.map((n,i)=><button type="button" key={i} disabled={!myTurn||called.has(Number(n))||busy} onClick={()=>run(()=>chooseNumber(Number(n)))} className={called.has(Number(n))?"marked":""}>{n}</button>)}</div><svg className="lineOverlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{completedLines.map((g,i)=>{const coords=g.type==="row"?[2,10+g.index*20,98,10+g.index*20]:g.type==="col"?[10+g.index*20,2,10+g.index*20,98]:g.index===0?[2,2,98,98]:[98,2,2,98];return <line key={i} x1={coords[0]} y1={coords[1]} x2={coords[2]} y2={coords[3]}/>})}</svg></div><div className="lineMeter">{Array.from({length:5},(_,i)=><span key={i} className={i<lines?"done":""}/>)}</div></div>
        <div className="panel turnPanel"><div className="turnLabel">CURRENT TURN</div><h3>{currentTurn?.name||"Waiting..."}</h3><p>{myTurn?"Tap a number on your own board. It will be marked on everyone's board.":`Waiting for ${currentTurn?.name||"the next player"} to choose.`}</p><div className="turnHint">{myTurn?"YOUR TURN — PICK FROM YOUR GRID":"NOT YOUR TURN"}</div><div className="calledList liveCalled">{moves.length?moves.map(m=><span key={m.id}>{m.number}</span>):<p>No numbers called yet.</p>}</div></div></div>}

      {room?.status==="finished"&&<div className="panel winnerPanel"><Trophy size={44}/><h2>🏆 {(winner?.name||"A PLAYER").toUpperCase()} WINS!</h2><div className="winnerBingo">BINGO</div><p>Completed five Bingo lines.</p><button className="secondary" onClick={()=>refresh(room.code)}><RefreshCw size={15}/> Refresh room</button></div>}
      <div className="panel chatPanel">
        <div className="chatHeader"><div><h3>Room chat <span className="chatLiveDot"></span></h3><p>Chat with everyone in this room</p></div><span className="chatCount"><Users size={13}/>{players.length} online</span></div>
        <div className="chatMessages">
          {chatMessages.length ? chatMessages.map(msg=><div className={`chatMessage ${msg.player_id===playerId?"mine":""}`} key={msg.id}>
            <div className="chatMeta"><b>{msg.player_name}{msg.player_id===playerId?" (You)":""}</b><small>{new Date(msg.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</small></div>
            <div className="chatBubble">{msg.message}</div>
          </div>) : <div className="chatEmpty"><span>💬</span><b>No messages yet</b><small>Say hello to your fellow players!</small></div>}
        </div>
        {showEmoji&&<div className="emojiTray">{["😀","😂","🤣","😍","🥳","😎","🔥","❤️","👍","👏","🎉","💯","😮","🤔","😭","🙌"].map(e=><button key={e} disabled={busy||room?.status==="finished"} onClick={()=>run(()=>sendChat(e))}>{e}</button>)}</div>}
        <form className="chatComposer" onSubmit={e=>{e.preventDefault();run(sendChat);}}>
          <button type="button" className="emojiButton" aria-label="Choose emoji" onClick={()=>setShowEmoji(v=>!v)}>😊</button>
          <input value={chatText} onChange={e=>setChatText(e.target.value)} placeholder="Type a message..." maxLength={300} disabled={room?.status==="finished"}/>
          <button type="submit" className="sendButton" disabled={busy||!chatText.trim()||room?.status==="finished"}>Send</button>
        </form>
      </div>
      <div className="panel history"><h3>Called numbers <small>{moves.length}/25</small></h3><div className="calledList">{moves.length?moves.map(m=><span key={m.id}>{m.number}</span>):<p>No numbers called yet.</p>}</div></div>
    </section>}
    {(error||notice)&&<div className={`toast ${error?"error":""}`}>{error||notice}<button onClick={()=>{setError("");setNotice("");}}>×</button></div>}
    <footer> BINGO ARENA <span>·</span> Built to play together</footer>
  </main>;
}
