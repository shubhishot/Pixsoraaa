-- ============================================================
-- Migration: public.room_messages + RLS + realtime + names RPC
--
-- * messages belong to a room and an auth user, cascade on delete
-- * RLS ON: read/write only for members of that room
-- * membership is decided by auth.uid() via a SECURITY DEFINER helper
--   (no user_metadata, no service_role key, no anon access)
-- * usernames are exposed only through a membership-guarded RPC so
--   public.profiles keeps its own-row-only RLS
-- * table added to the supabase_realtime publication
-- ============================================================

BEGIN;

-- ---------- membership helper ----------
-- SECURITY DEFINER so it can read public.rooms regardless of rooms RLS,
-- while still re-checking identity against auth.uid() itself.
CREATE OR REPLACE FUNCTION public.is_room_member(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.rooms r
         WHERE r.id = p_room_id
           AND (r.host_id = auth.uid() OR r.guest_id = auth.uid())
    );
$$;

REVOKE ALL ON FUNCTION public.is_room_member(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.is_room_member(uuid) TO authenticated;

-- ---------- table ----------
CREATE TABLE public.room_messages (
    id          UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id     UUID        NOT NULL REFERENCES public.rooms (id) ON DELETE CASCADE,
    user_id     UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    message     TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT room_messages_message_not_blank CHECK (length(btrim(message)) > 0),
    CONSTRAINT room_messages_message_len       CHECK (char_length(message) <= 1000)
);

CREATE INDEX room_messages_room_created_idx
    ON public.room_messages (room_id, created_at);

-- ---------- Row Level Security ----------
ALTER TABLE public.room_messages ENABLE ROW LEVEL SECURITY;

-- read: only members of that room
CREATE POLICY "room_messages_select_member"
    ON public.room_messages FOR SELECT
    TO authenticated
    USING (public.is_room_member(room_id));

-- send: only members, and only as yourself (user_id cannot be spoofed)
CREATE POLICY "room_messages_insert_member"
    ON public.room_messages FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid() AND public.is_room_member(room_id));

-- no UPDATE / DELETE policies (messages are immutable for now)
-- no anon policy

-- ---------- usernames for members of a room ----------
-- Lets the client show usernames without opening public.profiles.
-- Returns nothing unless the caller is a member of p_room_id.
CREATE OR REPLACE FUNCTION public.room_member_names(p_room_id uuid)
RETURNS TABLE (user_id uuid, username text)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT p.id, p.username
      FROM public.profiles p
     WHERE p.id IN (
             SELECT r.host_id FROM public.rooms r WHERE r.id = p_room_id
             UNION
             SELECT r.guest_id FROM public.rooms r
              WHERE r.id = p_room_id AND r.guest_id IS NOT NULL
           )
       AND public.is_room_member(p_room_id);
$$;

REVOKE ALL ON FUNCTION public.room_member_names(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.room_member_names(uuid) TO authenticated;

-- ---------- realtime ----------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = 'room_messages'
    ) THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.room_messages';
    END IF;
END;
$$;

COMMIT;
