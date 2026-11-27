// ------------------------------------------------------------
// Random Chat matchmaking client.
//
// Uses the SAME shared Supabase client. Auth is not modified; the
// current user comes from the existing session. Room chat is untouched.
// ------------------------------------------------------------
import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

// ---------- DOM refs ----------
const section        = $('random-chat');
const gateEl         = $('rc-gate');
const idleEl         = $('rc-idle');
const searchingEl    = $('rc-searching');
const matchedEl      = $('rc-matched');
const findBtn        = $('rc-find-btn');
const cancelBtn      = $('rc-cancel-btn');
const endBtn         = $('rc-end-btn');
const nextBtn        = $('rc-next-btn');
const msgEl          = $('rc-message');
const partnerEl      = $('rc-partner');
const messagesEl     = $('rc-messages');
const statusEl       = $('rc-status');
const inputEl        = $('rc-input');
const sendBtn        = $('rc-send-btn');
const formEl         = $('rc-form');
const onlineEl       = $('rc-online');

// ---------- state ----------
let currentUser = null;
let state = 'idle'; // 'idle' | 'searching' | 'matched'
let sessionId = null;
let partnerName = '';
let messages = [];
let sending = false;
let msgChannel = null;       // postgres_changes on random_chat_messages
let sessionChannel = null;   // presence on random_chat:session:<id>
let lobbyChannel = null;     // presence on random_chat:lobby
let onlineCount = 0;
const MSG_LIMIT = 100;
const MSG_MAX = 1000;

/* ---------- helpers ---------- */
function setMsg(text, kind) {
    if (!msgEl) return;
    msgEl.textContent = text || '';
    msgEl.dataset.kind = kind || '';
}

function showEl(el, visible, display) {
    if (!el) return;
    el.hidden = !visible;
    el.style.display = visible ? display : 'none';
}

function nameFor(userId) {
    if (currentUser && userId === currentUser.id) return 'You';
    return partnerName || 'Partner';
}

function formatTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/* ---------- rendering ---------- */
function renderState() {
    const signedIn = Boolean(currentUser);
    showEl(gateEl, !signedIn, 'block');
    showEl(idleEl, signedIn && state === 'idle', 'block');
    showEl(searchingEl, signedIn && state === 'searching', 'block');
    showEl(matchedEl, signedIn && state === 'matched', 'block');
    if (findBtn) findBtn.disabled = !signedIn || state !== 'idle';
    if (cancelBtn) cancelBtn.disabled = !signedIn || state !== 'searching';
}

function renderMessages() {
    if (!messagesEl) return;
    const frag = document.createDocumentFragment();
    for (const m of messages) {
        const mine = Boolean(currentUser && m.user_id === currentUser.id);
        const row = document.createElement('div');
        row.className = 'rc-msg' + (mine ? ' is-mine' : '');
        const meta = document.createElement('div');
        meta.className = 'rc-meta';
        const who = document.createElement('span');
        who.className = 'rc-who';
        who.textContent = nameFor(m.user_id);
        const at = document.createElement('span');
        at.className = 'rc-time';
        at.textContent = formatTime(m.created_at);
        meta.append(who, at);
        const body = document.createElement('p');
        body.className = 'rc-text';
        body.textContent = m.message;
        row.append(meta, body);
        frag.append(row);
    }
    messagesEl.textContent = '';
    messagesEl.append(frag);
    messagesEl.scrollTop = messagesEl.scrollHeight;
}

function appendMessage(row) {
    if (!row || !row.id) return;
    if (messages.some((m) => m.id === row.id)) return;
    messages.push(row);
    if (messages.length > MSG_LIMIT) messages.shift();
    renderMessages();
}

function renderOnline() {
    if (!onlineEl) return;
    onlineEl.textContent = onlineCount ? `${onlineCount} searching` : '';
}

/* ---------- teardown helpers ---------- */
function teardownMsgChannel() {
    if (msgChannel) { supabase.removeChannel(msgChannel); msgChannel = null; }
}

function teardownSessionChannel() {
    if (sessionChannel) { supabase.removeChannel(sessionChannel); sessionChannel = null; }
}

function teardownLobbyChannel() {
    if (lobbyChannel) { supabase.removeChannel(lobbyChannel); lobbyChannel = null; }
}

function resetChat() {
    messages = [];
    if (messagesEl) messagesEl.textContent = '';
    if (inputEl) inputEl.value = '';
    if (statusEl) statusEl.textContent = '';
    partnerName = '';
    if (partnerEl) partnerEl.textContent = '—';
}

/* ---------- lobby presence ---------- */
function startLobbyPresence() {
    if (lobbyChannel) return;
    const ch = supabase.channel('random_chat:lobby', {
        config: { presence: { key: currentUser ? currentUser.id : undefined } }
    });
    ch.on('presence', { event: 'sync' }, () => {
        const st = ch.presenceState();
        let n = 0;
        for (const k of Object.keys(st)) {
            const arr = st[k] || [];
            n += arr.length;
        }
        onlineCount = n;
        renderOnline();
    });
    ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && currentUser) {
            await ch.track({ user_id: currentUser.id, username: (await loadMyUsername()) });
        }
    });
    lobbyChannel = ch;
}

async function loadMyUsername() {
    try {
        const { data } = await supabase.rpc('room_member_names', { p_room_id: null }).catch(() => ({ data: null }));
        // fallback: profiles own row
    } catch (e) {}
    // Use profiles directly (own row allowed by RLS)
    try {
        const { data } = await supabase.from('profiles').select('username').eq('id', currentUser.id).maybeSingle();
        return (data && data.username) || 'You';
    } catch (e) { return 'You'; }
}

/* ---------- session presence (partner disconnect) ---------- */
function startSessionPresence(sid) {
    teardownSessionChannel();
    const ch = supabase.channel(`random_chat:session:${sid}`, {
        config: { presence: { key: currentUser ? currentUser.id : undefined } }
    });
    ch.on('presence', { event: 'leave' }, (payload) => {
        const left = (payload && payload.leftPresences) || [];
        for (const p of left) {
            if (p && p.user_id && p.user_id !== (currentUser && currentUser.id)) {
                setMsg('Partner left the chat.', 'info');
                // auto-end
                endSession(true);
            }
        }
    });
    ch.on('presence', { event: 'sync' }, () => {
        const st = ch.presenceState();
        const keys = Object.keys(st);
        if (keys.length < 2 && state === 'matched') {
            // partner gone
        }
    });
    ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && currentUser) {
            await ch.track({ user_id: currentUser.id, online_at: new Date().toISOString() });
        }
    });
    sessionChannel = ch;
}

/* ---------- message subscription ---------- */
function subscribeMessages(sid) {
    teardownMsgChannel();
    msgChannel = supabase
        .channel(`random_chat_msgs:${sid}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'random_chat_messages', filter: `session_id=eq.${sid}` },
            (payload) => {
                const row = payload && payload.new;
                if (!row || row.session_id !== sessionId) return;
                appendMessage(row);
            })
        .subscribe();
}

/* ---------- load history ---------- */
async function loadHistory(sid) {
    const { data, error } = await supabase
        .from('random_chat_messages')
        .select('id, session_id, user_id, message, created_at')
        .eq('session_id', sid)
        .order('created_at', { ascending: true })
        .limit(MSG_LIMIT);
    if (error) throw error;
    messages = data ?? [];
    renderMessages();
}

/* ---------- actions ---------- */
async function findChat() {
    if (!currentUser) { setMsg('Please log in first.', 'error'); return; }
    state = 'searching';
    renderState();
    setMsg('Searching for a partner…', 'info');

    try {
        const { data, error } = await supabase.rpc('random_chat_join');
        if (error) { setMsg(error.message || 'Could not search.', 'error'); state = 'idle'; renderState(); return; }
        const res = data || {};
        if (res.status === 'matched' && res.session_id) {
            await enterMatch(res.session_id);
        } else {
            state = 'searching';
            renderState();
            setMsg('Searching for a partner…', 'info');
        }
    } catch (e) {
        setMsg(e.message || 'Could not search.', 'error');
        state = 'idle';
        renderState();
    }
}

async function enterMatch(sid) {
    sessionId = sid;
    state = 'matched';
    renderState();
    resetChat();
    // partner name
    try {
        const { data, error } = await supabase.rpc('random_chat_partner_name', { p_session_id: sid });
        partnerName = (data && String(data).trim()) || 'Partner';
    } catch (e) { partnerName = 'Partner'; }
    if (partnerEl) partnerEl.textContent = partnerName;

    // load history + subscribe
    try {
        await loadHistory(sid);
    } catch (e) {
        setMsg('Could not load messages: ' + (e.message || e), 'error');
    }
    subscribeMessages(sid);
    startSessionPresence(sid);
    setMsg(`Matched with ${partnerName}. Say hi!`, 'success');
}

async function cancelSearch() {
    try { await supabase.rpc('random_chat_leave_queue'); } catch (e) {}
    state = 'idle';
    renderState();
    setMsg('', '');
}

async function endSession(silent) {
    const sid = sessionId;
    sessionId = null;
    state = 'idle';
    teardownMsgChannel();
    teardownSessionChannel();
    if (sid) {
        try { await supabase.rpc('random_chat_end_session', { p_session_id: sid }); } catch (e) {}
    }
    resetChat();
    renderState();
    if (!silent) setMsg('Chat ended.', 'info');
}

async function nextChat() {
    await endSession(true);
    await findChat();
}

async function sendMessage(ev) {
    if (ev) ev.preventDefault();
    if (sending) return;
    if (!currentUser || !sessionId) return;
    const text = (inputEl ? inputEl.value : '').trim();
    if (!text) return;
    if (text.length > MSG_MAX) { setMsg(`Message must be ${MSG_MAX} chars or fewer.`, 'error'); return; }

    sending = true;
    if (sendBtn) sendBtn.disabled = true;
    try {
        const { data, error } = await supabase
            .from('random_chat_messages')
            .insert({ session_id: sessionId, user_id: currentUser.id, message: text })
            .select('id, session_id, user_id, message, created_at')
            .maybeSingle();
        if (error) { setMsg(error.message || 'Could not send.', 'error'); return; }
        if (data) appendMessage(data);
        if (inputEl) inputEl.value = '';
        setMsg('', '');
    } catch (e) {
        setMsg(e.message || 'Could not send.', 'error');
    } finally {
        sending = false;
        if (sendBtn) sendBtn.disabled = false;
    }
}

/* ---------- auth sync ---------- */
async function syncWithAuth() {
    const { data } = await supabase.auth.getSession();
    currentUser = (data && data.session && data.session.user) || null;
    if (!currentUser) {
        // cleanup
        if (sessionId) await endSession(true);
        else if (state === 'searching') await cancelSearch();
        state = 'idle';
        sessionId = null;
        teardownLobbyChannel();
        renderState();
        setMsg('', '');
        return;
    }
    // start lobby presence
    startLobbyPresence();
    renderState();
}

/* ---------- wiring ---------- */
if (findBtn) findBtn.addEventListener('click', findChat);
if (cancelBtn) cancelBtn.addEventListener('click', cancelSearch);
if (endBtn) endBtn.addEventListener('click', () => endSession(false));
if (nextBtn) nextBtn.addEventListener('click', nextChat);
if (formEl) formEl.addEventListener('submit', sendMessage);

supabase.auth.onAuthStateChange(() => { syncWithAuth(); });

/* ---------- boot ---------- */
if (section) {
    state = 'idle';
    renderState();
    syncWithAuth();
}

// cleanup on page unload
window.addEventListener('pagehide', () => {
    if (sessionId) {
        try { supabase.rpc('random_chat_end_session', { p_session_id: sessionId }); } catch (e) {}
    } else if (state === 'searching') {
        try { supabase.rpc('random_chat_leave_queue'); } catch (e) {}
    }
    teardownMsgChannel();
    teardownSessionChannel();
    teardownLobbyChannel();
});
