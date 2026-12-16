import React, { useEffect, useRef } from "react";
import { Crown, Volume2, VolumeX, X, Check, AlertTriangle } from "lucide-react";
import { initialsOf, avatarTone } from "../game.js";

export function Header({ soundOn, onToggleSound }) {
  return (
    <header className="siteHeader">
      <div className="brand" aria-hidden="true">
        <Crown className="brandCrown" size={22} strokeWidth={2.4} />
        <span className="brandLetter">B</span>
        <i className="brandSpark">✦</i>
      </div>
      <h1 className="headerTitle">
        <span className="titleBingo">BINGO</span>
        <span className="titleArena">ARENA</span>
      </h1>
      <div className="headerRight">
        <button
          type="button"
          className={`soundToggle${soundOn ? "" : " muted"}`}
          onClick={onToggleSound}
          aria-pressed={soundOn}
          aria-label={soundOn ? "Turn game sounds off" : "Turn game sounds on"}
          title={soundOn ? "Sound on" : "Sound off"}
        >
          {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
        <span className="liveBadge" role="status"><i /> LIVE <SignalBars /></span>
      </div>
    </header>
  );
}

function SignalBars() {
  return (
    <svg className="signalBars" width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">
      <rect x="0" y="8" width="3" height="4" rx="1" />
      <rect x="5" y="5" width="3" height="7" rx="1" />
      <rect x="10" y="0" width="3" height="12" rx="1" />
    </svg>
  );
}

export function Footer() {
  return (
    <footer className="siteFooter">
      <span className="footRule" />
      <span>MADE WITH <b className="heart">♥</b> BY <strong>SHUBHAM KUMAR PANDEY</strong></span>
      <span className="footRule" />
    </footer>
  );
}

export function WhatsAppIcon({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2.6a9.4 9.4 0 0 0-8.1 14.2L2.7 21.3l4.7-1.2A9.4 9.4 0 1 0 12 2.6Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
      <path d="M8.8 7.8c.2-.4.4-.4.7-.4h.5c.2 0 .4 0 .5.4l.7 1.7c.1.2 0 .4-.1.6l-.4.5c.5 1 1.3 1.8 2.3 2.3l.5-.4c.2-.2.4-.2.6-.1l1.6.8c.2.1.3.2.3.5 0 .5-.3 1.1-.8 1.4-.5.3-1.2.4-2.2 0-1.7-.7-3.4-2.4-4.2-4.1-.4-.9-.5-1.7-.1-2.2Z" fill="currentColor" />
    </svg>
  );
}

export function Toast({ toast, onDismiss }) {
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(onDismiss, toast.kind === "error" ? 6000 : 4000);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);
  if (!toast) return null;
  return (
    <div className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"} key={toast.id}>
      <span className="toastIcon">{toast.kind === "error" ? <AlertTriangle size={15} /> : <Check size={15} />}</span>
      <span className="toastText">{toast.text}</span>
      <button type="button" className="toastClose" aria-label="Dismiss" onClick={onDismiss}><X size={15} /></button>
    </div>
  );
}

export function ConfirmDialog({ dialog, onCancel, onConfirm }) {
  const confirmRef = useRef(null);
  useEffect(() => {
    if (!dialog) return undefined;
    confirmRef.current?.focus();
    const onKey = e => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, onCancel]);
  if (!dialog) return null;
  return (
    <div className="modalBackdrop" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
        <h2 id="modalTitle">{dialog.title}</h2>
        <p>{dialog.body}</p>
        <div className="modalActions">
          <button type="button" className="ghostBtn" onClick={onCancel}>Cancel</button>
          <button
            type="button"
            ref={confirmRef}
            className={dialog.danger ? "dangerBtn" : "primaryBtn"}
            onClick={onConfirm}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReactionLayer({ reactions, onDone }) {
  return (
    <div className="reactionLayer" aria-live="polite" aria-label="Live reactions">
      {reactions.map((r, i) => (
        <div key={r.id} className={`reaction r${i % 5}`} onAnimationEnd={() => onDone(r.id)}>
          <span>{r.emoji}</span>
          <small>{r.playerName}</small>
        </div>
      ))}
    </div>
  );
}

// A seated player. Host gets a crown and HOST tag, active players get ONLINE.
export function SeatAvatar({ player, isHost, isMe, isTurn, state }) {
  const tone = avatarTone(player.player_id);
  const label = state === "exited" ? "EXITED" : isHost ? "HOST" : "ONLINE";
  return (
    <div
      className={`seat ${state === "exited" ? "exited" : ""} ${isTurn ? "turn" : ""}`}
      title={`${player.name}${isMe ? " (you)" : ""}`}
    >
      <div className={`seatRing tone${tone} ${isHost ? "isHost" : ""}`}>
        {isHost && <Crown className="seatCrown" size={16} strokeWidth={2.4} />}
        <span className="seatInitials">{initialsOf(player.name)}</span>
      </div>
      <span className={`seatTag ${state === "exited" ? "tagExited" : isHost ? "tagHost" : "tagOnline"}`}>{label}</span>
      <span className="seatName">{player.name}{isMe ? " · you" : ""}</span>
    </div>
  );
}

export function EmptySeat() {
  return (
    <div className="seat empty" aria-label="Open seat">
      <div className="seatRing dashed"><span className="seatPlus">+</span></div>
      <span className="seatTag tagSpacer" />
      <span className="seatName">Open</span>
    </div>
  );
}

const BALLS = [
  { letter: "B", tone: "red" },
  { letter: "I", tone: "blue" },
  { letter: "N", tone: "amber" },
  { letter: "G", tone: "green" },
  { letter: "O", tone: "violet" },
];

// The B I N G O balls. `earned` is how many letters are lit (lines completed, capped at 5).
export function BingoBalls({ earned = 5, dimmed = false }) {
  return (
    <div className={`balls ${dimmed ? "dimmed" : ""}`} aria-label={`${Math.min(earned, 5)} of 5 lines`}>
      <span className="ballRays left" aria-hidden="true" />
      {BALLS.map((b, i) => (
        <span key={b.letter} className={`ball ${b.tone} ${i < earned ? "lit" : ""}`}>{b.letter}</span>
      ))}
      <span className="ballRays right" aria-hidden="true" />
    </div>
  );
}
