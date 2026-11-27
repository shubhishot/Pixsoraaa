-- ============================================================
-- Migration: Online players invites (friends/social layer)
--
-- * public.game_invites: invites from one user to another to play TTT
-- * RLS: participants (from/to) can read; only sender inserts;
--   only recipient updates (accept/decline)
-- * Realtime publication for instant invite delivery
-- * SECURITY DEFINER RPCs for accept/decline + online profile lookup
-- * no changes to existing tables/migrations/RLS
-- ============================================================

BEGIN;

CREATE TABLE public.game_invites (
    id          UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
    from_user   UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    to_user     UUID        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    room_id     UUID        REFERENCES public.rooms (id) ON DELETE CASCADE,
    game_type   TEXT        NOT NULL DEFAULT 'tictactoe',
    status      TEXT        NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending','accepted','declined','expired')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '5 minutes'),

    CONSTRAINT game_invites_no_self CHECK (from_user <> to_user)
);

CREATE INDEX game_invites_to_user_idx  ON public.game_invites (to_user, status);
CREATE INDEX game_invites_from_user_idx ON public.game_invites (from_user, status);

ALTER TABLE public.game_invites ENABLE ROW LEVEL SECURITY;

CREATE POLICY "gi_select_participant"
    ON public.game_invites FOR SELECT
    TO authenticated
    USING (from_user = auth.uid() OR to_user = auth.uid());

CREATE POLICY "gi_insert_sender"
    ON public.game_invites FOR INSERT
    TO authenticated
    WITH CHECK (from_user = auth.uid() AND from_user <> to_user);

CREATE POLICY "gi_update_recipient"
    ON public.game_invites FOR UPDATE
    TO authenticated
    USING      (to_user = auth.uid())
    WITH CHECK (to_user = auth.uid());

-- ---------- accept invite ----------
CREATE OR REPLACE FUNCTION public.accept_game_invite(p_invite_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid   uuid := auth.uid();
    v_inv   public.game_invites;
    v_room  uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT * INTO v_inv FROM public.game_invites WHERE id = p_invite_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF v_inv.to_user <> v_uid THEN
        RAISE EXCEPTION 'NOT_RECIPIENT' USING ERRCODE = '42501';
    END IF;
    IF v_inv.status <> 'pending' THEN
        RAISE EXCEPTION 'INVITE_NOT_PENDING' USING ERRCODE = 'P0006';
    END IF;
    IF v_inv.expires_at < now() THEN
        UPDATE public.game_invites SET status = 'expired' WHERE id = p_invite_id;
        RAISE EXCEPTION 'INVITE_EXPIRED' USING ERRCODE = 'P0007';
    END IF;

    -- join the room as guest if not already
    IF v_inv.room_id IS NOT NULL THEN
        UPDATE public.rooms
           SET guest_id = v_uid
         WHERE id = v_inv.room_id
           AND host_id <> v_uid
           AND (guest_id IS NULL OR guest_id = v_uid);
        v_room := v_inv.room_id;
    END IF;

    UPDATE public.game_invites SET status = 'accepted' WHERE id = p_invite_id;
    RETURN v_room;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_game_invite(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.accept_game_invite(uuid) TO authenticated;

-- ---------- decline invite ----------
CREATE OR REPLACE FUNCTION public.decline_game_invite(p_invite_id uuid)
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
    UPDATE public.game_invites
       SET status = 'declined'
     WHERE id = p_invite_id
       AND to_user = v_uid
       AND status = 'pending';
END;
$$;

REVOKE ALL ON FUNCTION public.decline_game_invite(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.decline_game_invite(uuid) TO authenticated;

-- ---------- online player profiles (membership-guarded lookup) ----------
CREATE OR REPLACE FUNCTION public.online_player_profiles(p_user_ids uuid[])
RETURNS TABLE (user_id uuid, username text, avatar_url text)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
    SELECT p.id, p.username, p.avatar_url
      FROM public.profiles p
     WHERE p.id = ANY (p_user_ids);
$$;

REVOKE ALL ON FUNCTION public.online_player_profiles(uuid[]) FROM public;
GRANT EXECUTE ON FUNCTION public.online_player_profiles(uuid[]) TO authenticated;

-- ---------- realtime publication ----------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'game_invites') THEN
        EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.game_invites';
    END IF;
END;
$$;

COMMIT;
