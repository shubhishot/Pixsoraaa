(() => {
    'use strict';

    const stage = document.getElementById('blocks-stage');
    const canvas = document.getElementById('blocks-canvas');
    const ctx = canvas.getContext('2d');
    const nextCanvas = document.getElementById('blocks-next');
    const nctx = nextCanvas.getContext('2d');
    const overlay = document.getElementById('blocks-overlay');
    const overlayTitle = document.getElementById('blocks-overlay-title');
    const overlayText = document.getElementById('blocks-overlay-text');
    const overlayBtn = document.getElementById('blocks-overlay-btn');
    const scoreEl = document.getElementById('blocks-score');
    const linesEl = document.getElementById('blocks-lines');
    const levelEl = document.getElementById('blocks-level');
    const bestEl = document.getElementById('blocks-best');
    const startBtn = document.getElementById('blocks-start');
    const restartBtn = document.getElementById('blocks-restart');
    const touchControls = document.querySelector('.touch-controls');

    const COLS = 10;
    const ROWS = 20;
    const BEST_KEY = 'shushi.blocks.best';
    const LINE_SCORES = [0, 100, 300, 500, 800];

    const SHAPES = {
        I: { cells: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]] },
        J: { cells: [[1, 0, 0], [1, 1, 1], [0, 0, 0]] },
        L: { cells: [[0, 0, 1], [1, 1, 1], [0, 0, 0]] },
        O: { cells: [[1, 1], [1, 1]] },
        S: { cells: [[0, 1, 1], [1, 1, 0], [0, 0, 0]] },
        T: { cells: [[0, 1, 0], [1, 1, 1], [0, 0, 0]] },
        Z: { cells: [[1, 1, 0], [0, 1, 1], [0, 0, 0]] }
    };

    const COLORS = {
        I: ['#7ff3ff', '#0891b2'],
        J: ['#8aa4ff', '#3451c9'],
        L: ['#ffb86b', '#c2620e'],
        O: ['#ffe066', '#b58900'],
        S: ['#7ef0a8', '#128a4a'],
        T: ['#d3a4ff', '#7b3fc4'],
        Z: ['#ff8fa3', '#c22b4a']
    };

    let board = createBoard();
    let current = null;
    let nextType = null;
    let bag = [];
    let state = 'idle'; // idle | running | paused | over
    let score = 0;
    let lines = 0;
    let level = 1;
    let dropInterval = 800;
    let dropAcc = 0;
    let lastTime = 0;
    let cell = 30;
    let raf = null;
    let best = Number(localStorage.getItem(BEST_KEY)) || 0;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------------- helpers ---------------- */

    function createBoard() {
        return Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    }

    function roundRect(g, x, y, w, h, r) {
        const radius = Math.min(r, w / 2, h / 2);
        g.beginPath();
        g.moveTo(x + radius, y);
        g.lineTo(x + w - radius, y);
        g.quadraticCurveTo(x + w, y, x + w, y + radius);
        g.lineTo(x + w, y + h - radius);
        g.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
        g.lineTo(x + radius, y + h);
        g.quadraticCurveTo(x, y + h, x, y + h - radius);
        g.lineTo(x, y + radius);
        g.quadraticCurveTo(x, y, x + radius, y);
        g.closePath();
    }

    function updateHud() {
        scoreEl.textContent = score;
        linesEl.textContent = lines;
        levelEl.textContent = level;
        bestEl.textContent = best;
    }

    function showOverlay(title, text, cta) {
        overlayTitle.textContent = title;
        overlayText.textContent = text;
        overlayBtn.textContent = cta;
        overlay.classList.add('show');
    }

    function hideOverlay() {
        overlay.classList.remove('show');
    }

    function setStartLabel(label) {
        startBtn.textContent = label;
    }

    /* ---------------- pieces ---------------- */

    function pullType() {
        if (!bag.length) {
            bag = Object.keys(SHAPES);
            for (let i = bag.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [bag[i], bag[j]] = [bag[j], bag[i]];
            }
        }
        return bag.pop();
    }

    function rotateMatrix(m, direction) {
        const n = m.length;
        const out = Array.from({ length: n }, () => Array(n).fill(0));
        for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) {
                if (direction > 0) out[c][n - 1 - r] = m[r][c];
                else out[n - 1 - c][r] = m[r][c];
            }
        }
        return out;
    }

    function collide(matrix, x, y) {
        for (let r = 0; r < matrix.length; r++) {
            for (let c = 0; c < matrix[r].length; c++) {
                if (!matrix[r][c]) continue;
                const bx = x + c;
                const by = y + r;
                if (bx < 0 || bx >= COLS || by >= ROWS) return true;
                if (by >= 0 && board[by][bx]) return true;
            }
        }
        return false;
    }

    function spawnPiece() {
        const type = nextType || pullType();
        nextType = pullType();
        const matrix = SHAPES[type].cells.map((row) => row.slice());
        current = {
            type,
            matrix,
            x: Math.floor((COLS - matrix[0].length) / 2),
            y: 0
        };
        dropAcc = 0;
        drawPreview();
        if (collide(matrix, current.x, current.y)) {
            gameOver();
        }
    }

    function move(dx, dy) {
        if (!current) return false;
        if (collide(current.matrix, current.x + dx, current.y + dy)) return false;
        current.x += dx;
        current.y += dy;
        return true;
    }

    function rotate(direction) {
        if (!current) return;
        const rotated = rotateMatrix(current.matrix, direction);
        const kicks = [0, -1, 1, -2, 2];
        for (const k of kicks) {
            if (!collide(rotated, current.x + k, current.y)) {
                current.matrix = rotated;
                current.x += k;
                return;
            }
        }
        for (const k of kicks) {
            if (!collide(rotated, current.x + k, current.y - 1)) {
                current.matrix = rotated;
                current.x += k;
                current.y -= 1;
                return;
            }
        }
    }

    function ghostY() {
        if (!current) return 0;
        let gy = current.y;
        while (!collide(current.matrix, current.x, gy + 1)) gy++;
        return gy;
    }

    /* ---------------- locking / scoring ---------------- */

    function clearLines() {
        let cleared = 0;
        for (let r = ROWS - 1; r >= 0; r--) {
            if (board[r].every(Boolean)) {
                board.splice(r, 1);
                board.unshift(Array(COLS).fill(null));
                cleared++;
                r++;
            }
        }
        if (cleared) {
            score += LINE_SCORES[cleared] * level;
            lines += cleared;
            level = 1 + Math.floor(lines / 10);
            dropInterval = Math.max(90, 800 - (level - 1) * 65);
            updateHud();
        }
        return cleared;
    }

    function lockPiece() {
        if (!current) return;
        const { matrix, x, y, type } = current;
        for (let r = 0; r < matrix.length; r++) {
            for (let c = 0; c < matrix[r].length; c++) {
                if (!matrix[r][c]) continue;
                const by = y + r;
                const bx = x + c;
                if (by >= 0 && by < ROWS && bx >= 0 && bx < COLS) board[by][bx] = type;
            }
        }
        clearLines();
        spawnPiece();
    }

    function softDrop() {
        if (!current) return;
        if (move(0, 1)) {
            score += 1;
            updateHud();
            dropAcc = 0;
        } else {
            lockPiece();
        }
    }

    function hardDrop() {
        if (!current) return;
        let distance = 0;
        while (move(0, 1)) distance++;
        score += distance * 2;
        updateHud();
        lockPiece();
    }

    /* ---------------- game flow ---------------- */

    function newGame() {
        board = createBoard();
        bag = [];
        nextType = null;
        score = 0;
        lines = 0;
        level = 1;
        dropInterval = 800;
        dropAcc = 0;
        updateHud();
        spawnPiece();
        state = 'running';
        lastTime = performance.now();
        hideOverlay();
        setStartLabel('Pause');
    }

    function startOrPause() {
        if (state === 'running') {
            state = 'paused';
            showOverlay('Paused', 'Press resume or P to jump back in.', 'Resume');
            setStartLabel('Resume');
            return;
        }
        if (state === 'paused') {
            state = 'running';
            lastTime = performance.now();
            hideOverlay();
            setStartLabel('Pause');
            return;
        }
        newGame();
    }

    function gameOver() {
        state = 'over';
        if (score > best) {
            best = score;
            try { localStorage.setItem(BEST_KEY, String(best)); } catch (err) { /* ignore */ }
        }
        updateHud();
        showOverlay('Game over', `Score ${score} · ${lines} line${lines === 1 ? '' : 's'} · Best ${best}`, 'Play again');
        setStartLabel('Play again');
    }

    /* ---------------- rendering ---------------- */

    function drawBlock(g, col, row, size, type, opts = {}) {
        const colors = COLORS[type];
        if (!colors) return;
        const pad = size * 0.07;
        const x = col * size + pad;
        const y = row * size + pad;
        const w = size - pad * 2;

        if (opts.ghost) {
            g.save();
            g.globalAlpha = 0.3;
            g.strokeStyle = colors[0];
            g.lineWidth = Math.max(1.5, size * 0.09);
            roundRect(g, x, y, w, w, size * 0.2);
            g.stroke();
            g.restore();
            return;
        }

        g.save();
        if (opts.glow) {
            g.shadowColor = colors[0];
            g.shadowBlur = size * 0.55;
        }
        const grad = g.createLinearGradient(x, y, x, y + w);
        grad.addColorStop(0, colors[0]);
        grad.addColorStop(1, colors[1]);
        g.fillStyle = grad;
        roundRect(g, x, y, w, w, size * 0.2);
        g.fill();
        g.restore();

        g.save();
        g.globalAlpha = 0.32;
        g.fillStyle = '#ffffff';
        roundRect(g, x + w * 0.16, y + w * 0.13, w * 0.68, w * 0.2, size * 0.1);
        g.fill();
        g.restore();
    }

    function draw(time) {
        const w = cell * COLS;
        const h = cell * ROWS;
        if (!w) return;

        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#080c1c';
        ctx.fillRect(0, 0, w, h);

        // grid
        ctx.strokeStyle = 'rgba(143, 169, 255, 0.07)';
        ctx.lineWidth = 1;
        for (let c = 1; c < COLS; c++) {
            const p = Math.round(c * cell) + 0.5;
            ctx.beginPath();
            ctx.moveTo(p, 0);
            ctx.lineTo(p, h);
            ctx.stroke();
        }
        for (let r = 1; r < ROWS; r++) {
            const p = Math.round(r * cell) + 0.5;
            ctx.beginPath();
            ctx.moveTo(0, p);
            ctx.lineTo(w, p);
            ctx.stroke();
        }

        // settled blocks
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < COLS; c++) {
                if (board[r][c]) drawBlock(ctx, c, r, cell, board[r][c]);
            }
        }

        if (current) {
            const gy = ghostY();
            if (gy !== current.y) {
                for (let r = 0; r < current.matrix.length; r++) {
                    for (let c = 0; c < current.matrix[r].length; c++) {
                        if (!current.matrix[r][c]) continue;
                        const by = gy + r;
                        if (by >= 0) drawBlock(ctx, current.x + c, by, cell, current.type, { ghost: true });
                    }
                }
            }

            for (let r = 0; r < current.matrix.length; r++) {
                for (let c = 0; c < current.matrix[r].length; c++) {
                    if (!current.matrix[r][c]) continue;
                    drawBlock(ctx, current.x + c, current.y + r, cell, current.type, { glow: !reducedMotion });
                }
            }
        }
    }

    function drawPreview() {
        const size = nextCanvas.clientWidth || 112;
        if (!nextType) return;
        const g = nctx;
        g.clearRect(0, 0, size, size);

        const matrix = SHAPES[nextType].cells;
        const cells = [];
        let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
        for (let r = 0; r < matrix.length; r++) {
            for (let c = 0; c < matrix[r].length; c++) {
                if (!matrix[r][c]) continue;
                cells.push([r, c]);
                minR = Math.min(minR, r); maxR = Math.max(maxR, r);
                minC = Math.min(minC, c); maxC = Math.max(maxC, c);
            }
        }
        if (!cells.length) return;

        const cellSize = size / 4;
        const offsetX = (4 - (maxC - minC + 1)) / 2;
        const offsetY = (4 - (maxR - minR + 1)) / 2;
        for (const [r, c] of cells) {
            drawBlock(g, c - minC + offsetX, r - minR + offsetY, cellSize, nextType, { glow: false });
        }
    }

    function resize() {
        const width = stage.clientWidth;
        if (!width) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        cell = width / COLS;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(width * 2 * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        draw(performance.now());
    }

    function resizePreview() {
        const size = nextCanvas.clientWidth || 112;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        nextCanvas.width = Math.round(size * dpr);
        nextCanvas.height = Math.round(size * dpr);
        nctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPreview();
    }

    /* ---------------- loop ---------------- */

    function frame(t) {
        raf = requestAnimationFrame(frame);
        if (state === 'running') {
            if (!lastTime) lastTime = t;
            dropAcc += Math.min(120, t - lastTime);
            lastTime = t;
            while (dropAcc >= dropInterval && state === 'running') {
                dropAcc -= dropInterval;
                if (!move(0, 1)) lockPiece();
            }
        } else {
            lastTime = t;
        }
        draw(t);
    }

    /* ---------------- input ---------------- */

    function handleAction(action) {
        if (action === 'pause') {
            startOrPause();
            return;
        }
        if (state === 'idle' || state === 'over') {
            newGame();
            return;
        }
        if (state !== 'running') return;

        switch (action) {
            case 'left': move(-1, 0); break;
            case 'right': move(1, 0); break;
            case 'down': softDrop(); break;
            case 'rotate': rotate(1); break;
            case 'rotate-ccw': rotate(-1); break;
            case 'drop': hardDrop(); break;
        }
    }

    window.addEventListener('keydown', (event) => {
        const key = event.key.toLowerCase();
        if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
            event.preventDefault();
        }

        if (key === 'p') {
            startOrPause();
            return;
        }
        if (key === 'r') {
            newGame();
            return;
        }
        if (key === ' ') {
            handleAction('drop');
            return;
        }
        if (key === 'arrowleft' || key === 'a') { handleAction('left'); return; }
        if (key === 'arrowright' || key === 'd') { handleAction('right'); return; }
        if (key === 'arrowdown' || key === 's') { handleAction('down'); return; }
        if (key === 'arrowup' || key === 'w' || key === 'x') { handleAction('rotate'); return; }
        if (key === 'z') { handleAction('rotate-ccw'); return; }
    });

    touchControls.addEventListener('pointerdown', (event) => {
        const btn = event.target.closest('button[data-action]');
        if (!btn) return;
        event.preventDefault();
        handleAction(btn.dataset.action);
    });

    startBtn.addEventListener('click', startOrPause);
    overlayBtn.addEventListener('click', startOrPause);
    restartBtn.addEventListener('click', newGame);

    document.addEventListener('visibilitychange', () => {
        if (document.hidden && state === 'running') startOrPause();
    });

    if ('ResizeObserver' in window) {
        const observer = new ResizeObserver(() => {
            resize();
            resizePreview();
        });
        observer.observe(stage);
        observer.observe(nextCanvas);
    } else {
        window.addEventListener('resize', () => {
            resize();
            resizePreview();
        });
    }

    /* ---------------- boot ---------------- */

    updateHud();
    resize();
    resizePreview();
    raf = requestAnimationFrame(frame);
})();
