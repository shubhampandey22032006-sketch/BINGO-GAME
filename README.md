# Bingo Arena: Vercel + Supabase

Live multiplayer five-line bingo (numbers 1 to 25). React + Vite on Vercel, Supabase for the database, realtime and REST.

## Setup (new Supabase project)

Run these in the Supabase SQL Editor, in this order:

1. `supabase.sql`
2. `supabase-presence-30s.sql`
3. `supabase-v3-production.sql`
4. `supabase-v4-fixes.sql`

Do not re-run `supabase.sql` after step 4. If you do, run steps 3 and 4 again afterwards. Steps 3 and 4 are safe to repeat.

Environment variables (Vercel and local `.env`):

    VITE_SUPABASE_URL=https://<project>.supabase.co
    VITE_SUPABASE_ANON_KEY=<anon key>

Never put the `service_role` key in the frontend.

Build command `npm run build`, output directory `dist`.

## How it works

- Every write goes through a database function (`bingo_create_room`, `bingo_join_room`, `bingo_save_board`, `bingo_start_game`, `bingo_choose_number`, `bingo_leave_room`, `bingo_ping_room`, `bingo_reset_game`). Browsers have read access only. Room size is enforced inside the database with a row lock.
- The app listens to Supabase Realtime and also polls every 12 seconds, so a dropped socket never leaves stale seats or chat.
- Each connected player sends a heartbeat every 8 seconds. A player silent for 30 seconds loses their seat: in the lobby the seat is freed, in a live game the seat is kept for a replacement.
- Board drafts are saved on the device, so a reload keeps your numbers until you lock the board.

## Tests

    npm test                       # unit tests for game rules and the sound engine
    BINGO_TEST_DSN="..." python3 tests/db_scenarios.py   # 62 database checks, needs a database with the three SQL files applied

## Known limits

- This is a friend-group app. Anonymous access is by design: there are no accounts, and chat names are not verified.
- A phone that stays in the background for more than about 30 seconds loses its lobby seat and must tap Rejoin.
- Reactions are live-only: they are not stored, so players who join later never see past ones.
