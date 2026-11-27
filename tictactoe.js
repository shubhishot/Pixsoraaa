(() => {
    'use strict';

    const boardEl = document.getElementById('ttt-board');
    const cells = Array.from(boardEl.querySelectorAll('.ttt-cell'));
    const statusEl = document.getElementById('ttt-status');
    const modeGroup = document.getElementById('ttt-mode');
    const difficultyGroup = document.getElementById('ttt-difficulty');
    const scoreXEl = document.getElementById('ttt-score-x');
    const scoreOEl = document.getElementById('ttt-score-o');
    const scoreDEl = document.getElementById('ttt-score-d');
    const newBtn = document.getElementById('ttt-new');
    const resetBtn = document.getElementById('ttt-reset');

    const LINES = [
        [0, 1, 2], [3, 4, 5], [6, 7, 8],
        [0, 3, 6], [1, 4, 7], [2, 5, 8],
        [0, 4, 8], [2, 4, 6]
    ];

    let board = Array(9).fill('');
    let turn = 'X';
    let over = false;
    let mode = 'cpu';        // 'cpu' | 'pvp'
    let difficulty = 'hard'; // 'easy' | 'medium' | 'hard'
    let scores = { X: 0, O: 0, D: 0 };
    let round = 0;           // guards stale computer timeouts

    /* ---------------- rendering ---------------- */

    function markHtml(mark) {
        return `<span class="mark">${mark}</span>`;
    }

    function renderStatus(extra) {
        if (extra) {
            statusEl.innerHTML = extra;
            return;
        }
        if (over) return;
        if (mode === 'cpu' && turn === 'O') {
            statusEl.textContent = 'Computer thinking…';
        } else if (mode === 'cpu') {
            statusEl.innerHTML = 'Your turn — <span class="who x">X</span>';
        } else {
            statusEl.innerHTML = `<span class="who ${turn.toLowerCase()}">${turn}</span> to move`;
        }
    }

    function renderScores() {
        scoreXEl.textContent = scores.X;
        scoreOEl.textContent = scores.O;
        scoreDEl.textContent = scores.D;
    }

    function setCell(index, mark) {
        const cell = cells[index];
        cell.textContent = '';
        cell.insertAdjacentHTML('beforeend', markHtml(mark));
        cell.classList.add('filled', mark.toLowerCase());
        cell.disabled = true;
        cell.setAttribute('aria-label', `Row ${Math.floor(index / 3) + 1}, column ${(index % 3) + 1}: ${mark}`);
    }

    function clearBoard() {
        board = Array(9).fill('');
        turn = 'X';
        over = false;
        round++;
        cells.forEach((cell, i) => {
            cell.textContent = '';
            cell.className = 'ttt-cell';
            cell.disabled = false;
            cell.setAttribute('aria-label', ['Top left', 'Top middle', 'Top right', 'Middle left', 'Center', 'Middle right', 'Bottom left', 'Bottom middle', 'Bottom right'][i]);
        });
        renderStatus();
    }

    /* ---------------- rules ---------------- */

    function winnerOf(b) {
        for (const [a, c, d] of LINES) {
            if (b[a] && b[a] === b[c] && b[c] === b[d]) return { mark: b[a], line: [a, c, d] };
        }
        return null;
    }

    function isFull(b) {
        return b.every(Boolean);
    }

    /* ---------------- minimax ---------------- */

    function minimax(b, player, depth) {
        const win = winnerOf(b);
        if (win) return win.mark === 'O' ? 10 - depth : depth - 10;
        if (isFull(b)) return 0;

        if (player === 'O') {
            let best = -Infinity;
            for (let i = 0; i < 9; i++) {
                if (b[i]) continue;
                b[i] = 'O';
                best = Math.max(best, minimax(b, 'X', depth + 1));
                b[i] = '';
            }
            return best;
        }

        let best = Infinity;
        for (let i = 0; i < 9; i++) {
            if (b[i]) continue;
            b[i] = 'X';
            best = Math.min(best, minimax(b, 'O', depth + 1));
            b[i] = '';
        }
        return best;
    }

    function bestMove() {
        let bestScore = -Infinity;
        let choices = [];
        for (let i = 0; i < 9; i++) {
            if (board[i]) continue;
            board[i] = 'O';
            const score = minimax(board, 'X', 0);
            board[i] = '';
            if (score > bestScore) {
                bestScore = score;
                choices = [i];
            } else if (score === bestScore) {
                choices.push(i);
            }
        }
        return choices[Math.floor(Math.random() * choices.length)];
    }

    function randomMove() {
        const free = [];
        for (let i = 0; i < 9; i++) if (!board[i]) free.push(i);
        return free[Math.floor(Math.random() * free.length)];
    }

    function pickComputerMove() {
        if (difficulty === 'easy') return randomMove();
        if (difficulty === 'medium') {
            return Math.random() < 0.6 ? bestMove() : randomMove();
        }
        return bestMove();
    }

    /* ---------------- moves ---------------- */

    function endRound(result, line) {
        over = true;
        cells.forEach((cell) => { cell.disabled = true; });

        if (result === 'D') {
            scores.D++;
            renderScores();
            statusEl.innerHTML = 'It&rsquo;s a draw.';
            return;
        }

        scores[result]++;
        renderScores();
        line.forEach((i) => cells[i].classList.add('win'));

        if (mode === 'cpu') {
            statusEl.innerHTML = result === 'X'
                ? 'You win! &#127881;'
                : 'Computer wins. Try again!';
        } else {
            statusEl.innerHTML = `<span class="who ${result.toLowerCase()}">${result}</span> wins!`;
        }
    }

    function place(index, mark) {
        if (over || board[index]) return;
        board[index] = mark;
        setCell(index, mark);

        const win = winnerOf(board);
        if (win) {
            endRound(win.mark, win.line);
            return;
        }
        if (isFull(board)) {
            endRound('D');
            return;
        }

        turn = mark === 'X' ? 'O' : 'X';
        renderStatus();

        if (mode === 'cpu' && turn === 'O') {
            const token = ++round;
            setTimeout(() => {
                if (token !== round || over) return;
                const move = pickComputerMove();
                if (move === undefined) return;
                place(move, 'O');
            }, 380);
        }
    }

    /* ---------------- events ---------------- */

    boardEl.addEventListener('click', (event) => {
        const cell = event.target.closest('.ttt-cell');
        if (!cell) return;
        if (mode === 'cpu' && turn === 'O') return;
        place(Number(cell.dataset.index), turn);
    });

    modeGroup.addEventListener('click', (event) => {
        const btn = event.target.closest('button[data-mode]');
        if (!btn || btn.dataset.mode === mode) return;
        mode = btn.dataset.mode;
        modeGroup.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        difficultyGroup.style.display = mode === 'cpu' ? '' : 'none';
        scores = { X: 0, O: 0, D: 0 };
        renderScores();
        clearBoard();
    });

    difficultyGroup.addEventListener('click', (event) => {
        const btn = event.target.closest('button[data-level]');
        if (!btn || btn.dataset.level === difficulty) return;
        difficulty = btn.dataset.level;
        difficultyGroup.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        clearBoard();
    });

    newBtn.addEventListener('click', clearBoard);

    resetBtn.addEventListener('click', () => {
        scores = { X: 0, O: 0, D: 0 };
        renderScores();
        clearBoard();
    });

    /* ---------------- boot ---------------- */

    renderScores();
    clearBoard();
})();
