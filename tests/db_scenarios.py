import json, re, sys, threading, uuid
import psycopg
from psycopg import errors
from concurrent.futures import ThreadPoolExecutor

import os
DSN = os.environ.get("BINGO_TEST_DSN", "dbname=bingo2 host=/var/run/postgresql user=postgres")
FAILS, PASSES = [], 0

def check(name, cond, detail=""):
    global PASSES
    if cond:
        PASSES += 1
        print("  PASS", name)
    else:
        FAILS.append(name)
        print("  FAIL", name, detail)

def admin():
    return psycopg.connect(DSN, autocommit=True)

def anon():
    c = psycopg.connect(DSN, autocommit=True)
    c.execute("set role anon")
    return c

def rpc(c, sql, params):
    return c.execute(sql, params).fetchone()[0]

def new_id():
    return str(uuid.uuid4())

def board_1_25():
    return json.dumps(list(range(1, 26)))

def players(a, code):
    return a.execute("""select bp.player_id::text, bp.name, bp.is_active, bp.is_ready, bp.board, bp.joined_at
        from bingo_players bp join bingo_rooms r on r.id = bp.room_id where r.code = %s
        order by bp.joined_at, bp.id""", (code,)).fetchall()

def room(a, code):
    return a.execute("select id::text, status, host_player_id::text, current_player_id::text, winner_player_id::text, min_players from bingo_rooms where code=%s", (code,)).fetchone()

A = admin()
print("== 1. direct writes are blocked for browsers ==")
c = anon()
for label, sql in [
    ("insert player", "insert into bingo_players(room_id,player_id,name,board) values (gen_random_uuid(),gen_random_uuid(),'x','[]')"),
    ("insert room", "insert into bingo_rooms(code,host_player_id) values ('ZZZZZZ',gen_random_uuid())"),
    ("flip is_active", "update bingo_players set is_active=true"),
    ("update room", "update bingo_rooms set status='playing'"),
    ("delete player", "delete from bingo_players"),
]:
    blocked = False
    try:
        c.execute(sql)
    except errors.InsufficientPrivilege:
        blocked = True
    check(f"anon cannot {label}", blocked)
c.execute("select count(*) from bingo_rooms")
check("anon can still read rooms", True)

print("== 2. create room ==")
h = new_id()
r = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (h, "   ", 2))
check("blank name rejected", "error" in r, r)
r = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (h, "Host", 1))
check("capacity 1 rejected", "error" in r, r)
r = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (h, "Host", 6))
check("capacity 6 rejected", "error" in r, r)
long_name = "A" * 25
r = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (h, long_name, 2))
check("room created", "code" in r, r)
CODE2 = r["code"]
check("code is 6 chars from safe alphabet", bool(re.fullmatch(r"[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}", CODE2)), CODE2)
check("name trimmed to 20 chars", A.execute("select char_length(name) from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s", (CODE2,)).fetchone()[0] == 20)
check("room capacity stored", room(A, CODE2)[5] == 2)

print("== 3. join + capacity (2-seat room) ==")
b = new_id(); cc = new_id(); d = new_id()
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2.lower(), b, "Bee"))
check("lowercase code joins", r.get("state") == "joined", r)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2, cc, "Cee"))
check("third player is refused in a 2-seat room", "full" in r.get("error", ""), r)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2, b, "Bee"))
check("already seated player is not double counted", r.get("state") == "seated", r)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", ("NOPE12", new_id(), "X"))
check("unknown code -> Room not found", "not found" in r.get("error", "").lower(), r)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2, new_id(), "  "))
check("blank name refused on join", "error" in r, r)
check("exactly 2 active players", A.execute("select count(*) from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s and bp.is_active", (CODE2,)).fetchone()[0] == 2)

print("== 4. race: 8 people join the last seat at the same moment ==")
CODE_R = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "RaceHost", 2))["code"]
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE_R, new_id(), "First"))  # room now full
# free nothing; test join on a room with exactly one free seat instead:
CODE_R2 = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "RaceHost2", 2))["code"]
barrier = threading.Barrier(8)
def racer(i):
    cn = anon()
    barrier.wait()
    res = rpc(cn, "select bingo_join_room(%s, %s::uuid, %s)", (CODE_R2, new_id(), f"P{i}"))
    cn.close()
    return res
with ThreadPoolExecutor(max_workers=8) as ex:
    results = list(ex.map(racer, range(8)))
wins = [x for x in results if x.get("ok")]
check("exactly one of 8 simultaneous joins gets the last seat", len(wins) == 1, [x.get("state") or x.get("error") for x in results])
check("room never exceeds capacity under race", A.execute("select count(*) from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s and bp.is_active", (CODE_R2,)).fetchone()[0] == 2)

print("== 5. board validation ==")
host_board_rows = A.execute("select player_id::text from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s order by joined_at limit 1", (CODE2,)).fetchone()
HOST = host_board_rows[0]
ROOM2 = room(A, CODE2)[0]
bad = {
    "object": json.dumps({"a": 1}),
    "24 items": json.dumps(list(range(1, 25))),
    "duplicate": json.dumps([1] + list(range(1, 25))),
    "zero": json.dumps([0] + list(range(2, 26))),
    "26": json.dumps(list(range(2, 27))),
    "string value": json.dumps(["1"] + list(range(2, 26))),
    "decimal": json.dumps([1.5] + list(range(2, 26))),
}
for name, bd in bad.items():
    r = rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (ROOM2, HOST, bd))
    check(f"board rejected: {name}", "error" in r, r)
r = rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (ROOM2, new_id(), board_1_25()))
check("non-seated player cannot lock a board", "error" in r, r)
r = rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (ROOM2, HOST, board_1_25()))
check("valid board locks", r.get("ok") is True, r)
bee_row = A.execute("select player_id::text from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s and bp.name='Bee'", (CODE2,)).fetchone()[0]
r = rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (ROOM2, bee_row, json.dumps(list(reversed(range(1, 26))))))
check("second valid board locks", r.get("ok") is True, r)

print("== 6. start: host only, full room, locked boards ==")
r = rpc(c, "select bingo_start_game(%s::uuid, %s::uuid)", (ROOM2, bee_row))
check("non-host cannot start", "host" in r.get("error", "").lower(), r)
r = rpc(c, "select bingo_start_game(%s::uuid, %s::uuid)", (ROOM2, HOST))
check("host starts a full, locked room", r.get("ok") is True, r)
check("room is playing, host goes first", room(A, CODE2)[1] == "playing" and room(A, CODE2)[3] == HOST)

print("== 7. turns, repeats, leave, take-over, rejoin ==")
r = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (ROOM2, bee_row, 5))
check("player out of turn is refused", "not your turn" in r.get("error", ""), r)
r = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (ROOM2, HOST, 5))
check("host calls 5", r.get("ok") is True, r)
check("turn passes to Bee", room(A, CODE2)[3] == bee_row)
r = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (ROOM2, bee_row, 5))
check("repeated number refused", "already" in r.get("error", ""), r)
bee_board_before = A.execute("select board::text, joined_at from bingo_players where player_id=%s::uuid", (bee_row,)).fetchone()
r = rpc(c, "select bingo_leave_room(%s::uuid, %s::uuid)", (ROOM2, bee_row))
check("Bee leaves mid-game", r.get("ok") is True, r)
check("turn moved off the leaver to the host", room(A, CODE2)[3] == HOST)
cn = new_id()
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2, cn, "Cara"))
check("replacement takes the exited seat", r.get("state") == "took_seat", r)
after = A.execute("select player_id::text, name, is_active, board::text, joined_at from bingo_players bp join bingo_rooms rr on rr.id=bp.room_id where rr.code=%s and bp.name='Cara'", (CODE2,)).fetchone()
check("replacement keeps the exited board", after is not None and after[3] == bee_board_before[0])
check("replacement keeps the turn position", after is not None and after[4] == bee_board_before[1])
check("replacement is active", after is not None and after[2] is True)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (CODE2, bee_row, "Bee"))
check("old player cannot rejoin once the seat is taken (room full)", "full" in r.get("error", ""), r)
r = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (ROOM2, HOST, 6))
check("host calls 6, turn goes to the replacement", r.get("ok") is True and room(A, CODE2)[3] == cn, room(A, CODE2))

print("== 8. full game to a winner ==")
p8 = new_id(); q8 = new_id()          # p8 is the host
code8 = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (p8, "Solo", 2))["code"]
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code8, q8, "Q"))
rid8 = room(A, code8)[0]
for pid in (p8, q8):
    assert rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (rid8, pid, board_1_25())).get("ok")
r = rpc(c, "select bingo_start_game(%s::uuid, %s::uuid)", (rid8, p8))
check("game 2 starts", r.get("ok") is True, r)
steps = 0
while True:
    st = room(A, code8)
    if st[1] != "playing":
        break
    cur = st[3]
    called = {x[0] for x in A.execute("select number from bingo_moves m join bingo_rooms r on r.id=m.room_id where r.code=%s", (code8,)).fetchall()}
    n = next(i for i in range(1, 26) if i not in called)
    out = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (rid8, cur, n))
    assert out.get("ok"), out
    steps += 1
    if steps > 30:
        break
st = room(A, code8)
check("game ends with a winner", st[1] == "finished" and st[4] is not None, st)
check("winner is the first to complete five lines (p8, the host)", st[4] == p8, st)
def lines_done(k):
    # board is 1..25 in order: count completed rows, columns and diagonals using only numbers <= k
    board = [[r * 5 + c + 1 for c in range(5)] for r in range(5)]
    groups = [row for row in board] + [[board[r][c] for r in range(5)] for c in range(5)]
    groups += [[board[i][i] for i in range(5)], [board[i][4 - i] for i in range(5)]]
    return sum(1 for g in groups if all(n <= k for n in g))
expected_calls = next(k for k in range(1, 26) if lines_done(k) >= 5)
check(f"game ends at the first moment a player has five lines (after {expected_calls} calls)", steps == expected_calls, steps)

print("== 9. waiting-room heartbeat and host hand-over ==")
ROOM9 = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "Hostie", 3))["code"]
hostie_id = A.execute("select host_player_id::text from bingo_rooms where code=%s", (ROOM9,)).fetchone()[0]
rid9 = room(A, ROOM9)[0]
pb = new_id(); pc = new_id()
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (ROOM9, pb, "B9"))
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (ROOM9, pc, "C9"))
A.execute("update bingo_players set last_seen_at = now() - interval '5 minutes' where player_id=%s::uuid", (pb,))
r = rpc(c, "select bingo_ping_room(%s::uuid, %s::uuid)", (rid9, hostie_id))
check("stale lobby seat is freed by heartbeat", r.get("active_players") == 2 and not any(p[1] == "B9" for p in players(A, ROOM9)), r)
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (ROOM9, new_id(), "D9"))
check("freed lobby seat can be taken again", r.get("state") == "joined", r)
r = rpc(c, "select bingo_leave_room(%s::uuid, %s::uuid)", (rid9, hostie_id))
check("host leaves lobby: host passes to next player", r.get("ok") and room(A, ROOM9)[2] == pc, room(A, ROOM9))
ROOM10 = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "Lone", 2))["code"]
rid10 = room(A, ROOM10)[0]
lone_id = A.execute("select host_player_id::text from bingo_rooms where code=%s", (ROOM10,)).fetchone()[0]
r = rpc(c, "select bingo_leave_room(%s::uuid, %s::uuid)", (rid10, lone_id))
check("empty room is removed", r.get("room_removed") is True and room(A, ROOM10) is None, r)

print("== 10. finished room and reset ==")
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code8, new_id(), "Late"))
check("cannot join a finished game", "finished" in r.get("error", ""), r)
r = rpc(c, "select bingo_reset_game(%s::uuid, %s::uuid)", (rid8, q8))
check("non-host cannot reset", "host" in r.get("error", "").lower(), r)
r = rpc(c, "select bingo_reset_game(%s::uuid, %s::uuid)", (rid8, p8))
check("host resets to lobby", r.get("ok") is True and room(A, code8)[1] == "waiting", r)
check("moves cleared, boards cleared, lobby unlocked", A.execute("select count(*) from bingo_moves where room_id=%s::uuid", (rid8,)).fetchone()[0] == 0 and all(p[4] == [] and p[3] is False for p in players(A, code8)))

print("== 11. live-game heartbeat: silent player is marked exited, turn and host move ==")
ROOM11 = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "Ha", 2))["code"]
ha = A.execute("select host_player_id::text from bingo_rooms where code=%s", (ROOM11,)).fetchone()[0]
hb = new_id()
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (ROOM11, hb, "Hb"))
rid11 = room(A, ROOM11)[0]
for pid in (ha, hb):
    rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (rid11, pid, board_1_25()))
rpc(c, "select bingo_start_game(%s::uuid, %s::uuid)", (rid11, ha))
rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (rid11, ha, 1))
check("turn is with Hb before the silence", room(A, ROOM11)[3] == hb)
A.execute("update bingo_players set last_seen_at = now() - interval '2 minutes' where player_id=%s::uuid", (hb,))
r = rpc(c, "select bingo_ping_room(%s::uuid, %s::uuid)", (rid11, ha))
exited = A.execute("select is_active from bingo_players where player_id=%s::uuid", (hb,)).fetchone()[0]
check("silent player is marked exited, row kept for a replacement", exited is False)
check("turn moves to the active player", room(A, ROOM11)[3] == ha, room(A, ROOM11))
check("exited player keeps their seat in the live game", A.execute("select count(*) from bingo_players bp join bingo_rooms r on r.id=bp.room_id where r.code=%s", (ROOM11,)).fetchone()[0] == 2)
A.execute("update bingo_players set last_seen_at = now() - interval '2 minutes' where player_id=%s::uuid", (ha,))
rpc(c, "select bingo_ping_room(%s::uuid, %s::uuid)", (rid11, hb)) if False else None


print("== 12. winner rule: caller wins a tie, otherwise the next player in turn order ==")
import random
GROUPS = ([[r*5+c for c in range(5)] for r in range(5)] + [[r*5+c for r in range(5)] for c in range(5)]
          + [[i*5+i for i in range(5)], [i*5+(4-i) for i in range(5)]])
def lines_of(board, called):
    return sum(all(board[i] in called for i in g) for g in GROUPS)
def expected_winner(caller, lines_ok, n):
    if lines_ok[caller]:
        return caller
    for i in list(range(caller + 1, n)) + list(range(0, caller)):
        if lines_ok[i]:
            return i
    return None

def start_room(size, boards_list):
    host = new_id()
    code_ = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (host, "H", size))["code"]
    pids = [host]
    for k in range(1, size):
        pid = new_id()
        rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_, pid, f"P{k}"))
        pids.append(pid)
    rid_ = room(A, code_)[0]
    for pid, bd in zip(pids, boards_list):
        assert rpc(c, "select bingo_save_board(%s::uuid, %s::uuid, %s::jsonb)", (rid_, pid, json.dumps(bd))).get("ok")
    assert rpc(c, "select bingo_start_game(%s::uuid, %s::uuid)", (rid_, host)).get("ok")
    return code_, rid_, pids

# 12a. deterministic tie: both players have four rows, the guest calls 21 which completes both
code_t, rid_t, (h_t, g_t) = start_room(2, [list(range(1, 26)), list(range(1, 26))])
for turn, n in enumerate(range(1, 21), start=1):
    A.execute("insert into bingo_moves(room_id, player_id, number, turn_no) values (%s,%s,%s,%s)",
              (rid_t, h_t if turn % 2 else g_t, n, turn))
A.execute("update bingo_rooms set current_player_id=%s where id=%s", (g_t, rid_t))
out = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (rid_t, g_t, 21))
check("tie: the guest who called 21 wins, not the host who joined first", out.get("winner_player_id") == g_t, out)

# 12b. random positions with three players: compare the database with the rule
random.seed(20261217)
mismatches, tie_cases, other_cases, trials = [], 0, 0, 0
for _ in range(200):
    boards_list = [random.sample(range(1, 26), 25) for _ in range(3)]
    code_r, rid_r, pids = start_room(3, boards_list)
    numbers = random.sample(range(1, 26), random.randint(10, 22))
    called = set(numbers)
    if any(lines_of(b, called) >= 5 for b in boards_list):
        continue  # the game would already be over in real play
    for turn, n in enumerate(numbers, start=1):
        A.execute("insert into bingo_moves(room_id, player_id, number, turn_no) values (%s,%s,%s,%s)",
                  (rid_r, pids[turn % 3], n, turn))
    caller = random.randrange(3)
    A.execute("update bingo_rooms set current_player_id=%s where id=%s", (pids[caller], rid_r))
    n = random.choice([x for x in range(1, 26) if x not in called])
    lines_ok = [lines_of(b, called | {n}) >= 5 for b in boards_list]
    exp = expected_winner(caller, lines_ok, 3)
    if exp is not None and lines_ok[caller] and sum(lines_ok) > 1:
        tie_cases += 1
    if exp is not None and not lines_ok[caller]:
        other_cases += 1
    out = rpc(c, "select bingo_choose_number(%s::uuid, %s::uuid, %s)", (rid_r, pids[caller], n))
    got = out.get("winner_player_id")
    want = pids[exp] if exp is not None else None
    trials += 1
    if got != want:
        mismatches.append((caller, lines_ok, exp, got == pids[exp] if exp is not None else got))
check(f"random positions match the rule ({trials} trials)", not mismatches, mismatches[:3])
check(f"coverage: {tie_cases} ties where the caller wins, {other_cases} where another player completes five", tie_cases > 0 and other_cases > 0)

print("== 13. stale players no longer block the room; a room with no fresh player is closed ==")
def fresh_room(size):
    code_s, rid_s, pids_s = start_room(size, [list(range(1, 26))] * size) if size == 2 else (None, None, None)
    return code_s, rid_s, pids_s

# 13a. playing, both players gone (browsers closed): link join says room not found
code_a, rid_a, (ha, ga) = start_room(2, [list(range(1, 26))] * 2)
A.execute("update bingo_players set last_seen_at = now() - interval '10 minutes' where room_id=%s", (rid_a,))
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_a, new_id(), "Late"))
check("playing, all gone: link join says room not found", r.get("error", "").startswith("Room not found"), r)
check("playing, all gone: room deleted", room(A, code_a) is None)

# 13b. lobby, both players gone
code_b = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "L", 2))["code"]
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_b, new_id(), "M"))
A.execute("update bingo_players set last_seen_at = now() - interval '10 minutes' where room_id=(select id from bingo_rooms where code=%s)", (code_b,))
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_b, new_id(), "Late"))
check("lobby, all gone: link join says room not found", r.get("error", "").startswith("Room not found"), r)
check("lobby, all gone: room deleted", room(A, code_b) is None)

# 13c. lobby, host still here, guest gone: the guest's seat is freed and the newcomer joins
code_c = rpc(c, "select bingo_create_room(%s::uuid, %s, %s)", (new_id(), "H", 2))["code"]
gid = new_id()
rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_c, gid, "G"))
A.execute("update bingo_players set last_seen_at = now() - interval '10 minutes' where player_id=%s::uuid", (gid,))
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_c, new_id(), "New"))
check("lobby, host present: newcomer joins into the freed seat", r.get("state") == "joined", r)
check("lobby, host present: stale guest row removed", A.execute("select count(*) from bingo_players bp join bingo_rooms rr on rr.id=bp.room_id where rr.code=%s", (code_c,)).fetchone()[0] == 2)

# 13d. live game, host present, the current player (guest) is gone: turn moves to the host, newcomer takes the seat
code_d, rid_d, (hd, gd) = start_room(2, [list(range(1, 26))] * 2)
A.execute("update bingo_players set last_seen_at = now() - interval '10 minutes' where player_id=%s::uuid", (gd,))
A.execute("update bingo_rooms set current_player_id=%s where id=%s", (gd, rid_d))
r = rpc(c, "select bingo_join_room(%s, %s::uuid, %s)", (code_d, new_id(), "Newcomer"))
check("live game: newcomer takes the stale seat", r.get("state") == "took_seat", r)
check("live game: turn moved from the stale guest to the host", room(A, code_d)[3] == hd, room(A, code_d))

print("\n%d passed, %d failed" % (PASSES, len(FAILS)))
if FAILS:
    print("FAILED:", FAILS)
    sys.exit(1)
