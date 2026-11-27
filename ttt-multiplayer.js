// ------------------------------------------------------------
// VS Multiplayer Tic Tac Toe: automatic matchmaking of two distinct
// authenticated users. Reuses rooms + room_tictactoe infrastructure.
// ------------------------------------------------------------
import { supabase } from './supabase-client.js';

const $ = (id) => document.getElementById(id);

const modeGroup   = document.getElementById('ttt-mode');
const mpPanel     = $('ttt-mp-panel');
const gateEl      = $('ttt-mp-gate');
const authedEl    = $('ttt-mp-authed');
const findBtn     = $('ttt-mp-find');
const cancelBtn   = $('ttt-mp-cancel');
const statusEl    = $('ttt-mp-status');
const xNameEl     = $('ttt-mp-xname');
const oNameEl     = $('ttt-mp-oname');
const boardEl     = $('ttt-mp-board');
const startBtn    = $('ttt-mp-start');
const leaveBtn    = $('ttt-mp-leave');
const infoEl      = $('ttt-mp-info');

let currentUser = null;
let currentRoom = null;
let game = null;
let channel = null;
let myMark = null;
let searching = false;

function showEl(el, v, d) { if (!el) return; el.hidden = !v; el.style.display = v ? d : 'none'; }

function renderBoard() {
    if (!boardEl) return;
    const cells = boardEl.querySelectorAll('.ttt-cell');
    const board = (game && game.board) ? game.board : '         ';
    cells.forEach((cell, i) => {
        const mark = board[i] && board[i] !== ' ' ? board[i] : '';
        cell.textContent = '';
        cell.classList.remove('filled','x','o','win');
        if (mark) { cell.textContent = mark; cell.classList.add('filled', mark.toLowerCase()); cell.disabled = true; }
        else { cell.disabled = !(myMark && game && game.status === 'playing' && myMark === game.turn); }
    });
    if (game && game.winning_line) {
        for (const i of game.winning_line) { const c = cells[i]; if (c) c.classList.add('win'); }
    }
}

function renderStatus() {
    if (!statusEl) return;
    if (searching) { statusEl.textContent = 'Searching for an opponent…'; return; }
    if (!currentRoom) { statusEl.textContent = 'Click "Find Match" to play online.'; return; }
    if (!game || game.status === 'waiting') { statusEl.textContent = 'No game yet. Click Start / Rematch.'; return; }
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

function teardown() {
    if (channel) { supabase.removeChannel(channel); channel = null; }
    game = null; myMark = null;
    renderBoard(); renderStatus();
}

function subscribe(roomId) {
    teardown();
    if (!roomId) return;
    channel = supabase
        .channel(`room_ttt:${roomId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'room_tictactoe', filter: `room_id=eq.${roomId}` },
            (payload) => {
                const row = payload.new;
                if (!row || row.room_id !== roomId) return;
                game = row;
                if (currentUser) {
                    if (game.x_user === currentUser.id) myMark = 'X';
                    else if (game.o_user === currentUser.id) myMark = 'O';
                    else myMark = null; // not a participant
                }
                renderBoard(); renderStatus();
            })
        .subscribe();
    (async () => {
        try {
            const { data } = await supabase.from('room_tictactoe').select('*').eq('room_id', roomId).maybeSingle();
            if (data) {
                game = data;
                if (currentUser) {
                    if (game.x_user === currentUser.id) myMark = 'X';
                    else if (game.o_user === currentUser.id) myMark = 'O';
                    else myMark = null;
                }
                renderBoard(); renderStatus();
            }
        } catch (e) {}
    })();
}

async function findMatch() {
    if (!currentUser) return;
    searching = true;
    renderStatus();
    try {
        const { data, error } = await supabase.rpc('tictactoe_find_match');
        if (error) { if (infoEl) infoEl.textContent = error.message; searching = false; renderStatus(); return; }
        const res = data || {};
        if (res.status === 'matched' && res.room_id) {
            searching = false;
            currentRoom = { id: res.room_id, code: res.code };
            if (infoEl) infoEl.textContent = res.code ? `Matched! Room ${res.code}` : 'Matched!';
            // resolve names: x=me if host
            const { data: room } = await supabase.from('rooms').select('host_id,guest_id').eq('id', res.room_id).maybeSingle();
            if (room) {
                if (xNameEl) xNameEl.textContent = room.host_id === currentUser.id ? 'You (X)' : 'Opponent (X)';
                if (oNameEl) oNameEl.textContent = room.guest_id === currentUser.id ? 'You (O)' : 'Opponent (O)';
            }
            subscribe(res.room_id);
            renderStatus();
        } else {
            // waiting
            setTimeout(findMatch, 2000); // poll
        }
    } catch (e) {
        if (infoEl) infoEl.textContent = e.message;
        searching = false;
        renderStatus();
    }
}

async function cancelSearch() {
    searching = false;
    try { await supabase.rpc('tictactoe_leave_queue'); } catch (e) {}
    renderStatus();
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
    // strict: only the player assigned to the current turn symbol may move
    if (!myMark || myMark !== game.turn) return;
    const board = game.board || '         ';
    if (board[pos] && board[pos] !== ' ') return;
    // never allow controlling opponent's symbol
    if (myMark !== 'X' && myMark !== 'O') return;
    try {
        const { data, error } = await supabase.rpc('tictactoe_move', { p_room_id: currentRoom.id, p_position: pos });
        if (error) { if (statusEl) statusEl.textContent = error.message || 'Invalid move.'; return; }
        game = data;
        renderBoard(); renderStatus();
    } catch (e) { if (statusEl) statusEl.textContent = e.message || 'Invalid move.'; }
}

function leaveRoom() {
    teardown();
    currentRoom = null; game = null; myMark = null; searching = false;
    if (infoEl) infoEl.textContent = '';
    renderBoard(); renderStatus();
}

function syncAuth() {
    supabase.auth.getSession().then(({ data }) => {
        currentUser = (data && data.session && data.session.user) || null;
        if (gateEl) gateEl.hidden = !!currentUser;
        if (authedEl) authedEl.hidden = !currentUser;
        if (!currentUser) leaveRoom();
    });
}

// wiring
if (findBtn) findBtn.addEventListener('click', findMatch);
if (cancelBtn) cancelBtn.addEventListener('click', cancelSearch);
if (startBtn) startBtn.addEventListener('click', startGame);
if (leaveBtn) leaveBtn.addEventListener('click', leaveRoom);
if (boardEl) boardEl.addEventListener('click', (e) => {
    const cell = e.target.closest('.ttt-cell');
    if (!cell) return;
    makeMove(Number(cell.dataset.index));
});

function updateMpVisibility() {
    const activeBtn = modeGroup && modeGroup.querySelector('button.active');
    const mode = activeBtn ? activeBtn.dataset.mode : 'cpu';
    if (mpPanel) mpPanel.hidden = (mode !== 'mp');
}
if (modeGroup) modeGroup.addEventListener('click', () => { setTimeout(updateMpVisibility, 0); });
updateMpVisibility();

supabase.auth.onAuthStateChange(() => syncAuth());
syncAuth();
renderBoard(); renderStatus();
