(() => {
    const canvas = document.getElementById('particles');
    const ctx = canvas.getContext('2d');
    const glow = document.querySelector('.cursor-glow');
    const button = document.getElementById('magic');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer = { x: -9999, y: -9999, active: false };

    let width = 0;
    let height = 0;
    let particles = [];
    const sparks = [];
    let frameId = null;

    const rand = (min, max) => Math.random() * (max - min) + min;

    function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        width = window.innerWidth;
        height = window.innerHeight;
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const count = Math.min(140, Math.max(36, Math.floor((width * height) / 12000)));
        particles = Array.from({ length: count }, () => ({
            x: rand(0, width),
            y: rand(0, height),
            vx: rand(-0.45, 0.45),
            vy: rand(-0.45, 0.45),
            radius: rand(0.9, 2.3),
            tone: Math.random() < 0.24 ? 'red' : 'frost',
            phase: rand(0, Math.PI * 2)
        }));
    }

    function burst(x, y) {
        for (let i = 0; i < 44; i++) {
            const angle = (Math.PI * 2 * i) / 44 + rand(-0.16, 0.16);
            const speed = rand(2.8, 8);
            sparks.push({
                x, y,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed - 1.4,
                life: 1,
                size: rand(2, 5),
                tone: i % 3 === 0 ? 'red' : 'frost',
                spin: rand(-0.22, 0.22),
                rotation: rand(0, Math.PI * 2)
            });
        }
        if (sparks.length > 260) sparks.splice(0, sparks.length - 260);
    }

    function draw(time) {
        ctx.clearRect(0, 0, width, height);

        // floating particles, gently pushed by the cursor
        for (const p of particles) {
            if (pointer.active) {
                const dx = p.x - pointer.x;
                const dy = p.y - pointer.y;
                const distance = Math.hypot(dx, dy);
                if (distance > 0 && distance < 150) {
                    const force = ((150 - distance) / 150) * 0.06;
                    p.vx += (dx / distance) * force;
                    p.vy += (dy / distance) * force;
                }
            }

            p.vx *= 0.99;
            p.vy *= 0.99;
            p.x += p.vx;
            p.y += p.vy;

            if (p.x < -20) p.x = width + 20;
            if (p.x > width + 20) p.x = -20;
            if (p.y < -20) p.y = height + 20;
            if (p.y > height + 20) p.y = -20;

            const pulse = 0.7 + Math.sin(time * 0.0024 + p.phase) * 0.3;
            ctx.beginPath();
            ctx.fillStyle = p.tone === 'red'
                ? `rgba(139, 0, 0, ${0.22 + pulse * 0.38})`
                : `rgba(48, 73, 102, ${0.18 + pulse * 0.34})`;
            ctx.arc(p.x, p.y, p.radius * pulse, 0, Math.PI * 2);
            ctx.fill();
        }

        // connecting lines between nearby particles
        ctx.lineWidth = 1;
        for (let i = 0; i < particles.length; i++) {
            for (let j = i + 1; j < particles.length; j++) {
                const a = particles[i];
                const b = particles[j];
                const dx = a.x - b.x;
                const dy = a.y - b.y;
                const distanceSquared = dx * dx + dy * dy;
                if (distanceSquared < 16000) {
                    ctx.strokeStyle = `rgba(60, 85, 115, ${(1 - distanceSquared / 16000) * 0.13})`;
                    ctx.beginPath();
                    ctx.moveTo(a.x, a.y);
                    ctx.lineTo(b.x, b.y);
                    ctx.stroke();
                }
            }
        }

        // click confetti
        for (let i = sparks.length - 1; i >= 0; i--) {
            const s = sparks[i];
            s.vx *= 0.98;
            s.vy = s.vy * 0.98 + 0.09;
            s.x += s.vx;
            s.y += s.vy;
            s.rotation += s.spin;
            s.life -= 0.012;
            if (s.life <= 0) {
                sparks.splice(i, 1);
                continue;
            }
            ctx.save();
            ctx.translate(s.x, s.y);
            ctx.rotate(s.rotation);
            ctx.shadowBlur = 10;
            ctx.shadowColor = s.tone === 'red' ? 'rgba(176, 0, 0, 0.8)' : 'rgba(70, 100, 130, 0.6)';
            ctx.fillStyle = s.tone === 'red'
                ? `rgba(139, 0, 0, ${s.life})`
                : `rgba(52, 78, 108, ${s.life})`;
            ctx.fillRect(-s.size / 2, -s.size / 2, s.size, s.size * 1.8);
            ctx.restore();
        }

        if (!reducedMotion) frameId = requestAnimationFrame(draw);
    }

    // cursor spotlight (updated once per animation frame)
    let glowPending = false;
    window.addEventListener('pointermove', (event) => {
        const prevX = pointer.x;
        const prevY = pointer.y;
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.active = true;
        glow.style.opacity = '1';

        // fast cursor movement leaves a short hyper-motion trail
        if (!reducedMotion && prevX > -1000 && sparks.length < 220) {
            const speed = Math.hypot(pointer.x - prevX, pointer.y - prevY);
            if (speed > 14) {
                for (let i = 0; i < 2; i++) {
                    sparks.push({
                        x: pointer.x + rand(-6, 6),
                        y: pointer.y + rand(-6, 6),
                        vx: rand(-0.8, 0.8) - (pointer.x - prevX) * 0.06,
                        vy: rand(-0.8, 0.8) - (pointer.y - prevY) * 0.06,
                        life: rand(0.5, 0.85),
                        size: rand(1, 2.6),
                        tone: Math.random() < 0.3 ? 'red' : 'frost',
                        spin: rand(-0.1, 0.1),
                        rotation: rand(0, Math.PI * 2)
                    });
                }
            }
        }
        if (!glowPending) {
            glowPending = true;
            requestAnimationFrame(() => {
                glow.style.transform = `translate(${pointer.x}px, ${pointer.y}px) translate(-50%, -50%)`;
                glowPending = false;
            });
        }
    }, { passive: true });

    window.addEventListener('pointerleave', () => {
        pointer.active = false;
        glow.style.opacity = '0';
    });

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => {
        if (reducedMotion) return;
        if (document.hidden) {
            cancelAnimationFrame(frameId);
            frameId = null;
        } else if (!frameId) {
            frameId = requestAnimationFrame(draw);
        }
    });

    button.addEventListener('click', (event) => {
        const rect = button.getBoundingClientRect();
        const x = event.clientX || rect.left + rect.width / 2;
        const y = event.clientY || rect.top + rect.height / 2;
        burst(x, y);

        const ripple = document.createElement('span');
        ripple.className = 'ripple';
        ripple.style.left = (x - rect.left) + 'px';
        ripple.style.top = (y - rect.top) + 'px';
        button.appendChild(ripple);
        ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
        // fallback removal if animations are disabled
        setTimeout(() => ripple.remove(), 800);

        if (reducedMotion) draw(0);
    });

    resize();
    frameId = requestAnimationFrame(draw);
})();
