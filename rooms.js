// ------------------------------------------------------------
// Room system UI (public.rooms). Create room, join by code,
// basic room screen/state. No chat, no multiplayer games.
//
// Uses the SAME shared Supabase client as auth (one bundle, one
// GoTrueClient). Auth implementation is not modified; the current
// user comes from the existing session.
// ------------------------------------------------------------

import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

const section = $('rooms');
const gateEl = $('rooms-gate');
const createPanel = $('rooms-create');
const codeInput = $('room-code-input');
const joinForm = $('room-join-form');
const createBtn = $('room-create-btn');
const messageEl = $('rooms-message');
const roomScreen = $('room-screen');
const roomCodeEl = $('room-screen-code');
const roomStatusEl = $('room-screen-status');
const roomRoleEl = $('room-screen-role');
const roomHostEl = $('room-screen-host');
const roomGuestEl = $('room-screen-guest');
const copyBtn = $('room-copy-btn');
const reloadBtn = $('room-reload-btn');
const closeBtn = $('room-close-btn');
const leaveBtn = $('room-leave-btn');

// chat
const chatForm = $('room-chat-form');
const chatListEl = $('room-messages');
const chatStatusEl = $('room-chat-status');
const chatInput = $('room-chat-input');
const chatSendBtn = $('room-chat-send');

let currentUser = null;
let currentRoom = null;
let roomBusy = false;

// chat state
let chatRoomId = null;
let chatChannel = null;
let chatMessages = [];
let chatNames = new Map(); // user_id -> username
let chatSending = false;
const CHAT_LIMIT = 100;
const CHAT_MAX_LEN = 1000;

// presence state (Supabase Realtime Presence; no DB table)
let presenceRoomId = null;
let presenceChannel = null;
let onlineUserIds = new Set();

/* ---------- helpers ---------- */

function setRoomMessage(text, kind) {
    if (!messageEl) return;
    messageEl.textContent = text || '';
    messageEl.dataset.kind = kind || ''; // 'success' | 'error' | 'info' | ''
}

function setBusy(value) {
    roomBusy = value;
    [createBtn, joinForm, reloadBtn, closeBtn, leaveBtn]
        .filter(Boolean)
        .forEach((el) => { el.disabled = value; });
    if (joinForm) {
        joinForm.querySelectorAll('input, button').forEach((el) => { el.disabled = value; });
    }
}

/** Map a DB error to a readable message. */
function describeError(err, fallback) {
    const msg = (err && err.message) || '';
    if (msg.includes('ROOM_NOT_FOUND')) return 'No room found with that code.';
    if (msg.includes('ROOM_CLOSED')) return 'That room is already closed.';
    if (msg.includes('ROOM_FULL')) return 'That room is full.';
    if (msg.includes('NOT_AUTHENTICATED')) return 'Please log in first.';
    if (err && err.code === '23505') return 'Could not create the room (code collision). Try again.';
    if (err && err.code === '42501') return 'You are not allowed to do that.';
    return msg ? `${fallback}: ${msg}` : fallback;
}

function labelFor(userId) {
    if (!userId) return '—';
    if (currentUser && userId === currentUser.id) return 'You';
    return `${userId.slice(0, 8)}…`;
}

/* ---------- rendering ---------- */

/**
 * Force a panel's visibility.
 *
 * Sets BOTH the `hidden` attribute (accessibility / semantics) and an inline
 * `style.display`. Inline styles outrank every author stylesheet rule, so a
 * stale `[hidden] { display:none }` rule, a cached CSS file, or the UA default
 * for `[hidden]` can never leave a panel that should be visible invisible.
 */
function showEl(el, visible, display) {
    if (!el) return;
    el.hidden = !visible;
    el.style.display = visible ? display : 'none';
}

function renderRoom(room) {
    currentRoom = room || null;

    const signedIn = Boolean(currentUser);
    const inRoom = Boolean(room);

    // Logged out      -> gate only
    // Logged in, free -> Create Room AND Join Room together
    // Logged in, room -> room screen
    showEl(gateEl, !signedIn, 'block');
    showEl(createPanel, signedIn && !inRoom, 'block');
    showEl(joinForm, signedIn && !inRoom, 'grid');
    showEl(roomScreen, inRoom, 'block');

    // chat follows the room: load/subscribe on enter, tear down on leave
    syncChat(room);

    // presence follows the room too: track on enter, untrack on leave/close/logout
    syncPresence(room);

    if (createBtn) createBtn.disabled = !signedIn || inRoom;
// chat state
let chatRoomId = null;
let chatChannel = null;
let chatMessages = [];
let chatNames = new Map(); // user_id -> username
let chatSending = false;
const CHAT_LIMIT = 100;
const CHAT_MAX_LEN = 1000;

    if (createBtn) createBtn.disabled = !signedIn || inRoom;
    if (joinForm) {
        joinForm.querySelectorAll('input, button').forEach((el) => { el.disabled = !signedIn || inRoom; });
    }

    if (!signedIn) return;
    if (!room) return;

    const isHost = currentUser && room.host_id === currentUser.id;
    if (roomCodeEl) roomCodeEl.textContent = room.code || '—';
    if (roomStatusEl) roomStatusEl.textContent = room.status || 'waiting';
    if (roomRoleEl) roomRoleEl.textContent = isHost ? 'Host' : 'Guest';
    if (roomHostEl) roomHostEl.textContent = labelFor(room.host_id);
    if (roomGuestEl) roomGuestEl.textContent = labelFor(room.guest_id);

    if (closeBtn) closeBtn.hidden = !isHost || room.status === 'closed';
    if (leaveBtn) leaveBtn.hidden = isHost;
    if (reloadBtn) reloadBtn.disabled = false;

    if (room.status === 'closed') {
        setRoomMessage('This room is closed.', 'info');
    }
}

/* ---------- current user ---------- */

async function loadUser() {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
        currentUser = null;
        return;
    }
    currentUser = (data.session && data.session.user) || null;
}

/* ---------- room actions ---------- */

async function createRoom() {
    if (roomBusy) return;
    if (!currentUser) { setRoomMessage('Please log in first.', 'error'); return; }

    setBusy(true);
    setRoomMessage('Creating room…', 'info');
    try {
        const { data, error } = await supabase
            .from('rooms')
            .insert({ host_id: currentUser.id }) // code generated by DB default
            .select('id, code, host_id, guest_id, status, created_at, updated_at')
            .maybeSingle();

        if (error) { setRoomMessage(describeError(error, 'Could not create room'), 'error'); return; }
        if (!data) { setRoomMessage('Room was not created.', 'error'); return; }

        renderRoom(data);
        setRoomMessage(`Room created. Share the code ${data.code}.`, 'success');
    } catch (err) {
        setRoomMessage(describeError(err, 'Could not create room'), 'error');
    } finally {
        setBusy(false);
    }
}

async function joinRoom(codeValue) {
    if (roomBusy) return;
    if (!currentUser) { setRoomMessage('Please log in first.', 'error'); return; }

    const code = (codeValue || '').trim().toUpperCase();
    if (code.length !== 6) { setRoomMessage('Enter the 6-character room code.', 'error'); return; }

    setBusy(true);
    setRoomMessage('Joining room…', 'info');
    try {
        const { data, error } = await supabase.rpc('join_room_by_code', { p_code: code });
        if (error) { setRoomMessage(describeError(error, 'Could not join room'), 'error'); return; }
        if (!data) { setRoomMessage('No room found with that code.', 'error'); return; }

        renderRoom(data);
        setRoomMessage(`Joined room ${data.code}.`, 'success');
        if (joinForm) joinForm.reset();
    } catch (err) {
        setRoomMessage(describeError(err, 'Could not join room'), 'error');
    } finally {
        setBusy(false);
    }
}

async function reloadRoom() {
    if (roomBusy || !currentRoom || !currentUser) return;
    setBusy(true);
    try {
        const { data, error } = await supabase
            .from('rooms')
            .select('id, code, host_id, guest_id, status, created_at, updated_at')
            .eq('id', currentRoom.id)
            .maybeSingle();

        if (error) { setRoomMessage(describeError(error, 'Could not refresh room'), 'error'); return; }
        if (!data) { renderRoom(null); setRoomMessage('Room no longer available.', 'info'); return; }
        renderRoom(data);
    } catch (err) {
        setRoomMessage(describeError(err, 'Could not refresh room'), 'error');
    } finally {
        setBusy(false);
    }
}

async function closeRoom() {
    if (roomBusy || !currentRoom || !currentUser) return;
    setBusy(true);
    setRoomMessage('Closing room…', 'info');
    try {
        const { data, error } = await supabase
            .from('rooms')
            .update({ status: 'closed' })
            .eq('id', currentRoom.id)
            .eq('host_id', currentUser.id) // RLS also enforces host-only
            .select('id, code, host_id, guest_id, status, created_at, updated_at')
            .maybeSingle();

        if (error) { setRoomMessage(describeError(error, 'Could not close room'), 'error'); return; }
        if (!data) { setRoomMessage('Nothing was updated.', 'info'); return; }

        renderRoom(data);
        setRoomMessage('Room closed.', 'success');
    } catch (err) {
        setRoomMessage(describeError(err, 'Could not close room'), 'error');
    } finally {
        setBusy(false);
    }
}

/** Guests cannot update the row under RLS, so leaving is local only. */
function leaveRoom() {
    renderRoom(null);
    setRoomMessage('You left the room screen.', 'info');
}

async function copyCode() {
    const code = currentRoom && currentRoom.code;
    if (!code) return;
    try {
        await navigator.clipboard.writeText(code);
        setRoomMessage('Room code copied.', 'success');
    } catch (err) {
        setRoomMessage(`Copy failed. The code is ${code}.`, 'info');
    }
}

/* ---------- sync with auth (no changes to auth itself) ---------- */

async function syncWithAuth() {
    await loadUser();
    if (!currentUser) {
        renderRoom(null);
        setRoomMessage('', '');
        return;
    }
    // restore an existing room for this user (host or guest), if any
    try {
        const { data, error } = await supabase
            .from('rooms')
            .select('id, code, host_id, guest_id, status, created_at, updated_at')
            .or(`host_id.eq.${currentUser.id},guest_id.eq.${currentUser.id}`)
            .neq('status', 'closed')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (error) {
            renderRoom(null);
            setRoomMessage(describeError(error, 'Could not load your room'), 'error');
            return;
        }
        renderRoom(data ?? null);
    } catch (err) {
        renderRoom(null);
    }
}

/* ---------- chat (public.room_messages, RLS + realtime) ---------- */

function setChatStatus(text, kind) {
    if (!chatStatusEl) return;
    chatStatusEl.textContent = text || '';
    chatStatusEl.dataset.kind = kind || ''; // 'success' | 'error' | 'info' | ''
}

/** Username from public.profiles (via room_member_names RPC); ids never shown. */
function nameFor(userId) {
    if (currentUser && userId === currentUser.id) return 'You';
    const name = chatNames.get(userId);
    return (name && String(name).trim()) || 'Unknown';
}

function formatTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderMessages() {
    if (!chatListEl) return;
    const frag = document.createDocumentFragment();

    for (const m of chatMessages) {
        const mine = Boolean(currentUser && m.user_id === currentUser.id);

        const row = document.createElement('div');
        row.className = 'room-chat-item' + (mine ? ' is-mine' : '');

        const meta = document.createElement('div');
        meta.className = 'room-chat-meta';

        const who = document.createElement('span');
        who.className = 'room-chat-who';
        who.textContent = nameFor(m.user_id);

        const at = document.createElement('span');
        at.className = 'room-chat-time';
        at.textContent = formatTime(m.created_at);

        meta.append(who, at);

        const body = document.createElement('p');
        body.className = 'room-chat-text';
        body.textContent = m.message; // textContent: never inject HTML

        row.append(meta, body);
        frag.append(row);
    }

    chatListEl.textContent = '';
    chatListEl.append(frag);
    chatListEl.scrollTop = chatListEl.scrollHeight;
}

function appendMessage(row) {
    if (!row || !row.id) return;
    if (chatMessages.some((m) => m.id === row.id)) return; // dedupe local echo + realtime
    chatMessages.push(row);
    if (chatMessages.length > CHAT_LIMIT) chatMessages.shift();

    // a new author may not be in the cached name map yet
    if (!chatNames.has(row.user_id) && row.user_id !== (currentUser && currentUser.id)) {
        refreshNames(chatRoomId);
    }

    renderMessages();
}

async function loadMemberNames(roomId) {
    const map = new Map();
    if (!roomId) return map;
    const { data, error } = await supabase.rpc('room_member_names', { p_room_id: roomId });
    if (error) return map; // fall back to 'Unknown' rather than break chat
    for (const row of data ?? []) map.set(row.user_id, row.username);
    return map;
}

async function refreshNames(roomId) {
    if (!roomId || roomId !== chatRoomId) return;
    const names = await loadMemberNames(roomId);
    chatNames = names;
    renderMessages();
}

async function loadMessages(roomId) {
    const { data, error } = await supabase
        .from('room_messages')
        .select('id, room_id, user_id, message, created_at')
        .eq('room_id', roomId)
        .order('created_at', { ascending: true })
        .limit(CHAT_LIMIT);

    if (error) throw error;
    return data ?? [];
}

function subscribeToRoom(roomId) {
    if (chatChannel) return;

    chatChannel = supabase
        .channel(`room_messages:${roomId}`)
        .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'room_messages', filter: `room_id=eq.${roomId}` },
            (payload) => {
                const row = payload && payload.new;
                if (!row || row.room_id !== roomId || roomId !== chatRoomId) return;
                appendMessage(row);
                setChatStatus('', '');
            }
        )
        .subscribe();
}

function teardownChat() {
    if (chatChannel) {
        supabase.removeChannel(chatChannel);
        chatChannel = null;
    }
    chatRoomId = null;
    chatMessages = [];
    chatNames = new Map();
    chatSending = false;
    if (chatListEl) chatListEl.textContent = '';
    if (chatInput) chatInput.value = '';
    setChatStatus('', '');
}

/** Called from renderRoom: keep chat in sync with the active room. */
function syncChat(room) {
    const closed = !room || room.status === 'closed';

    if (!room) {
        teardownChat();
        return;
    }

    if (closed) {
        teardownChat();
        if (chatForm) chatForm.style.display = 'none';
        return;
    }

    if (chatForm) chatForm.style.display = 'flex';

    if (chatRoomId === room.id) return; // already wired for this room

    teardownChat();
    chatRoomId = room.id;
    startChat(room.id);
}

async function startChat(roomId) {
    setChatStatus('Loading messages…', 'info');

    try {
        const [names, rows] = await Promise.all([loadMemberNames(roomId), loadMessages(roomId)]);
        if (chatRoomId !== roomId) return; // room changed while loading

        chatNames = names;
        chatMessages = rows;
        renderMessages();
        setChatStatus(rows.length ? '' : 'No messages yet — say hi.', 'info');
    } catch (err) {
        if (chatRoomId !== roomId) return;
        setChatStatus(`Could not load messages: ${err.message}`, 'error');
    }

    subscribeToRoom(roomId);
}

async function sendMessage(event) {
    if (event) event.preventDefault();
    if (chatSending) return;
    if (!currentUser || !currentRoom) return;
    if (currentRoom.status === 'closed') {
        setChatStatus('This room is closed.', 'error');
        return;
    }

    const text = (chatInput ? chatInput.value : '').trim();
    if (!text) return;
    if (text.length > CHAT_MAX_LEN) {
        setChatStatus(`Message must be ${CHAT_MAX_LEN} characters or fewer.`, 'error');
        return;
    }

    chatSending = true;
    if (chatSendBtn) chatSendBtn.disabled = true;

    try {
        // RLS: insert allowed only when user_id = auth.uid() and caller is a member
        const { data, error } = await supabase
            .from('room_messages')
            .insert({ room_id: currentRoom.id, user_id: currentUser.id, message: text })
            .select('id, room_id, user_id, message, created_at')
            .maybeSingle();

        if (error) {
            setChatStatus(describeError(error, 'Could not send message'), 'error');
            return;
        }

        if (data) appendMessage(data); // instant local echo; realtime copy is deduped by id
        if (chatInput) chatInput.value = '';
        setChatStatus('', '');
    } catch (err) {
        setChatStatus(`Could not send message: ${err.message}`, 'error');
    } finally {
        chatSending = false;
        if (chatSendBtn) chatSendBtn.disabled = false;
    }
}

/* ---------- presence (Supabase Realtime Presence; no DB table) ---------- */

function renderPresence() {
    const el = $('room-online');
    if (!el) return;

    const ids = [...onlineUserIds];
    if (!ids.length) {
        el.textContent = 'No one online';
        el.dataset.empty = 'true';
        return;
    }
    delete el.dataset.empty;

    const frag = document.createDocumentFragment();
    for (const id of ids) {
        const item = document.createElement('span');
        item.className = 'room-online-item' + (currentUser && id === currentUser.id ? ' is-you' : '');
        item.textContent = (currentUser && id === currentUser.id) ? 'You' : ((chatNames.get(id) || '').trim() || 'Unknown');
        frag.append(item);
    }
    el.textContent = '';
    el.append(frag);
}

function teardownPresence() {
    if (presenceChannel) {
        supabase.removeChannel(presenceChannel);
        presenceChannel = null;
    }
    presenceRoomId = null;
    onlineUserIds = new Set();
    renderPresence();
}

function syncPresence(room) {
    const closed = !room || room.status === 'closed';

    if (!room) {
        teardownPresence();
        return;
    }

    if (closed) {
        teardownPresence();
        return;
    }

    if (presenceRoomId === room.id) return; // already tracking this room

    teardownPresence();
    presenceRoomId = room.id;
    startPresence(room.id);
}

async function startPresence(roomId) {
    // make sure usernames are available (reuse chat's loader)
    if (!chatNames.size) {
        try { chatNames = await loadMemberNames(roomId); } catch (e) { /* ignore */ }
    }

    const channel = supabase.channel(`room_presence:${roomId}`, {
        config: { presence: { key: currentUser ? currentUser.id : undefined } }
    });

    channel.on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const ids = new Set();
        for (const key of Object.keys(state)) {
            const entries = state[key] || [];
            for (const entry of entries) {
                if (entry && entry.user_id) ids.add(entry.user_id);
            }
        }
        onlineUserIds = ids;
        renderPresence();
    });

    channel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && currentUser) {
            await channel.track({ user_id: currentUser.id, online_at: new Date().toISOString() });
        }
    });

    presenceChannel = channel;
}
/* ---------- wiring ---------- */

if (createBtn) createBtn.addEventListener('click', createRoom);
if (joinForm) {
    joinForm.addEventListener('submit', (event) => {
        event.preventDefault();
        joinRoom(codeInput ? codeInput.value : '');
    });
}
if (reloadBtn) reloadBtn.addEventListener('click', reloadRoom);
if (closeBtn) closeBtn.addEventListener('click', closeRoom);
if (leaveBtn) leaveBtn.addEventListener('click', leaveRoom);
if (copyBtn) copyBtn.addEventListener('click', copyCode);
const startMatchBtn = $('room-start-match');
if (startMatchBtn) startMatchBtn.addEventListener('click', async () => {
    if (!currentRoom || !currentUser) { setRoomMessage('Join a room first.', 'error'); return; }
    if (!currentRoom.guest_id) { setRoomMessage('Waiting for a second player to join the room.', 'info'); return; }
    try {
        await supabase.rpc('tictactoe_start', { p_room_id: currentRoom.id });
        window.location.href = 'tictactoe.html?room=' + encodeURIComponent(currentRoom.id);
    } catch (e) {
        setRoomMessage(e.message || 'Could not start match.', 'error');
    }
});
if (chatForm) chatForm.addEventListener('submit', sendMessage);
if (codeInput) {
    codeInput.addEventListener('input', () => {
        codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    });
}

supabase.auth.onAuthStateChange(() => { syncWithAuth(); });

/* ---------- boot ---------- */

if (section) {
    renderRoom(null);
    syncWithAuth();
}
