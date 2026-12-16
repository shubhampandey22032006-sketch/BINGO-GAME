# Bingo Arena — Vercel + Supabase

Responsive 5×5 multiplayer Bingo (numbers 1–25), built for Vercel hosting with Supabase Realtime.

## Final update
- Room size is selectable from 2–5; the lobby count displays `joined / selected room size` (for example `2/2`). A full room rejects additional players.
- Room-wide quick emoji reactions are separate from chat messages and appear live to everyone. Per-message reactions remain available under chat messages.
- Number taps are marked optimistically in the local UI while Supabase confirms the move; game-state refreshes no longer reload the chat and reaction history after every move.
- The game-over action is now **Rematch** (host only). It resets the same room to the lobby, clears the previous moves and boards, and lets every player choose a fresh board.
- WhatsApp invite sharing, tap-to-fill boards, compact turn banner, line overlays, and responsive layout are retained.

## Update steps
1. In Supabase Dashboard → SQL Editor, run the **entire updated `supabase.sql`** file. This adds the room-wide reaction table and the `bingo_rematch` RPC. It is written to be safe to re-run for this project.
2. Replace the project files in GitHub with the files from this ZIP. Do not upload `.env`, `node_modules`, or any Supabase service-role key.
3. In Vercel, confirm `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set, then redeploy. Build command: `npm run build`; output directory: `dist`.

## Verification and security
The JSX/TSX syntax was parsed successfully. A full `npm install`/Vite production build could not be completed in this environment because package installation timed out, and no live Supabase/Vercel test has been run. Verify with two separate devices before sharing publicly.

This remains a friend-group starter, not a fully audited public competitive platform. It uses browser-generated player IDs and permissive anonymous Supabase policies. Before public launch, add Supabase Auth, strict server-side membership/host authorization, rate limits, abuse controls, and a security review. Never expose the Supabase `service_role` key in frontend code.
