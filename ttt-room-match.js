// ------------------------------------------------------------
// Room Match mode on the Tic Tac Toe page.
// Reuses room_tictactoe + room_messages. Activated via ?room=<id>.
// ------------------------------------------------------------
import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(window.location.search);
const ROOM_ID = params.get('room');

const panel     = $('ttt-room-panel');
const infoEl    = $('ttt-room-info');
const xNameEl   = $('ttt-room-xname');
const oNameEl   = $('ttt-room-oname');
const boardEl   = $('ttt-room-board');
const statusEl  = $('ttt-room-status');
const startBtn  = $('ttt-room-start');

const chatPanel = $('ttt-room-chat');
const chatList  = $('ttt-room-messages');
const chatStatus= $('ttt-room-chat-status');
const chatForm  = $('ttt-room-chat-form');
const chatInput = $('ttt-room-chat-input');
const chatSend  = $('ttt-room-chat-send');

let currentUser = null;
let currentRoom = null;
let game = null;
let gameChan = null;
let myMark = null;
let chatChan = null;
let messages = [];
let sending = false;

function showEl(el, v, d) { if (!el) return; el.hidden = !v; el.style.display = v ? d : 'none'; }

async function loadRoom() {
    if (!ROOM_ID) return;
    const { data, error } = await supabase.from('rooms').select('id,code,host_id,guest_id,status').eq('id', ROOM_ID).maybeSingle();
    if (error || !data) { if (infoEl) infoEl.textContent = 'Room not found or no access.'; return; }
    currentRoom = data;
    if (infoEl) infoEl.textContent = `Room ${data.code}`;
    if (xNameEl) xNameEl.textContent = data.host_id === (currentUser && currentUser.id) ? 'You (X)' : 'Host (X)';
    if (oNameEl) oNameEl.textContent = data.guest_id === (currentUser && currentUser.id) ? 'You (O)' : 'Guest (O)';
    showEl(panel, true, 'block');
    showEl(chatPanel, true, 'block');
    // auto-select Room Match mode button
    const modeGroup = document.getElementById('ttt-mode');
    if (modeGroup) {
        modeGroup.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'room'));
    }
    loadGame();
    loadChat();
    subscribeGame();
    subscribeChat();
}

function renderBoard() {
    if (!boardEl) return;
    const cells = boardEl.querySelectorAll('.ttt-cell');
    const board = (game && game.board) ? game.board : '         ';
    cells.forEach((cell, i) => {
        const mark = board[i] && board[i] !== ' ' ? board[i] : '';
        cell.textContent = ''; cell.classList.remove('filled','x','o','win');
        if (mark) { cell.textContent = mark; cell.classList.add('filled', mark.toLowerCase()); cell.disabled = true; }
        else { cell.disabled = !(myMark && game && game.status === 'playing' && myMark === game.turn); }
    });
    if (game && game.winning_line) for (const i of game.winning_line) { const c = cells[i]; if (c) c.classList.add('win'); }
}

function renderStatus() {
    if (!statusEl) return;
    if (!game) { statusEl.textContent = 'No game yet. Click Start / Rematch.'; return; }
    if (game.status === 'finished') {
        if (game.winner === 'draw') statusEl.textContent = "It's a draw.";
        else {
            const name = game.winner === 'X' ? (xNameEl && xNameEl.textContent) : (oNameEl && oNameEl.textContent);
            statusEl.textContent = `${game.winner} (${name}) wins!`;
        }
        return;
    }
    const turnName = game.turn === 'X' ? (xNameEl && xNameEl.textContent) : (oNameEl && oNameEl.textContent);
    const mine = myMark === game.turn;
    statusEl.textContent = `${game.turn} to move — ${turnName}${mine ? ' (you)' : ''}`;
}

async function loadGame() {
    if (!currentRoom) return;
    const { data } = await supabase.from('room_tictactoe').select('*').eq('room_id', currentRoom.id).maybeSingle();
    if (data) {
        game = data;
        if (currentUser) {
            if (game.x_user === currentUser.id) myMark = 'X';
            else if (game.o_user === currentUser.id) myMark = 'O';
            else myMark = null;
        }
        renderBoard(); renderStatus();
    }
}

function subscribeGame() {
    if (gameChan) { supabase.removeChannel(gameChan); gameChan = null; }
    if (!currentRoom) return;
    gameChan = supabase
        .channel(`room_ttt:${currentRoom.id}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'room_tictactoe', filter: `room_id=eq.${currentRoom.id}` },
            (payload) => {
                const row = payload.new;
                if (!row || row.room_id !== currentRoom.id) return;
                game = row;
                if (currentUser) {
                    if (game.x_user === currentUser.id) myMark = 'X';
                    else if (game.o_user === currentUser.id) myMark = 'O';
                    else myMark = null;
                }
                renderBoard(); renderStatus();
            })
        .subscribe();
}

async function startGame() {
    if (!currentRoom || !currentUser) return;
    try {
        const { data, error } = await supabase.rpc('tictactoe_start', { p_room_id: currentRoom.id });
        if (error) { if (statusEl) statusEl.textContent = error.message || 'Could not start.'; return; }
        game = data;
        if (currentUser) {
            if (game.x_user === currentUser.id) myMark = 'X';
            else if (game.o_user === currentUser.id) myMark = 'O';
            else myMark = null;
        }
        renderBoard(); renderStatus();
    } catch (e) { if (statusEl) statusEl.textContent = e.message || 'Could not start.'; }
}

async function makeMove(pos) {
    if (!game || game.status !== 'playing' || !currentRoom) return;
    if (!myMark || myMark !== game.turn) return;
    const board = game.board || '         ';
    if (board[pos] && board[pos] !== ' ') return;
    try {
        const { data, error } = await supabase.rpc('tictactoe_move', { p_room_id: currentRoom.id, p_position: pos });
        if (error) { if (statusEl) statusEl.textContent = error.message || 'Invalid move.'; return; }
        game = data;
        renderBoard(); renderStatus();
    } catch (e) { if (statusEl) statusEl.textContent = e.message || 'Invalid move.'; }
}

// ---------- room chat (reuse room_messages) ----------
function renderChat() {
    if (!chatList) return;
    const frag = document.createDocumentFragment();
    for (const m of messages) {
        const mine = currentUser && m.user_id === currentUser.id;
        const row = document.createElement('div');
        row.className = 'room-chat-item' + (mine ? ' is-mine' : '');
        const meta = document.createElement('div'); meta.className = 'room-chat-meta';
        const who = document.createElement('span'); who.className = 'room-chat-who';
        who.textContent = (currentUser && m.user_id === currentUser.id) ? 'You' : 'Partner';
        const at = document.createElement('span'); at.className = 'room-chat-time';
        const d = new Date(m.created_at); at.textContent = Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        meta.append(who, at);
        const body = document.createElement('p'); body.className = 'room-chat-text'; body.textContent = m.message;
        row.append(meta, body); frag.append(row);
    }
    chatList.textContent = ''; chatList.append(frag); chatList.scrollTop = chatList.scrollHeight;
}

function appendChat(row) {
    if (!row || !row.id) return;
    if (messages.some((m) => m.id === row.id)) return;
    messages.push(row); if (messages.length > 100) messages.shift();
    renderChat();
}

async function loadChat() {
    if (!currentRoom) return;
    const { data, error } = await supabase.from('room_messages').select('id,room_id,user_id,message,created_at').eq('room_id', currentRoom.id).order('created_at', { ascending: true }).limit(100);
    if (error) { if (chatStatus) chatStatus.textContent = error.message; return; }
    messages = data ?? [];
    renderChat();
}

function subscribeChat() {
    if (chatChan) { supabase.removeChannel(chatChan); chatChan = null; }
    if (!currentRoom) return;
    chatChan = supabase
        .channel(`room_chat_ttt:${currentRoom.id}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_messages', filter: `room_id=eq.${currentRoom.id}` },
            (payload) => { const row = payload.new; if (!row || row.room_id !== currentRoom.id) return; appendChat(row); })
        .subscribe();
}

async function sendChat(ev) {
    if (ev) ev.preventDefault();
    if (sending || !currentUser || !currentRoom) return;
    const text = (chatInput ? chatInput.value : '').trim();
    if (!text) return;
    if (text.length > 1000) { if (chatStatus) chatStatus.textContent = 'Message too long.'; return; }
    sending = true; if (chatSend) chatSend.disabled = true;
    try {
        const { data, error } = await supabase.from('room_messages').insert({ room_id: currentRoom.id, user_id: currentUser.id, message: text }).select('id,room_id,user_id,message,created_at').maybeSingle();
        if (error) { if (chatStatus) chatStatus.textContent = error.message; return; }
        if (data) appendChat(data);
        if (chatInput) chatInput.value = '';
        if (chatStatus) chatStatus.textContent = '';
    } catch (e) { if (chatStatus) chatStatus.textContent = e.message; }
    finally { sending = false; if (chatSend) chatSend.disabled = false; }
}

// wiring
if (boardEl) boardEl.addEventListener('click', (e) => {
    const cell = e.target.closest('.ttt-cell'); if (!cell) return;
    makeMove(Number(cell.dataset.index));
});
if (startBtn) startBtn.addEventListener('click', startGame);
if (chatForm) chatForm.addEventListener('submit', sendChat);

// auto-activate if room param present
supabase.auth.onAuthStateChange((_e, session) => {
    currentUser = (session && session.user) || null;
    if (ROOM_ID && currentUser) loadRoom();
});
supabase.auth.getSession().then(({ data }) => {
    currentUser = (data && data.session && data.session.user) || null;
    if (ROOM_ID && currentUser) loadRoom();
    else if (ROOM_ID && !currentUser) { if (infoEl) infoEl.textContent = 'Please log in first.'; }
});
