import React from "react";
import { Home, Copy, RefreshCw, LogOut, Hourglass, Users, Undo2, Lock, Send, Trophy, Play, Smile } from "lucide-react";
import { WhatsAppIcon, SeatAvatar, EmptySeat, BingoBalls } from "./chrome.jsx";
import { exitedPlayers } from "../game.js";

// Where each completed line is drawn on the 100x100 overlay.
function segmentFor(group) {
  const id = group.id;
  if (id.startsWith("row-")) {
    const y = 10 + Number(id.slice(4)) * 20;
    return [2, y, 98, y];
  }
  if (id.startsWith("col-")) {
    const x = 10 + Number(id.slice(4)) * 20;
    return [x, 2, x, 98];
  }
  return id === "diag-main" ? [2, 2, 98, 98] : [98, 2, 2, 98];
}

const REACTIONS = ["👍", "❤️", "😂", "🔥", "👏", "🎉"];

export function RoomView({
  room, me, isHost, seats, exited, activeCount, capacity,
  board, locked, called, lineGroups, lastCalled,
  myTurn, currentName, allLocked, pendingNumber, busy, winnerName, hostName,
  statusHint, draftComplete, draftCount, actions, chat, reactions,
}) {
  const status = room.status;
  const playing = status === "playing";
  const finished = status === "finished";
  const isLobby = !playing && !finished;
  const headingEyebrow = isLobby ? "WAITING LOBBY" : playing ? "GAME IN PROGRESS" : "GAME OVER";
  const seated = Boolean(me && me.is_active !== false);
  const earned = Math.min(lineGroups.length, 5);
  const currentId = room.current_player_id;
  const showTurn = playing || finished || !seated;

  return (
    <section className="room" aria-label={`Room ${room.code}`}>
      <div className={`roomGrid${showTurn ? "" : " noTurn"}`}>
        {/* ---- Room card ------------------------------------------------ */}
        <section className="roomCard area-card">
          <div className="roomInfo">
            <span className="roomLabel"><Home size={15} /> ROOM</span>
            <span className="roomCode" aria-label={`Room code ${room.code.split("").join(" ")}`}>{room.code}</span>
          </div>
          <button type="button" className="copyBtn" onClick={actions.copy} aria-label="Copy room code">
            <Copy size={20} />
            <span>Copy</span>
          </button>
        </section>

        <button type="button" className="shareBtn area-share" onClick={actions.share}>
          <span className="sparkRay" aria-hidden="true" />
          <WhatsAppIcon size={24} />
          <span>Share on WhatsApp</span>
          <svg className="shareIcon" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="18" cy="5" r="3" fill="currentColor" />
            <circle cx="6" cy="12" r="3" fill="currentColor" />
            <circle cx="18" cy="19" r="3" fill="currentColor" />
            <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>

        <div className="actionRow area-actions">
          <button
            type="button"
            className="resetBtn"
            onClick={actions.reset}
            disabled={!isHost || busy}
            title={isHost ? "Reset the room to the lobby" : "Only the host can reset"}
          >
            {isHost ? <RefreshCw size={18} /> : <Lock size={16} />}
            <span>{isHost ? "Reset Game" : "Host only"}</span>
          </button>
          <button type="button" className="exitBtn" onClick={actions.exit} disabled={busy}>
            <LogOut size={18} />
            <span>Exit Room</span>
          </button>
        </div>

        {/* ---- Seats / lobby ------------------------------------------- */}
        <section className="panel seatsPanel area-seats" aria-labelledby="seatsHeading">
          <header className="panelHeading">
            <span className="rule" />
            <Hourglass size={18} className="headingIcon" />
            <h2 id="seatsHeading">{headingEyebrow}</h2>
            <span className="rule" />
          </header>
          <div className="seatBar">
            <div className="seatCount" aria-live="polite">
              <Users size={18} />
              <span><b>{activeCount}</b> / {capacity} PLAYERS</span>
            </div>
            <div className="seatRow" role="list" style={{ "--cap": capacity }}>
              {seats.map((p, i) => (
                <div role="listitem" key={p ? p.player_id : `open-${i}`}>
                  {p ? (
                    <SeatAvatar
                      player={p}
                      isHost={p.player_id === room.host_player_id}
                      isMe={p.player_id === me?.player_id}
                      isTurn={playing && p.player_id === currentId}
                      state="online"
                    />
                  ) : <EmptySeat />}
                </div>
              ))}
            </div>
          </div>
          {exited.length > 0 && (
            <p className="exitedNote">
              Left the game: {exited.map(p => p.name).join(", ")}. Their seat can be taken by a new player.
            </p>
          )}
          <p className="statusHint">{statusHint}</p>
        </section>

        {/* ---- Rejoin (you are not seated) ----------------------------- */}
        {!seated && !finished && (
          <section className="panel notice area-turn" role="alert">
            <b>You are not seated in this room</b>
            <p>Your connection dropped or you left. Rejoin with the same code if a seat is open.</p>
            <button type="button" className="primaryBtn" onClick={actions.rejoin} disabled={busy}>
              <RefreshCw size={16} /> Rejoin room
            </button>
          </section>
        )}

        {/* ---- Turn / winner ------------------------------------------- */}
        {seated && playing && (
          <div className={`turnBanner area-turn ${myTurn ? "mine" : ""}`} role="status">
            <span className="turnDot" aria-hidden="true" />
            <div>
              <b>{myTurn ? "YOUR TURN" : `${(currentName || "PLAYER").toUpperCase()}'S TURN`}</b>
              <span>{myTurn ? "Tap a number on your board" : "Waiting for them to pick a number"}</span>
            </div>
          </div>
        )}
        {finished && (
          <section className="panel winnerPanel area-turn" aria-live="polite">
            <Trophy size={40} className="trophy" />
            <h2>{(winnerName || "A player").toUpperCase()} WINS!</h2>
            <div className="winnerBingo" aria-label="Bingo">BINGO</div>
            <p>Completed five lines first.</p>
            {isHost ? (
              <button type="button" className="primaryBtn" onClick={actions.reset} disabled={busy}>
                <RefreshCw size={16} /> Start a new round
              </button>
            ) : (
              <p className="muted">Waiting for {hostName || "the host"} to start a new round.</p>
            )}
          </section>
        )}

        {/* ---- Board --------------------------------------------------- */}
        <section className="panel boardPanel area-board" aria-labelledby="boardHeading">
          <BingoBalls earned={playing || finished ? earned : 5} dimmed={isLobby && !seated} />
          <header className="boardHeading">
            <h3 id="boardHeading">{isLobby ? (locked ? "Your board is locked" : "Your 5×5 board") : playing ? "Your board" : "Final board"}</h3>
            {isLobby && !locked && <span className="progressPill">{draftCount}/25</span>}
            {playing && <span className="progressPill">{earned}/5 lines</span>}
          </header>

          {isLobby && !locked && (
            <p className="boardHint">Khali box par tap karo, numbers 1 se 25 tak khud aayenge.</p>
          )}
          {isLobby && locked && <p className="boardHint">Board locked. Waiting for the other players.</p>}
          {playing && <p className="boardHint">{myTurn ? "Tap an uncalled number on your board." : "Numbers you can tap will light up on your turn."}</p>}

          <div className="grid" aria-label="Bingo board">
            {board.map((v, i) => {
              const n = Number(v);
              const hasValue = Boolean(v);
              if (isLobby) {
                return (
                  <button
                    type="button"
                   
                    key={i}
                    className={`cell ${hasValue ? "filled" : "open"}`}
                    disabled={locked || hasValue || !seated || busy}
                    onClick={() => actions.fill(i)}
                    aria-label={hasValue ? `Cell ${i + 1}: ${v}` : `Empty cell ${i + 1}`}
                  >
                    {hasValue ? v : "+"}
                  </button>
                );
              }
              const isCalled = called.has(n);
              const canPick = playing && myTurn && !isCalled && pendingNumber === null;
              return (
                <button
                  type="button"
                 
                  key={i}
                  className={`cell ${isCalled ? "called" : ""} ${canPick ? "pickable" : ""}`}
                  disabled={!canPick}
                  onClick={() => actions.pick(n)}
                  aria-label={isCalled ? `${n}, called` : `${n}`}
                >
                  {n}
                </button>
              );
            })}
            {(playing || finished) && (
              <svg className="lineOverlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                {lineGroups.map(g => {
                  const [x1, y1, x2, y2] = segmentFor(g);
                  return <line key={g.id} x1={x1} y1={y1} x2={x2} y2={y2} />;
                })}
              </svg>
            )}
          </div>

          {isLobby && !locked && (
            <div className="boardActions">
              <button type="button" className="ghostBtn" onClick={actions.undo} disabled={busy || draftCount === 0}>
                <Undo2 size={16} /> Undo last
              </button>
              <button type="button" className="primaryBtn wide" onClick={actions.lock} disabled={busy || !draftComplete || !seated}>
                <Lock size={16} /> Lock my board
              </button>
            </div>
          )}
          {isLobby && locked && <div className="lockedPill">✓ BOARD READY · waiting for others</div>}

          {isLobby && isHost && (
            <div className="startBox">
              <button type="button" className="startBtn" onClick={actions.start} disabled={busy || !allLocked || activeCount < capacity}>
                <Play size={16} /> Start game · {activeCount}/{capacity}
              </button>
            </div>
          )}

          {playing && (
            <>
              <div className="lineMeter" aria-hidden="true">
                {Array.from({ length: 5 }, (_, i) => <span key={i} className={i < earned ? "done" : ""} />)}
              </div>
              <div className="calledStrip">
                <b>Called</b>
                {lastCalled.length === 0 && <small>No numbers yet</small>}
                {lastCalled.map(n => <span key={n}>{n}</span>)}
              </div>
            </>
          )}
        </section>

        {/* ---- Chat & reactions ---------------------------------------- */}
        <section className="panel chatPanel area-chat" aria-labelledby="chatHeading">
          <header className="chatHeader">
            <div>
              <h3 id="chatHeading">Room chat <span className="liveDot" aria-hidden="true" /></h3>
              <p>Messages & reactions for everyone</p>
            </div>
            <span className="chatCount"><Users size={13} /> {activeCount} active</span>
          </header>
          <div className="reactions" role="group" aria-label="Send a reaction">
            <Smile size={15} aria-hidden="true" />
            {REACTIONS.map(emoji => (
              <button
                type="button"
                key={emoji}
                onClick={() => reactions.send(emoji)}
                disabled={reactions.busy}
                aria-label={`Send ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
          <div className="messages" role="log" aria-live="polite" aria-relevant="additions">
            {chat.messages.length === 0 && (
              <div className="emptyChat"><span>💬</span><b>No messages yet</b><small>Say hello to your fellow players!</small></div>
            )}
            {chat.messages.map(msg => (
              <div className={`msg ${msg.player_id === me?.player_id ? "mine" : ""}`} key={msg.id}>
                <div className="msgMeta">
                  <b>{msg.player_name}</b>
                  <small>{new Date(msg.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
                </div>
                <div className="bubble">{msg.message}</div>
              </div>
            ))}
          </div>
          <form
            className="composer"
            onSubmit={e => { e.preventDefault(); chat.send(); }}
          >
            <input
              value={chat.text}
              onChange={e => chat.setText(e.target.value)}
              placeholder="Type a message..."
              maxLength={300}
              aria-label="Message"
              disabled={finished}
            />
            <button type="submit" className="sendBtn" disabled={busy || !chat.text.trim() || finished} aria-label="Send message">
              <Send size={16} /> <span>Send</span>
            </button>
          </form>
        </section>
      </div>
    </section>
  );
}
