-- ============================================================
-- Migration: Online Tic Tac Toe multiplayer (self-contained)
--
-- Creates everything needed for online TTT multiplayer in ONE
-- migration, so a fresh DB running all migrations in order works:
--   * public.room_tictactoe  (game state per room)
--   * public.tictactoe_queue (matchmaking queue)
--   * RLS for both
--   * tictactoe_start / tictactoe_move / tictactoe_find_match /
--     tictactoe_leave_queue RPCs (SECURITY DEFINER)
--   * Realtime publication for both tables
--
-- No dependency on migration 000004 (which may not be applied).
-- Does not modify any earlier migration.
-- x_user <> o_user enforced; only the assigned user can move.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. room_tictactoe (game state)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.room_tictactoe (
    room_id      UUID        NOT NULL PRIMARY KEY
                             REFERENCES public.rooms (id) ON DELETE CASCADE,
    board        TEXT        NOT NULL DEFAULT '         ',
    turn         TEXT        NOT NULL DEFAULT 'X'
                             CHECK (turn IN ('X', 'O')),
    x_user       UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    o_user       UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    status       TEXT        NOT NULL DEFAULT 'playing'
                             CHECK (status IN ('waiting', 'playing', 'finished')),
    winner       TEXT        CHECK (winner IN ('X', 'O', 'draw')),
    winning_line INT[],
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT room_tictactoe_board_len CHECK (char_length(board) = 9),
    CONSTRAINT room_tictactoe_no_self  CHECK (x_user <> o_user)
);

CREATE INDEX IF NOT EXISTS room_tictactoe_status_idx
    ON public.room_tictactoe (status);

-- updated_at trigger
CREATE OR REPLACE FUNCTION public.room_tictactoe_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS room_tictactoe_touch_trg ON public.room_tictactoe;
CREATE TRIGGER room_tictactoe_touch_trg
    BEFORE UPDATE ON public.room_tictactoe
    FOR EACH ROW
    EXECUTE FUNCTION public.room_tictactoe_touch();

-- RLS
ALTER TABLE public.room_tictactoe ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='room_tictactoe' AND policyname='rtt_select_participant') THEN
        CREATE POLICY "rtt_select_participant"
            ON public.room_tictactoe FOR SELECT
            TO authenticated
            USING (
                EXISTS (
                    SELECT 1 FROM public.rooms r
                     WHERE r.id = room_id
                       AND (r.host_id = auth.uid() OR r.guest_id = auth.uid())
                )
            );
    END IF;
END $$;

-- participant helper
CREATE OR REPLACE FUNCTION public.is_room_ttt_participant(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.rooms r
         WHERE r.id = p_room_id
           AND (r.host_id = auth.uid() OR r.guest_id = auth.uid())
    );
$$;

REVOKE ALL ON FUNCTION public.is_room_ttt_participant(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.is_room_ttt_participant(uuid) TO authenticated;

-- ---------- start game ----------
CREATE OR REPLACE FUNCTION public.tictactoe_start(p_room_id uuid)
RETURNS public.room_tictactoe
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid   uuid := auth.uid();
    v_room  public.rooms;
    v_game  public.room_tictactoe%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF v_room.host_id <> v_uid AND v_room.guest_id <> v_uid THEN
        RAISE EXCEPTION 'NOT_A_PARTICIPANT' USING ERRCODE = '42501';
    END IF;
    IF v_room.guest_id IS NULL THEN
        RAISE EXCEPTION 'NEED_TWO_PLAYERS' USING ERRCODE = 'P0005';
    END IF;
    IF v_room.status = 'closed' THEN
        RAISE EXCEPTION 'ROOM_CLOSED' USING ERRCODE = 'P0003';
    END IF;

    INSERT INTO public.room_tictactoe (room_id, board, turn, x_user, o_user, status, winner, winning_line)
    VALUES (p_room_id, '         ', 'X', v_room.host_id, v_room.guest_id, 'playing', NULL, NULL)
    ON CONFLICT (room_id) DO UPDATE
        SET board = '         ', turn = 'X', x_user = v_room.host_id, o_user = v_room.guest_id,
            status = 'playing', winner = NULL, winning_line = NULL, updated_at = now()
    RETURNING * INTO v_game;

    RETURN v_game;
END;
$$;

REVOKE ALL ON FUNCTION public.tictactoe_start(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.tictactoe_start(uuid) TO authenticated;

-- ---------- make move ----------
CREATE OR REPLACE FUNCTION public.tictactoe_move(p_room_id uuid, p_position int)
RETURNS public.room_tictactoe
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid   uuid := auth.uid();
    v_game  public.room_tictactoe%ROWTYPE;
    v_room  public.rooms;
    v_mark  text;
    v_board text;
    v_win   int[];
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;
    IF p_position < 0 OR p_position > 8 THEN
        RAISE EXCEPTION 'INVALID_POSITION' USING ERRCODE = '22003';
    END IF;

    SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id;
    IF NOT FOUND OR (v_room.host_id <> v_uid AND v_room.guest_id <> v_uid) THEN
        RAISE EXCEPTION 'NOT_A_PARTICIPANT' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_game FROM public.room_tictactoe WHERE room_id = p_room_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'GAME_NOT_STARTED' USING ERRCODE = 'P0002';
    END IF;
    IF v_game.status <> 'playing' THEN
        RAISE EXCEPTION 'GAME_NOT_PLAYING' USING ERRCODE = 'P0006';
    END IF;

    IF v_uid = v_game.x_user THEN v_mark := 'X';
    ELSIF v_uid = v_game.o_user THEN v_mark := 'O';
    ELSE RAISE EXCEPTION 'NOT_A_PARTICIPANT' USING ERRCODE = '42501';
    END IF;

    IF v_game.turn <> v_mark THEN
        RAISE EXCEPTION 'NOT_YOUR_TURN' USING ERRCODE = 'P0007';
    END IF;

    v_board := v_game.board;
    IF substr(v_board, p_position + 1, 1) <> ' ' THEN
        RAISE EXCEPTION 'CELL_TAKEN' USING ERRCODE = 'P0008';
    END IF;

    v_board := overlay(v_board placing v_mark from p_position + 1 for 1);

    -- X win?
    IF (substr(v_board,1,1)='X' AND substr(v_board,2,1)='X' AND substr(v_board,3,1)='X') OR
       (substr(v_board,4,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,6,1)='X') OR
       (substr(v_board,7,1)='X' AND substr(v_board,8,1)='X' AND substr(v_board,9,1)='X') OR
       (substr(v_board,1,1)='X' AND substr(v_board,4,1)='X' AND substr(v_board,7,1)='X') OR
       (substr(v_board,2,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,8,1)='X') OR
       (substr(v_board,3,1)='X' AND substr(v_board,6,1)='X' AND substr(v_board,9,1)='X') OR
       (substr(v_board,1,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,9,1)='X') OR
       (substr(v_board,3,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,7,1)='X') THEN
        v_win := CASE
            WHEN substr(v_board,1,1)='X' AND substr(v_board,2,1)='X' AND substr(v_board,3,1)='X' THEN ARRAY[0,1,2]
            WHEN substr(v_board,4,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,6,1)='X' THEN ARRAY[3,4,5]
            WHEN substr(v_board,7,1)='X' AND substr(v_board,8,1)='X' AND substr(v_board,9,1)='X' THEN ARRAY[6,7,8]
            WHEN substr(v_board,1,1)='X' AND substr(v_board,4,1)='X' AND substr(v_board,7,1)='X' THEN ARRAY[0,3,6]
            WHEN substr(v_board,2,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,8,1)='X' THEN ARRAY[1,4,7]
            WHEN substr(v_board,3,1)='X' AND substr(v_board,6,1)='X' AND substr(v_board,9,1)='X' THEN ARRAY[2,5,8]
            WHEN substr(v_board,1,1)='X' AND substr(v_board,5,1)='X' AND substr(v_board,9,1)='X' THEN ARRAY[0,4,8]
            ELSE ARRAY[2,4,6]
        END;
        UPDATE public.room_tictactoe
           SET board = v_board, status = 'finished', winner = 'X', winning_line = v_win, updated_at = now()
         WHERE room_id = p_room_id
        RETURNING * INTO v_game;
        RETURN v_game;
    END IF;

    -- O win?
    IF (substr(v_board,1,1)='O' AND substr(v_board,2,1)='O' AND substr(v_board,3,1)='O') OR
       (substr(v_board,4,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,6,1)='O') OR
       (substr(v_board,7,1)='O' AND substr(v_board,8,1)='O' AND substr(v_board,9,1)='O') OR
       (substr(v_board,1,1)='O' AND substr(v_board,4,1)='O' AND substr(v_board,7,1)='O') OR
       (substr(v_board,2,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,8,1)='O') OR
       (substr(v_board,3,1)='O' AND substr(v_board,6,1)='O' AND substr(v_board,9,1)='O') OR
       (substr(v_board,1,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,9,1)='O') OR
       (substr(v_board,3,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,7,1)='O') THEN
        v_win := CASE
            WHEN substr(v_board,1,1)='O' AND substr(v_board,2,1)='O' AND substr(v_board,3,1)='O' THEN ARRAY[0,1,2]
            WHEN substr(v_board,4,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,6,1)='O' THEN ARRAY[3,4,5]
            WHEN substr(v_board,7,1)='O' AND substr(v_board,8,1)='O' AND substr(v_board,9,1)='O' THEN ARRAY[6,7,8]
            WHEN substr(v_board,1,1)='O' AND substr(v_board,4,1)='O' AND substr(v_board,7,1)='O' THEN ARRAY[0,3,6]
            WHEN substr(v_board,2,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,8,1)='O' THEN ARRAY[1,4,7]
            WHEN substr(v_board,3,1)='O' AND substr(v_board,6,1)='O' AND substr(v_board,9,1)='O' THEN ARRAY[2,5,8]
            WHEN substr(v_board,1,1)='O' AND substr(v_board,5,1)='O' AND substr(v_board,9,1)='O' THEN ARRAY[0,4,8]
            ELSE ARRAY[2,4,6]
        END;
        UPDATE public.room_tictactoe
           SET board = v_board, status = 'finished', winner = 'O', winning_line = v_win, updated_at = now()
         WHERE room_id = p_room_id
        RETURNING * INTO v_game;
        RETURN v_game;
    END IF;

    -- draw?
    IF position(' ' in v_board) = 0 THEN
        UPDATE public.room_tictactoe
           SET board = v_board, status = 'finished', winner = 'draw', winning_line = NULL, updated_at = now()
         WHERE room_id = p_room_id
        RETURNING * INTO v_game;
        RETURN v_game;
    END IF;

    -- continue: switch turn
    UPDATE public.room_tictactoe
       SET board = v_board,
           turn = CASE WHEN v_mark = 'X' THEN 'O' ELSE 'X' END,
           updated_at = now()
     WHERE room_id = p_room_id
    RETURNING * INTO v_game;

    RETURN v_game;
END;
$$;

REVOKE ALL ON FUNCTION public.tictactoe_move(uuid, int) FROM public;
GRANT EXECUTE ON FUNCTION public.tictactoe_move(uuid, int) TO authenticated;

-- ============================================================
-- 2. tictactoe_queue (matchmaking)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.tictactoe_queue (
    user_id     UUID        NOT NULL PRIMARY KEY
                            REFERENCES auth.users (id) ON DELETE CASCADE,
    joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    status      TEXT        NOT NULL DEFAULT 'waiting'
                            CHECK (status IN ('waiting', 'matched')),
    room_id     UUID        REFERENCES public.rooms (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS tictactoe_queue_status_joined_idx
    ON public.tictactoe_queue (status, joined_at);

ALTER TABLE public.tictactoe_queue ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tictactoe_queue' AND policyname='ttq_select_own') THEN
        CREATE POLICY "ttq_select_own" ON public.tictactoe_queue FOR SELECT TO authenticated USING (user_id = auth.uid());
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tictactoe_queue' AND policyname='ttq_insert_own') THEN
        CREATE POLICY "ttq_insert_own" ON public.tictactoe_queue FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tictactoe_queue' AND policyname='ttq_update_own') THEN
        CREATE POLICY "ttq_update_own" ON public.tictactoe_queue FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tictactoe_queue' AND policyname='ttq_delete_own') THEN
        CREATE POLICY "ttq_delete_own" ON public.tictactoe_queue FOR DELETE TO authenticated USING (user_id = auth.uid());
    END IF;
END $$;

-- ---------- find match ----------
CREATE OR REPLACE FUNCTION public.tictactoe_find_match()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid       uuid := auth.uid();
    v_existing  uuid;
    v_candidate uuid;
    v_room      uuid;
    v_code      text;
    v_game      public.room_tictactoe%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    -- already in an active game? return it
    SELECT g.room_id INTO v_existing
      FROM public.room_tictactoe g
     WHERE g.status = 'playing'
       AND (g.x_user = v_uid OR g.o_user = v_uid)
     ORDER BY g.created_at DESC
     LIMIT 1;

    IF v_existing IS NOT NULL THEN
        UPDATE public.tictactoe_queue SET status = 'matched', room_id = v_existing
         WHERE user_id = v_uid;
        RETURN jsonb_build_object('status', 'matched', 'room_id', v_existing);
    END IF;

    IF EXISTS (SELECT 1 FROM public.tictactoe_queue WHERE user_id = v_uid AND status = 'waiting') THEN
        RETURN jsonb_build_object('status', 'waiting');
    END IF;

    SELECT user_id INTO v_candidate
      FROM public.tictactoe_queue
     WHERE status = 'waiting'
       AND user_id <> v_uid
     ORDER BY joined_at
     FOR UPDATE SKIP LOCKED
     LIMIT 1;

    IF v_candidate IS NOT NULL THEN
        INSERT INTO public.rooms (host_id, guest_id, status)
        VALUES (v_uid, v_candidate, 'ready')
        RETURNING id, code INTO v_room, v_code;

        INSERT INTO public.room_tictactoe (room_id, board, turn, x_user, o_user, status)
        VALUES (v_room, '         ', 'X', v_uid, v_candidate, 'playing')
        RETURNING * INTO v_game;

        UPDATE public.tictactoe_queue
           SET status = 'matched', room_id = v_room
         WHERE user_id IN (v_uid, v_candidate);

        INSERT INTO public.tictactoe_queue (user_id, status, room_id)
        VALUES (v_uid, 'matched', v_room)
        ON CONFLICT (user_id) DO UPDATE
            SET status = 'matched', room_id = v_room;

        RETURN jsonb_build_object('status', 'matched', 'room_id', v_room, 'code', v_code);
    END IF;

    INSERT INTO public.tictactoe_queue (user_id, status)
    VALUES (v_uid, 'waiting')
    ON CONFLICT (user_id) DO UPDATE
        SET status = 'waiting', room_id = NULL, joined_at = now();

    RETURN jsonb_build_object('status', 'waiting');
END;
$$;

REVOKE ALL ON FUNCTION public.tictactoe_find_match() FROM public;
GRANT EXECUTE ON FUNCTION public.tictactoe_find_match() TO authenticated;

CREATE OR REPLACE FUNCTION public.tictactoe_leave_queue()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;
    DELETE FROM public.tictactoe_queue WHERE user_id = v_uid AND status = 'waiting';
END;
$$;

REVOKE ALL ON FUNCTION public.tictactoe_leave_queue() FROM public;
GRANT EXECUTE ON FUNCTION public.tictactoe_leave_queue() TO authenticated;

-- ============================================================
-- 3. Realtime publication
-- ============================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'room_tictactoe') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.room_tictactoe';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tictactoe_queue') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.tictactoe_queue';
    END IF;
END;
$$;

COMMIT;
