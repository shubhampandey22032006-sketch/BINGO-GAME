-- Bingo Arena: mark a player EXITED after 30 seconds without a heartbeat.
-- Run this small patch once in Supabase SQL Editor after the main schema is installed.
alter table public.bingo_players
  add column if not exists last_seen_at timestamptz not null default now();

create or replace function public.bingo_ping_room(p_room_id uuid,p_player_id uuid)
returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  r public.bingo_rooms;
  stale_current uuid;
  next_player uuid;
  next_host uuid;
  active_total integer;
begin
  select * into r from public.bingo_rooms where id=p_room_id for update;
  if not found then
    return jsonb_build_object('error','Room not found');
  end if;

  update public.bingo_players
  set last_seen_at=now(), is_active=true
  where room_id=p_room_id and player_id=p_player_id;

  update public.bingo_players
  set is_active=false
  where room_id=p_room_id
    and is_active=true
    and player_id<>p_player_id
    and last_seen_at < now()-interval '30 seconds';

  if r.current_player_id is not null and exists(
    select 1 from public.bingo_players
    where room_id=p_room_id and player_id=r.current_player_id and is_active=false
  ) then
    stale_current:=r.current_player_id;
    select player_id into next_player
    from public.bingo_players
    where room_id=p_room_id and is_active=true
      and joined_at>(select joined_at from public.bingo_players where room_id=p_room_id and player_id=stale_current)
    order by joined_at limit 1;
    if next_player is null then
      select player_id into next_player from public.bingo_players
      where room_id=p_room_id and is_active=true order by joined_at limit 1;
    end if;
    update public.bingo_rooms set current_player_id=next_player where id=p_room_id;
  end if;

  if exists(
    select 1 from public.bingo_players
    where room_id=p_room_id and player_id=r.host_player_id and is_active=false
  ) then
    select player_id into next_host from public.bingo_players
    where room_id=p_room_id and is_active=true order by joined_at limit 1;
    if next_host is not null then
      update public.bingo_rooms set host_player_id=next_host where id=p_room_id;
    end if;
  end if;

  select count(*) into active_total from public.bingo_players
  where room_id=p_room_id and is_active=true;
  if active_total=0 then
    update public.bingo_rooms set status='waiting',current_player_id=null where id=p_room_id;
  end if;
  return jsonb_build_object('ok',true,'active_players',active_total);
end;
$$;

grant execute on function public.bingo_ping_room(uuid,uuid) to anon,authenticated;
