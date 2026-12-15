# Bingo Arena — Multiplayer Starter

A responsive 1–25, 5×5 turn-based multiplayer Bingo web app for up to 5 players.

## Rules implemented
- Players create/join a room using a six-character room code.
- Each player manually fills their own 5×5 board with numbers 1–25 exactly once.
- Boards lock before the host can start the game.
- Players take turns selecting a number.
- The selected number is marked for every player.
- Previously called numbers are rejected.
- A player wins when their own board has 5 completed lines (rows, columns, or diagonals).
- Live room chat with emoji picker; messages appear for all players.

## Setup

1. Create a project at https://supabase.com.
2. In Supabase, open **SQL Editor**, paste all of `supabase.sql`, and run it.
3. The SQL also creates the live chat table and enables Realtime for chat.
4. In Supabase project settings, copy the Project URL and anon/public key.
5. Copy `.env.example` to `.env` and fill in the values:
   ```
   VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
   ```
6. Install and run:
   ```
   npm install
   npm run dev
   ```
7. Push the project to a GitHub repository.
8. Open https://vercel.com, choose **Add New → Project**, import the GitHub repository, and deploy it.
9. In Vercel project settings, add these Environment Variables:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
10. Use the Vite defaults: build command `npm run build` and output directory `dist`. The included `vercel.json` handles single-page-app routes. Redeploy after adding or changing environment variables.

## Important notes
- This starter uses a browser-generated player ID and public room reads for a simple friend-group game. It is not an identity-secure competitive platform.
- Do not put the Supabase `service_role` key in the frontend. Use only the anon/public key.
- Before public launch, add Supabase Auth, stronger room/player authorization, rate limits, and server-side validation of board values and player membership.
- Supabase Realtime must be enabled for the three tables. The SQL script adds them to `supabase_realtime`; if Supabase reports they are already members, remove those duplicate `alter publication` statements and run the rest.
