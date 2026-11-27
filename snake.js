(() => {
    'use strict';

    const stage = document.getElementById('snake-stage');
    const canvas = document.getElementById('snake-canvas');
    const ctx = canvas.getContext('2d');
    const overlay = document.getElementById('snake-overlay');
    const overlayTitle = document.getElementById('snake-overlay-title');
    const overlayText = document.getElementById('snake-overlay-text');
    const overlayBtn = document.getElementById('snake-overlay-btn');
    const scoreEl = document.getElementById('snake-score');
    const bestEl = document.getElementById('snake-best');
    const lengthEl = document.getElementById('snake-length');
    const levelEl = document.getElementById('snake-level');
    const speedSelect = document.getElementById('snake-speed');
    const startBtn = document.getElementById('snake-start');
    const restartBtn = document.getElementById('snake-restart');
    const dpad = document.querySelector('.dpad');

    const GRID = 20;
    const BEST_KEY = 'shushi.snake.best';
    const SPEEDS = { easy: 165, normal: 120, hard: 90, insane: 65 };
    const HUES = [225, 260, 300, 190, 42];

    let cell = 20;
    let snake = [];
    let dir = { x: 1, y: 0 };
    let queue = [];
    let food = { x: 14, y: 10 };
    let score = 0;
    let best = Number(localStorage.getItem(BEST_KEY)) || 0;
    let state = 'idle'; // idle | running | paused | over
    let baseTick = SPEEDS.normal;
    let tickMs = baseTick;
    let acc = 0;
    let lastTime = 0;
    let sparks = [];
    let swipeStart = null;
    let raf = null;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ---------------- helpers ---------------- */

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

    function currentTick() {
        const bonus = Math.floor(score / 100) * 8;
        return Math.max(baseTick * 0.55, baseTick - bonus);
    }

    function updateHud() {
        scoreEl.textContent = score;
        bestEl.textContent = best;
        lengthEl.textContent = snake.length;
        levelEl.textContent = 1 + Math.floor(score / 100);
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

    /* ---------------- game state ---------------- */

    function initRound() {
        snake = [{ x: 9, y: 10 }, { x: 8, y: 10 }, { x: 7, y: 10 }];
        dir = { x: 1, y: 0 };
        queue = [];
        sparks = [];
        score = 0;
        acc = 0;
        tickMs = currentTick();
        placeFood();
        updateHud();
    }

    function placeFood() {
        const free = [];
        for (let y = 0; y < GRID; y++) {
            for (let x = 0; x < GRID; x++) {
                if (!snake.some((s) => s.x === x && s.y === y)) free.push({ x, y });
            }
        }
        if (!free.length) {
            food = null;
            finish(true);
            return;
        }
        food = free[Math.floor(Math.random() * free.length)];
    }

    function resetGame() {
        initRound();
        state = 'idle';
        setStartLabel('Start game');
        showOverlay('Snake', 'Steer with the arrow keys, WASD, or a swipe.', 'Start game');
        draw(performance.now());
    }

    function startGame() {
        if (state === 'running') {
            pauseGame();
            return;
        }
        if (state === 'paused') {
            state = 'running';
            acc = 0;
            lastTime = performance.now();
            hideOverlay();
            setStartLabel('Pause');
            return;
        }
        initRound();
        state = 'running';
        lastTime = performance.now();
        hideOverlay();
        setStartLabel('Pause');
    }

    function pauseGame() {
        if (state !== 'running') return;
        state = 'paused';
        showOverlay('Paused', 'Take a breath. The fruit will wait.', 'Resume');
        setStartLabel('Resume');
    }

    function finish(boardFilled) {
        state = 'over';
        if (score > best) {
            best = score;
            try { localStorage.setItem(BEST_KEY, String(best)); } catch (err) { /* ignore */ }
        }
        updateHud();
        if (boardFilled) {
            showOverlay('Perfect board!', `You filled every cell with ${score} points.`, 'Play again');
        } else {
            showOverlay('Game over', `Score ${score} · Best ${best}`, 'Play again');
        }
        setStartLabel('Play again');
    }

    function step() {
        if (queue.length) {
            const next = queue.shift();
            if (next.x !== -dir.x || next.y !== -dir.y) dir = next;
        }

        const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };

        if (head.x < 0 || head.y < 0 || head.x >= GRID || head.y >= GRID) {
            finish(false);
            return;
        }

        const eating = food && head.x === food.x && head.y === food.y;
        const limit = eating ? snake.length : snake.length - 1;
        for (let i = 0; i < limit; i++) {
            if (snake[i].x === head.x && snake[i].y === head.y) {
                finish(false);
                return;
            }
        }

        snake.unshift(head);

        if (eating) {
            score += 10;
            burst(head.x, head.y);
            placeFood();
            tickMs = currentTick();
        } else {
            snake.pop();
        }

        updateHud();
    }

    function queueDir(x, y) {
        if (state === 'idle' || state === 'over') startGame();
        if (state !== 'running') return;

        const last = queue.length ? queue[queue.length - 1] : dir;
        if ((x === -last.x && y === -last.y) || (x === last.x && y === last.y)) return;
        if (queue.length < 2) queue.push({ x, y });
    }

    /* ---------------- effects ---------------- */

    function burst(gx, gy) {
        if (reducedMotion) return;
        const count = 12;
        for (let i = 0; i < count; i++) {
            const angle = (Math.PI * 2 * i) / count + Math.random() * 0.3;
            const speed = 0.03 + Math.random() * 0.07;
            sparks.push({
                x: gx + 0.5,
                y: gy + 0.5,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                life: 1,
                size: 0.08 + Math.random() * 0.1,
                hue: HUES[i % HUES.length]
            });
        }
    }

    function updateSparks() {
        for (let i = sparks.length - 1; i >= 0; i--) {
            const s = sparks[i];
            s.x += s.vx;
            s.y += s.vy;
            s.vy += 0.004;
            s.life -= 0.03;
            if (s.life <= 0) sparks.splice(i, 1);
        }
    }

    /* ---------------- rendering ---------------- */

    function resize() {
        const size = stage.clientWidth;
        if (!size) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(size * dpr);
        canvas.height = Math.round(size * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        cell = size / GRID;
        draw(performance.now());
    }

    function drawEyes(head) {
        const cx = (head.x + 0.5) * cell;
        const cy = (head.y + 0.5) * cell;
        const px = -dir.y;
        const py = dir.x;

        for (const side of [-1, 1]) {
            const ex = cx + dir.x * cell * 0.17 + px * side * cell * 0.18;
            const ey = cy + dir.y * cell * 0.17 + py * side * cell * 0.18;
            ctx.fillStyle = '#0a0f24';
            ctx.beginPath();
            ctx.arc(ex, ey, cell * 0.085, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(255,255,255,0.9)';
            ctx.beginPath();
            ctx.arc(ex - cell * 0.025, ey - cell * 0.025, cell * 0.03, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    function draw(time) {
        const size = cell * GRID;
        if (!size) return;

        ctx.clearRect(0, 0, size, size);

        // board grid
        ctx.strokeStyle = 'rgba(143, 169, 255, 0.07)';
        ctx.lineWidth = 1;
        for (let i = 1; i < GRID; i++) {
            const p = Math.round(i * cell) + 0.5;
            ctx.beginPath();
            ctx.moveTo(p, 0);
            ctx.lineTo(p, size);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(0, p);
            ctx.lineTo(size, p);
            ctx.stroke();
        }

        // food
        if (food) {
            const fx = (food.x + 0.5) * cell;
            const fy = (food.y + 0.5) * cell;
            const pulse = reducedMotion ? 1 : 0.88 + Math.sin(time * 0.005) * 0.12;
            ctx.save();
            ctx.shadowColor = 'rgba(255, 143, 192, 0.9)';
            ctx.shadowBlur = cell * 1.1;
            const grad = ctx.createRadialGradient(
                fx - cell * 0.12, fy - cell * 0.12, cell * 0.04,
                fx, fy, cell * 0.4
            );
            grad.addColorStop(0, '#ffd6e8');
            grad.addColorStop(0.5, '#ff8fc0');
            grad.addColorStop(1, '#c2457f');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(fx, fy, cell * 0.34 * pulse, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // snake body (tail first so the head sits on top)
        for (let i = snake.length - 1; i >= 0; i--) {
            const seg = snake[i];
            const t = snake.length > 1 ? i / (snake.length - 1) : 0;
            const hue = 228 + t * 52;
            const light = 70 - t * 16;
            const pad = cell * 0.07;
            const x = seg.x * cell + pad;
            const y = seg.y * cell + pad;
            const w = cell - pad * 2;

            ctx.save();
            if (i === 0) {
                ctx.shadowColor = 'rgba(143, 169, 255, 0.8)';
                ctx.shadowBlur = cell * 0.7;
            }
            ctx.fillStyle = `hsl(${hue}, 92%, ${light}%)`;
            roundRect(ctx, x, y, w, w, cell * 0.3);
            ctx.fill();

            ctx.fillStyle = `hsla(${hue}, 100%, 88%, 0.28)`;
            roundRect(ctx, x + w * 0.16, y + w * 0.13, w * 0.68, w * 0.26, cell * 0.14);
            ctx.fill();
            ctx.restore();
        }

        if (snake.length) drawEyes(snake[0]);

        // food sparks
        for (const s of sparks) {
            ctx.save();
            ctx.globalAlpha = Math.max(0, s.life);
            ctx.fillStyle = `hsl(${s.hue}, 95%, 72%)`;
            ctx.shadowColor = `hsl(${s.hue}, 95%, 65%)`;
            ctx.shadowBlur = cell * 0.5;
            ctx.beginPath();
            ctx.arc(s.x * cell, s.y * cell, s.size * cell, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }

    /* ---------------- loop ---------------- */

    function frame(t) {
        raf = requestAnimationFrame(frame);

        if (state === 'running') {
            if (!lastTime) lastTime = t;
            acc += Math.min(100, t - lastTime);
            lastTime = t;
            while (acc >= tickMs) {
                acc -= tickMs;
                step();
                if (state !== 'running') break;
            }
        } else {
            lastTime = t;
        }

        updateSparks();
        draw(t);
    }

    /* ---------------- input ---------------- */

    function handleKey(key) {
        switch (key) {
            case 'arrowup': case 'w': queueDir(0, -1); return true;
            case 'arrowdown': case 's': queueDir(0, 1); return true;
            case 'arrowleft': case 'a': queueDir(-1, 0); return true;
            case 'arrowright': case 'd': queueDir(1, 0); return true;
            case ' ': case 'spacebar':
                if (state === 'running') pauseGame();
                else startGame();
                return true;
            default: return false;
        }
    }

    window.addEventListener('keydown', (event) => {
        if (event.target instanceof HTMLSelectElement) return;
        const key = event.key.toLowerCase();
        if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'spacebar'].includes(key)) {
            event.preventDefault();
        }
        if (event.repeat && key === ' ') return;
        handleKey(key);
    });

    dpad.addEventListener('pointerdown', (event) => {
        const btn = event.target.closest('button[data-dir]');
        if (!btn) return;
        event.preventDefault();
        const map = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
        const d = map[btn.dataset.dir];
        if (d) queueDir(d[0], d[1]);
    });

    canvas.addEventListener('pointerdown', (event) => {
        swipeStart = { x: event.clientX, y: event.clientY };
    });

    canvas.addEventListener('pointerup', (event) => {
        if (!swipeStart) return;
        const dx = event.clientX - swipeStart.x;
        const dy = event.clientY - swipeStart.y;
        swipeStart = null;
        if (Math.hypot(dx, dy) < 22) return;
        if (Math.abs(dx) > Math.abs(dy)) queueDir(dx > 0 ? 1 : -1, 0);
        else queueDir(0, dy > 0 ? 1 : -1);
    });

    canvas.addEventListener('pointercancel', () => { swipeStart = null; });

    startBtn.addEventListener('click', startGame);
    overlayBtn.addEventListener('click', startGame);
    restartBtn.addEventListener('click', () => {
        resetGame();
        startGame();
    });

    speedSelect.addEventListener('change', () => {
        baseTick = SPEEDS[speedSelect.value] || SPEEDS.normal;
        tickMs = currentTick();
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) pauseGame();
    });

    if ('ResizeObserver' in window) {
        new ResizeObserver(resize).observe(stage);
    } else {
        window.addEventListener('resize', resize);
    }

    /* ---------------- boot ---------------- */

    bestEl.textContent = best;
    initRound();
    state = 'idle';
    updateHud();
    resize();
    raf = requestAnimationFrame(frame);
})();
