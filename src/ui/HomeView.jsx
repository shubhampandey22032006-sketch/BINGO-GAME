import React from "react";
import { Plus, ArrowRight, Users } from "lucide-react";
import { ROOM_SIZES, MAX_NAME } from "../game.js";

export function HomeView({
  name, onName, capacity, onCapacity, joinCode, onJoinCode,
  busy, inviteCode, onCreate, onJoin,
}) {
  const sizeLabel = n => (n === 2 ? "Quick" : n === 5 ? "Full room" : "Players");
  return (
    <section className="home">
      <p className="eyebrow">✦ PLAY TOGETHER, LIVE</p>
      <h2 className="homeTitle">Ready to call<br /><em>BINGO?</em></h2>
      <p className="homeLead">Create a room, invite your friends and be the first to complete five lines.</p>

      <form
        className="panel homePanel"
        onSubmit={e => { e.preventDefault(); onCreate(); }}
        noValidate
      >
        <label htmlFor="playerName">Your player name</label>
        <input
          id="playerName"
          value={name}
          onChange={e => onName(e.target.value)}
          placeholder="Enter your name"
          maxLength={MAX_NAME}
          autoComplete="nickname"
        />

        <fieldset className="sizeField">
          <legend><Users size={13} /> Seats in this room</legend>
          <div className="sizeOptions" role="radiogroup" aria-label="Seats in this room">
            {ROOM_SIZES.map(n => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={capacity === n}
                className={capacity === n ? "selected" : ""}
                onClick={() => onCapacity(n)}
              >
                <span className="sizeNumber">{n}</span>
                <small>{sizeLabel(n)}</small>
              </button>
            ))}
          </div>
        </fieldset>

        <button type="submit" className="primaryBtn wide createBtn" disabled={busy}>
          <Plus size={18} /> Create new room
        </button>

        <div className="orRule"><span /> OR JOIN A ROOM <span /></div>
        {inviteCode && (
          <p className="inviteNote">Invite link detected. Enter your name, then join room {inviteCode}.</p>
        )}
        <div className="joinRow">
          <input
            value={joinCode}
            onChange={e => onJoinCode(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); onJoin(); } }}
            placeholder="ROOM CODE"
            maxLength={6}
            aria-label="Room code"
            autoCapitalize="characters"
            spellCheck={false}
          />
          <button type="button" className="joinBtn" disabled={busy} onClick={onJoin}>
            Join <ArrowRight size={16} />
          </button>
        </div>
      </form>

      <ul className="features" aria-label="Highlights">
        <li>Custom number boards</li>
        <li>Live multiplayer</li>
        <li>Instant reactions</li>
      </ul>
    </section>
  );
}
