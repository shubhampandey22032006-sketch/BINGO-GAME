-- =====================================================================
-- Bingo Arena v4: two game-rule fixes
--
-- Run ONCE in Supabase Dashboard > SQL Editor, AFTER supabase-v3-production.sql.
-- Safe to run again. Changes only the two functions below and adds one helper.
--
-- 1. Winner rule. When a number completes five lines, the player who called
--    it wins if they have five lines. If the caller does not, the first other
--    player (in turn order after the caller) who has five lines wins.
--    Before this fix, the earliest-joined player always won a tie.
--
-- 2. Closed games. A player only counts while their heartbeat is fresh
--    (last 30 seconds). A join first removes stale players. If nobody fresh
--    is left, the room is deleted and the link shows "Room not found".
--    Before this fix, a room whose players closed their browsers stayed
--    "full" forever.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Helper: drop players with a stale heartbeat. Deletes the room if nobody is left.
-- Returns the number of fresh active players (0 means the room was closed).
-- ---------------------------------------------------------------------
create or replace function public.bingo_purge_stale(p_room_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  active_total integer;
begin
  select * into r from public.bingo_rooms where id = p_room_id;
  if not found then return 0; end if;

  if r.status = 'waiting' then
    delete from public.bingo_players
      where room_id = p_room_id and is_active and last_seen_at < now() - interval '30 seconds';
  else
    update public.bingo_players set is_active = false
      where room_id = p_room_id and is_active and last_seen_at < now() - interval '30 seconds';
  end if;

  select count(*) into active_total from public.bingo_players where room_id = p_room_id and is_active;
  if active_total = 0 then
    delete from public.bingo_rooms where id = p_room_id;
    return 0;
  end if;

  if r.status = 'playing' and not exists (
       select 1 from public.bingo_players
       where room_id = p_room_id and player_id = r.current_player_id and is_active) then
    update public.bingo_rooms
      set current_player_id = public.bingo_successor(
        p_room_id,
        (select joined_at from public.bingo_players where room_id = p_room_id and player_id = r.current_player_id))
      where id = p_room_id;
  end if;

  if not exists (select 1 from public.bingo_players
                 where room_id = p_room_id and player_id = r.host_player_id and is_active) then
    update public.bingo_rooms
      set host_player_id = public.bingo_successor(p_room_id, '-infinity'::timestamptz)
      where id = p_room_id;
  end if;

  return active_total;
end $$;

revoke all on function public.bingo_purge_stale(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Join: purge stale players first. If no fresh player is left, the game is closed.
-- ---------------------------------------------------------------------
create or replace function public.bingo_join_room(p_code text, p_player_id uuid, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  clean_name text := left(btrim(coalesce(p_name, '')), 20);
  r public.bingo_rooms;
  seat public.bingo_players;
  seat_exists boolean;
  active_total integer;
begin
  if p_player_id is null then return jsonb_build_object('error', 'Missing player.'); end if;
  if char_length(clean_name) = 0 then return jsonb_build_object('error', 'Enter your name first.'); end if;

  select * into r from public.bingo_rooms
    where code = upper(btrim(coalesce(p_code, ''))) for update;
  if not found then return jsonb_build_object('error', 'Room not found. Check the code and try again.'); end if;

  -- Nobody with a fresh heartbeat left: the game is over, so close it.
  if public.bingo_purge_stale(r.id) = 0 then
    return jsonb_build_object('error', 'Room not found. Check the code and try again.');
  end if;

  select * into seat from public.bingo_players
    where room_id = r.id and player_id = p_player_id for update;
  seat_exists := found;
  if seat_exists and seat.is_active then
    update public.bingo_players set name = clean_name, last_seen_at = now() where id = seat.id;
    return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code, 'state', 'seated');
  end if;

  if r.status = 'finished' then
    return jsonb_build_object('error', 'This game has finished. Wait for the host to start a new round.');
  end if;

  select count(*) into active_total from public.bingo_players where room_id = r.id and is_active;
  if active_total >= r.min_players then
    return jsonb_build_object('error',
      format('This room is full (%s of %s players). Ask the host for a bigger room.', active_total, r.min_players));
  end if;

  if seat_exists then
    -- Your own exited seat is still free: take it back, with its board.
    update public.bingo_players
      set is_active = true, name = clean_name, last_seen_at = now()
      where id = seat.id;
    return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code, 'state', 'rejoined');
  end if;

  if r.status = 'waiting' then
    insert into public.bingo_players (room_id, player_id, name, board, is_ready, is_active, last_seen_at)
    values (r.id, p_player_id, clean_name, '[]'::jsonb, false, true, now());
    return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code, 'state', 'joined');
  end if;

  -- Live game: take over the most recently exited seat that holds a full board.
  select * into seat from public.bingo_players
    where room_id = r.id and not is_active and jsonb_array_length(board) = 25
    order by joined_at desc, id desc limit 1 for update;
  if not found then
    return jsonb_build_object('error', 'The game is in progress and there is no open seat to take over.');
  end if;

  update public.bingo_players
    set player_id = p_player_id, name = clean_name, is_active = true, last_seen_at = now()
    where id = seat.id;
  update public.bingo_rooms
    set current_player_id = case when current_player_id = seat.player_id then p_player_id else current_player_id end,
        host_player_id    = case when host_player_id    = seat.player_id then p_player_id else host_player_id    end
    where id = r.id;

  return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code, 'state', 'took_seat');
end $$;

-- ---------------------------------------------------------------------
-- Choose a number. Winner rule: the caller first, then the other players
-- in turn order after the caller.
-- ---------------------------------------------------------------------
create or replace function public.bingo_choose_number(p_room_id uuid, p_player_id uuid, p_number integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  me_joined timestamptz;
  next_turn integer;
  winning_player uuid;
begin
  if p_number is null or p_number < 1 or p_number > 25 then
    return jsonb_build_object('error', 'Choose a number from 1 to 25.');
  end if;
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found or r.status <> 'playing' then return jsonb_build_object('error', 'The game is not active.'); end if;
  if r.current_player_id is distinct from p_player_id then return jsonb_build_object('error', 'It is not your turn.'); end if;

  select joined_at into me_joined from public.bingo_players
    where room_id = p_room_id and player_id = p_player_id and is_active;
  if not found then return jsonb_build_object('error', 'You are not seated in this room.'); end if;

  if exists (select 1 from public.bingo_moves where room_id = p_room_id and number = p_number) then
    return jsonb_build_object('error', 'That number was already called. Choose another one.');
  end if;

  select coalesce(max(turn_no), 0) + 1 into next_turn from public.bingo_moves where room_id = p_room_id;
  insert into public.bingo_moves (room_id, player_id, number, turn_no)
    values (p_room_id, p_player_id, p_number, next_turn);

  select bp.player_id into winning_player from public.bingo_players bp
  where bp.room_id = p_room_id and bp.is_active and (
    (select count(*) from generate_series(0,4) i where (
        select count(*) from generate_series(0,4) j
        where (bp.board->>((i*5)+j))::int in (select number from public.bingo_moves where room_id = p_room_id)) = 5) +
    (select count(*) from generate_series(0,4) j where (
        select count(*) from generate_series(0,4) i
        where (bp.board->>((i*5)+j))::int in (select number from public.bingo_moves where room_id = p_room_id)) = 5) +
    (select case when (
        select count(*) from generate_series(0,4) i
        where (bp.board->>((i*5)+i))::int in (select number from public.bingo_moves where room_id = p_room_id)) = 5
      then 1 else 0 end) +
    (select case when (
        select count(*) from generate_series(0,4) i
        where (bp.board->>((i*5)+(4-i)))::int in (select number from public.bingo_moves where room_id = p_room_id)) = 5
      then 1 else 0 end)
  ) >= 5
  order by (bp.player_id = p_player_id) desc,
           (bp.joined_at > me_joined) desc,
           bp.joined_at, bp.id
  limit 1;

  if winning_player is not null then
    update public.bingo_rooms
      set status = 'finished', winner_player_id = winning_player, current_player_id = null
      where id = p_room_id;
    return jsonb_build_object('ok', true, 'finished', true, 'winner_player_id', winning_player);
  end if;

  update public.bingo_rooms
    set current_player_id = public.bingo_successor(p_room_id, me_joined)
    where id = p_room_id;
  return jsonb_build_object('ok', true, 'finished', false);
end $$;

grant execute on function public.bingo_join_room(text, uuid, text)         to anon, authenticated;
grant execute on function public.bingo_choose_number(uuid, uuid, integer)  to anon, authenticated;
