// FP Tools: итоги года 2026 в стиле сторис.
// Открываются с 27 декабря по 2 января (по Москве). Подложки карточек (фон, 3D, статичный текст)
// лежат в wrapped/*.webp, данные продавца дорисовываются на canvas теми же координатами.
(() => {
    'use strict';
    if (window.fptWrapped) return;

    const YEAR = 2026;
    const MSK = 3 * 3600 * 1000;
    const OPEN_AT = Date.UTC(2026, 11, 27) - MSK;
    const CLOSE_AT = Date.UTC(2027, 0, 3) - MSK;
    const Y_FROM = Date.UTC(YEAR, 0, 1) - MSK, Y_TO = Date.UTC(YEAR + 1, 0, 1) - MSK;
    const P_FROM = Date.UTC(YEAR - 1, 0, 1) - MSK;
    const W = 1080, H = 1920;
    const K_TEST = 'fptWrappedTest', K_SEEN = 'fptWrappedSeen', K_TOAST = 'fptWrappedToastDay';
    const GPU_RUB = 130000, SHAWARMA_RUB = 280;
    const URL_ = (p) => chrome.runtime.getURL(p);
    const ask = (msg) => new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? null : r)); } catch (_) { res(null); } });
    const store = {
        get: async (k) => { try { return (await chrome.storage.local.get(k))[k]; } catch (_) { return undefined; } },
        set: async (o) => { try { await chrome.storage.local.set(o); } catch (_) {} },
    };
    const isTest = async () => !!(await store.get(K_TEST));
    const phase = (now = Date.now()) => now < OPEN_AT ? 'before' : now < CLOSE_AT ? 'open' : 'after';

    // ---------------------------------------------------------------- шрифты и картинки
    let fontsReady = null;
    function loadFonts() {
        if (fontsReady) return fontsReady;
        const LAT = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+2074, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
        const CYR = 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116';
        const list = [];
        for (const w of [800, 900]) for (const [sub, range] of [['latin', LAT], ['cyrillic', CYR]])
            list.push(new FontFace('FPTAlumni', `url(${URL_(`fonts/wr-alumni-sans-${sub}-${w}-italic.woff2`)})`, { weight: String(w), style: 'italic', unicodeRange: range }));
        for (const w of [500, 600, 700]) for (const [sub, range] of [['latin', LAT], ['cyrillic', CYR]])
            list.push(new FontFace('FPTGolos', `url(${URL_(`fonts/wr-golos-text-${sub}-${w}-normal.woff2`)})`, { weight: String(w), unicodeRange: range }));
        fontsReady = Promise.all(list.map((f) => f.load().then((x) => document.fonts.add(x)).catch(() => {})));
        return fontsReady;
    }
    const AL = (s, w = 900) => `italic ${w} ${s}px FPTAlumni`;
    const GO = (s, w = 600) => `${w} ${s}px FPTGolos`;

    const imgCache = {};
    async function bitmapFrom(url) {
        if (imgCache[url]) return imgCache[url];
        imgCache[url] = (async () => { const r = await fetch(url); return createImageBitmap(await r.blob()); })();
        return imgCache[url];
    }
    const plate = (name) => bitmapFrom(URL_(`wrapped/${name}.webp`));
    async function remoteImage(url) {
        if (!url) return null;
        const r = await ask({ action: 'fptImageData', url });
        if (!r || !r.success) return null;
        try { return await bitmapFrom(r.dataUrl); } catch (_) { return null; }
    }

    // ---------------------------------------------------------------- рисование
    const cv = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; };
    const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

    function rrect(ctx, x, y, w, h, r) {
        ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    }

    // маска текста: белые буквы на прозрачном
    function textMask(text, font) {
        const m = cv(10, 10).getContext('2d'); m.font = font;
        const t = m.measureText(text); const asc = t.actualBoundingBoxAscent, desc = t.actualBoundingBoxDescent;
        const w = t.actualBoundingBoxLeft + t.actualBoundingBoxRight, pad = 40;
        const c = cv(w + pad * 2, asc + desc + pad * 2), x = c.getContext('2d');
        x.font = font; x.fillStyle = '#fff'; x.textBaseline = 'alphabetic'; x.fillText(text, pad + t.actualBoundingBoxLeft, pad + asc);
        return c;
    }
    // "412 380 ₽": в шрифте нет ₽, рисуем Р с перекладиной (как на макетах)
    function moneyDraw(x, left, base, num, size, cur) {
        x.font = AL(size);
        if (cur && cur !== 'RUB') { x.fillText(num + (cur === 'USD' ? ' $' : ' €'), left, base); return; }
        const w = x.measureText(num + ' ').width; x.fillText(num, left, base);
        const rx = left + w; x.fillText('Р', rx, base);
        const t = x.measureText('Р'); const h = t.actualBoundingBoxAscent + t.actualBoundingBoxDescent;
        const stem = h * 0.17, yb = base - h * 0.24, slant = 0.21 * (base - yb);
        const x0 = rx - t.actualBoundingBoxLeft - h * 0.08 + slant * 0.2;
        x.fillRect(x0, yb - stem * 0.42, h * 0.46, stem * 0.84);
    }
    function moneyWidth(num, size, cur) {
        const m = cv(10, 10).getContext('2d'); m.font = AL(size);
        return cur && cur !== 'RUB' ? m.measureText(num + ' $').width : m.measureText(num + ' ').width + m.measureText('Р').width;
    }
    function moneyMask(num, size, cur) {
        const w = moneyWidth(num, size, cur), pad = 40;
        const c = cv(w + pad * 2 + 20, size * 1.1 + pad * 2), x = c.getContext('2d'); x.fillStyle = '#fff';
        moneyDraw(x, pad, pad + size * 0.92, num, size, cur); return c;
    }
    function tint(mask, fill) {
        const c = cv(mask.width, mask.height), x = c.getContext('2d');
        x.drawImage(mask, 0, 0); x.globalCompositeOperation = 'source-in';
        x.fillStyle = fill; x.fillRect(0, 0, c.width, c.height); return c;
    }
    function grad(h, a, b) { const g = cv(1, 1).getContext('2d').createLinearGradient(0, 0, 0, h); g.addColorStop(0, rgb(a)); g.addColorStop(1, rgb(b)); return g; }

    // объёмный текст как на макетах: торец слоями, обводка, грань с градиентом, блик
    function extrude(ctx, cx, cy, mask, o) {
        const depth = o.depth ?? 20, vx = (o.vec || [0.55, 1])[0], vy = (o.vec || [0.55, 1])[1];
        const pad = depth * 2 + 40, L = cv(mask.width + pad * 2, mask.height + pad * 2), l = L.getContext('2d');
        for (let k = depth; k > 0; k--) {
            const t = k / depth, s = o.side || [110, 40, 170], s2 = o.side2 || [50, 10, 90];
            l.drawImage(tint(mask, rgb(s.map((v, i) => Math.round(v * (1 - t) + s2[i] * t)))), pad + vx * k, pad + vy * k);
        }
        if (o.outline) {
            const om = tint(mask, rgb(o.outline[1])), r = o.outline[0];
            for (let a = 0; a < 24; a++) l.drawImage(om, pad + Math.cos(a / 24 * Math.PI * 2) * r, pad + Math.sin(a / 24 * Math.PI * 2) * r);
        }
        l.drawImage(tint(mask, grad(mask.height, o.face || [255, 255, 255], o.face2 || [232, 226, 255])), pad, pad);
        const hi = cv(mask.width, mask.height), h = hi.getContext('2d');
        h.drawImage(mask, 0, 0); h.globalCompositeOperation = 'destination-out'; h.drawImage(mask, 0, Math.max(3, mask.height / 40));
        h.globalCompositeOperation = 'source-in'; h.fillStyle = 'rgba(255,255,255,0.8)'; h.fillRect(0, 0, hi.width, hi.height);
        l.drawImage(hi, pad, pad);
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(-(o.angle || 0) * Math.PI / 180);
        if (o.shadow !== null) {
            const sh = o.shadow || [20, 0, 40, 150];
            ctx.save(); ctx.filter = 'blur(22px)'; ctx.globalAlpha = sh[3] / 255; ctx.drawImage(tint(L, rgb(sh)), -L.width / 2 + 10, -L.height / 2 + 28); ctx.restore();
        }
        ctx.drawImage(L, -L.width / 2, -L.height / 2); ctx.restore();
    }
    function fitFont(text, mk, size, maxW) {
        const m = cv(10, 10).getContext('2d');
        while (size > 20) { m.font = mk(size); if (m.measureText(text).width <= maxW) break; size -= 4; }
        return size;
    }
    function text(ctx, s, x, y, font, fill, align = 'center', base = 'middle', stroke) {
        ctx.save(); ctx.font = font; ctx.textAlign = align; ctx.textBaseline = base;
        if (stroke) { ctx.lineJoin = 'round'; ctx.lineWidth = stroke[0] * 2; ctx.strokeStyle = rgb(stroke[1]); ctx.strokeText(s, x, y); }
        ctx.fillStyle = typeof fill === 'string' ? fill : rgb(fill); ctx.fillText(s, x, y); ctx.restore();
    }
    function roundImage(ctx, img, x, y, size, radius) {
        ctx.save(); if (radius == null) { ctx.beginPath(); ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); } else rrect(ctx, x, y, size, size, radius);
        ctx.clip();
        if (img) { const s = Math.min(img.width, img.height); ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, x, y, size, size); }
        else { const g = ctx.createLinearGradient(x, y, x + size, y + size); g.addColorStop(0, '#7b5cff'); g.addColorStop(1, '#ff5ca8'); ctx.fillStyle = g; ctx.fillRect(x, y, size, size); }
        ctx.restore();
    }
    function ringAvatar(ctx, img, x, y, size, ring, c1, c2, letter) {
        const S = size + ring * 2;
        ctx.save(); const g = ctx.createConicGradient ? ctx.createConicGradient(Math.PI, x + S / 2, y + S / 2) : ctx.createLinearGradient(x, y, x + S, y + S);
        g.addColorStop(0, rgb(c1)); g.addColorStop(1, rgb(c2)); ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x + S / 2, y + S / 2, S / 2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x + S / 2, y + S / 2, S / 2 - ring / 2, 0, Math.PI * 2); ctx.fill(); ctx.restore();
        roundImage(ctx, img, x + ring, y + ring, size);
        if (!img && letter) text(ctx, letter, x + S / 2, y + S / 2 + 2, AL(size * 0.6), [255, 255, 255]);
    }
    // плашка на "полу": прямоугольник с текстом, натянутый на четырёхугольник (сеткой треугольников)
    function drawQuad(ctx, src, q) {
        const N = 12, w = src.width, h = src.height;
        const P = (u, v) => { const tx = q[0][0] + (q[1][0] - q[0][0]) * u, ty = q[0][1] + (q[1][1] - q[0][1]) * u, bx = q[3][0] + (q[2][0] - q[3][0]) * u, by = q[3][1] + (q[2][1] - q[3][1]) * u; return [tx + (bx - tx) * v, ty + (by - ty) * v]; };
        const tri = (s0, s1, s2, d0, d1, d2) => {
            ctx.save(); ctx.beginPath(); ctx.moveTo(d0[0], d0[1]); ctx.lineTo(d1[0], d1[1]); ctx.lineTo(d2[0], d2[1]); ctx.closePath();
            const cx = (d0[0] + d1[0] + d2[0]) / 3, cy = (d0[1] + d1[1] + d2[1]) / 3; ctx.translate(cx, cy); ctx.scale(1.01, 1.01); ctx.translate(-cx, -cy); ctx.clip();
            const den = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]);
            const a = ((d1[0] - d0[0]) * (s2[1] - s0[1]) - (d2[0] - d0[0]) * (s1[1] - s0[1])) / den, b = ((d1[1] - d0[1]) * (s2[1] - s0[1]) - (d2[1] - d0[1]) * (s1[1] - s0[1])) / den;
            const c = ((d2[0] - d0[0]) * (s1[0] - s0[0]) - (d1[0] - d0[0]) * (s2[0] - s0[0])) / den, d = ((d2[1] - d0[1]) * (s1[0] - s0[0]) - (d1[1] - d0[1]) * (s2[0] - s0[0])) / den;
            ctx.transform(a, b, c, d, d0[0] - a * s0[0] - c * s0[1], d0[1] - b * s0[0] - d * s0[1]); ctx.drawImage(src, 0, 0); ctx.restore();
        };
        for (let i = 0; i < N; i++) {
            const u0 = i / N, u1 = (i + 1) / N;
            const a = [u0 * w, 0], b = [u1 * w, 0], c = [u1 * w, h], d = [u0 * w, h];
            tri(a, b, c, P(u0, 0), P(u1, 0), P(u1, 1)); tri(a, c, d, P(u0, 0), P(u1, 1), P(u0, 1));
        }
    }
    function floorBand(ctx, s, size, quad, bg, w = 1100, h = 230) {
        const B = cv(w, h), b = B.getContext('2d'); b.fillStyle = rgb(bg, 235 / 255); b.fillRect(0, 0, w, h);
        const fs = fitFont(s, (z) => AL(z), size, w - 140);
        text(b, s, w / 2, h / 2 + 6, AL(fs), [255, 255, 255], 'center', 'middle', [6, [30, 0, 5]]);
        ctx.save(); ctx.filter = 'blur(20px)'; ctx.globalAlpha = 0.55; ctx.translate(0, 18); drawQuad(ctx, tint(B, 'rgb(40,0,10)'), quad); ctx.restore();
        drawQuad(ctx, B, quad);
    }

    // ---------------------------------------------------------------- подсчёт
    const fmt = (n) => Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ');
    const pl = (n, a, b, c) => { n = Math.abs(Math.floor(n)); const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? b : c; };
    const MON = ['ЯНВАРЯ', 'ФЕВРАЛЯ', 'МАРТА', 'АПРЕЛЯ', 'МАЯ', 'ИЮНЯ', 'ИЮЛЯ', 'АВГУСТА', 'СЕНТЯБРЯ', 'ОКТЯБРЯ', 'НОЯБРЯ', 'ДЕКАБРЯ'];
    const msk = (t) => new Date(t + MSK);

    function compute(prep) {
        const rates = Object.assign({ USD: 1, RUB: 90, EUR: 0.92 }, prep.rates || {});
        const cnt = {}; for (const o of prep.orders) if (o.d >= Y_FROM && o.d < Y_TO) cnt[o.c] = (cnt[o.c] || 0) + 1;
        const cur = (prep.account && prep.account.currency) || Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || 'RUB';
        const conv = (v, from, to) => (rates[from] && rates[to]) ? v / rates[from] * rates[to] : (from === to ? v : 0);
        const y = prep.orders.filter((o) => o.d >= Y_FROM && o.d < Y_TO);
        const prev = prep.orders.filter((o) => o.d >= P_FROM && o.d < Y_FROM);
        const closed = y.filter((o) => o.s === 'closed'), good = y.filter((o) => o.s === 'closed' || o.s === 'paid'), refunded = y.filter((o) => o.s === 'refunded');
        const earned = closed.reduce((s, o) => s + conv(o.p, o.c || cur, cur), 0);
        const earnedRub = closed.reduce((s, o) => s + conv(o.p, o.c || cur, 'RUB'), 0);
        const prevCovered = prep.historyComplete || (prep.oldest && prep.oldest <= P_FROM);
        const prevClosed = prevCovered ? prev.filter((o) => o.s === 'closed').length : null;
        const now = Math.min(Date.now(), Y_TO), days = Math.max(1, Math.ceil((now - Y_FROM) / 864e5)), daysInYear = 365;
        const byDay = {}, byMonth = new Array(12).fill(0), byHour = new Array(24).fill(0), buyers = {};
        for (const o of good) {
            const d = msk(o.d), key = d.toISOString().slice(0, 10);
            byDay[key] = (byDay[key] || 0) + 1; byMonth[d.getUTCMonth()]++; byHour[d.getUTCHours()]++;
            if (o.b > 0) { const b = buyers[o.b] || (buyers[o.b] = { id: o.b, name: o.bn, n: 0 }); b.n++; if (o.bn) b.name = o.bn; }
        }
        let bestKey = null, bestN = 0; for (const k in byDay) if (byDay[k] > bestN) { bestN = byDay[k]; bestKey = k; }
        const top = Object.values(buyers).sort((a, b) => b.n - a.n)[0] || null;
        const night = byHour.slice(0, 6).reduce((a, b) => a + b, 0), share = good.length ? night / good.length : 0;
        const peak = byHour.indexOf(Math.max(...byHour)), activeDays = Object.keys(byDay).length;
        let title, variant, l1, l2;
        if (share >= 0.25) { title = 'НОЧНОЙ ПРОДАВЕЦ'; variant = 'night'; l1 = `${Math.round(share * 100)}% заказов пришли после полуночи`; l2 = 'Сон для слабых'; }
        else if (activeDays >= 250) { title = 'МАРАФОНЕЦ'; variant = 'day'; l1 = `${activeDays} ${pl(activeDays, 'день', 'дня', 'дней')} из ${daysInYear} с продажами`; l2 = 'Выходные? Не слышал'; }
        else if (peak >= 5 && peak <= 10) { title = 'РАННЯЯ ПТАШКА'; variant = 'day'; l1 = `Чаще всего покупали в ${peak}:00`; l2 = 'Кто рано встаёт, тому FunPay подаёт'; }
        else { title = 'ПРОДАВЕЦ ГОДА'; variant = 'day'; l1 = `Час пик: ${peak}:00 по Москве`; l2 = `${activeDays} ${pl(activeDays, 'день', 'дня', 'дней')} с продажами`; }
        const avg = good.length / days;
        return {
            cur, closed: closed.length, good: good.length, refunded: refunded.length, earned, earnedRub, prevClosed,
            avg, byMonth, bestKey, bestN, top, title, variant, l1, l2,
            refundFree: closed.length + refunded.length ? Math.floor(closed.length / (closed.length + refunded.length) * 100) : 100,
            username: (prep.account && prep.account.username) || '', avatarUrl: prep.account && prep.account.avatar ? (prep.account.avatar.large_url || prep.account.avatar.small_url) : '',
        };
    }

    // ---------------------------------------------------------------- карточки
    const NIGHT = { side: [80, 100, 255], side2: [20, 25, 110], face2: [225, 232, 255], outline: [5, [15, 20, 80]] };
    const DAY = { side: [255, 150, 40], side2: [140, 60, 0], face2: [255, 240, 200], outline: [5, [90, 40, 0]] };

    function cardsFor(S) {
        const list = ['cover', 'orders', 'money'];
        if (S.bestN > 0) list.push('best');
        if (S.top && S.top.n >= 2) list.push('buyer');
        list.push('title', 'summary');
        return list;
    }

    async function render(name, S, A) {
        const c = cv(W, H), x = c.getContext('2d');
        if (name === 'cover') { x.drawImage(await plate('cover'), 0, 0); }
        if (name === 'orders') {
            x.drawImage(await plate('orders'), 0, 0);
            text(x, fmt(S.closed), W / 2, 1080, AL(fitFont(fmt(S.closed), (z) => AL(z), 300, 820)), [12, 12, 20], 'center', 'alphabetic');
            text(x, `${pl(S.closed, 'заказ закрыт', 'заказа закрыто', 'заказов закрыто')}`, W / 2, 1170, GO(58, 600), [12, 12, 20], 'center', 'alphabetic');
            let a, b;
            if (S.prevClosed == null || S.prevClosed === 0) { a = 'Твой первый'; b = 'год продаж'; }
            else { const d = S.closed - S.prevClosed; a = d >= 0 ? `На ${fmt(d)} больше,` : `На ${fmt(-d)} меньше,`; b = `чем в ${YEAR - 1}`; }
            text(x, a, W / 2, 1350, AL(110, 800), [255, 255, 255], 'center', 'top'); text(x, b, W / 2, 1460, AL(110, 800), [255, 255, 255], 'center', 'top');
            const sub = S.avg >= 1 ? `В среднем ${fmt(S.avg)} ${pl(S.avg, 'заказ', 'заказа', 'заказов')} каждый день` : `В среднем ${fmt(S.avg * 7)} ${pl(S.avg * 7, 'заказ', 'заказа', 'заказов')} в неделю`;
            text(x, sub, W / 2, 1630, GO(38, 500), [230, 245, 255]);
        }
        if (name === 'money') {
            const big = S.earnedRub >= GPU_RUB;
            x.drawImage(await plate(big ? 'money_big' : 'money_small'), 0, 0);
            const num = fmt(S.earned), size = fitFont(num + ' 000', (z) => AL(z), 230, 900);
            extrude(x, W / 2, 330, moneyMask(num, size, S.cur), { side: [200, 60, 40], side2: [110, 15, 30], face2: [255, 238, 200], depth: 22, outline: [6, [130, 20, 40]] });
            const sh = Math.floor(S.earnedRub / SHAWARMA_RUB);
            if (big) {
                const g = Math.floor(S.earnedRub / GPU_RUB);
                floorBand(x, `${fmt(g)} ${pl(g, 'НОВАЯ ВИДЕОКАРТА', 'НОВЫЕ ВИДЕОКАРТЫ', 'НОВЫХ ВИДЕОКАРТ')}`, 150, [[500, 945], [1050, 905], [1110, 1060], [430, 1130]], [90, 10, 20], 1300);
                floorBand(x, `${fmt(sh)} ${pl(sh, 'ШАУРМА', 'ШАУРМЫ', 'ШАУРМ')}`, 170, [[580, 1480], [1060, 1440], [1110, 1630], [510, 1700]], [255, 205, 40]);
            } else {
                floorBand(x, sh >= 1 ? `${fmt(sh)} ${pl(sh, 'ШАУРМА', 'ШАУРМЫ', 'ШАУРМ')}` : 'ПОЧТИ ШАУРМА', 170, [[420, 1500], [1060, 1460], [1110, 1650], [350, 1720]], [255, 205, 40]);
            }
        }
        if (name === 'best') {
            x.drawImage(await plate('best'), 0, 0);
            const d = new Date(S.bestKey + 'T00:00:00Z'), s = `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
            extrude(x, W / 2, 1310, textMask(s, AL(fitFont(s, (z) => AL(z), 200, 900))), { face: [255, 255, 255], face2: [255, 246, 190], side: [255, 190, 40], side2: [150, 70, 0], depth: 26, angle: 2, outline: [7, [90, 40, 0]], shadow: [0, 40, 10, 190] });
            { const t = `${fmt(S.bestN)} ${pl(S.bestN, 'заказ', 'заказа', 'заказов')} за один день`; text(x, t, W / 2, 1612, AL(fitFont(t, (z) => AL(z, 800), 92, 720), 800), [14, 70, 30]); }
        }
        if (name === 'buyer') {
            x.drawImage(await plate('buyer_a'), 0, 0);
            roundImage(x, A.buyer, 100, 430, 880, 48);
            x.drawImage(await plate('buyer_b'), 0, 0);
            ringAvatar(x, A.buyer, W / 2 - 105, 1125, 190, 10, [255, 92, 170], [255, 205, 80], (S.top.name || '?')[0].toUpperCase());
            x.drawImage(await plate('buyer_c'), 0, 0);
            text(x, S.top.name || `#${S.top.id}`, W / 2, 1420, AL(fitFont(S.top.name || '', (z) => AL(z), 120, 820)), [12, 12, 20], 'center', 'alphabetic');
            text(x, `${fmt(S.top.n)} ${pl(S.top.n, 'заказ', 'заказа', 'заказов')} за год`, W / 2, 1500, GO(48, 600), [200, 40, 120], 'center', 'alphabetic');
        }
        if (name === 'title') {
            x.drawImage(await plate(S.variant === 'night' ? 'title_night' : 'title_day'), 0, 0);
            extrude(x, W / 2, 1330, textMask(S.title, AL(fitFont(S.title, (z) => AL(z), 166, 960))), { ...(S.variant === 'night' ? NIGHT : DAY), depth: 20, angle: -3 });
            text(x, S.l1, W / 2, 1620, GO(fitFont(S.l1, (z) => GO(z, 600), 42, 820), 600), [255, 255, 255]);
            text(x, S.l2, W / 2, 1690, GO(38, 500), S.variant === 'night' ? [190, 200, 255] : [255, 230, 190]);
        }
        if (name === 'summary') {
            x.drawImage(await plate('summary'), 0, 0);
            const nick = S.username || 'Мой 2026'; x.font = AL(76); const nw = x.measureText(nick).width, tot = 108 + 20 + nw, x0 = W / 2 - tot / 2;
            ringAvatar(x, A.me, x0, 792, 96, 6, [255, 92, 170], [120, 200, 255], nick[0].toUpperCase());
            text(x, nick, x0 + 128, 872, AL(76), [255, 255, 255], 'left', 'alphabetic');
            // столбики по месяцам
            const m = S.byMonth, mx = Math.max(...m), mn = Math.min(...m), best = m.indexOf(mx), bw = 54, bg = 18, gx = (W - (12 * (bw + bg) - bg)) / 2, by = 1008;
            for (let i = 0; i < 12; i++) {
                const hh = mx === mn ? 70 : Math.round(26 + 86 * (m[i] - mn) / (mx - mn)), bx = gx + i * (bw + bg);
                const mk = cv(bw + 40, hh + 40), mc = mk.getContext('2d'); mc.fillStyle = '#fff'; rrect(mc, 20, 20, bw, hh, 12); mc.fill();
                const kw = i === best && mx > 0 ? { face: [255, 246, 190], face2: [255, 190, 50], side: [200, 110, 10], side2: [110, 50, 0], outline: [4, [90, 40, 0]] }
                    : { face: [200, 170, 255], face2: [130, 90, 240], side: [80, 50, 170], side2: [35, 20, 90], outline: [4, [25, 12, 60]] };
                extrude(x, bx + bw / 2, by - hh / 2, mk, { ...kw, depth: 8, vec: [0, 1], shadow: null });
                text(x, 'ЯФМАМИИАСОНД'[i], bx + bw / 2, by + 42, GO(28, 700), i === best && mx > 0 ? [255, 214, 110] : [190, 180, 240]);
            }
            const vals = [[fmt(S.closed)], [fmt(S.earned), true], [`${S.refundFree}%`], [fmt(S.bestN)]];
            vals.forEach(([v, money], i) => {
                const cx = 101 + i * 226 + 100;
                if (money) {
                    const sz = fitFont(v + ' 0', (z) => AL(z), 64, 210), mm = moneyMask(v, sz, S.cur);
                    const o = tint(mm, 'rgb(10,5,25)'); for (let a = 0; a < 16; a++) x.drawImage(o, cx - mm.width / 2 + Math.cos(a / 16 * 6.283) * 4.5, 1322 - mm.height / 2 + Math.sin(a / 16 * 6.283) * 4.5);
                    x.drawImage(mm, cx - mm.width / 2, 1322 - mm.height / 2);
                } else text(x, v, cx, 1322, AL(fitFont(v, (z) => AL(z), 74, 200)), [255, 255, 255], 'center', 'middle', [5, [10, 5, 25]]);
            });
            extrude(x, W / 2, 1545, textMask(S.title, AL(fitFont(S.title, (z) => AL(z), 108, 760))), { ...(S.variant === 'night' ? NIGHT : DAY), depth: 14, angle: -2 });
            // наклейка "НОВЫЙ ТИТУЛ"
            x.save(); x.translate(W / 2 - 150, 1468); x.rotate(-4 * Math.PI / 180); x.font = GO(32, 700); const tw = x.measureText('НОВЫЙ ТИТУЛ').width;
            x.shadowColor = 'rgba(10,0,30,.55)'; x.shadowBlur = 12; x.shadowOffsetY = 10; rrect(x, -tw / 2 - 35, -32, tw + 70, 64, 32); x.fillStyle = 'rgb(255,205,60)'; x.fill();
            x.shadowColor = 'transparent'; x.lineWidth = 4; x.strokeStyle = 'rgb(90,40,0)'; x.stroke(); text(x, 'НОВЫЙ ТИТУЛ', 0, 1, GO(32, 700), [70, 25, 0]); x.restore();
            if (S.top) {
                const t1 = 'Главный покупатель  ', nm = S.top.name || `#${S.top.id}`;
                x.font = GO(36, 600); const w1 = x.measureText(t1).width; x.font = AL(56); const w2 = x.measureText(nm).width;
                let px = W / 2 - (w1 + 72 + 12 + w2) / 2;
                text(x, t1, px, 1745, GO(36, 600), [205, 195, 255], 'left'); px += w1;
                ringAvatar(x, A.buyer, px, 1745 - 36, 64, 4, [255, 92, 170], [255, 205, 80], nm[0].toUpperCase());
                text(x, nm, px + 84, 1747, AL(56), [255, 255, 255], 'left');
            }
        }
        return c;
    }

    // ---------------------------------------------------------------- интерфейс
    const CSS = `
    .fptw-ov{position:fixed;inset:0;z-index:2147483600;background:#000;color:#fff;user-select:none;overflow:hidden;font:600 15px FPTGolos,system-ui,sans-serif}
    .fptw-ov *{box-sizing:border-box}
    .fptw-card{position:absolute;overflow:hidden;background:#000}
    .fptw-card canvas{position:absolute;left:0;top:0;display:block}
    .fptw-grid{position:absolute;display:none}
    .fptw-ov.gridmode .fptw-grid{display:block}
    .fptw-ov.gridmode .fptw-card{visibility:hidden}
    .fptw-bars{position:absolute;left:12px;right:12px;top:10px;display:flex;gap:5px;z-index:3}
    .fptw-bar{flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,.3);overflow:hidden}
    .fptw-bar i{display:block;height:100%;width:0;background:#fff}
    .fptw-tap{position:absolute;top:0;bottom:0;width:40%;z-index:2;cursor:pointer}
    .fptw-tap.l{left:0}.fptw-tap.r{right:0;width:60%}
    .fptw-x{position:absolute;top:18px;right:18px;z-index:7;width:44px;height:44px;border-radius:50%;border:0;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center}
    .fptw-x:hover,.fptw-ic:hover{background:rgba(255,255,255,.22)}
    .fptw-side{position:absolute;z-index:6;display:none;flex-direction:column;gap:10px;align-items:flex-start}
    .fptw-side.on{display:flex}
    .fptw-side.inside{padding:10px;border-radius:18px;background:rgba(0,0,0,.55)}
    .fptw-row{display:flex;gap:10px;align-items:center}
    .fptw-share{display:inline-flex;align-items:center;gap:10px;border:0;border-radius:999px;padding:13px 22px;background:#fff;color:#111;font:700 15px FPTGolos,system-ui,sans-serif;cursor:pointer;white-space:nowrap}
    .fptw-share:hover{background:#e9e9ee}
    .fptw-ic{width:46px;height:46px;border-radius:50%;border:0;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none}
    .fptw-ic.on{background:#fff;color:#111}
    .fptw-ov svg.i{width:20px;height:20px;flex:none}
    .fptw-hint{font:500 12px FPTGolos,system-ui,sans-serif;color:rgba(255,255,255,.45);max-width:220px;line-height:1.4}
    .fptw-load{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px;background:radial-gradient(circle at 50% 35%,#5b2bd6,#1a0f45 70%);overflow:hidden}
    .fptw-load b{font:900 italic 46px FPTAlumni,system-ui;letter-spacing:.5px;position:relative;z-index:1}
    .fptw-load span{opacity:.85;max-width:300px;position:relative;z-index:1}
    .fptw-coin{position:absolute;top:-80px;width:56px;height:56px;animation:fptw-fall var(--t) cubic-bezier(.5,0,.8,1) forwards}
    @keyframes fptw-fall{to{transform:translateY(var(--y)) rotate(var(--r))}}
    .fptw-toast{position:fixed;left:18px;bottom:18px;z-index:2147483500;display:flex;gap:12px;align-items:center;padding:14px 16px;border-radius:18px;background:linear-gradient(135deg,#123a8a,#081a45);color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 14px 40px rgba(5,20,60,.45);max-width:330px}
    .fptw-toast img{width:46px;height:46px}
    .fptw-toast button{border:0;border-radius:999px;padding:8px 14px;font:700 13px system-ui,sans-serif;cursor:pointer}
    .fptw-toast .go{background:#ffd24a;color:#3a1a00}.fptw-toast .later{background:transparent;color:#bfe6ff}`;
    function css() { if (!document.getElementById('fptw-css')) { const s = document.createElement('style'); s.id = 'fptw-css'; s.textContent = CSS; document.documentElement.appendChild(s); } }

    const ICON = {
        share: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
        grid: '<svg class="i" viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="5" height="8" rx="1"/><rect x="9.5" y="3" width="5" height="8" rx="1"/><rect x="16" y="3" width="5" height="8" rx="1"/><rect x="3" y="13" width="5" height="8" rx="1"/><rect x="9.5" y="13" width="5" height="8" rx="1"/><rect x="16" y="13" width="5" height="8" rx="1"/></svg>',
        story: '<svg class="i" viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="2" width="10" height="20" rx="2"/><rect x="2" y="5" width="3" height="14" rx="1" opacity=".5"/><rect x="19" y="5" width="3" height="14" rx="1" opacity=".5"/></svg>',
        close: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    };

    function rainCoins(box, n) {
        const url = URL_('wrapped/coin.webp'), hgt = box.clientHeight || 600;
        for (let i = 0; i < n; i++) {
            const im = document.createElement('img'); im.src = url; im.className = 'fptw-coin';
            const s = 36 + Math.random() * 34; im.style.width = im.style.height = s + 'px'; im.style.left = (Math.random() * 92) + '%';
            im.style.setProperty('--y', (hgt + 40 - Math.random() * hgt * 0.22) + 'px'); im.style.setProperty('--r', (Math.random() * 720 - 360) + 'deg');
            im.style.setProperty('--t', (0.9 + Math.random() * 0.9) + 's'); im.style.animationDelay = (Math.random() * 0.6) + 's';
            im.addEventListener('animationend', () => setTimeout(() => im.remove(), 2500));
            box.appendChild(im);
        }
    }

    // Уменьшение в несколько шагов по 2x: так мелкий текст не рассыпается на пиксели.
    function stepDown(src, w, h) {
        let cur = src, cw = src.width, ch = src.height;
        while (cw / 2 >= w && ch / 2 >= h) {
            cw = Math.round(cw / 2); ch = Math.round(ch / 2);
            const t = cv(cw, ch), x = t.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(cur, 0, 0, cw, ch); cur = t;
        }
        return cur;
    }
    function paintInto(canvas, src, cssW, cssH) {
        const dpr = window.devicePixelRatio || 1, pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
        canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
        const x = canvas.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
        x.clearRect(0, 0, pw, ph); x.drawImage(stepDown(src, pw, ph), 0, 0, pw, ph);
    }
    // Все карточки встык одним рядом.
    function rowPlan(n, vw, vh) { return { r: 1, cols: n, h: Math.floor(Math.min(vh, vw / (n * 9 / 16))) }; }
    function drawGrid(srcs, plan, cardW, cardH) {
        const c = cv(plan.cols * cardW, plan.r * cardH), x = c.getContext('2d');
        x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
        srcs.forEach((s, k) => {
            const row = Math.floor(k / plan.cols), inRow = Math.min(plan.cols, srcs.length - row * plan.cols), col = k % plan.cols;
            const off = Math.round((plan.cols - inRow) * cardW / 2);
            x.drawImage(stepDown(s, cardW, cardH), off + col * cardW, row * cardH, cardW, cardH);
        });
        return c;
    }

    let open_ = false;
    async function openStories() {
        if (open_) return; open_ = true; css(); loadFonts();
        const ov = document.createElement('div'); ov.className = 'fptw-ov';
        ov.innerHTML = `<div class="fptw-card"><div class="fptw-load"><b>СЧИТАЕМ ТВОЙ 2026</b><span class="msg">Собираем историю заказов, это займёт немного времени</span><span class="cnt"></span></div></div>
            <canvas class="fptw-grid"></canvas>
            <button class="fptw-x" title="Закрыть (Esc)">${ICON.close}</button>
            <div class="fptw-side"><div class="fptw-row"><button class="fptw-share">${ICON.share}<span>Поделиться</span></button><button class="fptw-ic grid" title="Все карточки на одном экране (G)">${ICON.grid}</button></div><div class="fptw-hint">Стрелки листают, пробел ставит паузу. Картинка скачается и скопируется в буфер</div></div>`;
        document.body.appendChild(ov);
        // Полный экран нужно просить сразу, пока жив клик пользователя.
        let wasFs = false;
        try { const p = ov.requestFullscreen && ov.requestFullscreen({ navigationUI: 'hide' }); if (p && p.catch) p.catch(() => {}); } catch (_) {}
        const card = ov.querySelector('.fptw-card'), load = ov.querySelector('.fptw-load'), side = ov.querySelector('.fptw-side');
        const gridCv = ov.querySelector('.fptw-grid'), share = ov.querySelector('.fptw-share'), shareTxt = share.querySelector('span'), gridBtn = ov.querySelector('.fptw-ic.grid');
        let closed = false, names = [], get = null, i = 0, gridOn = false, raf = 0;
        const canvas = document.createElement('canvas');

        function box() {
            const vw = window.innerWidth, vh = window.innerHeight;
            let ch = vh, cw = Math.round(ch * 9 / 16);
            if (cw > vw) { cw = vw; ch = Math.round(cw * 16 / 9); }
            return { vw, vh, cw, ch, left: Math.round((vw - cw) / 2), top: Math.round((vh - ch) / 2) };
        }
        function placeSide(r) {
            const vw = window.innerWidth, vh = window.innerHeight, need = 300;
            side.classList.remove('inside'); side.style.left = side.style.right = side.style.top = side.style.bottom = '';
            if (vw - r.right >= need + 24) { side.style.left = (r.right + 24) + 'px'; side.style.bottom = Math.max(24, vh - r.bottom + 24) + 'px'; }
            else { side.classList.add('inside'); side.style.right = '16px'; side.style.bottom = '16px'; }
        }
        let gridSrc = null;
        // В общей картинке все карточки одним рядом, кроме итоговой: она и так собирает всё вместе
        const gridNames = () => names.filter((n) => n !== 'summary');
        async function layout() {
            const b = box();
            Object.assign(card.style, { left: b.left + 'px', top: b.top + 'px', width: b.cw + 'px', height: b.ch + 'px' });
            if (!get) return;
            if (gridOn) {
                const srcs = gridSrc || (gridSrc = await Promise.all(gridNames().map(get)));
                if (closed) return;
                const dpr = window.devicePixelRatio || 1, plan = rowPlan(srcs.length, b.vw, b.vh);
                const cwP = Math.round(plan.h * 9 / 16 * dpr), chP = Math.round(plan.h * dpr);
                const g = drawGrid(srcs, plan, cwP, chP);
                gridCv.width = g.width; gridCv.height = g.height; gridCv.getContext('2d').drawImage(g, 0, 0);
                const gw = g.width / dpr, gh = g.height / dpr, gl = Math.round((b.vw - gw) / 2), gt = Math.round((b.vh - gh) / 2);
                Object.assign(gridCv.style, { width: gw + 'px', height: gh + 'px', left: gl + 'px', top: gt + 'px' });
                placeSide({ right: gl + gw, bottom: gt + gh });
            } else {
                paintInto(canvas, await get(names[i]), b.cw, b.ch);
                placeSide({ right: b.left + b.cw, bottom: b.top + b.ch });
            }
        }
        function onResize() { layout(); }
        function onFs() { if (document.fullscreenElement === ov) wasFs = true; else if (wasFs) { close(); return; } layout(); }
        function onKey(e) {
            if (e.key === 'Escape') { e.preventDefault(); close(); return; }
            if (!get) return;
            if (e.key === 'ArrowRight') show(i + 1); if (e.key === 'ArrowLeft') show(i - 1);
            if (e.key === ' ') { paused = !paused; e.preventDefault(); }
            if (e.key === 'g' || e.key === 'G' || e.key === 'п' || e.key === 'П') setGrid(!gridOn);
        }
        function close() {
            if (closed) return; closed = true; open_ = false; cancelAnimationFrame(raf);
            document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', onResize); document.removeEventListener('fullscreenchange', onFs);
            if (document.fullscreenElement === ov) { try { document.exitFullscreen().catch(() => {}); } catch (_) {} }
            ov.remove();
        }
        ov.querySelector('.fptw-x').onclick = close;
        document.addEventListener('keydown', onKey, true); window.addEventListener('resize', onResize); document.addEventListener('fullscreenchange', onFs);
        layout();
        rainCoins(load, 14);
        const counter = setInterval(async () => {
            const r = await ask({ action: 'getSalesCount' }); if (r && r.success && r.count) { load.querySelector('.cnt').textContent = `Загружено заказов: ${fmt(r.count)}`; rainCoins(load, 3); }
        }, 1500);
        let prep;
        try {
            prep = await ask({ action: 'fptWrappedPrepare', kick: true });
            const t0 = Date.now();
            while (!closed && prep && prep.pending && Date.now() - t0 < 30 * 60 * 1000) {
                await new Promise((r) => setTimeout(r, 1500));
                prep = await ask({ action: 'fptWrappedPrepare' });
            }
            if (prep && prep.pending) prep = null;
        } finally { clearInterval(counter); }
        if (closed) return;
        const fail = (m) => { load.querySelector('.msg').textContent = m; load.querySelector('.cnt').textContent = ''; };
        if (!prep || !prep.success) return fail('Не получилось загрузить заказы с FunPay. Проверь, что ты вошёл в аккаунт, и попробуй ещё раз');
        if (!(prep.historyComplete || (prep.oldest && prep.oldest <= Y_FROM))) return fail('История заказов собрана не до начала года. Открой статистику продаж, дождись загрузки и попробуй снова');
        const S = compute(prep);
        if (!S.good) return fail(`В ${YEAR} году продаж не нашлось. Зато 2027 весь впереди`);
        const A = { me: null, buyer: null };
        await Promise.all([
            remoteImage(S.avatarUrl).then((b) => { A.me = b; }),
            S.top ? ask({ action: 'fptUserAvatar', userId: S.top.id }).then((r) => r && r.success && r.url ? remoteImage(r.url) : null).then((b) => { A.buyer = b; }) : null,
            loadFonts(),
        ]);
        if (closed) return;
        await store.set({ [K_SEEN]: Date.now() });
        names = cardsFor(S); const cache = {};
        get = (n) => cache[n] || (cache[n] = render(n, S, A));
        load.remove(); card.prepend(canvas);
        const bars = document.createElement('div'); bars.className = 'fptw-bars'; bars.innerHTML = names.map(() => '<div class="fptw-bar"><i></i></div>').join(''); card.appendChild(bars);
        const tl = document.createElement('div'); tl.className = 'fptw-tap l'; const tr = document.createElement('div'); tr.className = 'fptw-tap r'; card.append(tl, tr);
        side.classList.add('on');
        let t0 = 0, paused = false, elapsed = 0, showId = 0; const DUR = 8000;
        const fills = [...bars.querySelectorAll('i')];
        const label = () => gridOn ? 'Поделиться всеми' : names[i] === 'summary' ? 'Поделиться итогами' : 'Поделиться';
        async function show(k) {
            const id = ++showId;
            i = Math.max(0, Math.min(names.length - 1, k)); elapsed = 0; t0 = performance.now();
            fills.forEach((f, j) => { f.style.width = j < i ? '100%' : '0'; });
            const b = box(), src = await get(names[i]);
            if (id !== showId || closed) return;
            paintInto(canvas, src, b.cw, b.ch); shareTxt.textContent = label();
            if (names[i + 1]) get(names[i + 1]);
        }
        function tick(now) {
            if (closed) return;
            if (!paused && !gridOn) elapsed += now - t0;
            t0 = now; const p = Math.min(1, elapsed / DUR); fills[i].style.width = (p * 100) + '%';
            if (p >= 1 && i < names.length - 1) show(i + 1);
            raf = requestAnimationFrame(tick);
        }
        function setGrid(on) {
            gridOn = on; ov.classList.toggle('gridmode', on); gridBtn.classList.toggle('on', on);
            gridBtn.innerHTML = on ? ICON.story : ICON.grid; gridBtn.title = on ? 'Обратно к сторис (G)' : 'Все карточки на одном экране (G)';
            shareTxt.textContent = label(); layout();
        }
        gridBtn.onclick = () => setGrid(!gridOn);
        tl.onclick = () => show(i - 1); tr.onclick = () => show(i + 1);
        for (const el of [tl, tr]) { el.onpointerdown = () => { paused = true; }; el.onpointerup = el.onpointerleave = () => { paused = false; }; }
        share.onclick = async () => {
            let c, file;
            if (gridOn) {
                const srcs = gridSrc || (gridSrc = await Promise.all(gridNames().map(get)));
                c = drawGrid(srcs, { r: 1, cols: srcs.length }, 540, 960); file = `funpay-tools-itogi-${YEAR}.png`;
            } else { c = await get(names[i]); file = `funpay-tools-itogi-${YEAR}-${names[i]}.png`; }
            const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            let copied = false; try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); copied = true; } catch (_) {}
            shareTxt.textContent = copied ? 'Скачано и скопировано' : 'Скачано'; setTimeout(() => { shareTxt.textContent = label(); }, 2200);
        };
        await show(0); placeSide({ right: box().left + box().cw, bottom: box().top + box().ch }); raf = requestAnimationFrame(tick);
    }

    // ---------------------------------------------------------------- вкладка в меню: льдина, сундук, снег
    const TAB_CSS = `
    :host{all:initial;display:block}
    .w{position:relative;border-radius:16px;overflow:hidden;background:#071633;aspect-ratio:640/400;user-select:none;-webkit-user-select:none}
    svg{position:absolute;inset:0;width:100%;height:100%;display:block}
    text{font-family:FPTAlumni,system-ui,sans-serif;font-style:italic;font-weight:900}
    .g{font-family:FPTGolos,system-ui,sans-serif;font-style:normal;font-weight:600}
    .fl{animation:fall var(--d) linear infinite;animation-delay:var(--dl)}
    @keyframes fall{from{transform:translate(var(--x),-24px) rotate(0deg)}to{transform:translate(calc(var(--x) + var(--dx)),424px) rotate(220deg)}}
    .cr{animation:float var(--d) ease-in-out infinite alternate;animation-delay:var(--dl);transform-box:fill-box;transform-origin:center}
    @keyframes float{from{transform:translateY(-6px) rotate(-5deg)}to{transform:translateY(7px) rotate(6deg)}}
    .rays{animation:spin 50s linear infinite;transform-origin:320px 160px;mix-blend-mode:screen}
    @keyframes spin{to{transform:rotate(360deg)}}
    .glow{animation:pulse 2.8s ease-in-out infinite;transform-box:fill-box;transform-origin:center;mix-blend-mode:screen}
    @keyframes pulse{0%,100%{opacity:.55;transform:scale(.94)}50%{opacity:1;transform:scale(1.06)}}
    .wig{animation:wig 3.4s ease-in-out infinite;transform-box:fill-box;transform-origin:50% 96%}
    @keyframes wig{0%,76%,100%{transform:rotate(0)}80%{transform:rotate(-2.2deg) translateY(-2px)}84%{transform:rotate(2.2deg) translateY(-3px)}88%{transform:rotate(-1.4deg)}92%{transform:rotate(.8deg)}}
    .cn{animation:pop var(--d) cubic-bezier(.3,.6,.5,1) infinite;animation-delay:var(--dl);opacity:0}
    @keyframes pop{0%{transform:translate(322px,140px) scale(.5);opacity:0}8%{opacity:1}45%{transform:translate(calc(322px + var(--dx) * .55),var(--top)) scale(1)}100%{transform:translate(calc(322px + var(--dx)),236px) scale(.85);opacity:0}}
    .cn image{animation:flip .55s linear infinite alternate;transform-box:fill-box;transform-origin:center}
    @keyframes flip{from{transform:scaleX(1)}to{transform:scaleX(.2)}}
    .tw{animation:tw var(--d) ease-in-out infinite;animation-delay:var(--dl);transform-box:fill-box;transform-origin:center}
    @keyframes tw{0%,100%{opacity:0;transform:scale(.3) rotate(0)}50%{opacity:1;transform:scale(1) rotate(45deg)}}
    .dg{transform-box:fill-box;transform-origin:center}
    .dg.t{animation:tick .35s cubic-bezier(.2,.9,.3,1.3)}
    @keyframes tick{from{transform:translateY(-9px) scale(1.15);opacity:.2}to{transform:none;opacity:1}}
    .btn{cursor:pointer}
    .btn .bg{transition:filter .15s}
    .btn:hover .bg{filter:brightness(1.08)}
    .bglow{animation:pulse 1.8s ease-in-out infinite}
    .shine{animation:shine 3.2s ease-in-out infinite}
    @keyframes shine{0%,55%{transform:translateX(-260px)}100%{transform:translateX(260px)}}
    @media (prefers-reduced-motion: reduce){*{animation:none!important}.cn{opacity:0}}`;

    function rng(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

    function tabSVG(state) {
        const R = rng(20261227), f1 = (n) => n.toFixed(1), IMG = (n) => URL_(`wrapped/${n}.webp`);
        const open = state === 'open';
        let rays = '';
        for (let k = 0; k < 20; k++) { const a = k / 20 * Math.PI * 2, b = a + 0.08 + R() * 0.06; rays += `M320 160L${f1(320 + Math.cos(a) * 240)} ${f1(160 + Math.sin(a) * 240)}L${f1(320 + Math.cos(b) * 240)} ${f1(160 + Math.sin(b) * 240)}Z`; }
        // кристаллы вокруг дыры: [картинка, x, y, масштаб, поворот, длительность]
        const CR = { 1: [43, 140], 2: [54, 140], 3: [104, 140], 4: [89, 140] };
        const crystals = [[1, 64, 78, .55, -18, 5.4], [4, 560, 64, .55, 8, 6.2], [2, 594, 214, .5, 22, 4.8], [3, 34, 226, .5, -6, 5.8], [4, 108, 330, .42, 30, 6.6], [1, 540, 336, .45, -24, 5.2], [3, 168, 40, .34, 10, 4.4], [2, 470, 30, .32, -14, 5]];
        const crSVG = crystals.map(([n, x, y, s, r, d], k) => { const [w, h] = CR[n], ww = w * s, hh = h * s;
            return `<g transform="translate(${x} ${y}) rotate(${r})"><g class="cr" style="--d:${d}s;--dl:${-k * 0.7}s"><image href="${IMG('tab_cr' + n)}" x="${f1(-ww / 2)}" y="${f1(-hh / 2)}" width="${f1(ww)}" height="${f1(hh)}"/></g></g>`; }).join('');
        let snow = '', snowFront = '';
        for (let k = 0; k < 60; k++) {
            const kind = R(), x = R() * 640, d = 7 + R() * 9, dl = -R() * d, dx = (R() - 0.5) * 80;
            const inner = kind < 0.4 ? `<use href="#flk" transform="scale(${f1(0.45 + R() * 0.55)})" opacity="${f1(0.6 + R() * 0.4)}"/>`
                : kind < 0.55 ? `<use href="#flk2" transform="scale(${f1(0.5 + R() * 0.5)})" opacity="${f1(0.6 + R() * 0.4)}"/>`
                : `<circle r="${f1(0.9 + R() * 1.8)}" fill="#fff" opacity="${f1(0.35 + R() * 0.55)}"/>`;
            snow += `<g class="fl" style="--x:${f1(x)}px;--dx:${f1(dx)}px;--d:${f1(d)}s;--dl:${f1(dl)}s">${inner}</g>`;
        }
        for (let k = 0; k < 7; k++) {
            const x = R() * 640, d = 5 + R() * 4, dl = -R() * d, dx = (R() - 0.5) * 60;
            snowFront += `<g class="fl" style="--x:${f1(x)}px;--dx:${f1(dx)}px;--d:${f1(d)}s;--dl:${f1(dl)}s"><use href="#flk" transform="scale(${f1(1.3 + R() * 0.8)})" opacity=".55" filter="url(#bl1)"/></g>`;
        }
        let tw = '';
        for (const [x, y, d, dl, s] of [[214, 96, 2.2, 0, 1], [446, 118, 2.8, 1, .8], [262, 70, 2.4, .6, .7], [392, 62, 3, 1.6, 1.1], [182, 186, 2.6, 2, .8], [468, 196, 2.2, .3, 1], [300, 40, 2.9, 1.2, .6], [520, 150, 2.5, .9, .7], [126, 150, 3.1, 1.8, .7]])
            tw += `<g transform="translate(${x} ${y}) scale(${s})"><path class="tw" style="--d:${d}s;--dl:${dl}s" d="M0 -10Q1.6 -1.6 10 0Q1.6 1.6 0 10Q-1.6 1.6 -10 0Q-1.6 -1.6 0 -10Z" fill="#fff"/></g>`;
        let coins = '';
        if (open) for (const [dx, top, d, dl] of [[-130, 78, 2.4, 0], [116, 70, 2.2, .5], [-66, 60, 2.6, 1.1], [86, 86, 2.1, 1.6], [-160, 96, 2.8, .9], [160, 100, 2.5, 1.9], [24, 52, 2.7, 1.3]])
            coins += `<g class="cn" style="--dx:${dx}px;--top:${top}px;--d:${d}s;--dl:${dl}s"><image href="${IMG('coin')}" x="-11" y="-11" width="22" height="22"/></g>`;

        const chest = open
            ? `<g clip-path="url(#holec)"><ellipse class="glow" cx="322" cy="128" rx="150" ry="104" fill="url(#burst)"/></g>
               <image href="${IMG('tab_chest_open')}" x="233" y="61" width="186.5" height="173"/>
               <ellipse class="glow" cx="322" cy="118" rx="70" ry="22" fill="url(#burst2)" style="animation-duration:1.9s"/>`
            : `<g clip-path="url(#holec)"><ellipse class="glow" cx="320" cy="170" rx="170" ry="120" fill="url(#burst)" opacity=".7"/></g>
               <g class="wig"><image href="${IMG('tab_chest_closed')}" x="233" y="109.5" width="176.5" height="124.5"/></g>`;

        const plates = [['d', 'дней'], ['h', 'часов'], ['m', 'минут'], ['s', 'секунд']].map(([k, lab], n) => {
            const x = 160 + n * 82;
            return `<g><rect x="${x - 3}" y="245" width="76" height="62" rx="16" fill="#3fd4ff" opacity=".55" filter="url(#bl)"/>
                <rect x="${x}" y="248" width="70" height="56" rx="13" fill="url(#plate)" stroke="#6ae6ff" stroke-width="3"/>
                <rect x="${x + 4}" y="252" width="62" height="48" rx="10" fill="none" stroke="#bff6ff" stroke-opacity=".22" stroke-width="1"/>
                <path d="M${x + 10} 254.5H${x + 60}" stroke="#fff" stroke-opacity=".18" stroke-width="2.4" stroke-linecap="round"/>
                <path d="M${x + 2} ${259}l7 -7M${x + 61} 302l7 -7" stroke="#dffbff" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>
                <text class="dg ${k}" x="${x + 35}" y="291" text-anchor="middle" font-size="42" fill="url(#digit)" stroke="#061235" stroke-width="1" paint-order="stroke">00</text>
                <rect x="${x + 6}" y="311" width="58" height="21" rx="10.5" fill="#081333" stroke="#6ae6ff" stroke-opacity=".6" stroke-width="1.5"/>
                <text class="g l${k}" x="${x + 35}" y="325.5" text-anchor="middle" font-size="11.5" fill="#eaf8ff">${lab}</text></g>`;
        }).join('');
        const button = `<g class="btn"><rect class="bglow" x="196" y="250" width="248" height="58" rx="29" fill="#ffc83d" opacity=".6" filter="url(#bl)"/>
            <rect class="bg" x="196" y="250" width="248" height="58" rx="29" fill="url(#btn)" stroke="#fff3b8" stroke-width="2.5"/>
            <clipPath id="bc"><rect x="196" y="250" width="248" height="58" rx="29"/></clipPath>
            <g clip-path="url(#bc)"><rect class="shine" x="250" y="240" width="40" height="80" fill="#fff" opacity=".35" transform="skewX(-20)"/></g>
            <path d="M216 260Q320 252 424 260" stroke="#fff" stroke-opacity=".6" stroke-width="3" fill="none" stroke-linecap="round"/>
            <text x="320" y="290" text-anchor="middle" font-size="31" fill="#4a2200">СМОТРЕТЬ ИТОГИ</text></g>`;
        const after = `<rect x="168" y="252" width="304" height="50" rx="15" fill="url(#plate)" stroke="#6ae6ff" stroke-width="2.5"/>
            <text class="g" x="320" y="282" text-anchor="middle" font-size="14.5" fill="#fff">Увидимся в конце 2027</text>`;
        const title = open ? 'ИТОГИ 2026 ГОТОВЫ' : 'ИТОГИ 2026';

        return `<svg viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <radialGradient id="burst"><stop offset="0" stop-color="#fff3b0" stop-opacity=".85"/><stop offset=".4" stop-color="#ffb447" stop-opacity=".45"/><stop offset=".75" stop-color="#c04cff" stop-opacity=".18"/><stop offset="1" stop-color="#7a3dff" stop-opacity="0"/></radialGradient>
            <radialGradient id="burst2"><stop offset="0" stop-color="#fff8d0" stop-opacity=".9"/><stop offset="1" stop-color="#ffd36b" stop-opacity="0"/></radialGradient>
            <radialGradient id="rayg" gradientUnits="userSpaceOnUse" cx="320" cy="160" r="220"><stop offset="0" stop-color="#fff3b8" stop-opacity=".55"/><stop offset=".55" stop-color="#ffb35a" stop-opacity=".14"/><stop offset="1" stop-color="#ffb35a" stop-opacity="0"/></radialGradient>
            <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#13265e"/><stop offset=".5" stop-color="#0a1640"/><stop offset="1" stop-color="#050b25"/></linearGradient>
            <linearGradient id="digit" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#e6f8ff"/><stop offset="1" stop-color="#8fdcff"/></linearGradient>
            <linearGradient id="btn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe98a"/><stop offset=".55" stop-color="#ffc533"/><stop offset="1" stop-color="#f59e0b"/></linearGradient>
            <linearGradient id="title" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#e3f6ff"/><stop offset="1" stop-color="#8ad8ff"/></linearGradient>
            <radialGradient id="vig" cx=".5" cy=".45" r=".78"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#01061a" stop-opacity=".6"/></radialGradient>
            <clipPath id="holec"><ellipse cx="320" cy="160" rx="152" ry="112"/></clipPath>
            <filter id="bl" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="7"/></filter>
            <filter id="bl1" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6"/></filter>
            <filter id="tsh" x="-10%" y="-30%" width="120%" height="170%"><feDropShadow dx="0" dy="3" stdDeviation="2.5" flood-color="#010920" flood-opacity=".8"/></filter>
            <g id="arm"><path d="M0 0V-10M0 -3.6L-2.6 -6M0 -3.6L2.6 -6M0 -6.6L-2.2 -8.6M0 -6.6L2.2 -8.6"/></g>
            <g id="flk" stroke="#fff" stroke-width="1.5" stroke-linecap="round" fill="none"><use href="#arm"/><use href="#arm" transform="rotate(60)"/><use href="#arm" transform="rotate(120)"/><use href="#arm" transform="rotate(180)"/><use href="#arm" transform="rotate(240)"/><use href="#arm" transform="rotate(300)"/><circle r="1.6" fill="#fff" stroke="none"/></g>
            <g id="arm2"><path d="M0 0V-9M-2.4 -5.6L0 -8L2.4 -5.6"/></g>
            <g id="flk2" stroke="#e8f7ff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"><use href="#arm2"/><use href="#arm2" transform="rotate(60)"/><use href="#arm2" transform="rotate(120)"/><use href="#arm2" transform="rotate(180)"/><use href="#arm2" transform="rotate(240)"/><use href="#arm2" transform="rotate(300)"/></g>
          </defs>
          <image href="${IMG('tab_bg')}" x="0" y="0" width="640" height="400"/>
          <g clip-path="url(#holec)"><g class="rays" fill="url(#rayg)" opacity="${open ? 1 : 0.6}"><path d="${rays}"/></g></g>
          ${crSVG}
          ${tw}
          ${coins}
          ${chest}
          <g pointer-events="none">${snow}</g>
          ${state === 'before' ? plates : open ? button : after}
          <rect width="640" height="400" fill="url(#vig)" pointer-events="none"/>
          <text x="320" y="50" text-anchor="middle" font-size="44" fill="url(#title)" stroke="#061235" stroke-width="8" stroke-linejoin="round" paint-order="stroke" filter="url(#tsh)" letter-spacing=".5">${title}</text>
          <g pointer-events="none">${snowFront}</g>
        </svg>`;
    }
    let tabTimer = 0;
    async function renderTab() {
        const root = document.getElementById('fptWrappedRoot'); if (!root) return; loadFonts();
        clearInterval(tabTimer);
        const test = await isTest(), ph = phase(), state = (ph === 'open' || test) ? 'open' : ph;
        const sh = root.shadowRoot || root.attachShadow({ mode: 'open' });
        sh.innerHTML = `<style>${TAB_CSS}</style><div class="w">${tabSVG(state)}</div>`;
        if (state === 'open') { sh.querySelector('.btn').addEventListener('click', () => openStories()); return; }
        if (state !== 'before') return;
        const last = {};
        const upd = () => {
            if (!root.isConnected) return clearInterval(tabTimer);
            let s = Math.max(0, Math.floor((OPEN_AT - Date.now()) / 1000));
            if (!s) { clearInterval(tabTimer); renderTab(); return; }
            const v = { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 };
            const labs = { d: ['день', 'дня', 'дней'], h: ['час', 'часа', 'часов'], m: ['минута', 'минуты', 'минут'], s: ['секунда', 'секунды', 'секунд'] };
            for (const k of Object.keys(v)) {
                if (last[k] === v[k]) continue; last[k] = v[k];
                const el = sh.querySelector('.dg.' + k); if (!el) continue;
                el.textContent = String(v[k]).padStart(2, '0'); el.classList.remove('t'); void el.getBBox(); el.classList.add('t');
                const lb = sh.querySelector('.l' + k); if (lb) lb.textContent = pl(v[k], ...labs[k]);
            }
        };
        tabTimer = setInterval(upd, 1000); upd();
    }

    async function canOpen() { return phase() === 'open' || await isTest(); }

    async function maybeToast() {
        if (!(await canOpen()) || location.hostname !== 'funpay.com') return;
        const day = new Date(Date.now() + MSK).toISOString().slice(0, 10);
        if (await store.get(K_SEEN) || (await store.get(K_TOAST)) === day) return;
        css();
        const t = document.createElement('div'); t.className = 'fptw-toast';
        t.innerHTML = `<img src="${URL_('wrapped/coin.webp')}" alt=""><div><div style="font-weight:800;font-size:15px;margin-bottom:6px">Твои итоги 2026 готовы</div><button class="go">Смотреть</button><button class="later">Позже</button></div>`;
        document.body.appendChild(t);
        t.querySelector('.go').onclick = () => { t.remove(); openStories(); };
        t.querySelector('.later').onclick = async () => { t.remove(); await store.set({ [K_TOAST]: day }); };
    }

    window.fptWrapped = {
        open: async () => { if (await canOpen()) openStories(); else console.log('FP Tools: итоги откроются 27 декабря. Для теста: fptWrapped.test(true)'); },
        test: async (on = true) => { await store.set({ [K_TEST]: !!on }); console.log(`FP Tools: тестовый режим итогов ${on ? 'включён' : 'выключен'}`); renderTab(); },
        reset: async () => { try { await chrome.storage.local.remove([K_SEEN, K_TOAST]); } catch (_) {} console.log('FP Tools: отметка "итоги просмотрены" сброшена'); },
        renderTab,
        _debug: { compute, render, cardsFor, loadFonts },
    };

    window.addEventListener('message', (e) => {
        if (e.source !== window || !e.data || typeof e.data.fptWrapped !== 'string') return;
        const c = e.data.fptWrapped, api = window.fptWrapped;
        if (c === 'test') api.test(true).then(() => openStories());
        else if (c === 'off') api.test(false);
        else if (c === 'open') api.open();
        else if (c === 'reset') api.reset();
    });

    if (location.hash === '#fpt-wrapped') canOpen().then((ok) => ok && openStories());
    window.addEventListener('hashchange', () => { if (location.hash === '#fpt-wrapped') canOpen().then((ok) => ok && openStories()); });
    setTimeout(maybeToast, 2500);
})();
