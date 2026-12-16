-- Run this entire script in Supabase Dashboard > SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.bingo_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host_player_id uuid not null,
  status text not null default 'waiting' check (status in ('waiting','playing','finished')),
  current_player_id uuid,
  winner_player_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.bingo_players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.bingo_rooms(id) on delete cascade,
  player_id uuid not null,
  name text not null,
  board jsonb not null default '[]'::jsonb,
  is_ready boolean not null default false,
  joined_at timestamptz not null default now(),
  unique(room_id, player_id)
);

create table if not exists public.bingo_moves (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.bingo_rooms(id) on delete cascade,
  player_id uuid not null,
  number integer not null check(number between 1 and 25),
  turn_no integer not null,
  created_at timestamptz not null default now(),
  unique(room_id, number),
  unique(room_id, turn_no)
);

alter table public.bingo_rooms enable row level security;
alter table public.bingo_players enable row level security;
alter table public.bingo_moves enable row level security;

drop policy if exists "rooms readable" on public.bingo_rooms;
create policy "rooms readable" on public.bingo_rooms for select to anon, authenticated using (true);
drop policy if exists "players readable" on public.bingo_players;
create policy "players readable" on public.bingo_players for select to anon, authenticated using (true);
drop policy if exists "moves readable" on public.bingo_moves;
create policy "moves readable" on public.bingo_moves for select to anon, authenticated using (true);

-- Direct inserts/updates are used for lobby creation, joining and board locking.
drop policy if exists "rooms create" on public.bingo_rooms;
create policy "rooms create" on public.bingo_rooms for insert to anon, authenticated with check (true);
drop policy if exists "players join" on public.bingo_players;
create policy "players join" on public.bingo_players for insert to anon, authenticated with check (true);
drop policy if exists "players lock board" on public.bingo_players;
create policy "players lock board" on public.bingo_players for update to anon, authenticated using (true) with check (true);

create or replace function public.bingo_start_game(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; first_player uuid;
begin
  select * into r from bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  if r.status <> 'waiting' then return jsonb_build_object('error','Game already started'); end if;
  if (select count(*) from bingo_players where room_id=p_room_id)<2 then return jsonb_build_object('error','At least two players required'); end if;
  if exists(select 1 from bingo_players where room_id=p_room_id and (not is_ready or jsonb_array_length(board)<>25)) then
    return jsonb_build_object('error','Every player must lock a complete board');
  end if;
  select player_id into first_player from bingo_players where room_id=p_room_id order by joined_at limit 1;
  update bingo_rooms set status='playing',current_player_id=first_player where id=p_room_id;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.bingo_choose_number(p_room_id uuid,p_player_id uuid,p_number integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; next_player uuid; next_turn integer; move_count integer;
begin
  if p_number<1 or p_number>25 then return jsonb_build_object('error','Choose a number from 1 to 25'); end if;
  select * into r from bingo_rooms where id=p_room_id for update;
  if not found or r.status<>'playing' then return jsonb_build_object('error','Game is not active'); end if;
  if r.current_player_id<>p_player_id then return jsonb_build_object('error','It is not your turn'); end if;
  if exists(select 1 from bingo_moves where room_id=p_room_id and number=p_number) then
    return jsonb_build_object('error','That number has already been called. Choose another number.');
  end if;
  if not exists(select 1 from bingo_players where room_id=p_room_id and player_id=p_player_id) then
    return jsonb_build_object('error','Player is not in this room');
  end if;
  select coalesce(max(turn_no),0)+1 into next_turn from bingo_moves where room_id=p_room_id;
  insert into bingo_moves(room_id,player_id,number,turn_no) values(p_room_id,p_player_id,p_number,next_turn);
  -- Check every player's board for five complete lines after this shared number is called.
  if exists (
    select 1 from bingo_players bp
    where bp.room_id=p_room_id and (
      (select count(*) from generate_series(0,4) i where
        (select count(*) from generate_series(0,4) j
         where (bp.board->>((i*5)+j)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5) +
      (select count(*) from generate_series(0,4) j where
        (select count(*) from generate_series(0,4) i
         where (bp.board->>((i*5)+j)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5) +
      (select case when (select count(*) from generate_series(0,4) i
        where (bp.board->>((i*5)+i)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5 then 1 else 0 end) +
      (select case when (select count(*) from generate_series(0,4) i
        where (bp.board->>((i*5)+(4-i))::int)::int in (select number from bingo_moves where room_id=p_room_id))=5 then 1 else 0 end)
    ) >= 5
  ) then
    update bingo_rooms set status='finished',winner_player_id=p_player_id,current_player_id=null where id=p_room_id;
    return jsonb_build_object('ok',true,'finished',true);
  end if;
  select player_id into next_player from bingo_players
    where room_id=p_room_id and joined_at > (select joined_at from bingo_players where room_id=p_room_id and player_id=p_player_id)
    order by joined_at limit 1;
  if next_player is null then
    select player_id into next_player from bingo_players where room_id=p_room_id order by joined_at limit 1;
  end if;
  update bingo_rooms set current_player_id=next_player where id=p_room_id;
  return jsonb_build_object('ok',true,'finished',false);
end $$;

grant execute on function public.bingo_start_game(uuid) to anon, authenticated;
grant execute on function public.bingo_choose_number(uuid,uuid,integer) to anon, authenticated;
grant select,insert on public.bingo_rooms to anon, authenticated;
grant select,insert,update on public.bingo_players to anon, authenticated;
grant select on public.bingo_moves to anon, authenticated;

-- Enable Realtime for live updates (safe to run again).
do $$
begin
  alter publication supabase_realtime add table public.bingo_rooms;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.bingo_players;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.bingo_moves;
exception when duplicate_object then null;
end $$;


-- Live room chat: messages are visible to all players in the room.
create table if not exists public.bingo_chat (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.bingo_rooms(id) on delete cascade,
  player_id uuid not null,
  player_name text not null,
  message text not null check (char_length(message) between 1 and 300),
  created_at timestamptz not null default now()
);
alter table public.bingo_chat enable row level security;
drop policy if exists "chat readable" on public.bingo_chat;
create policy "chat readable" on public.bingo_chat for select to anon, authenticated using (true);
drop policy if exists "chat send" on public.bingo_chat;
create policy "chat send" on public.bingo_chat for insert to anon, authenticated
  with check (char_length(message) between 1 and 300);
grant select, insert on public.bingo_chat to anon, authenticated;

-- Include chat messages in Supabase Realtime.
do $$
begin
  alter publication supabase_realtime add table public.bingo_chat;
exception when duplicate_object then
  null;
end $$;

-- Lobby minimum-player setting (safe migration for existing projects).
alter table public.bingo_rooms add column if not exists min_players integer not null default 2 check (min_players between 2 and 5);

-- Per-message emoji reactions are separate from chat messages.
create table if not exists public.bingo_reactions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.bingo_rooms(id) on delete cascade,
  chat_id uuid not null references public.bingo_chat(id) on delete cascade,
  player_id uuid not null,
  player_name text not null,
  emoji text not null check (emoji in ('👍','❤️','😂','🔥','👏','🎉')),
  created_at timestamptz not null default now(),
  unique(chat_id, player_id, emoji)
);
alter table public.bingo_reactions enable row level security;
drop policy if exists "reactions readable" on public.bingo_reactions;
create policy "reactions readable" on public.bingo_reactions for select to anon, authenticated using (true);
drop policy if exists "reactions add" on public.bingo_reactions;
create policy "reactions add" on public.bingo_reactions for insert to anon, authenticated with check (true);
drop policy if exists "reactions remove own" on public.bingo_reactions;
create policy "reactions remove own" on public.bingo_reactions for delete to anon, authenticated using (true);
grant select,insert,delete on public.bingo_reactions to anon, authenticated;

-- Recreate the start RPC so the room's selected minimum is enforced server-side.
create or replace function public.bingo_start_game(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; first_player uuid; player_total integer;
begin
  select * into r from bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  if r.status <> 'waiting' then return jsonb_build_object('error','Game already started'); end if;
  select count(*) into player_total from bingo_players where room_id=p_room_id;
  if player_total < coalesce(r.min_players,2) then
    return jsonb_build_object('error',format('At least %s players are required',coalesce(r.min_players,2)));
  end if;
  if exists(select 1 from bingo_players where room_id=p_room_id and (not is_ready or jsonb_array_length(board)<>25)) then
    return jsonb_build_object('error','Every player must lock a complete board');
  end if;
  select player_id into first_player from bingo_players where room_id=p_room_id order by joined_at limit 1;
  update bingo_rooms set status='playing',current_player_id=first_player where id=p_room_id;
  return jsonb_build_object('ok',true);
end $$;
grant execute on function public.bingo_start_game(uuid) to anon, authenticated;

do $$
begin
  alter publication supabase_realtime add table public.bingo_reactions;
exception when duplicate_object then null;
end $$;

-- Correct winner attribution: the first player's board to reach five lines wins.
create or replace function public.bingo_choose_number(p_room_id uuid,p_player_id uuid,p_number integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; next_player uuid; next_turn integer; winning_player uuid;
begin
  if p_number<1 or p_number>25 then return jsonb_build_object('error','Choose a number from 1 to 25'); end if;
  select * into r from bingo_rooms where id=p_room_id for update;
  if not found or r.status<>'playing' then return jsonb_build_object('error','Game is not active'); end if;
  if r.current_player_id<>p_player_id then return jsonb_build_object('error','It is not your turn'); end if;
  if not exists(select 1 from bingo_players where room_id=p_room_id and player_id=p_player_id) then
    return jsonb_build_object('error','Player is not in this room');
  end if;
  if exists(select 1 from bingo_moves where room_id=p_room_id and number=p_number) then
    return jsonb_build_object('error','That number has already been called. Choose another number.');
  end if;
  select coalesce(max(turn_no),0)+1 into next_turn from bingo_moves where room_id=p_room_id;
  insert into bingo_moves(room_id,player_id,number,turn_no) values(p_room_id,p_player_id,p_number,next_turn);

  select bp.player_id into winning_player
  from bingo_players bp
  where bp.room_id=p_room_id and (
    (select count(*) from generate_series(0,4) i where
      (select count(*) from generate_series(0,4) j
       where (bp.board->>((i*5)+j)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5) +
    (select count(*) from generate_series(0,4) j where
      (select count(*) from generate_series(0,4) i
       where (bp.board->>((i*5)+j)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5) +
    (select case when (select count(*) from generate_series(0,4) i
      where (bp.board->>((i*5)+i)::int)::int in (select number from bingo_moves where room_id=p_room_id))=5 then 1 else 0 end) +
    (select case when (select count(*) from generate_series(0,4) i
      where (bp.board->>((i*5)+(4-i))::int)::int in (select number from bingo_moves where room_id=p_room_id))=5 then 1 else 0 end)
  ) >= 5
  order by bp.joined_at limit 1;

  if winning_player is not null then
    update bingo_rooms set status='finished',winner_player_id=winning_player,current_player_id=null where id=p_room_id;
    return jsonb_build_object('ok',true,'finished',true,'winner_player_id',winning_player);
  end if;

  select player_id into next_player from bingo_players
    where room_id=p_room_id and joined_at > (select joined_at from bingo_players where room_id=p_room_id and player_id=p_player_id)
    order by joined_at limit 1;
  if next_player is null then
    select player_id into next_player from bingo_players where room_id=p_room_id order by joined_at limit 1;
  end if;
  update bingo_rooms set current_player_id=next_player where id=p_room_id;
  return jsonb_build_object('ok',true,'finished',false);
end $$;
grant execute on function public.bingo_choose_number(uuid,uuid,integer) to anon, authenticated;


-- Room-wide emoji reactions (not tied to a chat message).
create table if not exists public.bingo_room_reactions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.bingo_rooms(id) on delete cascade,
  player_id uuid not null,
  player_name text not null,
  emoji text not null check (emoji in ('👍','❤️','😂','🔥','👏','🎉')),
  created_at timestamptz not null default now()
);
alter table public.bingo_room_reactions enable row level security;
drop policy if exists "room reactions readable" on public.bingo_room_reactions;
create policy "room reactions readable" on public.bingo_room_reactions for select to anon, authenticated using (true);
drop policy if exists "room reactions add" on public.bingo_room_reactions;
create policy "room reactions add" on public.bingo_room_reactions for insert to anon, authenticated with check (true);
grant select, insert on public.bingo_room_reactions to anon, authenticated;
do $$
begin
  alter publication supabase_realtime add table public.bingo_room_reactions;
exception when duplicate_object then null;
end $$;

-- Host can reset the same room for another round; all players choose fresh boards.
create or replace function public.bingo_rematch(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  if r.host_player_id <> p_player_id then return jsonb_build_object('error','Only the host can start a rematch'); end if;
  if r.status <> 'finished' then return jsonb_build_object('error','The current game is not finished'); end if;
  delete from public.bingo_moves where room_id=p_room_id;
  delete from public.bingo_room_reactions where room_id=p_room_id;
  update public.bingo_players
    set board='[]'::jsonb, is_ready=false
    where room_id=p_room_id;
  update public.bingo_rooms
    set status='waiting', current_player_id=null, winner_player_id=null
    where id=p_room_id;
  return jsonb_build_object('ok',true,'status','waiting');
end $$;
grant execute on function public.bingo_rematch(uuid,uuid) to anon, authenticated;

-- Player exit / rejoin and host reset support (run this update on an existing project).
alter table public.bingo_players add column if not exists is_active boolean not null default true;
grant update on public.bingo_players to anon, authenticated;

create or replace function public.bingo_leave_room(p_room_id uuid,p_player_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; next_player uuid; next_host uuid; active_total integer;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  update public.bingo_players set is_active=false where room_id=p_room_id and player_id=p_player_id;
  select count(*) into active_total from public.bingo_players where room_id=p_room_id and is_active=true;
  if r.current_player_id=p_player_id then
    select player_id into next_player from public.bingo_players
      where room_id=p_room_id and is_active=true and joined_at>(select joined_at from public.bingo_players where room_id=p_room_id and player_id=p_player_id)
      order by joined_at limit 1;
    if next_player is null then
      select player_id into next_player from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1;
    end if;
    update public.bingo_rooms set current_player_id=next_player where id=p_room_id;
  end if;
  if r.host_player_id=p_player_id and active_total>0 then
    select player_id into next_host from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1;
    update public.bingo_rooms set host_player_id=next_host where id=p_room_id;
  end if;
  if active_total=0 then
    update public.bingo_rooms set status='waiting',current_player_id=null where id=p_room_id;
  end if;
  return jsonb_build_object('ok',true,'active_players',active_total);
end $$;

create or replace function public.bingo_reset_game(p_room_id uuid,p_player_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  if r.host_player_id<>p_player_id then return jsonb_build_object('error','Only the host can reset this game'); end if;
  delete from public.bingo_moves where room_id=p_room_id;
  delete from public.bingo_room_reactions where room_id=p_room_id;
  update public.bingo_players set board=to_jsonb(array_fill(''::text,ARRAY[25])),is_ready=false where room_id=p_room_id and is_active=true;
  update public.bingo_rooms set status='waiting',current_player_id=null,winner_player_id=null where id=p_room_id;
  return jsonb_build_object('ok',true,'status','waiting');
end $$;

-- Recreate start validation to ignore players who have exited.
create or replace function public.bingo_start_game(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; first_player uuid; player_total integer;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  if r.status<>'waiting' then return jsonb_build_object('error','Game already started'); end if;
  select count(*) into player_total from public.bingo_players where room_id=p_room_id and is_active=true;
  if player_total<coalesce(r.min_players,2) then return jsonb_build_object('error',format('At least %s active players are required',coalesce(r.min_players,2))); end if;
  if exists(select 1 from public.bingo_players where room_id=p_room_id and is_active=true and (not is_ready or jsonb_array_length(board)<>25)) then
    return jsonb_build_object('error','Every active player must lock a complete board');
  end if;
  select player_id into first_player from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1;
  update public.bingo_rooms set status='playing',current_player_id=first_player where id=p_room_id;
  return jsonb_build_object('ok',true);
end $$;

-- Skip exited players during turns and exclude their boards from winner checks.
create or replace function public.bingo_choose_number(p_room_id uuid,p_player_id uuid,p_number integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; next_player uuid; next_turn integer; winning_player uuid;
begin
  if p_number<1 or p_number>25 then return jsonb_build_object('error','Choose a number from 1 to 25'); end if;
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found or r.status<>'playing' then return jsonb_build_object('error','Game is not active'); end if;
  if r.current_player_id<>p_player_id then return jsonb_build_object('error','It is not your turn'); end if;
  if not exists(select 1 from public.bingo_players where room_id=p_room_id and player_id=p_player_id and is_active=true) then return jsonb_build_object('error','Player is not active in this room'); end if;
  if exists(select 1 from public.bingo_moves where room_id=p_room_id and number=p_number) then return jsonb_build_object('error','That number has already been called. Choose another number.'); end if;
  select coalesce(max(turn_no),0)+1 into next_turn from public.bingo_moves where room_id=p_room_id;
  insert into public.bingo_moves(room_id,player_id,number,turn_no) values(p_room_id,p_player_id,p_number,next_turn);
  select bp.player_id into winning_player from public.bingo_players bp
  where bp.room_id=p_room_id and bp.is_active=true and (
    (select count(*) from generate_series(0,4) i where (select count(*) from generate_series(0,4) j where (bp.board->>((i*5)+j)::int)::int in (select number from public.bingo_moves where room_id=p_room_id))=5) +
    (select count(*) from generate_series(0,4) j where (select count(*) from generate_series(0,4) i where (bp.board->>((i*5)+j)::int)::int in (select number from public.bingo_moves where room_id=p_room_id))=5) +
    (select case when (select count(*) from generate_series(0,4) i where (bp.board->>((i*5)+i)::int)::int in (select number from public.bingo_moves where room_id=p_room_id))=5 then 1 else 0 end) +
    (select case when (select count(*) from generate_series(0,4) i where (bp.board->>((i*5)+(4-i))::int)::int in (select number from public.bingo_moves where room_id=p_room_id))=5 then 1 else 0 end)
  )>=5 order by bp.joined_at limit 1;
  if winning_player is not null then
    update public.bingo_rooms set status='finished',winner_player_id=winning_player,current_player_id=null where id=p_room_id;
    return jsonb_build_object('ok',true,'finished',true,'winner_player_id',winning_player);
  end if;
  select player_id into next_player from public.bingo_players where room_id=p_room_id and is_active=true and joined_at>(select joined_at from public.bingo_players where room_id=p_room_id and player_id=p_player_id) order by joined_at limit 1;
  if next_player is null then select player_id into next_player from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1; end if;
  update public.bingo_rooms set current_player_id=next_player where id=p_room_id;
  return jsonb_build_object('ok',true,'finished',false);
end $$;

grant execute on function public.bingo_leave_room(uuid,uuid) to anon,authenticated;
grant execute on function public.bingo_reset_game(uuid,uuid) to anon,authenticated;
grant execute on function public.bingo_start_game(uuid) to anon,authenticated;
grant execute on function public.bingo_choose_number(uuid,uuid,integer) to anon,authenticated;


-- Heartbeat presence: players who close the app or lose connection are marked EXITED after 30 seconds.
alter table public.bingo_players add column if not exists last_seen_at timestamptz not null default now();

create or replace function public.bingo_ping_room(p_room_id uuid,p_player_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.bingo_rooms; stale_current uuid; next_player uuid; next_host uuid; active_total integer;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then return jsonb_build_object('error','Room not found'); end if;
  update public.bingo_players set last_seen_at=now(),is_active=true where room_id=p_room_id and player_id=p_player_id;
  update public.bingo_players set is_active=false where room_id=p_room_id and is_active=true and player_id<>p_player_id and last_seen_at < now()-interval '30 seconds';
  if r.current_player_id is not null and exists(select 1 from public.bingo_players where room_id=p_room_id and player_id=r.current_player_id and is_active=false) then
    stale_current:=r.current_player_id;
    select player_id into next_player from public.bingo_players where room_id=p_room_id and is_active=true and joined_at>(select joined_at from public.bingo_players where room_id=p_room_id and player_id=stale_current) order by joined_at limit 1;
    if next_player is null then select player_id into next_player from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1; end if;
    update public.bingo_rooms set current_player_id=next_player where id=p_room_id;
  end if;
  if exists(select 1 from public.bingo_players where room_id=p_room_id and player_id=r.host_player_id and is_active=false) then
    select player_id into next_host from public.bingo_players where room_id=p_room_id and is_active=true order by joined_at limit 1;
    if next_host is not null then update public.bingo_rooms set host_player_id=next_host where id=p_room_id; end if;
  end if;
  select count(*) into active_total from public.bingo_players where room_id=p_room_id and is_active=true;
  if active_total=0 then update public.bingo_rooms set status='waiting',current_player_id=null where id=p_room_id; end if;
  return jsonb_build_object('ok',true,'active_players',active_total);
end $$;
grant execute on function public.bingo_ping_room(uuid,uuid) to anon,authenticated;
