# Bingo Arena — Vercel + Supabase

Responsive 5×5 multiplayer Bingo (numbers 1–25), built for Vercel hosting with Supabase Realtime.

## Latest update
- Removed emoji reaction controls beneath individual chat messages. Room-wide emoji buttons remain and still float upward for everyone.
- Added visible `EXITED` player status. A player who taps **Exit** is marked exited immediately; if they close the tab or lose connection, other active clients mark them exited after about 90 seconds without a heartbeat.
- The same player can rejoin with the same room code and same browser/device identity, if the seat is still vacant. A different player can take an exited seat; during a live game, the replacement continues using the exited player's board.
- Exited players remain visible in the player list. Active player count excludes exited players.
- Added **Reset** for the host. It clears moves, winner and active players' boards, then returns the room to the lobby.
- Replaced plain toast messages with compact status notifications and refreshed exit/reset/player-status styling.
- Existing tap-to-fill board, live chat, WhatsApp sharing, turn order and floating room reactions are retained.

## Update steps
1. In Supabase Dashboard → SQL Editor, run the **entire updated `supabase.sql`** file. This adds `is_active` and `last_seen_at` to `bingo_players` and creates the `bingo_leave_room`, `bingo_reset_game`, and `bingo_ping_room` functions. The script also re-creates the game start/turn functions so exited players are skipped. It is written to be re-runnable for this project.
2. Replace the project files in GitHub with the files from this ZIP. Do not upload `.env`, `node_modules`, or any Supabase service-role key.
3. In Vercel, confirm `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set, then redeploy. Build command: `npm run build`; output directory: `dist`.

## Important behavior
- A same-device rejoin uses the browser's saved player ID. If someone else has already filled that vacant seat, the old player cannot rejoin while the room is full.
- A new replacement in a live match inherits the exited player's board so the match can continue without restarting.
- Automatic exit detection depends on at least one other active player remaining connected to send heartbeats. If everyone closes the game, stale players are marked exited when someone next returns.

## Verification and security
The JSX syntax transpilation passed for `src/App.jsx` and `src/main.jsx`, and the ZIP archive was checked after packaging. A full Vite production build and live Supabase/Vercel multiplayer test were not completed in this environment. Test with two or more separate devices before sharing publicly.

This remains a friend-group starter, not a fully audited public competitive platform. It uses browser-generated player IDs and permissive anonymous Supabase policies. Before public launch, add Supabase Auth, strict server-side membership/host authorization, rate limits, abuse controls, and a security review. Never expose the Supabase `service_role` key in frontend code.
