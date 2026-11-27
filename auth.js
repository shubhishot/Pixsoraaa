// ------------------------------------------------------------
// Landing-page authentication UI (Supabase Email auth).
//
// Features: Sign up (email + password), Log in (email + password),
// Log out, Persistent session, Current-user detection, clear
// success/error messages. Does NOT touch game logic.
// ------------------------------------------------------------

import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

const statusEl = $('auth-status');
const messageEl = $('auth-message');
const logoutBtn = $('logout-btn');
const signupForm = $('signup-form');
const loginForm = $('login-form');
const signupEmail = $('signup-email');
const signupPassword = $('signup-password');
const loginEmail = $('login-email');
const loginPassword = $('login-password');

// profile (public.profiles) — read-only auth unchanged; no secrets, no user_metadata
const profileMenu = $('profile-menu');
const profileDisplayEl = $('profile-display');
const profileForm = $('profile-form');
const profileUsernameInput = $('profile-username');
const profileSaveBtn = $('profile-save');
const profileMessageEl = $('profile-message');

let busy = false;
let profileBusy = false;
let currentUserId = null; // in-memory only; never a key

/* ---------- small helpers ---------- */

function setMessage(text, kind) {
    messageEl.textContent = text || '';
    messageEl.dataset.kind = kind || ''; // 'success' | 'error' | 'info' | ''
}

function setStatus(text) {
    statusEl.textContent = text;
}

function setBusy(value) {
    busy = value;
    [signupForm, loginForm].filter(Boolean).forEach((form) => {
        form.querySelectorAll('input, button').forEach((el) => { el.disabled = value; });
    });
    if (logoutBtn) logoutBtn.disabled = value;
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Render current authenticated state. */
function renderSession(session) {
    const user = session && session.user ? session.user : null;
    if (user) {
        currentUserId = user.id;
        // immediate fallback; upgraded to profile username once fetched
        setStatus(`Signed in as ${user.email || user.id}`);
        if (logoutBtn) logoutBtn.hidden = false;
        refreshProfile(user);
    } else {
        currentUserId = null;
        setStatus('Not signed in.');
        if (logoutBtn) logoutBtn.hidden = true;
        clearProfile();
    }
}

/* ---------- profile: public.profiles (RLS-respecting; no secrets; no user_metadata) ---------- */

function setProfileMessage(text, kind) {
    if (!profileMessageEl) return;
    profileMessageEl.textContent = text || '';
    profileMessageEl.dataset.kind = kind || '';
}

/** Display name precedence: profile.username -> user.email -> user.id -> 'user'. */
function displayUsername(user, profile) {
    const username = profile && typeof profile.username === 'string' ? profile.username.trim() : '';
    if (username) return username;
    if (user && user.email) return user.email;
    if (user && user.id) return user.id;
    return 'user';
}

function clearProfile() {
    if (profileMenu) profileMenu.hidden = true;
    if (profileDisplayEl) profileDisplayEl.textContent = 'Not signed in.';
    if (profileUsernameInput) profileUsernameInput.value = '';
    if (profileForm) profileForm.reset();
    if (profileSaveBtn) profileSaveBtn.disabled = false;
    profileBusy = false;
    setProfileMessage('', '');
}

/**
 * Fetch the authenticated user's own profile. Returns null when no row exists.
 * RLS `profiles_select_own` (`auth.uid() = id`) is enforced by Supabase; no service-role key.
 */
async function fetchProfile(userId) {
    const { data, error } = await supabase
        .from('profiles')
        .select('id, username, avatar_url, created_at')
        .eq('id', userId)
        .maybeSingle();

    if (error) throw error;
    return data ?? null;
}

/** Render username + profile menu; handle missing profile data gracefully. */
function renderProfile(user, profile) {
    const name = displayUsername(user, profile);
    setStatus(`Signed in as ${name}`);

    if (profileDisplayEl) profileDisplayEl.textContent = `Signed in as ${name}`;
    if (profileUsernameInput) profileUsernameInput.value = profile?.username ?? '';
    if (profileMenu) profileMenu.hidden = false;
    if (profileSaveBtn) profileSaveBtn.disabled = false;

    if (!profile) {
        setProfileMessage('Profile not set up yet.', 'info');
    } else if (!profile.username || !String(profile.username).trim()) {
        setProfileMessage('Profile found but username is missing.', 'info');
    } else {
        setProfileMessage('', '');
    }
}

/** After login, fetch + render own profile; never breaks auth on missing data. */
async function refreshProfile(user) {
    if (!user || !user.id) {
        clearProfile();
        return;
    }
    currentUserId = user.id;
    try {
        const profile = await fetchProfile(user.id);
        renderProfile(user, profile);
    } catch (err) {
        // profile fetch failed (network/RLS/missing row): stay signed in, show fallback + message
        renderProfile(user, null);
        setProfileMessage(`Could not load profile: ${err.message}`, 'error');
    }
}

function validateUsername(value) {
    const username = (value || '').trim();
    if (!username) { setProfileMessage('Please enter a username.', 'error'); return null; }
    if (username.length > 50) { setProfileMessage('Username must be 50 characters or fewer.', 'error'); return null; }
    return username;
}

/**
 * Save username to public.profiles for the CURRENT user only.
 * - uses supabase.auth.getUser() to confirm authentication
 * - `update({ username })` only; no `id`, no passwords, no user_metadata in payload
 * - `.eq('id', user.id)` + RLS `profiles_update_own` (`with check auth.uid() = id`)
 * - no service_role; no insert/delete; no schema change
 * - handles unique_violation (23505), RLS denial, no-row/missing profile, generic errors
 */
async function updateUsername(newUsername) {
    const username = validateUsername(newUsername);
    if (!username) return;

    let user = null;
    try {
        user = await getCurrentUser(); // existing Supabase Auth helper; not modified
    } catch (err) {
        setProfileMessage(`You must be logged in: ${err.message}`, 'error');
        return;
    }
    if (!user || !user.id) {
        setProfileMessage('You must be logged in to update your profile.', 'error');
        return;
    }
    currentUserId = user.id;

    profileBusy = true;
    if (profileSaveBtn) profileSaveBtn.disabled = true;
    setProfileMessage('Saving…', 'info');

    try {
        const { data, error } = await supabase
            .from('profiles')
            .update({ username }) // only editable profile field sent; no id/user_metadata/password
            .eq('id', user.id)     // RLS still enforces auth.uid() = id
            .select('id, username, avatar_url, created_at')
            .maybeSingle();

        if (error) {
            if (error.code === '23505') {
                setProfileMessage('Username already taken. Please choose another.', 'error');
            } else {
                setProfileMessage(`Could not save username: ${error.message}`, 'error');
            }
            return;
        }

        if (!data) {
            // RLS denied or no matching row (missing profile data)
            setProfileMessage('Profile not set up yet. Nothing was saved.', 'info');
            return;
        }

        renderProfile(user, data);
        setProfileMessage('Username saved.', 'success');
    } catch (err) {
        setProfileMessage(`Could not save username: ${err.message}`, 'error');
    } finally {
        profileBusy = false;
        if (profileSaveBtn) profileSaveBtn.disabled = false;
    }
}

/* ---------- current-user detection ---------- */

/** Returns the current authenticated user, or null. */
async function getCurrentUser() {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    return data.user ?? null;
}

/** Fetch own public.profiles row; returns null when no profile row exists. */
async function getMyProfile() {
    const user = await getCurrentUser();
    if (!user || !user.id) return null;
    return fetchProfile(user.id);
}

/** On boot: restore persistent session, then keep UI in sync. */
async function restoreSession() {
    try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        renderSession(data.session ?? null);
    } catch (err) {
        renderSession(null);
        setMessage(`Could not restore session: ${err.message}`, 'error');
    }
}

/* ---------- auth actions ---------- */

async function handleSignUp(email, password) {
    const { data, error } = await supabase.auth.signUp({ email, password });

    if (error) {
        setMessage(`Sign up failed: ${error.message}`, 'error');
        return;
    }

    if (data.session) {
        // Signed in immediately (email confirmation disabled or already confirmed).
        renderSession(data.session);
        setMessage('Signed up successfully! You are now logged in.', 'success');
    } else if (data.user && !data.session) {
        // Email confirmation is required by your Supabase project.
        setMessage('Account created. Check your email to confirm your address, then log in.', 'success');
    } else {
        setMessage('Signed up successfully.', 'success');
    }
}

async function handleLogIn(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
        setMessage(`Log in failed: ${error.message}`, 'error');
        return;
    }

    renderSession(data.session ?? null);
    setMessage(`Logged in as ${data.user?.email || 'you'}.`, 'success');
}

async function handleLogOut() {
    const { error } = await supabase.auth.signOut();
    if (error) {
        setMessage(`Log out failed: ${error.message}`, 'error');
        return;
    }
    renderSession(null);
    setMessage('Logged out.', 'success');
}

/* ---------- form wiring ---------- */

function validate(email, password, { requirePassword = true } = {}) {
    const trimmed = email.trim();
    if (!trimmed) { setMessage('Please enter your email.', 'error'); return null; }
    if (!isValidEmail(trimmed)) { setMessage('Please enter a valid email address.', 'error'); return null; }
    if (requirePassword && !password) { setMessage('Please enter your password.', 'error'); return null; }
    if (requirePassword && password.length < 6) { setMessage('Password must be at least 6 characters.', 'error'); return null; }
    return { email: trimmed, password };
}

if (signupForm) signupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const creds = validate(signupEmail.value, signupPassword.value, { requirePassword: true });
    if (!creds) return;

    setBusy(true);
    setMessage('Creating your account…', 'info');
    try {
        await handleSignUp(creds.email, creds.password);
        signupForm.reset();
    } catch (err) {
        setMessage(`Sign up failed: ${err.message}`, 'error');
    } finally {
        setBusy(false);
    }
});

if (loginForm) loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const creds = validate(loginEmail.value, loginPassword.value, { requirePassword: true });
    if (!creds) return;

    setBusy(true);
    setMessage('Logging in…', 'info');
    try {
        await handleLogIn(creds.email, creds.password);
        loginForm.reset();
    } catch (err) {
        setMessage(`Log in failed: ${err.message}`, 'error');
    } finally {
        setBusy(false);
    }
});

logoutBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setMessage('Logging out…', 'info');
    try {
        await handleLogOut();
    } catch (err) {
        setMessage(`Log out failed: ${err.message}`, 'error');
    } finally {
        setBusy(false);
    }
});

/* ---------- profile form wiring ---------- */

if (profileForm) {
    profileForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (profileBusy) return;
        await updateUsername(profileUsernameInput ? profileUsernameInput.value : '');
    });
}

/* ---------- keep UI in sync (persistent session + changes) ---------- */

supabase.auth.onAuthStateChange((event, session) => {
    // session may be null on SIGNED_OUT; never log token contents.
    renderSession(session ?? null);
});

/* ---------- boot ---------- */

setStatus('Checking session…');
restoreSession();

/* ---------- top nav / auth modal ---------- */
(function () {
    const modal = document.getElementById('auth-modal');
    const closeBtn = document.getElementById('auth-modal-close');
    const backdrop = document.getElementById('auth-modal-backdrop');
    const signupBtn = document.getElementById('nav-signup');
    const loginBtn = document.getElementById('nav-login');
    const createRoomBtn = document.getElementById('nav-create-room');
    const randomChatBtn = document.getElementById('nav-random-chat');

    function openModal(mode) {
        if (!modal) return;
        modal.hidden = false;
        document.body.style.overflow = 'hidden';
        // show/hide forms
        const sf = document.getElementById('signup-form');
        const lf = document.getElementById('login-form');
        if (sf && lf) {
            if (mode === 'signup') { sf.style.display = ''; lf.style.display = 'none'; }
            else { sf.style.display = 'none'; lf.style.display = ''; }
        }
    }
    function closeModal() {
        if (!modal) return;
        modal.hidden = true;
        document.body.style.overflow = '';
    }
    if (signupBtn) signupBtn.addEventListener('click', () => openModal('signup'));
    if (loginBtn) loginBtn.addEventListener('click', () => openModal('login'));
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (backdrop) backdrop.addEventListener('click', closeModal);
    if (createRoomBtn) createRoomBtn.addEventListener('click', () => {
        const el = document.getElementById('rooms'); if (el) el.scrollIntoView({ behavior: 'smooth' });
    });
    if (randomChatBtn) randomChatBtn.addEventListener('click', () => {
        const el = document.getElementById('random-chat'); if (el) el.scrollIntoView({ behavior: 'smooth' });
    });
})();
window.PIXSAAR_AUTH = {
    getCurrentUser,
    getMyProfile,
    isAuthenticated: async () => Boolean(await getCurrentUser()),
    getSession: async () => (await supabase.auth.getSession()).data.session ?? null
};
