-- ============================================================
-- Migration: Random Chat matchmaking + sessions + messages
--
-- * public.random_chat_queue   : users currently waiting to be matched
-- * public.random_chat_sessions: a matched pair (user_a, user_b)
-- * public.random_chat_messages: chat within a session
-- * RLS ON for all three; participants only
-- * atomic matching via SECURITY DEFINER RPC using FOR UPDATE SKIP LOCKED
-- * no self-match, no duplicate active session per user
-- * usernames exposed only via a participant-guarded SECURITY DEFINER RPC
-- * all three tables added to the supabase_realtime publication
-- * no changes to profiles / rooms / room_messages / existing RLS
-- ============================================================

BEGIN;

-- ============================================================
-- 1. random_chat_queue
-- ============================================================
CREATE TABLE public.random_chat_queue (
    user_id     UUID        NOT NULL PRIMARY KEY
                            REFERENCES auth.users (id) ON DELETE CASCADE,
    joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    status      TEXT        NOT NULL DEFAULT 'waiting'
                            CHECK (status IN ('waiting', 'matched')),
    session_id  UUID        -- set when matched; FK added after sessions table
);

CREATE INDEX random_chat_queue_status_joined_idx
    ON public.random_chat_queue (status, joined_at);

-- ============================================================
-- 2. random_chat_sessions
-- ============================================================
CREATE TABLE public.random_chat_sessions (
    id          UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
    user_a      UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    user_b      UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    status      TEXT        NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'ended')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at    TIMESTAMPTZ,

    CONSTRAINT random_chat_sessions_no_self CHECK (user_a <> user_b)
);

CREATE INDEX random_chat_sessions_user_a_idx ON public.random_chat_sessions (user_a);
CREATE INDEX random_chat_sessions_user_b_idx ON public.random_chat_sessions (user_b);
CREATE INDEX random_chat_sessions_status_idx  ON public.random_chat_sessions (status);

-- back-fill the FK from queue -> sessions now that sessions exists
ALTER TABLE public.random_chat_queue
    ADD CONSTRAINT random_chat_queue_session_fk
    FOREIGN KEY (session_id) REFERENCES public.random_chat_sessions (id) ON DELETE SET NULL;

-- ============================================================
-- 3. random_chat_messages
-- ============================================================
CREATE TABLE public.random_chat_messages (
    id          UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id  UUID        NOT NULL REFERENCES public.random_chat_sessions (id) ON DELETE CASCADE,
    user_id     UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    message     TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT random_chat_messages_not_blank CHECK (length(btrim(message)) > 0),
    CONSTRAINT random_chat_messages_len       CHECK (char_length(message) <= 1000)
);

CREATE INDEX random_chat_messages_session_created_idx
    ON public.random_chat_messages (session_id, created_at);

-- ============================================================
-- 4. RLS
-- ============================================================
ALTER TABLE public.random_chat_queue    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.random_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.random_chat_messages ENABLE ROW LEVEL SECURITY;

-- queue: own row only
CREATE POLICY "rcq_select_own"
    ON public.random_chat_queue FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

CREATE POLICY "rcq_insert_own"
    ON public.random_chat_queue FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "rcq_update_own"
    ON public.random_chat_queue FOR UPDATE
    TO authenticated
    USING      (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "rcq_delete_own"
    ON public.random_chat_queue FOR DELETE
    TO authenticated
    USING (user_id = auth.uid());

-- sessions: participants only
CREATE POLICY "rcs_select_participant"
    ON public.random_chat_sessions FOR SELECT
    TO authenticated
    USING (user_a = auth.uid() OR user_b = auth.uid());

CREATE POLICY "rcs_update_participant"
    ON public.random_chat_sessions FOR UPDATE
    TO authenticated
    USING      (user_a = auth.uid() OR user_b = auth.uid())
    WITH CHECK (user_a = auth.uid() OR user_b = auth.uid());

-- messages: participants of the session only
CREATE POLICY "rcm_select_participant"
    ON public.random_chat_messages FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.random_chat_sessions s
             WHERE s.id = session_id
               AND (s.user_a = auth.uid() OR s.user_b = auth.uid())
        )
    );

CREATE POLICY "rcm_insert_participant"
    ON public.random_chat_messages FOR INSERT
    TO authenticated
    WITH CHECK (
        user_id = auth.uid()
        AND EXISTS (
            SELECT 1 FROM public.random_chat_sessions s
             WHERE s.id = session_id
               AND (s.user_a = auth.uid() OR s.user_b = auth.uid())
               AND s.status = 'active'
        )
    );

-- no anon policies anywhere; no DELETE on sessions/messages

-- ============================================================
-- 5. SECURITY DEFINER RPCs
-- ============================================================

-- ---------- is_random_chat_participant helper ----------
CREATE OR REPLACE FUNCTION public.is_random_chat_participant(p_session_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.random_chat_sessions s
         WHERE s.id = p_session_id
           AND (s.user_a = auth.uid() OR s.user_b = auth.uid())
    );
$$;

REVOKE ALL ON FUNCTION public.is_random_chat_participant(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.is_random_chat_participant(uuid) TO authenticated;

-- ---------- join queue / match ----------
CREATE OR REPLACE FUNCTION public.random_chat_join()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid       uuid := auth.uid();
    v_existing  uuid;
    v_candidate uuid;
    v_session   uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    -- 1. already in an active session? return it (idempotent)
    SELECT id INTO v_existing
      FROM public.random_chat_sessions
     WHERE status = 'active'
       AND (user_a = v_uid OR user_b = v_uid)
     ORDER BY created_at DESC
     LIMIT 1;

    IF v_existing IS NOT NULL THEN
        -- make sure queue row reflects matched state if present
        UPDATE public.random_chat_queue
           SET status = 'matched', session_id = v_existing
         WHERE user_id = v_uid AND status = 'waiting';
        RETURN jsonb_build_object('status', 'matched', 'session_id', v_existing);
    END IF;

    -- 2. already waiting in queue? just confirm waiting
    IF EXISTS (SELECT 1 FROM public.random_chat_queue WHERE user_id = v_uid AND status = 'waiting') THEN
        RETURN jsonb_build_object('status', 'waiting');
    END IF;

    -- 3. try to atomically pair with another waiting user
    SELECT user_id INTO v_candidate
      FROM public.random_chat_queue
     WHERE status = 'waiting'
       AND user_id <> v_uid
     ORDER BY joined_at
     FOR UPDATE SKIP LOCKED
     LIMIT 1;

    IF v_candidate IS NOT NULL THEN
        -- create the session
        INSERT INTO public.random_chat_sessions (user_a, user_b)
        VALUES (v_uid, v_candidate)
        RETURNING id INTO v_session;

        -- mark both queue rows as matched
        UPDATE public.random_chat_queue
           SET status = 'matched', session_id = v_session
         WHERE user_id IN (v_uid, v_candidate);

        -- ensure the caller has a queue row too (in case they weren't queued yet)
        INSERT INTO public.random_chat_queue (user_id, status, session_id)
        VALUES (v_uid, 'matched', v_session)
        ON CONFLICT (user_id) DO UPDATE
            SET status = 'matched', session_id = v_session;

        RETURN jsonb_build_object('status', 'matched', 'session_id', v_session);
    END IF;

    -- 4. no candidate: enqueue as waiting
    INSERT INTO public.random_chat_queue (user_id, status)
    VALUES (v_uid, 'waiting')
    ON CONFLICT (user_id) DO UPDATE
        SET status = 'waiting', session_id = NULL, joined_at = now();

    RETURN jsonb_build_object('status', 'waiting');
END;
$$;

REVOKE ALL ON FUNCTION public.random_chat_join() FROM public;
GRANT EXECUTE ON FUNCTION public.random_chat_join() TO authenticated;

-- ---------- leave queue ----------
CREATE OR REPLACE FUNCTION public.random_chat_leave_queue()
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
    DELETE FROM public.random_chat_queue
     WHERE user_id = v_uid AND status = 'waiting';
END;
$$;

REVOKE ALL ON FUNCTION public.random_chat_leave_queue() FROM public;
GRANT EXECUTE ON FUNCTION public.random_chat_leave_queue() TO authenticated;

-- ---------- end session ----------
CREATE OR REPLACE FUNCTION public.random_chat_end_session(p_session_id uuid)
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

    UPDATE public.random_chat_sessions
       SET status = 'ended', ended_at = now()
     WHERE id = p_session_id
       AND (user_a = v_uid OR user_b = v_uid)
       AND status = 'active';

    -- clean up queue rows for both participants
    DELETE FROM public.random_chat_queue
     WHERE session_id = p_session_id;
END;
$$;

REVOKE ALL ON FUNCTION public.random_chat_end_session(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.random_chat_end_session(uuid) TO authenticated;

-- ---------- partner username ----------
CREATE OR REPLACE FUNCTION public.random_chat_partner_name(p_session_id uuid)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT p.username
      FROM public.random_chat_sessions s
      JOIN public.profiles p
        ON p.id = CASE WHEN s.user_a = auth.uid() THEN s.user_b ELSE s.user_a END
     WHERE s.id = p_session_id
       AND (s.user_a = auth.uid() OR s.user_b = auth.uid());
$$;

REVOKE ALL ON FUNCTION public.random_chat_partner_name(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.random_chat_partner_name(uuid) TO authenticated;

-- ---------- stale queue cleanup (optional helper) ----------
CREATE OR REPLACE FUNCTION public.random_chat_cleanup_stale(p_minutes int DEFAULT 5)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_count int;
BEGIN
    DELETE FROM public.random_chat_queue
     WHERE status = 'waiting'
       AND joined_at < now() - (p_minutes || ' minutes')::interval;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.random_chat_cleanup_stale(int) FROM public;
GRANT EXECUTE ON FUNCTION public.random_chat_cleanup_stale(int) TO authenticated;

-- ============================================================
-- 6. Realtime publication
-- ============================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'random_chat_queue') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.random_chat_queue';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'random_chat_sessions') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.random_chat_sessions';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'random_chat_messages') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.random_chat_messages';
    END IF;
END;
$$;

COMMIT;
