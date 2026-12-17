-- =====================================================================
-- Bingo Arena v3: production hardening
--
-- Run this file ONCE in Supabase Dashboard > SQL Editor, AFTER
-- supabase.sql and supabase-presence-30s.sql. It is safe to run again.
-- Do not re-run supabase.sql after this file; if you do, re-run this file.
--
-- What this fixes
--  * Room size is enforced on the server and atomically. A 2-seat room
--    can never hold a third active player, even if several people join
--    at the same moment.
--  * Browsers can no longer insert or update rooms and players directly.
--    Every write goes through a validated, security-definer function.
--  * Creating a room is a single transaction. Room codes are generated
--    on the server and checked for uniqueness.
--  * Players who leave or lose connection in the lobby free their seat.
--    The lobby only ever shows real players.
--  * A replacement player in a live game takes over the exited player's
--    seat in place: same board, same turn position.
--  * Only the host can start the game. Start requires every seat filled.
-- =====================================================================

alter table public.bingo_rooms   add column if not exists min_players  integer not null default 2;
alter table public.bingo_players add column if not exists is_active    boolean not null default true;
alter table public.bingo_players add column if not exists last_seen_at timestamptz not null default now();

-- Realtime DELETE events must carry room_id so room subscribers hear that a seat was freed.
alter table public.bingo_players replica identity full;
alter table public.bingo_rooms   replica identity full;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------

-- Random 6-character join code from an alphabet without look-alikes (no 0/O, 1/I).
create or replace function public.bingo_new_code()
returns text language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32 symbols
  bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  result text := '';
  i integer;
begin
  for i in 0..5 loop
    result := result || substr(alphabet, 1 + (get_byte(bytes, i) % 32), 1);
  end loop;
  return result;
end $$;

-- The next active player in turn order after a given join time, wrapping to the first.
create or replace function public.bingo_successor(p_room_id uuid, p_after timestamptz)
returns uuid language sql stable set search_path = public as $$
  select coalesce(
    (select bp.player_id from public.bingo_players bp
      where bp.room_id = p_room_id and bp.is_active and bp.joined_at > p_after
      order by bp.joined_at, bp.id limit 1),
    (select bp.player_id from public.bingo_players bp
      where bp.room_id = p_room_id and bp.is_active
      order by bp.joined_at, bp.id limit 1)
  )
$$;

-- ---------------------------------------------------------------------
-- Create a room (one transaction: room + host seat)
-- ---------------------------------------------------------------------
create or replace function public.bingo_create_room(p_player_id uuid, p_name text, p_capacity integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  clean_name text := left(btrim(coalesce(p_name, '')), 20);
  new_room public.bingo_rooms;
  attempt integer := 0;
begin
  if p_player_id is null then return jsonb_build_object('error', 'Missing player.'); end if;
  if char_length(clean_name) = 0 then return jsonb_build_object('error', 'Enter your name first.'); end if;
  if p_capacity is null or p_capacity not between 2 and 5 then
    return jsonb_build_object('error', 'Room size must be between 2 and 5 players.');
  end if;

  loop
    attempt := attempt + 1;
    begin
      insert into public.bingo_rooms (code, host_player_id, status, min_players)
      values (public.bingo_new_code(), p_player_id, 'waiting', p_capacity)
      returning * into new_room;
      exit;
    exception when unique_violation then
      if attempt >= 10 then
        return jsonb_build_object('error', 'Could not create a room code. Please try again.');
      end if;
    end;
  end loop;

  insert into public.bingo_players (room_id, player_id, name, board, is_ready, is_active, last_seen_at)
  values (new_room.id, p_player_id, clean_name, '[]'::jsonb, false, true, now());

  return jsonb_build_object('ok', true, 'room_id', new_room.id, 'code', new_room.code);
end $$;

-- ---------------------------------------------------------------------
-- Join a room by code. Capacity is checked while the room row is locked,
-- so simultaneous joins cannot overfill it.
--   state = 'seated'    : already in the room, nothing changed
--   state = 'rejoined'  : got back your own exited seat (board kept)
--   state = 'joined'    : new seat in the lobby
--   state = 'took_seat' : live game, took over an exited player's seat in place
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

  select * into seat from public.bingo_players
    where room_id = r.id and player_id = p_player_id for update;
  seat_exists := found;  -- capture now: later SELECT ... INTO statements overwrite FOUND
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
-- Lock your board (lobby only). Validates 25 unique numbers from 1 to 25.
-- ---------------------------------------------------------------------
create or replace function public.bingo_save_board(p_room_id uuid, p_player_id uuid, p_board jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  board_ok boolean;
begin
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found then return jsonb_build_object('error', 'Room not found.'); end if;
  if r.status <> 'waiting' then
    return jsonb_build_object('error', 'Boards are locked because the game has started.');
  end if;
  if not exists (select 1 from public.bingo_players
                 where room_id = p_room_id and player_id = p_player_id and is_active) then
    return jsonb_build_object('error', 'You are not seated in this room.');
  end if;
  if jsonb_typeof(p_board) <> 'array' or jsonb_array_length(p_board) <> 25 then
    return jsonb_build_object('error', 'Your board needs exactly 25 numbers.');
  end if;

  select count(*) = 25
         and count(distinct t.value::text) = 25
         and bool_and(jsonb_typeof(t.value) = 'number' and t.value::text ~ '^([1-9]|1[0-9]|2[0-5])$')
    into board_ok
    from jsonb_array_elements(p_board) as t(value);
  if not coalesce(board_ok, false) then
    return jsonb_build_object('error', 'Use every number from 1 to 25 exactly once.');
  end if;

  update public.bingo_players
    set board = p_board, is_ready = true, last_seen_at = now()
    where room_id = p_room_id and player_id = p_player_id and is_active;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- Host starts the game once every seat is filled and every board is locked.
-- ---------------------------------------------------------------------
drop function if exists public.bingo_start_game(uuid);

create or replace function public.bingo_start_game(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  seated integer;
  first_player uuid;
begin
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found then return jsonb_build_object('error', 'Room not found.'); end if;
  if r.host_player_id <> p_player_id then return jsonb_build_object('error', 'Only the host can start the game.'); end if;
  if r.status <> 'waiting' then return jsonb_build_object('error', 'The game has already started.'); end if;

  select count(*) into seated from public.bingo_players where room_id = p_room_id and is_active;
  if seated < r.min_players then
    return jsonb_build_object('error',
      format('All %s seats must be filled before the game starts (%s joined).', r.min_players, seated));
  end if;
  if exists (select 1 from public.bingo_players
             where room_id = p_room_id and is_active and (not is_ready or jsonb_array_length(board) <> 25)) then
    return jsonb_build_object('error', 'Every player must lock a complete board first.');
  end if;

  select player_id into first_player from public.bingo_players
    where room_id = p_room_id and is_active order by joined_at, id limit 1;
  update public.bingo_rooms set status = 'playing', current_player_id = first_player where id = p_room_id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- Call a number on your turn. Winner check is the same five-line rule as before.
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
  order by bp.joined_at, bp.id limit 1;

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

-- ---------------------------------------------------------------------
-- Leave the room. In the lobby the seat is freed. In a live game the seat
-- is kept (inactive) so a replacement can take it over.
-- ---------------------------------------------------------------------
create or replace function public.bingo_leave_room(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  leaver public.bingo_players;
  active_total integer;
begin
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found then return jsonb_build_object('ok', true, 'room_removed', true); end if;

  select * into leaver from public.bingo_players
    where room_id = p_room_id and player_id = p_player_id and is_active for update;
  if not found then return jsonb_build_object('ok', true, 'active_players', null); end if;

  if r.status = 'waiting' then
    delete from public.bingo_players where id = leaver.id;
  else
    update public.bingo_players set is_active = false where id = leaver.id;
  end if;

  select count(*) into active_total from public.bingo_players where room_id = p_room_id and is_active;
  if active_total = 0 then
    delete from public.bingo_rooms where id = p_room_id;
    return jsonb_build_object('ok', true, 'room_removed', true);
  end if;

  if r.status = 'playing' and r.current_player_id = p_player_id then
    update public.bingo_rooms set current_player_id = public.bingo_successor(p_room_id, leaver.joined_at)
      where id = p_room_id;
  end if;
  if r.host_player_id = p_player_id then
    update public.bingo_rooms set host_player_id = public.bingo_successor(p_room_id, leaver.joined_at)
      where id = p_room_id;
  end if;

  return jsonb_build_object('ok', true, 'active_players', active_total);
end $$;

-- ---------------------------------------------------------------------
-- Heartbeat (every 8 seconds from each connected player).
-- No heartbeat for 30 seconds: in the lobby the seat is freed, in a live
-- game the player is marked exited. Turn and host move to someone active.
-- ---------------------------------------------------------------------
create or replace function public.bingo_ping_room(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r public.bingo_rooms;
  active_total integer;
begin
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found then return jsonb_build_object('error', 'Room not found.'); end if;

  update public.bingo_players set last_seen_at = now(), is_active = true
    where room_id = p_room_id and player_id = p_player_id;

  if r.status = 'waiting' then
    delete from public.bingo_players
      where room_id = p_room_id and is_active and player_id <> p_player_id
        and last_seen_at < now() - interval '30 seconds';
  else
    update public.bingo_players set is_active = false
      where room_id = p_room_id and is_active and player_id <> p_player_id
        and last_seen_at < now() - interval '30 seconds';
  end if;

  select count(*) into active_total from public.bingo_players where room_id = p_room_id and is_active;
  if active_total = 0 then
    delete from public.bingo_rooms where id = p_room_id;
    return jsonb_build_object('ok', true, 'room_removed', true);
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

  return jsonb_build_object('ok', true, 'active_players', active_total);
end $$;

-- ---------------------------------------------------------------------
-- Host resets the room to the lobby for a fresh round.
-- Exited players are removed so the lobby only shows real seats.
-- ---------------------------------------------------------------------
create or replace function public.bingo_reset_game(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.bingo_rooms;
begin
  select * into r from public.bingo_rooms where id = p_room_id for update;
  if not found then return jsonb_build_object('error', 'Room not found.'); end if;
  if r.host_player_id <> p_player_id then return jsonb_build_object('error', 'Only the host can reset this game.'); end if;

  delete from public.bingo_moves where room_id = p_room_id;
  delete from public.bingo_room_reactions where room_id = p_room_id;
  delete from public.bingo_players where room_id = p_room_id and not is_active;
  update public.bingo_players set board = '[]'::jsonb, is_ready = false where room_id = p_room_id;
  update public.bingo_rooms
    set status = 'waiting', current_player_id = null, winner_player_id = null
    where id = p_room_id;
  return jsonb_build_object('ok', true, 'status', 'waiting');
end $$;

-- ---------------------------------------------------------------------
-- Permissions: browsers read everything, but write only through the
-- functions above. Removes the old open insert/update policies that let
-- any client add extra players or change seat status.
-- ---------------------------------------------------------------------
drop policy if exists "rooms create"       on public.bingo_rooms;
drop policy if exists "players join"       on public.bingo_players;
drop policy if exists "players lock board" on public.bingo_players;

revoke insert, update, delete on public.bingo_rooms   from anon, authenticated;
revoke insert, update, delete on public.bingo_players from anon, authenticated;
revoke insert, update, delete on public.bingo_moves   from anon, authenticated;
grant select on public.bingo_rooms, public.bingo_players, public.bingo_moves to anon, authenticated;

grant execute on function public.bingo_create_room(uuid, text, integer)       to anon, authenticated;
grant execute on function public.bingo_join_room(text, uuid, text)            to anon, authenticated;
grant execute on function public.bingo_save_board(uuid, uuid, jsonb)         to anon, authenticated;
grant execute on function public.bingo_start_game(uuid, uuid)                to anon, authenticated;
grant execute on function public.bingo_choose_number(uuid, uuid, integer)    to anon, authenticated;
grant execute on function public.bingo_leave_room(uuid, uuid)                to anon, authenticated;
grant execute on function public.bingo_ping_room(uuid, uuid)                 to anon, authenticated;
grant execute on function public.bingo_reset_game(uuid, uuid)                to anon, authenticated;
