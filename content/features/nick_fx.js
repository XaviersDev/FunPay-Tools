// nick_fx.js - FunPay Tools: цветные ники (общий файл для расширения и сайта)
// firegen.js - горящий ник: пламя считается от настоящей формы букв.
// Один раз на ник рисуются кадры (по форме глифов: языки растут от верхних краёв букв,
// края рваные, полосы жёлтый/оранжевый/красный, верх букв прогорает), складываются в ленту,
// дальше лента только сдвигается через transform шагами. В кадре нет ни JS, ни перерисовки.
(function (root) {
    'use strict';

    // ── шум ──
    const PERM = new Uint8Array(512);
    (function () { const p = []; for (let i = 0; i < 256; i++) p[i] = i; let s = 1337; for (let i = 255; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]; })();
    const VAL = new Float32Array(256); for (let i = 0; i < 256; i++) VAL[i] = PERM[i] / 255;
    function noise(x, y) {
        const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
        const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
        const a = VAL[PERM[(xi & 255) + PERM[yi & 255]]], b = VAL[PERM[((xi + 1) & 255) + PERM[yi & 255]]];
        const c = VAL[PERM[(xi & 255) + PERM[(yi + 1) & 255]]], d = VAL[PERM[((xi + 1) & 255) + PERM[(yi + 1) & 255]]];
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    // шум, повторяющийся по y с периодом p: пламя поднимается ровно на период за цикл, и цикл бесшовный
    function noiseP(x, y, p) {
        const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
        const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
        const y0 = ((yi % p) + p) % p, y1 = (y0 + 1) % p;
        const a = VAL[PERM[(xi & 255) + PERM[y0]]], b = VAL[PERM[((xi + 1) & 255) + PERM[y0]]];
        const c = VAL[PERM[(xi & 255) + PERM[y1]]], d = VAL[PERM[((xi + 1) & 255) + PERM[y1]]];
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    const fbmP = (x, y, p) => noiseP(x, y, p) * 0.62 + noiseP(x * 2 + 17, y * 2, p * 2) * 0.27 + noiseP(x * 4 + 3, y * 4, p * 4) * 0.11;
    const fbm = (x, y) => noise(x, y) * 0.6 + noise(x * 2.1 + 17, y * 2.1 + 9) * 0.28 + noise(x * 4.3 + 3, y * 4.3 + 41) * 0.12;

    const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const mixc = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    const sstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

    function palette(pc) {
        if (!pc) return { core: hex('#ffe86a'), mid: hex('#ffa114'), edge: hex('#ff4d00'), rim: hex('#d42a00') };
        const c = hex(pc);
        return { core: mixc(c, [255, 255, 255], 0.7), mid: mixc(c, [255, 255, 255], 0.3), edge: c, rim: mixc(c, [0, 0, 0], 0.25) };
    }

    // text, font (CSS font для canvas), fontPx, fill (CSS градиент цветов ключа), pc, frames, scale
    // подготовка: маска букв, поля и угольки; кадры рисует drawFrame(n), их можно растянуть по свободному времени браузера
    function prepare(opts) {
        const { text, fontCss, fontPx, colors, ang = 90, pc = null, frames = 24, scale = 2, seed = 0, drawLetters = true, letterSpacing = 0 } = opts;
        const S = scale;
        const meas = document.createElement('canvas').getContext('2d');
        meas.font = fontCss.replace(/(\d+(?:\.\d+)?)px/, (m, n) => (n * S) + 'px');
        if (letterSpacing) meas.letterSpacing = (letterSpacing * S) + 'px';
        const tm = meas.measureText(text);
        const asc = Math.ceil(tm.actualBoundingBoxAscent), desc = Math.ceil(tm.actualBoundingBoxDescent);
        // мелкий ник (как в списке лотов): пламя не меньше 18 px, иначе выходит «травка»
        const flameCss = Math.max(18, fontPx * 1.15);
        const padTop = Math.round(flameCss * 1.35 * S), padX = Math.round(Math.max(6, fontPx * 0.35) * S), padBot = Math.round(fontPx * 0.25 * S);
        const tw = Math.ceil(tm.width);
        // размеры кратны масштабу: кадр в CSS-пикселях целый, соседние кадры не просвечивают
        const up = (v) => Math.ceil(v / S) * S;
        const W = up(tw + padX * 2), H = up(padTop + asc + desc + padBot);
        const baseY = padTop + asc;

        // маска букв и сами буквы цветами ключа
        const gc = document.createElement('canvas'); gc.width = W; gc.height = H;
        const g = gc.getContext('2d');
        g.font = meas.font; g.textBaseline = 'alphabetic';
        if (letterSpacing) g.letterSpacing = (letterSpacing * S) + 'px';
        const rad = (ang - 90) * Math.PI / 180;
        const cx = W / 2, cy = baseY - asc / 2, len = tw / 2;
        const grad = g.createLinearGradient(cx - Math.cos(rad) * len, cy - Math.sin(rad) * len, cx + Math.cos(rad) * len, cy + Math.sin(rad) * len);
        colors.forEach((c, i) => grad.addColorStop(i / (colors.length - 1), c));
        g.fillStyle = grad; g.fillText(text, padX, baseY);
        const letters = g.getImageData(0, 0, W, H).data;

        const N = W * H;
        const mask = new Float32Array(N);
        for (let i = 0; i < N; i++) mask[i] = letters[i * 4 + 3] / 255;

        // для каждой точки: сколько до буквы снизу (вне буквы) и насколько глубоко внутри от верхнего края (в букве)
        // верх буквы в каждом столбце (пламя растёт только над ним, буквы остаются читаемыми)
        // и глубина точки внутри буквы от её верхнего края
        const colTop = new Float32Array(W).fill(1e9), depth = new Float32Array(N);
        for (let x = 0; x < W; x++) {
            for (let y = 0; y < H; y++) if (mask[y * W + x] > 0.5) { colTop[x] = y; break; }
            let k = 1e9;
            for (let y = 0; y < H; y++) { const i = y * W + x; if (mask[i] > 0.5) k = k >= 1e9 ? 0 : k + 1; else k = 1e9; depth[i] = k; }
        }
        // сглаживаем верх по соседним столбцам: пламя идёт от буквы целиком, а не от каждого пикселя
        // по краям и между буквами пламя не обрывается стеной, а сходит на нет
        const topS = new Float32Array(W), gapK = new Float32Array(W);
        const R = Math.round(fontPx * S * 0.2);
        for (let x = 0; x < W; x++) {
            let m = 1e9, mk = 0;
            for (let k = -R; k <= R; k++) { const xx = x + k; if (xx < 0 || xx >= W) continue; const v = colTop[xx] + Math.abs(k) * 1.2; if (v < m) { m = v; mk = Math.abs(k); } }
            topS[x] = m; gapK[x] = mk / (fontPx * S * 0.3);
        }

        const pal = palette(pc);
        const flameH = flameCss * S;                // высота языков
        const out = document.createElement('canvas'); out.width = W * frames; out.height = H;
        const o = out.getContext('2d');
        const img = o.createImageData(W, H);
        const px = img.data;
        const fx = 1 / (Math.max(7.5, fontPx * 0.44) * S); // ширина языка
        const P = 4, K = 2.6;                         // период шума по высоте и клеток шума на высоту пламени
        const TAU = Math.PI * 2;
        const sd = seed * 0.0137;
        // цвет верха буквы в каждом столбце: пламя у основания этого цвета, без шва
        const topCol = new Array(W);
        for (let x = 0; x < W; x++) {
            let xx = x, best = 1e9;
            for (let k = -R; k <= R; k++) { const q = x + k; if (q >= 0 && q < W && colTop[q] < 1e9 && Math.abs(k) < best) { best = Math.abs(k); xx = q; } }
            // берём первый плотный пиксель буквы под верхом столбца (на прозрачном краю цвет чёрный)
            let col = null;
            if (colTop[xx] < 1e9) for (let yy = colTop[xx]; yy < Math.min(H, colTop[xx] + fontPx * S); yy++) { const j = (yy * W + xx) * 4; if (letters[j + 3] > 200) { col = [letters[j], letters[j + 1], letters[j + 2]]; break; } }
            topCol[x] = col || (x > 0 && topCol[x - 1]) || [pal.mid[0], pal.mid[1], pal.mid[2]];
        }
        const hashc = (c) => { const v = Math.sin(c * 91.7 + sd * 13) * 43758.5; return v - Math.floor(v); };

        const field = (x, y, t) => {
            if (topS[x] >= 1e9) return null;
            if (y > colTop[x] + 1 && colTop[x] < 1e9 && mask[y * W + x] < 0.5) return null; // в просветах букв не горит
            const above0 = topS[x] - y;
            const v = y / flameH * K + t * P;          // шум едет вверх ровно на период за цикл
            // покачивание: чем выше, тем сильнее
            const sway = (fbmP(x * fx * 0.55 + 31, v * 0.5, P / 2) - 0.5) * flameH * 0.5 * Math.min(1, Math.max(0, above0) / flameH * 1.3);
            const xx = Math.min(W - 1.001, Math.max(0, x + sway));
            const x0 = Math.floor(xx), x1 = x0 + 1, fr2 = xx - x0, xs = fr2 < 0.5 ? x0 : x1;
            const t0 = topS[x0], t1 = topS[x1];
            if (t0 >= 1e9 && t1 >= 1e9) return null;
            // плавно между столбцами, без ступенек
            const topV = t0 >= 1e9 ? t1 : t1 >= 1e9 ? t0 : t0 + (t1 - t0) * fr2;
            const gapV = gapK[x0] + (gapK[x1] - gapK[x0]) * fr2;
            const d = topV - y;
            if (d < -1.5 || d > flameH * 1.6) return null;
            // отдельные языки: у каждого своя высота, она плавно дышит по кругу
            const u = xx * fx + 0.18 * Math.sin(TAU * (t + hashc(Math.floor(xx * fx) * 1.3)));
            const cell = Math.floor(u), local = u - cell - 0.5;
            const h1 = hashc(cell), h2 = hashc(cell + 77.1);
            const hcol = 0.55 + 0.45 * h1 + 0.2 * Math.sin(TAU * (t + h2)) + 0.1 * Math.sin(TAU * (2 * t + h1));
            const rel = Math.max(0, d) / (flameH * Math.max(0.2, hcol));
            let f = 1 - rel - gapV * 2;
            f -= Math.abs(local) * 2 * Math.pow(Math.min(1, rel * 1.15), 0.9) * 0.9;
            // рваные края и отрывающиеся куски
            f -= (fbmP(x * fx * 2.2 + 7, v, P) - 0.5) * 0.6 * Math.min(1, 0.35 + rel);
            return { f, d, xs };
        };
        const alpha = new Float32Array(N);
        const embers = [];
        {
            let minTop = 1e9; for (let x = 0; x < W; x++) if (colTop[x] < minTop) minTop = colTop[x];
            const cols = []; for (let x = 0; x < W; x++) if (colTop[x] < minTop + fontPx * S * 0.3) cols.push(x);
            const count = Math.max(4, Math.round(tw / (fontPx * S * 0.9)));
            for (let e = 0; e < count && cols.length; e++) {
                const x = cols[Math.floor(hashc(e * 5.3 + 1) * cols.length)];
                embers.push({ x, y0: colTop[x] - flameH * 0.2, ph: hashc(e * 2.7 + 9), sp: 1 + Math.floor(hashc(e + 4.4) * 2), w: S * (1 + hashc(e + 8) * 3), r: S * (0.7 + hashc(e + 3) * 0.8) });
            }
        }

        const drawFrame = (fr) => {
            const t = fr / frames;
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const i = y * W + x, j = i * 4;
                    let r = 0, gg = 0, b = 0, a = 0;
                    const m = mask[i];
                    if (m > 0 && drawLetters) {
                        // буква: цвет ключа, у самого верха разгорается
                        const lr = letters[j], lg = letters[j + 1], lb = letters[j + 2];
                        const burn = sstep(0.45, 0.0, depth[i] / (fontPx * S * 0.3) + (fbmP(x * fx * 2 + 3, y / flameH * K * 1.6 + t * P * 2, P * 2) - 0.5) * 0.7);
                        const fc = mixc(pal.edge, pal.mid, sstep(0.3, 0.9, burn));
                        const k = burn * 0.45;
                        r = lr + (fc[0] - lr) * k; gg = lg + (fc[1] - lg) * k; b = lb + (fc[2] - lb) * k; a = m;
                    }
                    const F = m < 1 ? field(x, y, t) : null;
                    // у самого основания тонкие тёмные краешки в просветах между буквами выглядят как грязь: их не рисуем
                    if (F && F.d < flameH * 0.3 && F.f < 0.42) { /* пропуск */ }
                    else if (F && F.f > 0.12) {
                        const f = F.f;
                        // пламя: тёмно-красный край, красно-оранжевый, оранжевый, жёлтое ядро
                        let c;
                        if (f > 0.78) c = mixc(pal.mid, pal.core, sstep(0.78, 0.86, f));
                        else if (f > 0.48) c = mixc(pal.edge, pal.mid, sstep(0.48, 0.56, f));
                        else c = mixc(pal.rim, pal.edge, sstep(0.15, 0.25, f));
                        // у основания пламя цвета самой буквы и плавно переходит в огонь
                        const bb = sstep(flameH * 0.22, 0, F.d) * 0.85;
                        if (bb > 0) c = mixc(c, topCol[F.xs], bb);
                        const fa = sstep(0.12, 0.16, f);
                        const ta = fa * (1 - m);
                        // цвет без примеси чёрного: в PNG прозрачность хранится отдельно, иначе по краям пламени тёмная кайма
                        const na = Math.min(1, a + ta);
                        if (na > 0) { r = (r * a + c[0] * ta) / (a + ta); gg = (gg * a + c[1] * ta) / (a + ta); b = (b * a + c[2] * ta) / (a + ta); }
                        a = na;
                    }
                    px[j] = r; px[j + 1] = gg; px[j + 2] = b; px[j + 3] = a * 255; alpha[i] = Math.max(a, m);
                }
            }
            // тонкая тёмная обводка силуэта: ник читается на любом фоне
            for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
                const i = y * W + x; if (alpha[i] < 0.5) continue;
                if (y >= Math.min(colTop[x], topS[x]) - 3 * S) continue; // только края пламени над буквами, у самих букв и в просветах без тёмных точек
                const e = Math.min(alpha[i - 1], alpha[i + 1], alpha[i - W], alpha[i + W]);
                if (e < 0.5) { const j = i * 4, k = 0.28 * (1 - e); px[j] += (pal.rim[0] * 0.7 - px[j]) * k; px[j + 1] += (pal.rim[1] * 0.7 - px[j + 1]) * k; px[j + 2] += (pal.rim[2] * 0.7 - px[j + 2]) * k; }
            }
            o.putImageData(img, fr * W, 0);
            // угольки: вылетают из пламени и гаснут, каждый ровно за свой круг
            o.save(); o.beginPath(); o.rect(fr * W, 0, W, H); o.clip();
            for (let e = 0; e < embers.length; e++) {
                const em = embers[e];
                const ph = (t * em.sp + em.ph) % 1;
                const ex = em.x + Math.sin(TAU * (ph * 1.3 + em.ph)) * em.w;
                const ey = em.y0 - ph * flameH * 1.5;
                const al = Math.sin(Math.PI * ph) * 0.95;
                if (al <= 0.02) continue;
                o.globalAlpha = al;
                o.fillStyle = `rgb(${pal.core.map(Math.round).join(',')})`;
                o.beginPath(); o.arc(fr * W + ex, ey, em.r * (1 - ph * 0.5), 0, TAU); o.fill();
            }
            o.restore();
        };
        return { frames, drawFrame, finish: () => ({ canvas: out, frameW: W / S, frameH: H / S, frames, offX: padX / S, offTop: (padTop + asc) / S, ascent: asc / S }) };
    }
    function render(opts) {
        const job = prepare(opts);
        for (let fr = 0; fr < job.frames; fr++) job.drawFrame(fr);
        return job.finish();
    }

    root.FireGen = { render, prepare };
})(typeof window !== 'undefined' ? window : globalThis);

// Цветные ники FunPay Tools по ключу FPT-STYLE- (формат ключа прежний:
// { c1, c2, c3, ang, scl, spd, an: [glow|wave|pulse|glitch], ov, pc, ft }).
// Анимации двигают только transform и opacity, поэтому браузер ведёт их на видеокарте:
// ни JavaScript в каждом кадре, ни перерисовки страницы. Огонь рисуется один раз
// по форме самих букв (FireGen) и дальше только сменяет кадры.
// Копии текста для свечения, волны и глитча берут текст из data-t через ::before,
// поэтому textContent ника остаётся просто ником.
(function (root) {
    'use strict';
    if (root.NickFX) return;

    const OVS = ['none', 'fire', 'snow', 'sparks', 'matrix', 'lightning', 'smoke', 'stars', 'orbs'];
    const ANS = ['glow', 'wave', 'pulse', 'glitch'];
    const FONTS = {
        pixel: ["'Press Start 2P', monospace", '0.78em', '0'],
        round: ["'Comfortaa', sans-serif", '1em', '0'],
        hand: ["'Caveat', cursive", '1.25em', '0'],
        gothic: ["'Ruslan Display', serif", '1.05em', '0.02em'],
        wide: ["'Unbounded', sans-serif", '0.92em', '0'],
    };
    const HEX = /^#[0-9a-f]{6}$/i;

    function clean(c) {
        if (!c || typeof c !== 'object' || !HEX.test(c.c1 || '') || !HEX.test(c.c2 || '')) return null;
        const num = (v, d, lo, hi) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
        const an = (Array.isArray(c.an) ? c.an : [c.an]).filter((a) => ANS.includes(a));
        return {
            c1: c.c1, c2: c.c2, c3: HEX.test(c.c3 || '') ? c.c3 : null,
            ang: num(c.ang, 180, 0, 360), scl: num(c.scl, 100, 10, 1000), spd: num(c.spd, 3, 0.5, 20),
            an, ov: OVS.includes(c.ov) ? c.ov : 'none', pc: HEX.test(c.pc || '') ? c.pc : null,
            ft: FONTS[c.ft] ? c.ft : '',
        };
    }
    function parseKey(key) {
        if (typeof key !== 'string' || !key.startsWith('FPT-STYLE-')) return null;
        try { return clean(JSON.parse(atob(key.slice(10)))); } catch (_) { return null; }
    }

    // ───────── цвет и картинки ─────────
    const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const mix = (h, t, k) => { const a = rgb(h), b = rgb(t); return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * k).toString(16).padStart(2, '0')).join(''); };
    const rgba = (h, a) => { const [r, g, b] = rgb(h); return `rgba(${r},${g},${b},${a})`; };
    const svg = (s) => `url('data:image/svg+xml,${encodeURIComponent(s).replace(/'/g, '%27')}')`;
    function starImg(pc) {
        return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 0C12.9 7.6 16.4 11.1 24 12C16.4 12.9 12.9 16.4 12 24C11.1 16.4 7.6 12.9 0 12C7.6 11.1 11.1 7.6 12 0Z" fill="${pc || '#ffffff'}"/></svg>`);
    }
    function flakeImg(pc) {
        return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="${pc || '#ffffff'}" stroke-width="2" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M12 2l-2.5 2.5M12 2l2.5 2.5M12 22l-2.5-2.5M12 22l2.5-2.5"/></svg>`);
    }
    function boltImg(pc) {
        const c = pc || '#9ff6ff';
        const core = pc ? mix(pc, '#ffffff', 0.7) : '#ffffff';
        return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 80"><path d="M17 0L8 30L16 32L5 80L25 26L16 24L24 0Z" fill="${rgba(c, 0.35)}"/><path d="M17 3L10 30L17 32L8 74L23 27L15 25L22 3Z" fill="${core}"/></svg>`);
    }
    function rnd(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
    function hash(str) { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return Math.abs(h); }
    function glyphColumn(seed) { let s = ''; for (let i = 0; i < 7; i++) s += String.fromCharCode(0x30A0 + Math.floor(rnd(seed + i * 7) * 96)); return s; }
    const f2 = (n) => Math.round(n * 100) / 100;
    const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    // ───────── слой частиц (кроме огня) ─────────
    function particles(count, seed, fn) { let out = ''; for (let i = 0; i < count; i++) { const r = (k) => rnd(seed + i * 13 + k); out += fn(i, r); } return out; }
    const p = (vars, cls) => `<i${cls ? ` class="${cls}"` : ''} style="${Object.entries(vars).map(([k, v]) => `--${k}:${v}`).join(';')}"></i>`;
    function overlay(cfg, seed) {
        const pc = cfg.pc;
        switch (cfg.ov) {
            case 'snow':
                return `<span class="nfx-ov nfx-snow" style="--img:${flakeImg(pc)}" aria-hidden="true">`
                    + particles(12, seed, (i, r) => p({ x: f2(r(1) * 100) + '%', s: f2(r(2) < 0.35 ? 6 + r(6) * 3 : 2 + r(6) * 2) + 'px', t: f2(2.2 + r(3) * 1.8) + 's', d: f2(-r(4) * 4) + 's', dx: f2((r(5) - 0.5) * 16) + 'px' }))
                    + '</span>';
            case 'sparks':
                return `<span class="nfx-ov nfx-sparks" style="--c:${pc || '#ffb22e'};--c2:${pc ? mix(pc, '#ffffff', 0.75) : '#fff6cf'}" aria-hidden="true">`
                    + particles(16, seed, (i, r) => {
                        const dir = r(5) < 0.5 ? -1 : 1;
                        return p({ x: f2(4 + r(1) * 92) + '%', y: f2(20 + r(6) * 45) + '%', s: f2(r(2) < 0.25 ? 2.6 : 1.4 + r(2) * 0.8) + 'px', t: f2(0.8 + r(3) * 0.7) + 's', d: f2(-r(4) * 1.6) + 's',
                            mx: f2(dir * (5 + r(7) * 12)) + 'px', my: f2(-8 - r(8) * 12) + 'px', ex: f2(dir * (10 + r(7) * 22)) + 'px', ey: f2(4 + r(9) * 10) + 'px' });
                    })
                    + '</span>';
            case 'matrix':
                return `<span class="nfx-ov nfx-matrix" style="--c:${pc || '#00ff6a'}" aria-hidden="true">`
                    + particles(7, seed, (i, r) => `<i data-g="${glyphColumn(seed + i)}" style="--x:${f2(3 + i * 14 + r(1) * 5)}%;--t:${f2(1.6 + r(3) * 1.4)}s;--d:${f2(-r(4) * 3)}s"></i>`)
                    + '</span>';
            case 'lightning':
                return `<span class="nfx-ov nfx-lightning" style="--img:${boltImg(pc)};--c:${pc || '#9ff6ff'}" aria-hidden="true">`
                    + particles(3, seed, (i, r) => p({ x: f2(10 + i * 32 + r(1) * 14) + '%', t: f2(1.8 + r(3) * 1.4) + 's', d: f2(-r(4) * 4) + 's', a: f2((r(5) - 0.5) * 30) + 'deg', s: f2(0.8 + r(2) * 0.5) }))
                    + '<b></b></span>';
            case 'smoke':
                return `<span class="nfx-ov nfx-smoke" style="--c:${pc ? rgba(pc, 0.5) : 'rgba(170,170,185,.45)'}" aria-hidden="true">`
                    + particles(7, seed, (i, r) => p({ x: f2(5 + r(1) * 90) + '%', s: f2(10 + r(2) * 10) + 'px', t: f2(2.6 + r(3) * 1.8) + 's', d: f2(-r(4) * 4) + 's', dx: f2((r(5) - 0.5) * 20) + 'px' }))
                    + '</span>';
            case 'stars':
                return `<span class="nfx-ov nfx-stars" style="--img:${starImg(pc)}" aria-hidden="true">`
                    + particles(9, seed, (i, r) => p({ x: f2(r(1) * 100) + '%', y: f2(r(6) * 100) + '%', s: f2(5 + r(2) * 7) + 'px', t: f2(1.4 + r(3) * 1.6) + 's', d: f2(-r(4) * 3) + 's' }))
                    + '</span>';
            case 'orbs':
                return `<span class="nfx-ov nfx-orbs" style="--c:${pc || '#d896ff'};--c2:${pc ? mix(pc, '#ffffff', 0.7) : '#fbeaff'}" aria-hidden="true">`
                    + particles(7, seed, (i, r) => p({ x: f2(4 + r(1) * 92) + '%', s: f2(5 + r(2) * 7) + 'px', t: f2(2 + r(3) * 1.6) + 's', d: f2(-r(4) * 3.5) + 's', dx: f2(8 + r(5) * 10) + 'px' }))
                    + '</span>';
            default:
                return '';
        }
    }

    // ───────── ник ─────────
    // opts.wrapClass, opts.textClass: свои классы (в расширении fpt-epic-wrap / fpt-epic-text)
    function create(cfg, text, opts) {
        opts = opts || {};
        const t = String(text);
        const wrap = document.createElement('span');
        const an = cfg.an || [];
        const wave = an.includes('wave');
        const cls = ['nfx'];
        if (opts.wrapClass) cls.push(opts.wrapClass);
        an.forEach((a) => cls.push('nfx-' + a));
        if (cfg.ov !== 'none') cls.push('nfx-has-' + cfg.ov);
        if (cfg.ft && FONTS[cfg.ft]) cls.push('nfx-ft-' + cfg.ft);
        wrap.className = cls.join(' ');
        const g = cfg.c3 ? `linear-gradient(${cfg.ang}deg,${cfg.c1},${cfg.c2},${cfg.c3})` : `linear-gradient(${cfg.ang}deg,${cfg.c1},${cfg.c2})`;
        const scl = wave && cfg.scl <= 100 ? 200 : cfg.scl;
        const font = FONTS[cfg.ft];
        // spd секунд на цикл анимации текста; частицы ускоряются вместе с ней (3 с = обычная скорость)
        const f = Math.min(3, Math.max(0.35, cfg.spd / 3));
        const st = wrap.style;
        st.setProperty('--g', g); st.setProperty('--scl', scl + '%'); st.setProperty('--spd', cfg.spd + 's');
        st.setProperty('--f', String(f)); st.setProperty('--c1', cfg.c1);
        if (font) { st.setProperty('--ff', font[0]); st.setProperty('--fs', font[1]); st.setProperty('--ls', font[2]); }
        const dt = esc(t);
        const halo = (an.includes('glow') || an.includes('pulse')) ? `<span class="nfx-halo" data-t="${dt}" aria-hidden="true"></span>` : '';
        const glitch = an.includes('glitch') ? `<span class="nfx-g1" data-t="${dt}" aria-hidden="true"></span><span class="nfx-g2" data-t="${dt}" aria-hidden="true"></span>` : '';
        // волна: три готовые копии со сдвинутым градиентом плавно проявляются одна над другой (только прозрачность)
        const waves = wave ? `<span class="nfx-w nfx-w2" data-t="${dt}" aria-hidden="true"></span><span class="nfx-w nfx-w3" data-t="${dt}" aria-hidden="true"></span>` : '';
        const fire = cfg.ov === 'fire';
        wrap.innerHTML = overlay(cfg, hash(t)) + halo
            + `<span class="nfx-core">${fire ? '<span class="nfx-fa"></span>' : ''}<span class="nfx-text${opts.textClass ? ' ' + opts.textClass : ''}"></span>${waves}</span>`
            + glitch;
        wrap.querySelector('.nfx-text').textContent = t;
        if (fire) { wrap._nfx = { cfg, text: t }; fireIO.observe(wrap); }
        return wrap;
    }

    // ───────── огонь: кадры по форме букв, готовятся когда ник виден и браузер свободен ─────────
    const FIRE_V = 9, FRAMES = 24;
    // budget: сколько мс подряд можно рисовать кадры огня, когда свободного времени нет (на сайте больше)
    const config = { budget: 8 };
    const mem = new Map();            // ключ -> Promise<{url, meta}>
    const queue = [];
    let pumping = false;
    const idle = (fn) => (root.requestIdleCallback ? root.requestIdleCallback(fn, { timeout: 120 }) : setTimeout(() => fn(null), 16));

    const fireIO = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) { fireIO.unobserve(e.target); ignite(e.target); }
    }, { rootMargin: '200px' }) : { observe: (el) => setTimeout(() => ignite(el), 0), unobserve() {} };

    function fireKey(o) {
        return [FIRE_V, o.text, o.fontCss, o.letterSpacing, o.colors.join(','), o.ang, o.pc || '', o.scale, FRAMES].join('|');
    }

    async function ignite(wrap) {
        const info = wrap._nfx;
        if (!info || !wrap.isConnected || wrap._nfxLit) return;
        wrap._nfxLit = true;
        const textEl = wrap.querySelector('.nfx-text');
        const cs = getComputedStyle(textEl);
        const fontPx = parseFloat(cs.fontSize) || 14;
        const fontCss = `${cs.fontStyle} ${cs.fontWeight} ${fontPx}px ${cs.fontFamily}`;
        const ls = parseFloat(cs.letterSpacing) || 0;
        const cfg = info.cfg;
        const o = {
            text: info.text.trim(), fontCss, fontPx, letterSpacing: ls,
            colors: cfg.c3 ? [cfg.c1, cfg.c2, cfg.c3] : [cfg.c1, cfg.c2], ang: cfg.ang, pc: cfg.pc,
            scale: Math.min(2, Math.max(1, Math.ceil(root.devicePixelRatio || 1))), frames: FRAMES, drawLetters: true,
        };
        if (!o.text) return;
        const key = fireKey(o);
        let job = mem.get(key);
        if (!job) { job = makeSprite(key, o); mem.set(key, job); }
        try { mount(wrap, await job); } catch (_) { mem.delete(key); }
    }

    function mount(wrap, sp) {
        if (!sp || !wrap.isConnected) return;
        const fa = wrap.querySelector('.nfx-fa');
        if (!fa) return;
        const m = sp.meta;
        const box = document.createElement('span');
        box.className = 'nfx-fbox';
        box.style.left = (-m.offX) + 'px'; box.style.top = (-m.offTop) + 'px';
        box.style.width = m.frameW + 'px'; box.style.height = m.frameH + 'px';
        const strip = document.createElement('span');
        strip.className = 'nfx-fstrip';
        strip.style.width = (m.frameW * m.frames) + 'px';
        strip.style.backgroundImage = `url(${sp.url})`;
        strip.style.backgroundSize = `${m.frameW * m.frames}px ${m.frameH}px`;
        strip.style.setProperty('--n', m.frames);
        strip.style.setProperty('--tx', (-m.frameW * m.frames) + 'px');
        box.appendChild(strip);
        fa.replaceChildren(box);
        wrap.classList.add('nfx-lit');
    }

    async function makeSprite(key, o) {
        const cached = await dbGet(key);
        if (cached) return { url: URL.createObjectURL(cached.blob), meta: cached.meta };
        if (root.document && document.fonts && document.fonts.load) { try { await document.fonts.load(o.fontCss, o.text); } catch (_) {} }
        const res = await new Promise((resolve, reject) => { queue.push({ o, resolve, reject }); pump(); });
        const blob = await new Promise((r) => res.canvas.toBlob(r, 'image/png'));
        if (!blob) throw new Error('nfx: no blob');
        const meta = { frameW: res.frameW, frameH: res.frameH, frames: res.frames, offX: res.offX, offTop: res.offTop };
        dbPut(key, { blob, meta });
        return { url: URL.createObjectURL(blob), meta };
    }

    // кадры рисуются кусками, пока у браузера есть свободное время: прокрутка и клики не подтормаживают
    function pump() {
        if (pumping) return;
        pumping = true;
        let cur = null, fr = 0;
        const step = (dl) => {
            // свободное время браузера, а если его долго нет (страница всё время занята) - короткий кусок 8 мс
            const t0 = performance.now();
            const budget = Math.max(dl && dl.timeRemaining ? dl.timeRemaining() - 1 : 0, config.budget);
            try {
                while (performance.now() - t0 < budget) {
                    if (!cur) {
                        const next = queue.shift();
                        if (!next) { pumping = false; return; }
                        cur = { ...next, job: root.FireGen.prepare(Object.assign({ seed: hash(next.o.text) % 997 }, next.o)) };
                        fr = 0;
                        continue;
                    }
                    cur.job.drawFrame(fr++);
                    if (fr >= cur.job.frames) { cur.resolve(cur.job.finish()); cur = null; }
                }
            } catch (e) { if (cur) cur.reject(e); cur = null; }
            idle(step);
        };
        idle(step);
    }

    // кэш кадров между страницами (IndexedDB сайта), чтобы не готовить огонь заново
    let dbp = null;
    function db() {
        if (dbp) return dbp;
        dbp = new Promise((resolve) => {
            try {
                const rq = indexedDB.open('fpt-nickfx', 1);
                rq.onupgradeneeded = () => rq.result.createObjectStore('fire');
                rq.onsuccess = () => resolve(rq.result);
                rq.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return dbp;
    }
    async function dbGet(key) {
        const d = await db(); if (!d) return null;
        return new Promise((resolve) => {
            try {
                const rq = d.transaction('fire').objectStore('fire').get(key);
                rq.onsuccess = () => resolve(rq.result || null); rq.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }
    async function dbPut(key, val) {
        const d = await db(); if (!d) return;
        try {
            const tx = d.transaction('fire', 'readwrite'), s = tx.objectStore('fire');
            s.put(Object.assign({ t: Date.now() }, val), key);
            const cnt = s.count();
            cnt.onsuccess = () => {
                if (cnt.result <= 80) return;
                // старые записи убираем, оставляем последние 60
                const all = []; const cur = s.openCursor();
                cur.onsuccess = () => {
                    const c = cur.result;
                    if (c) { all.push([c.key, c.value.t || 0]); c.continue(); return; }
                    all.sort((a, b) => a[1] - b[1]).slice(0, all.length - 60).forEach(([k]) => s.delete(k));
                };
            };
        } catch (_) {}
    }

    // ───────── стили ─────────
    const CSS = `
.nfx{position:relative;display:inline-flex;align-items:center;justify-content:center;vertical-align:bottom;white-space:pre;isolation:isolate;font-family:var(--ff,inherit);font-size:var(--fs,inherit);letter-spacing:var(--ls,inherit)}
.nfx-core{position:relative;z-index:3;display:inline-block}
.nfx.nfx-ft-gothic,.nfx.nfx-ft-hand{vertical-align:baseline}
.nfx .nfx-text,.nfx-w{display:inline-block!important;font-weight:800!important;line-height:inherit;background-image:var(--g)!important;background-size:var(--scl) 100%!important;background-position:0% 50%;-webkit-background-clip:text!important;background-clip:text!important;-webkit-text-fill-color:transparent!important;color:transparent!important;text-shadow:none!important}
.nfx .nfx-text{position:relative;z-index:2}
.nfx-w{position:absolute;left:0;top:0;z-index:3;user-select:none;pointer-events:none;opacity:0}
.nfx-halo::before,.nfx-w::before,.nfx-g1::before,.nfx-g2::before{content:attr(data-t)}
.nfx-w2{background-position:50% 50%;animation:nfx-w2 var(--spd) ease-in-out infinite alternate}
.nfx-w3{background-position:100% 50%;animation:nfx-w3 var(--spd) ease-in-out infinite alternate}
.nfx-halo,.nfx-g1,.nfx-g2{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:800;pointer-events:none;white-space:pre;user-select:none}
.nfx-halo{z-index:2;color:var(--c1);filter:blur(6px);opacity:.8}
.nfx-glow .nfx-halo{animation:nfx-halo 2s ease-in-out infinite alternate}
.nfx-pulse .nfx-halo{animation:nfx-pulse var(--spd) ease-in-out infinite}
.nfx-pulse .nfx-core{animation:nfx-pulse-t var(--spd) ease-in-out infinite}
.nfx-glitch .nfx-core{animation:nfx-skew calc(var(--spd) / 2) linear infinite alternate-reverse}
.nfx-glitch.nfx-pulse .nfx-core{animation:nfx-pulse-t var(--spd) ease-in-out infinite,nfx-skew calc(var(--spd) / 2) linear infinite alternate-reverse}
@keyframes nfx-w2{0%{opacity:0}50%,100%{opacity:1}}
@keyframes nfx-w3{0%,50%{opacity:0}100%{opacity:1}}
.nfx-g1,.nfx-g2{z-index:4;opacity:0;mix-blend-mode:screen}
.nfx-g1{color:#ff1f5a;clip-path:inset(12% 0 55% 0);animation:nfx-g1 calc(var(--spd) / 1.5) steps(1) infinite}
.nfx-g2{color:#1fe8ff;clip-path:inset(58% 0 8% 0);animation:nfx-g2 calc(var(--spd) / 1.5) steps(1) infinite}
@keyframes nfx-halo{from{opacity:.35}to{opacity:.95}}
@keyframes nfx-pulse{0%,100%{opacity:.95}50%{opacity:.1}}
@keyframes nfx-pulse-t{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes nfx-skew{0%{transform:skewX(0)}20%{transform:skewX(-15deg)}21%{transform:skewX(15deg)}25%,100%{transform:skewX(0)}}
@keyframes nfx-g1{0%,18%,24%,62%,70%,100%{opacity:0;transform:none}19%{opacity:.9;transform:translateX(-3px)}21%{opacity:.9;transform:translateX(2px)}64%{opacity:.8;transform:translateX(3px)}}
@keyframes nfx-g2{0%,18%,24%,62%,70%,100%{opacity:0;transform:none}19%{opacity:.9;transform:translateX(3px)}22%{opacity:.9;transform:translateX(-2px)}66%{opacity:.8;transform:translateX(-3px)}}

.nfx-fa{position:relative;display:inline-block;width:0;height:0;vertical-align:baseline;z-index:1}
.nfx-fbox{position:absolute;overflow:hidden;pointer-events:none}
.nfx-fstrip{position:absolute;left:0;top:0;height:100%;background-repeat:no-repeat;will-change:transform;animation:nfx-run calc(1.2s * var(--f)) steps(var(--n)) infinite}
@keyframes nfx-run{to{transform:translateX(var(--tx))}}
/* огонь готов: буквы и пламя целиком из кадров (так они совпадают до пикселя), текст остаётся для выделения и копирования */
.nfx-lit .nfx-text{opacity:0!important}
.nfx-lit .nfx-w{display:none!important}


.nfx-ov{position:absolute;left:-6px;right:-6px;top:-16px;bottom:-10px;pointer-events:none;z-index:4}
.nfx-ov i{position:absolute;display:block;left:var(--x);will-change:transform,opacity;animation-duration:calc(var(--t) * var(--f));animation-delay:calc(var(--d) * var(--f));animation-iteration-count:infinite;font-style:normal}
.nfx.nfx-off *,.nfx.fpt-epic-off *{animation-play-state:paused!important}

.nfx-snow{z-index:2;top:-14px;bottom:-6px;overflow:hidden;-webkit-mask-image:linear-gradient(transparent,#000 22%,#000 70%,transparent);mask-image:linear-gradient(transparent,#000 22%,#000 70%,transparent)}
.nfx-snow i{top:0;width:var(--s);height:var(--s);background:var(--img) center/contain no-repeat;animation-name:nfx-fall;animation-timing-function:linear}
@keyframes nfx-fall{0%{transform:translate(0,-6px) rotate(0)}100%{transform:translate(var(--dx),44px) rotate(160deg)}}
.nfx-sparks{z-index:5}
.nfx-sparks i{top:var(--y);width:var(--s);height:var(--s);border-radius:50%;background:var(--c2);box-shadow:0 0 3px 1px var(--c),0 0 6px var(--c);animation-name:nfx-spark}
@keyframes nfx-spark{0%{transform:translate(0,0) scale(1.2);opacity:0;animation-timing-function:cubic-bezier(.15,.7,.4,1)}6%{opacity:1}45%{transform:translate(var(--mx),var(--my)) scale(1);opacity:1;animation-timing-function:cubic-bezier(.55,0,.9,.6)}100%{transform:translate(var(--ex),var(--ey)) scale(.3);opacity:0}}
.nfx-matrix{z-index:2;overflow:hidden;top:-12px;bottom:-12px;-webkit-mask-image:linear-gradient(transparent,#000 25%,#000 75%,transparent);mask-image:linear-gradient(transparent,#000 25%,#000 75%,transparent)}
.nfx-matrix i{top:0;width:9px;font:700 9px/9px monospace;color:var(--c);writing-mode:vertical-rl;text-orientation:upright;opacity:.85;text-shadow:0 0 4px var(--c);animation-name:nfx-rain;animation-timing-function:linear}
.nfx-matrix i::before{content:attr(data-g)}
@keyframes nfx-rain{0%{transform:translateY(-70px)}100%{transform:translateY(50px)}}
.nfx-lightning{z-index:5}
.nfx-lightning i{top:-6px;width:calc(12px * var(--s));height:calc(32px * var(--s));background:var(--img) center/contain no-repeat;filter:drop-shadow(0 0 3px var(--c));transform:rotate(var(--a));opacity:0;animation-name:nfx-bolt;animation-timing-function:steps(1)}
.nfx-lightning b{position:absolute;inset:6px 0;border-radius:8px;background:radial-gradient(closest-side,var(--c),transparent);opacity:0;animation:nfx-flash calc(3.1s * var(--f)) steps(1) infinite}
@keyframes nfx-bolt{0%,7.9%,13%,52.9%,56%,100%{opacity:0}8%{opacity:1}10%{opacity:.2}11%{opacity:1}53%{opacity:.9}54.5%{opacity:.3}}
@keyframes nfx-flash{0%,8%,13%,100%{opacity:0}9%{opacity:.35}11%{opacity:.2}}
.nfx-smoke{z-index:1}
.nfx-smoke i{top:50%;width:var(--s);height:var(--s);margin-left:calc(var(--s) / -2);border-radius:50%;background:radial-gradient(closest-side,var(--c),transparent);animation-name:nfx-smoke;animation-timing-function:ease-out}
@keyframes nfx-smoke{0%{transform:translate(0,4px) scale(.4);opacity:0}25%{opacity:1}100%{transform:translate(var(--dx),-24px) scale(1.9);opacity:0}}
.nfx-stars{z-index:1;top:-10px;bottom:-8px}
.nfx-stars i{top:var(--y);width:var(--s);height:var(--s);margin:calc(var(--s) / -2) 0 0 calc(var(--s) / -2);background:var(--img) center/contain no-repeat;animation-name:nfx-twinkle;animation-timing-function:ease-in-out}
@keyframes nfx-twinkle{0%,100%{transform:scale(.1) rotate(0);opacity:0}45%{transform:scale(1) rotate(45deg);opacity:1}60%{transform:scale(.8) rotate(60deg);opacity:.8}}
.nfx-orbs i{bottom:0;width:var(--s);height:var(--s);margin-left:calc(var(--s) / -2);border-radius:50%;background:radial-gradient(circle at 35% 35%,var(--c2),var(--c) 45%,transparent 72%);mix-blend-mode:screen;animation-name:nfx-orb;animation-timing-function:ease-in-out}
@keyframes nfx-orb{0%{transform:translate(0,6px) scale(.5);opacity:0}20%{opacity:.95}50%{transform:translate(var(--dx),-12px) scale(1)}80%{opacity:.7}100%{transform:translate(calc(var(--dx) * -1),-28px) scale(.6);opacity:0}}
@media (prefers-reduced-motion:reduce){.nfx *{animation:none!important}.nfx-ov{display:none}}
`;
    function injectCss(doc) {
        doc = doc || document;
        if (doc.getElementById('nfx-css')) return;
        const el = doc.createElement('style');
        el.id = 'nfx-css';
        el.textContent = CSS;
        (doc.head || doc.documentElement).appendChild(el);
    }

    root.NickFX = { clean, parseKey, create, injectCss, config, FONTS, OVS, ANS };
})(typeof window !== 'undefined' ? window : globalThis);
