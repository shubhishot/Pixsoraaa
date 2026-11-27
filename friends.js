// ------------------------------------------------------------
// Online Players / Friends social layer.
// Uses Supabase Realtime Presence (no DB table for status).
// Invites via public.game_invites (realtime).
// ------------------------------------------------------------
import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

const section   = $('online-players');
const listEl    = $('op-list');
const invitesEl = $('op-invites');
const statusEl  = $('op-status');

let currentUser = null;
let presenceChan = null;
let invitesChan = null;
let onlineIds = new Set();
let profiles = new Map(); // user_id -> {username, avatar_url}

function showEl(el, v, d) { if (!el) return; el.hidden = !v; el.style.display = v ? d : 'none'; }

async function loadProfiles(ids) {
    if (!ids.length) return;
    try {
        const { data } = await supabase.rpc('online_player_profiles', { p_user_ids: ids });
        for (const row of data ?? []) profiles.set(row.user_id, { username: row.username, avatar_url: row.avatar_url });
    } catch (e) {}
}

function renderOnline() {
    if (!listEl) return;
    const ids = [...onlineIds].filter((id) => id !== (currentUser && currentUser.id));
    if (!ids.length) { listEl.textContent = 'No other players online.'; return; }
    const frag = document.createDocumentFragment();
    for (const id of ids) {
        const p = profiles.get(id) || {};
        const row = document.createElement('div');
        row.className = 'op-row';
        if (p.avatar_url) {
            const img = document.createElement('img');
            img.className = 'op-avatar'; img.src = p.avatar_url; img.alt = '';
            row.append(img);
        } else {
            const av = document.createElement('span');
            av.className = 'op-avatar op-avatar-fallback';
            av.textContent = (p.username || '?').slice(0,1).toUpperCase();
            row.append(av);
        }
        const name = document.createElement('span');
        name.className = 'op-name';
        name.textContent = p.username || id.slice(0,8) + '…';
        row.append(name);
        const btn = document.createElement('button');
        btn.className = 'rooms-button'; btn.type = 'button'; btn.textContent = 'Play';
        btn.addEventListener('click', () => invite(id));
        row.append(btn);
        frag.append(row);
    }
    listEl.textContent = ''; listEl.append(frag);
}

async function invite(toUserId) {
    if (!currentUser) return;
    if (toUserId === currentUser.id) return;
    // create a room for the match
    try {
        const { data: room, error: rerr } = await supabase.from('rooms').insert({ host_id: currentUser.id }).select('id').maybeSingle();
        if (rerr || !room) { if (statusEl) statusEl.textContent = 'Could not create match room.'; return; }
        const { error } = await supabase.from('game_invites').insert({ from_user: currentUser.id, to_user: toUserId, room_id: room.id });
        if (error) { if (statusEl) statusEl.textContent = error.message; return; }
        if (statusEl) statusEl.textContent = 'Invite sent.';
    } catch (e) { if (statusEl) statusEl.textContent = e.message; }
}

function renderInvites(invites) {
    if (!invitesEl) return;
    const pending = invites.filter((i) => i.status === 'pending' && i.to_user === (currentUser && currentUser.id));
    if (!pending.length) { invitesEl.textContent = ''; return; }
    const frag = document.createDocumentFragment();
    for (const inv of pending) {
        const row = document.createElement('div');
        row.className = 'op-invite';
        const fromName = (profiles.get(inv.from_user) || {}).username || 'Someone';
        const txt = document.createElement('span');
        txt.textContent = `${fromName} invited you to play Tic Tac Toe.`;
        row.append(txt);
        const acc = document.createElement('button'); acc.className = 'rooms-button'; acc.textContent = 'Accept';
        acc.addEventListener('click', () => acceptInvite(inv));
        const dec = document.createElement('button'); dec.className = 'rooms-button'; dec.textContent = 'Decline';
        dec.addEventListener('click', () => declineInvite(inv.id));
        row.append(acc, dec);
        frag.append(row);
    }
    invitesEl.textContent = ''; invitesEl.append(frag);
}

async function acceptInvite(inv) {
    try {
        const roomId = await supabase.rpc('accept_game_invite', { p_invite_id: inv.id });
        const rid = (typeof roomId === 'string') ? roomId : (roomId && roomId.data);
        if (rid) window.location.href = 'tictactoe.html?room=' + encodeURIComponent(rid);
    } catch (e) { if (statusEl) statusEl.textContent = e.message; }
}

async function declineInvite(id) {
    try { await supabase.rpc('decline_game_invite', { p_invite_id: id }); } catch (e) {}
}

// ---------- presence ----------
function startPresence() {
    if (presenceChan) return;
    const ch = supabase.channel('online_players', { config: { presence: { key: currentUser ? currentUser.id : undefined } } });
    ch.on('presence', { event: 'sync' }, async () => {
        const st = ch.presenceState();
        const ids = new Set();
        for (const k of Object.keys(st)) for (const e of (st[k] || [])) if (e.user_id) ids.add(e.user_id);
        onlineIds = ids;
        await loadProfiles([...ids]);
        renderOnline();
    });
    ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && currentUser) {
            const { data } = await supabase.from('profiles').select('username,avatar_url').eq('id', currentUser.id).maybeSingle();
            await ch.track({ user_id: currentUser.id, username: (data && data.username) || 'user', avatar_url: data && data.avatar_url });
        }
    });
    presenceChan = ch;
}

// ---------- invites realtime ----------
function startInvites() {
    if (invitesChan) return;
    invitesChan = supabase
        .channel('game_invites_me')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'game_invites' },
            async () => {
                const { data } = await supabase.from('game_invites').select('*').eq('to_user', currentUser.id).eq('status','pending');
                renderInvites(data ?? []);
            })
        .subscribe();
    // initial load
    supabase.from('game_invites').select('*').eq('to_user', currentUser.id).eq('status','pending').then(({ data }) => renderInvites(data ?? []));
}

function syncAuth() {
    supabase.auth.getSession().then(({ data }) => {
        currentUser = (data && data.session && data.session.user) || null;
        if (!currentUser) {
            if (presenceChan) { supabase.removeChannel(presenceChan); presenceChan = null; }
            if (invitesChan) { supabase.removeChannel(invitesChan); invitesChan = null; }
            if (listEl) listEl.textContent = 'Log in to see online players.';
            if (invitesEl) invitesEl.textContent = '';
            return;
        }
        startPresence();
        startInvites();
    });
}

if (section) {
    syncAuth();
    supabase.auth.onAuthStateChange(() => syncAuth());
}
