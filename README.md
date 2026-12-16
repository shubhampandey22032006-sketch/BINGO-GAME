# Bingo Arena — Vercel + Supabase

A responsive 1–25, 5×5 turn-based multiplayer Bingo game.

## Included
- Create/join rooms with a shareable invite link. The room invite opens WhatsApp's share screen; opening the link auto-joins a player who has a saved display name (otherwise enter a name and the invite room code is prefilled).
- Host chooses the minimum number of players required to start (2–5); room capacity remains five.
- Tap-to-fill 5×5 number board, board locking, turn-based number picks, and shared called numbers.
- First player whose own board reaches five completed lines wins.
- Compact turn banner, responsive layout, room chat, and separate per-message emoji reactions.
- Vercel single-page routing via `vercel.json`.

## Setup / update
1. In Supabase Dashboard → SQL Editor, run the **entire updated `supabase.sql`** file. It includes safe `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migration for the player minimum and creates the reactions table. It also replaces the game RPC functions.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel → Project → Settings → Environment Variables.
3. Push the project to GitHub and deploy/redeploy on Vercel. Build command: `npm run build`; output directory: `dist`.

## Important security note
This is an upgraded friend-group game starter, not a fully audited public competitive platform. It still uses browser-generated player IDs and permissive anonymous Supabase policies for quick room play. Before opening it to the public, implement Supabase Auth, strict server-side room membership/host authorization, rate limits, abuse controls, and security review. Never expose the Supabase `service_role` key in the frontend.
