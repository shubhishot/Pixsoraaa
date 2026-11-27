-- ============================================================
-- Migration: public.profiles + RLS + signup trigger
--
-- * public.profiles linked to auth.users(id) ON DELETE CASCADE
-- * username: TEXT, NOT NULL, UNIQUE
-- * avatar_url: TEXT, optional
-- * created_at: TIMESTAMPTZ NOT NULL DEFAULT now()
-- * no password column (passwords stay in auth.users / Supabase Auth)
-- * Row Level Security ON; authenticated users can only create/read/update
--   their own profile; no DELETE policy; no anon policy
-- * authorization uses auth.uid(), NOT user_metadata/raw_user_meta_data
-- * auto-create profile row on new auth user (SECURITY DEFINER trigger)
-- * no service_role / secret key used
-- ============================================================

BEGIN;

-- ---------- table ----------
CREATE TABLE public.profiles (
    id          UUID        NOT NULL PRIMARY KEY
                            REFERENCES auth.users (id) ON DELETE CASCADE,
    username    TEXT        NOT NULL UNIQUE,
    avatar_url  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT profiles_username_not_empty CHECK (length(trim(username)) > 0)
);

-- ---------- Row Level Security ----------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- read own profile only
CREATE POLICY "profiles_select_own"
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (auth.uid() = id);

-- create only own profile; id must equal auth.uid()
CREATE POLICY "profiles_insert_own"
    ON public.profiles
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = id);

-- update only own profile; cannot reassign id to another user; cannot null username
CREATE POLICY "profiles_update_own"
    ON public.profiles
    FOR UPDATE
    TO authenticated
    USING      (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

-- no DELETE policy (direct delete denied; row removed via auth.users cascade)
-- no anon policy (logged-out users cannot read/create/update profiles)

-- ---------- automatic profile creation on signup ----------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profiles (id, username)
    VALUES (
        new.id,
        'user_' || replace(new.id::text, '-', '')   -- guaranteed-unique default username
    );
    RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_user();

COMMIT;
