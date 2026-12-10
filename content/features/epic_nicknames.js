// Шрифты ника (поле ft в ключе стиля). Грузятся с Google Fonts только те, что кто-то использует.
const FPT_NICK_FONTS = {
    pixel:  { family: 'Press+Start+2P',           css: "'Press Start 2P', monospace", size: '0.78em', ls: '0' },
    round:  { family: 'Comfortaa:wght@700',       css: "'Comfortaa', sans-serif",     size: '1em',    ls: '0' },
    hand:   { family: 'Caveat:wght@700',          css: "'Caveat', cursive",           size: '1.25em', ls: '0' },
    gothic: { family: 'Ruslan+Display',           css: "'Ruslan Display', serif",     size: '1.05em', ls: '0.02em' },
    wide:   { family: 'Unbounded:wght@800',       css: "'Unbounded', sans-serif",     size: '0.92em', ls: '0' },
};
function fptLoadNickFonts(set) {
    const want = [...set].filter((k) => FPT_NICK_FONTS[k]).sort();
    if (!want.length) return;
    const href = 'https://fonts.googleapis.com/css2?' + want.map((k) => 'family=' + FPT_NICK_FONTS[k].family).join('&') + '&display=swap';
    // запоминаем набор шрифтов: navbar_early.js подключит его на следующей странице сразу,
    // и ники не перерисуются другим шрифтом посреди загрузки
    try { if (localStorage.getItem('fpt_nick_fonts') !== href) localStorage.setItem('fpt_nick_fonts', href); } catch (_) {}
    let link = document.getElementById('fpt-nick-fonts');
    if (link && link.href === href) return;
    if (!link) { link = document.createElement('link'); link.id = 'fpt-nick-fonts'; link.rel = 'stylesheet'; document.head.appendChild(link); }
    link.href = href;
}
// Ключ стиля приходит из общего файла: пропускаем только ожидаемые значения, чтобы чужой ключ
// не мог подсунуть свой CSS всем пользователям расширения.
function fptCleanStyle(cfg) {
    if (!cfg || typeof cfg !== 'object') return null;
    const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
    const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
    const c1 = hex(cfg.c1), c2 = hex(cfg.c2);
    if (!c1 || !c2) return null;
    const AN = ['none', 'glow', 'wave', 'pulse', 'glitch'];
    const OV = ['none', 'fire', 'snow', 'sparks', 'matrix', 'lightning', 'smoke', 'stars', 'orbs'];
    const an = (Array.isArray(cfg.an) ? cfg.an : [cfg.an]).filter((a) => AN.includes(a));
    return {
        c1, c2, c3: hex(cfg.c3),
        ang: n(cfg.ang, 0, 360, 180), scl: n(cfg.scl, 50, 300, 100), spd: n(cfg.spd, 1, 10, 3),
        an: an.length ? an : ['none'], ov: OV.includes(cfg.ov) ? cfg.ov : 'none', pc: hex(cfg.pc),
        ft: typeof cfg.ft === 'string' && FPT_NICK_FONTS[cfg.ft] ? cfg.ft : null,
    };
}

// content/features/epic_nicknames.js - FunPay Tools
// Цветные ники донатеров. Отрисовка в nick_fx.js: анимации только через transform и opacity,
// огонь заранее рисуется по форме букв. Холстов и перерисовки в каждом кадре больше нет.

(function() {
    'use strict';

    const CACHE_KEY = 'fpt_donaters_cache';
    const CACHE_TIME_KEY = 'fpt_donaters_time';
    const CACHE_DURATION = 60 * 1000; // 60 секунд

    let donatersMap = {}; 
    let parsedConfigs = {}; // Имя пользователя -> Распакованный конфиг
    
    // анимации ников: только для тех, что видно на экране
    const animIO = new IntersectionObserver(entries => {
        entries.forEach(entry => entry.target.classList.toggle('fpt-epic-off', !entry.isIntersecting));
    }, { rootMargin: "60px" });

    // --- 1. КЭШИРОВАНИЕ И ЗАГРУЗКА БАЗЫ ---
    // Тянет свежую базу из сети и, если она изменилась, перекрашивает ники на лету.
    async function refreshFromNetwork() {
        try {
            const response = await new Promise(resolve => {
                chrome.runtime.sendMessage({ action: 'fetchDonaters' }, resolve);
            });

            if (response && response.success && response.data &&
                typeof response.data === 'object' && Object.keys(response.data).length > 0) {

                const raw = JSON.stringify(response.data);
                const changed = raw !== rawCache;
                rawCache = raw;
                donatersMap = withLocal(response.data);
                await chrome.storage.local.set({
                    [CACHE_KEY]: response.data,
                    [CACHE_TIME_KEY]: Date.now()
                });

                // Если данные реально поменялись - пересобрать стили и перерисовать, когда браузер свободен
                if (changed) {
                    whenIdle(() => {
                        parsedConfigs = {};
                        injectGlobalCSS();
                        scanDOM(document.body);
                        startObserver();
                    });
                }
            }
        } catch (e) {
            console.error('FPT Epic Nicks: refresh error', e);
        }
    }

    // Свой только что сохранённый стиль показываем сразу, пока сервер не обновился.
    // Раньше он перебивал сервер до суток: если ник меняли в другом месте (бот, приложение,
    // другой браузер) или сервер записал ключ в чуть другом виде, человек целые часы видел
    // у себя старый стиль, хотя у всех остальных уже был новый. Теперь локальный стиль
    // снимается, как только на сервере появилось что-то новее, чем было в момент сохранения.
    const LOCAL_NICK_KEY = 'fptNickLocal';
    const LOCAL_MAX_MS = 2 * 3600 * 1000;
    let localNicks = {};
    async function loadLocal() {
        try { localNicks = (await chrome.storage.local.get(LOCAL_NICK_KEY))[LOCAL_NICK_KEY] || {}; } catch (_) { localNicks = {}; }
    }
    function styleSig(key) {
        if (!key || typeof key !== 'string' || !key.startsWith('FPT-STYLE-')) return key || '';
        try { const c = fptCleanStyle(JSON.parse(atob(key.split('FPT-STYLE-')[1]))); return c ? JSON.stringify(c) : key; } catch (_) { return key; }
    }
    function withLocal(base) {
        const out = Object.assign({}, base || {});
        const now = Date.now();
        let dirty = false;
        for (const [nick, v] of Object.entries(localNicks)) {
            const srv = base ? base[nick] : undefined;
            const age = v ? now - v.t : Infinity;
            const same = srv !== undefined && styleSig(srv) === styleSig(v && v.key);
            // сервер уже показывает этот стиль (через пару минут локальная копия не нужна)
            // или на сервере стиль поменялся после сохранения: верим серверу
            const serverNewer = srv !== undefined && !same && srv !== (v && v.prev);
            if (!v || age > LOCAL_MAX_MS || (same && age > 2 * 60 * 1000) || serverNewer) { delete localNicks[nick]; dirty = true; continue; }
            out[nick] = v.key;
        }
        if (dirty) { try { chrome.storage.local.set({ [LOCAL_NICK_KEY]: localNicks }); } catch (_) {} }
        return out;
    }
    window.fptNickGetKey = (nick) => donatersMap[nick] || '';
    window.fptNickSetLocal = async (nick, key) => {
        await loadLocal();
        // prev: что было на сервере в момент сохранения, чтобы понять, когда сервер обновится
        let prev;
        try { prev = ((await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY] || {})[nick]; } catch (_) {}
        localNicks[nick] = { key, t: Date.now(), prev: prev === undefined ? null : prev };
        try { await chrome.storage.local.set({ [LOCAL_NICK_KEY]: localNicks }); } catch (_) {}
        donatersMap = withLocal(donatersMap);
        parsedConfigs = {};
        injectGlobalCSS();
        scanDOM(document.body);
        startObserver();
    };

    // stale-while-revalidate: мгновенно отдаём кэш, в фоне всегда обновляем.
    let rawCache = '';
    const whenIdle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 300));
    async function fetchDonaters() {
        const cache = await chrome.storage.local.get([CACHE_KEY, CACHE_TIME_KEY]);
        const now = Date.now();
        const fresh = cache[CACHE_KEY] && cache[CACHE_TIME_KEY] &&
                      (now - cache[CACHE_TIME_KEY] < CACHE_DURATION);

        // Всегда сначала показываем что есть в кэше (быстрый старт)
        if (cache[CACHE_KEY]) { donatersMap = cache[CACHE_KEY]; rawCache = JSON.stringify(cache[CACHE_KEY]); }
        await loadLocal();
        donatersMap = withLocal(donatersMap);

        // Кэш свежий (меньше минуты): сеть не трогаем. Раньше база качалась заново на каждой странице.
        if (fresh) return;

        // Кэш есть, но старый: рисуем из него, обновим из сети, когда страница загрузится
        if (cache[CACHE_KEY]) { whenIdle(refreshFromNetwork); return; }

        // Кэша нет - дожидаемся сети
        await refreshFromNetwork();
    }

    // --- 2. РАСПАКОВКА И ИНЪЕКЦИЯ CSS ---
    function injectGlobalCSS() {
        // стили одни на всех (nick_fx.js), цвета и скорость у каждого ника свои в его style
        if (window.NickFX) NickFX.injectCss();
        const usedFonts = new Set();
        for (const [nick, key] of Object.entries(donatersMap)) {
            if (!key || !key.startsWith('FPT-STYLE-')) continue;
            try {
                const cfg = fptCleanStyle(JSON.parse(atob(key.split('FPT-STYLE-')[1])));
                if (!cfg) continue;
                parsedConfigs[nick] = cfg;
                if (cfg.ft && FPT_NICK_FONTS[cfg.ft]) usedFonts.add(cfg.ft);
            } catch (e) {
                console.warn(`[FPT] Invalid key for user ${nick}`);
            }
        }
        fptLoadNickFonts(usedFonts);
    }

    // --- 4. ЗАМЕНА В ДОМ ДЕРЕВЕ ---
    function applyStylesToNode(node, nick, textContent) {
        const parent = node.parentNode;
        if (!parent) return;

        // Защита от двойного применения и исключение текста внутри сообщений.
        // .fpt-gc-* - наш собственный Общий чат: там декор-ники не нужны
        // (узкий контейнер, партиклы торчат и мешают).
        if (parent.closest('.fpt-epic-wrap') || parent.closest('.chat-msg-text')
            || parent.closest('#fpt-gc-feed') || parent.closest('.fpt-gc-msg')
            || parent.closest('.fpt-gc-author')) return;

        const cfg = parsedConfigs[nick];
        if (!cfg) return;

        if (!window.NickFX) return;
        // у обёртки white-space: pre, поэтому переносы строк вокруг ника из разметки FunPay
        // превращались в пустую строку над ником и опускали его вниз
        const wrap = NickFX.create(cfg, String(textContent).trim(), { wrapClass: 'fpt-epic-wrap', textClass: 'fpt-epic-text' });
        wrap.classList.add('fpt-epic-off');
        animIO.observe(wrap);
        parent.replaceChild(wrap, node);
        // у FunPay карточка продавца обрезает всё, что выходит за неё: огонь и частицы над ником пропадали
        if (cfg.ov && cfg.ov !== 'none') {
            for (const el of [wrap.closest('.media-body'), wrap.closest('.media-user')]) if (el && el.style.overflow !== 'visible') el.style.overflow = 'visible';
        }
    }

    // строка таблицы лотов/заказов: ник лежит в .media-user-name, остальное (описания, цены) не трогаем
    const ROW_NICKS = '.tc-user .media-user-name, .tc-user .media-user-name *';
    function scanDOM(rootNode) {
        if (Object.keys(parsedConfigs).length === 0) return;

        const nodesToProcess = [];
        const seen = new Set();
        const take = (node) => {
            if (seen.has(node)) return;
            seen.add(node);
            const v = node.nodeValue;
            if (!v || v.length > 64) return;
            const val = v.trim();
            if (parsedConfigs[val]) nodesToProcess.push({ node, nick: val, text: v });
        };
        // большие таблицы (тысячи строк) обходим по одному месту в строке, а не по всему тексту
        // список игр на главной (почти вся страница) ников не содержит
        const isTable = (el) => el.nodeType === 1 && (el.classList.contains('tc') || el.classList.contains('tc-item') || el.classList.contains('promo-game-list') || el.id === 'footer');
        const walk = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode: (n) => (n.nodeType === 1 ? (isTable(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT),
        });
        let node;
        while (node = walk.nextNode()) take(node);
        const fromRows = rootNode.querySelectorAll ? rootNode.querySelectorAll(ROW_NICKS) : [];
        for (const el of fromRows) for (const c of el.childNodes) if (c.nodeType === 3) take(c);

        nodesToProcess.forEach(item => applyStylesToNode(item.node, item.nick, item.text));
    }


    // --- 5. ФУНКЦИЯ ДЛЯ UI ПОПАПА (ПРЕДПРОСМОТР) ---
    window.renderEpicPreviews = function() {
        const container = document.getElementById('fpt-epic-previews-container');
        if (!container) return;

        let myNick = "ТвойНик";
        const myNickEl = document.querySelector('.user-link-name');
        if (myNickEl && myNickEl.textContent) myNick = myNickEl.textContent.trim();

        const presets = [
            "FPT-STYLE-eyJjMSI6IiNmZjg4MDAiLCJjMiI6IiNmZjAwMDAiLCJjMyI6IiNmZmZmMDAiLCJhbmciOiI5OSIsInNjbCI6IjU2Iiwic3BkIjoiNyIsImFuIjpbImdsb3ciLCJ3YXZlIl0sIm92IjoibGlnaHRuaW5nIiwicGMiOiIjZmZmNzAwIn0=",
            "FPT-STYLE-eyJjMSI6IiNmNzA5ZmIiLCJjMiI6IiNmZjAwNTUiLCJjMyI6IiNmZmZmZmYiLCJhbmciOiIxMzEiLCJzY2wiOiIxNjkiLCJzcGQiOiI3IiwiYW4iOlsiZ2xvdyIsIndhdmUiXSwib3YiOiJzcGFya3MiLCJwYyI6IiNmZjAwNDAifQ==",
            "FPT-STYLE-eyJjMSI6IiNmZjE5MDAiLCJjMiI6IiNmZjU5MDAiLCJjMyI6bnVsbCwiYW5nIjoiMzI4Iiwic2NsIjoiODgiLCJzcGQiOiIxIiwiYW4iOlsiZ2xvdyIsIndhdmUiLCJwdWxzZSIsImdsaXRjaCJdLCJvdiI6ImZpcmUiLCJwYyI6IiNmZjI2MDAifQ=="
        ];

        const previewMap = {};
        presets.forEach((preset, i) => {
            previewMap[`${myNick} ${i+1}`] = preset;
        });

        // Добавляем тестовые ники и ПРИНУДИТЕЛЬНО обновляем стили и парсер
        Object.assign(donatersMap, previewMap);
        injectGlobalCSS();

        container.innerHTML = ''; // Очищаем контейнер

        presets.forEach((preset, i) => {
            const nick = `${myNick} ${i+1}`;
            
            const row = document.createElement('div');
            row.style.cssText = "display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #1e2030; padding-bottom: 15px;";
            
            const nameCol = document.createElement('div');
            nameCol.style.cssText = "font-size: 16px;";
            
            const textNode = document.createTextNode(nick);
            nameCol.appendChild(textNode);
            
            const infoCol = document.createElement('div');
            infoCol.style.cssText = "font-size: 12px; color: var(--fpt-text-muted, #8a90a6);";
            infoCol.textContent = `Пример ${i+1}`;

            row.appendChild(nameCol);
            row.appendChild(infoCol);
            container.appendChild(row);

            // Рендерим стили и канвас в этот конкретный узел
            applyStylesToNode(textNode, nick, nick);
        });
    };


    let nickObserver = null;
    function startObserver() {
        if (nickObserver) return;
        // новые узлы собираем и проверяем пачкой раз в 150 мс, а не на каждое изменение страницы
        let pending = new Set(), timer = 0;
        const flush = () => {
            timer = 0;
            const nodes = pending; pending = new Set();
            for (const node of nodes) {
                if (!node.isConnected) continue;
                let covered = false;
                for (let p = node.parentNode; p; p = p.parentNode) if (nodes.has(p)) { covered = true; break; }
                if (!covered) scanDOM(node);
            }
        };
        nickObserver = new MutationObserver(mutations => {
            for (const m of mutations) for (const node of m.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                if (node.classList && (node.classList.contains('fpt-epic-wrap') || node.classList.contains('fpt-frame'))) continue;
                pending.add(node);
            }
            if (pending.size && !timer) timer = setTimeout(flush, 150);
        });
        nickObserver.observe(document.body, { childList: true, subtree: true });
    }

    // --- ПОДСКАЗКА ПРИ НАВЕДЕНИИ: откуда такой ник ---
    // Ники из donaters.json оформлены через FunPay Tools: при наведении маленькая карточка "Стиль ника из FunPay Tools"
    // и кнопка, которая открывает магазин FP Tools. Один обработчик на весь документ, без работы на каждом нике.
    const TIP_OFF_KEY = 'fptNickTipOff';
    let tipEl = null, tipFor = null, tipShow = 0, tipHide = 0, tipOff = false;
    try { chrome.storage.local.get(TIP_OFF_KEY).then((r) => { tipOff = !!r[TIP_OFF_KEY]; }).catch(() => {}); } catch (_) {}
    function tipNode() {
        if (tipEl) return tipEl;
        tipEl = document.createElement('div');
        tipEl.className = 'fpt-nick-tip';
        tipEl.setAttribute('role', 'tooltip');
        tipEl.innerHTML = '<div class="fpt-nick-tip-row"><img alt="" src="' + chrome.runtime.getURL('icons/icon128.png') + '"><div><b>Стиль ника из FunPay Tools</b><span>Цвета, анимация и эффекты, их видят все с FP Tools</span></div></div>'
            + '<button type="button" class="fpt-nick-tip-go">Хочу такой же</button>';
        tipEl.addEventListener('mouseenter', () => clearTimeout(tipHide));
        tipEl.addEventListener('mouseleave', hideTipSoon);
        tipEl.querySelector('.fpt-nick-tip-go').addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();
            hideTip();
            if (window.fptOpenAccountTab) window.fptOpenAccountTab();
            else window.open('https://funpay.tools/donate', '_blank', 'noopener');
        });
        document.body.appendChild(tipEl);
        return tipEl;
    }
    function hideTip() { clearTimeout(tipShow); tipFor = null; if (tipEl) tipEl.classList.remove('show'); }
    function hideTipSoon() { clearTimeout(tipHide); tipHide = setTimeout(hideTip, 220); }
    function placeTip(wrap) {
        const el = tipNode(), r = wrap.getBoundingClientRect();
        el.classList.add('show');
        const w = el.offsetWidth, h = el.offsetHeight;
        let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
        let top = r.top - h - 8;
        el.classList.toggle('below', top < 8);
        if (top < 8) top = r.bottom + 8;
        el.style.left = Math.round(left) + 'px';
        el.style.top = Math.round(top) + 'px';
    }
    document.addEventListener('mouseover', (e) => {
        if (tipOff || !e.target || !e.target.closest) return;
        if (tipEl && tipEl.contains(e.target)) return;
        const wrap = e.target.closest('.fpt-epic-wrap');
        if (!wrap) { if (tipFor) hideTipSoon(); return; }
        clearTimeout(tipHide);
        if (wrap === tipFor) return;
        clearTimeout(tipShow);
        tipShow = setTimeout(() => { if (wrap.isConnected && wrap.matches(':hover')) { tipFor = wrap; placeTip(wrap); } }, 450);
    }, { passive: true });
    addEventListener('scroll', hideTip, { passive: true, capture: true });

    // --- ИНИЦИАЛИЗАЦИЯ ---
    async function init() {
        await fetchDonaters();
        if (Object.keys(donatersMap).length > 0) {
            injectGlobalCSS();
            scanDOM(document.body);
            startObserver();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();