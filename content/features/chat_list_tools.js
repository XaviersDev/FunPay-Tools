// content/features/chat_list_tools.js
// Страница сообщений: тонкая панель над списком чатов (Все / Арбитраж / Помеченные, "Прочитать все"),
// папка "Арбитраж" для чатов, где идёт спор по заказу, и перетаскиваемая граница списка чатов.
//
// Спор находим по сообщениям FunPay: метка "арбитраж" у автора или служебное сообщение с фразой
// о жалобе/арбитраже. Спор считается закрытым, если после него администратор подтвердил заказ
// или вернул деньги. Остальные споры (отзыв и т.п.) убираются крестиком в шапке чата.

(function () {
    'use strict';
    if (window.__fptChatListTools) return;
    window.__fptChatListTools = true;

    const STORE = 'fptDisputes';
    const WIDTH_KEY = 'fptChatListWidth';
    const MARKED_KEY = 'fpToolsIsMarkedFilterActive';
    const FILTER_SS = 'fptChatListFilter';
    const BRAND = '#1b75bb';
    const MAX_CHATS = 300;
    const MAX_SEEN = 2000;
    const FIRST_SCAN = 30;
    const GAP_MS = 700;
    const COMPACT_W = 76;
    const MIN_W = 200;
    const SNAP_W = 150;
    const LS = 'fpt_cl_early';
    const IS_CHAT = /^\/(?:[a-z]{2}\/)?chat\/?$/.test(location.pathname);
    // то, что нужно до первой отрисовки страницы (ширина, акцент, фильтр, споры), лежит ещё и в
    // localStorage: его можно прочитать сразу, без ожидания chrome.storage, и страница не мигает
    let early = {};
    try { early = JSON.parse(localStorage.getItem(LS) || 'null') || {}; } catch (_) {}
    function saveEarly(patch) {
        let changed = false;
        for (const k in patch) if (JSON.stringify(early[k]) !== JSON.stringify(patch[k])) { early[k] = patch[k]; changed = true; }
        if (changed) { try { localStorage.setItem(LS, JSON.stringify(early)); } catch (_) {} }
    }

    const RE_ARBITER = /арбитр|арбітр|arbitr/i;
    const RE_OPEN = /(поступила жалоба по заказу|передан в службу арбитража|назначили ответственным за е[её] разрешение|открыли заказ повторно|надійшла скарга|передано до служби арбітражу|complaint (?:was|has been) (?:filed|received)|transferred to the arbitration)/i;
    const RE_CLOSE = /(администратор|адміністратор|administrator)\s+\S+.{0,40}?(подтвердил успешное выполнение|вернул деньги|підтвердив успішне виконання|повернув гроші|confirmed the successful|refunded)/i;

    const alive = () => { try { return !!chrome.runtime?.id; } catch (_) { return false; } };
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const num = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

    function myId() {
        try {
            const raw = document.body.getAttribute('data-app-data');
            const o = raw && JSON.parse(raw);
            const id = num((Array.isArray(o) ? o[0] : o)?.userId);
            if (id) return id;
        } catch (_) {}
        const a = $('.user-link-dropdown[href*="/users/"]');
        return num(((a && a.getAttribute('href')) || '').match(/users\/(\d+)/)?.[1]);
    }

    // ---------- хранилище споров
    let db = null;
    async function load() {
        if (db) return db;
        try { db = (await chrome.storage.local.get(STORE))[STORE] || {}; } catch (_) { db = {}; }
        return db;
    }
    let saveT = 0;
    function save() {
        clearTimeout(saveT);
        saveT = setTimeout(() => { saveT = 0; if (alive()) chrome.storage.local.set({ [STORE]: db }).catch(() => {}); }, 300);
    }
    function acc(uid) {
        const a = db[uid] || (db[uid] = { chats: {}, seen: {}, init: false });
        a.chats ||= {}; a.seen ||= {};
        return a;
    }
    function trim(a) {
        const seen = Object.entries(a.seen);
        if (seen.length > MAX_SEEN) {
            seen.sort((x, y) => x[1] - y[1]);
            for (const [k] of seen.slice(0, seen.length - Math.floor(MAX_SEEN * 0.9))) delete a.seen[k];
        }
        const chats = Object.entries(a.chats);
        if (chats.length > MAX_CHATS) {
            chats.sort((x, y) => (x[1].d || 0) - (y[1].d || 0));
            for (const [k] of chats.slice(0, chats.length - MAX_CHATS)) delete a.chats[k];
        }
    }
    const isActive = (c) => c && c.d > Math.max(c.r || 0, c.x || 0);

    // разбор сообщений: [{ id, author, label, labelCls, text }]
    function classify(msgs) {
        const staffAuthors = new Set();
        const arbiterAuthors = new Set();
        for (const m of msgs) {
            if (!m.author && m.author !== 0) continue;
            if (/label-(success|primary|info|warning|danger)/.test(m.labelCls)) staffAuthors.add(m.author);
            if (RE_ARBITER.test(m.label)) arbiterAuthors.add(m.author);
        }
        let open = 0, close = 0;
        for (const m of msgs) {
            const arb = RE_ARBITER.test(m.label) || arbiterAuthors.has(m.author);
            // служебные сообщения FunPay приходят без автора (author 0), у поддержки и арбитража цветная метка;
            // серая метка (автоответ бота) не в счёт
            const staff = arb || m.author === 0 || /label-(success|primary|info|warning|danger)/.test(m.labelCls) || staffAuthors.has(m.author);
            if (!staff) continue;
            if (arb || RE_OPEN.test(m.text)) open = Math.max(open, m.id);
            if (RE_CLOSE.test(m.text)) close = Math.max(close, m.id);
        }
        return { open, close };
    }

    function fromFragment(html) {
        const doc = new DOMParser().parseFromString(String(html || '').replace(/<(audio|video|img|source)\b[^>]*>/gi, ''), 'text/html');
        const lab = doc.querySelector('.chat-msg-author-label');
        const body = doc.querySelector('.chat-msg-body') || doc.body;
        return { label: lab ? lab.textContent.trim() : '', labelCls: lab ? lab.className : '', text: (body.textContent || '').replace(/\s+/g, ' ').trim() };
    }

    function fromWidget(widget) {
        const out = [];
        let author = null, label = '', labelCls = '';
        for (const it of $$('.chat-msg-item', widget)) {
            if (it.querySelector('.media-user-name')) {
                const link = it.querySelector('.chat-msg-author-link');
                author = link ? num((link.getAttribute('href') || '').match(/users\/(\d+)/)?.[1]) : 0;
                const lab = it.querySelector('.chat-msg-author-label');
                label = lab ? lab.textContent.trim() : '';
                labelCls = lab ? lab.className : '';
            }
            const id = num((it.id || '').match(/^message-(\d+)$/)?.[1]);
            if (!id) continue;
            const body = it.querySelector('.chat-msg-body');
            out.push({ id, author, label, labelCls, text: (body ? body.textContent : '').replace(/\s+/g, ' ').trim() });
        }
        return out;
    }

    function apply(uid, chatId, name, msgs, lastId) {
        const a = acc(uid);
        const { open, close } = classify(msgs);
        let c = a.chats[chatId];
        let changed = false;
        if (open && (!c || open > c.d)) { c = a.chats[chatId] = { ...(c || {}), d: open }; changed = true; }
        if (c && close && close > (c.r || 0)) { c.r = close; changed = true; }
        if (c && name && c.n !== name) { c.n = name; changed = true; }
        if (lastId && (a.seen[chatId] || 0) < lastId) { a.seen[chatId] = lastId; changed = true; }
        if (changed) { trim(a); save(); }
        return changed;
    }

    // ---------- очередь загрузки истории
    const queue = new Map();
    let busy = false;
    async function history(chatId) {
        try {
            const r = await fetch(`/chat/history?node=${encodeURIComponent(chatId)}&last_message=999999999999999999`, { headers: { 'x-requested-with': 'XMLHttpRequest' }, credentials: 'same-origin' });
            if (!r.ok) return null;
            const j = await r.json();
            const list = j && j.chat && j.chat.messages;
            if (!Array.isArray(list)) return null;
            return list.filter((m) => num(m && m.id)).map((m) => ({ id: num(m.id), author: m.author == null ? null : Number(m.author), ...fromFragment(m.html) }));
        } catch (_) { return null; }
    }
    async function pump() {
        if (busy) return;
        busy = true;
        try {
            while (queue.size) {
                const [chatId, job] = queue.entries().next().value;
                queue.delete(chatId);
                const msgs = await history(chatId);
                if (msgs) {
                    const last = Math.max(job.nodeMsg || 0, ...msgs.map((m) => m.id));
                    if (apply(job.uid, chatId, job.name, msgs, last)) schedule();
                }
                if (queue.size) await new Promise((r) => setTimeout(r, GAP_MS));
            }
        } finally { busy = false; }
    }

    function rowInfo(row) {
        return {
            id: /^\d{1,19}$/.test(row.dataset.id || '') ? row.dataset.id : null,
            nodeMsg: num(row.dataset.nodeMsg),
            name: ($('.media-user-name', row)?.textContent || '').trim().slice(0, 100),
        };
    }

    async function scan(uid) {
        await load();
        const a = acc(uid);
        const rows = $$('.contact-list a.contact-item:not(.fpt-cl-ghost)');
        rows.forEach((row, i) => {
            const r = rowInfo(row);
            if (!r.id || !r.nodeMsg) return;
            const seen = a.seen[r.id];
            if (seen === undefined) {
                if (!a.init && i >= FIRST_SCAN && !row.classList.contains('unread')) { a.seen[r.id] = r.nodeMsg; return; }
            } else if (seen >= r.nodeMsg) return;
            if (queue.size < 80 && !queue.has(r.id)) queue.set(r.id, { uid, nodeMsg: r.nodeMsg, name: r.name });
        });
        if (!a.init && rows.length) { a.init = true; save(); }
        // открытый чат разбираем прямо со страницы
        for (const w of $$('.chat-full .chat[data-id]')) {
            const id = w.dataset.id;
            if (!/^\d{1,19}$/.test(id || '')) continue;
            const msgs = fromWidget(w);
            if (msgs.length && apply(uid, id, ($('.chat-header .media-user-name', w)?.textContent || '').trim().slice(0, 100), msgs, 0)) schedule();
        }
        pump();
    }

    // ---------- стили
    function css() {
        if ($('#fpt-cl-css')) return;
        const st = document.createElement('style');
        st.id = 'fpt-cl-css';
        st.textContent = `
.chat-contacts{position:relative}
#fpt-cl-bar{--a:var(--fpt-cl-accent,${BRAND});display:flex;align-items:center;gap:6px;height:36px;padding:0 10px;border-bottom:1px solid var(--fpt-border,#eaeaea);flex:none;box-sizing:border-box}
#fpt-cl-bar .fpt-cl-chips{display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow-x:auto;scrollbar-width:none}
#fpt-cl-bar .fpt-cl-chips::-webkit-scrollbar{display:none}
#fpt-cl-bar .fpt-cl-chip{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;height:22px;min-width:0;width:auto;margin:0;padding:0 8px !important;border:1px solid var(--fpt-border,#dcdcdc);border-radius:4px;background:transparent;color:var(--fpt-text-muted,#6b6b6b);font-family:inherit;font-size:12px;font-weight:500;line-height:20px;cursor:pointer;white-space:nowrap;vertical-align:middle;box-shadow:none}
#fpt-cl-bar .fpt-cl-chip:hover{color:var(--fpt-text,#222);border-color:var(--fpt-text-muted,#b5b5b5)}
#fpt-cl-bar .fpt-cl-chip.on{border-color:var(--a);color:var(--a);background:transparent}
#fpt-cl-bar .fpt-cl-chip b{font-weight:500;opacity:.75}
#fpt-cl-bar .fpt-cl-chip .material-icons{font-size:15px;line-height:20px;width:15px;height:20px;overflow:hidden}
#fpt-cl-bar #fp-tools-read-all-btn{flex:none;box-sizing:border-box;width:22px;height:22px;min-width:22px;margin:0 !important;padding:0 !important;border:0;border-radius:4px;background:transparent;color:var(--fpt-text-muted,#8a8a8a);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transform:none;box-shadow:none}
#fpt-cl-bar #fp-tools-read-all-btn:hover{color:var(--a);background:transparent;transform:none}
#fpt-cl-bar #fp-tools-read-all-btn .material-icons{font-size:18px;line-height:22px;width:18px;height:22px;overflow:hidden}
#fpt-cl-bar #fp-tools-read-all-btn.loading::after{width:14px;height:14px;border-color:currentColor;border-top-color:transparent}
.contact-item.fpt-cl-hide{display:none !important}
.fpt-cl-tag{float:right;margin:2px 0 0 6px;height:15px;padding:0 5px;border-radius:3px;background:var(--fpt-cl-accent,${BRAND});color:#fff;font:600 10.5px/15px inherit;font-family:inherit;white-space:nowrap}
.contact-item.active .fpt-cl-tag,.contact-item.unread .fpt-cl-tag{background:rgba(255,255,255,.28)}
.fpt-cl-head{display:inline-flex;align-items:center;gap:2px;height:17px;margin-left:6px;padding:0 2px 0 6px;border-radius:3px;background:var(--fpt-cl-accent,${BRAND});color:#fff;font:600 11px/17px inherit;font-family:inherit;vertical-align:2px}
.fpt-cl-head button{border:0;background:none;color:inherit;font:700 13px/1 inherit;font-family:inherit;padding:0 4px;border-radius:2px;cursor:pointer;opacity:.85}
.fpt-cl-head button:hover{opacity:1;background:rgba(0,0,0,.18)}
.fpt-cl-ghost .avatar-photo{background-size:cover;background-position:center}
.fpt-cl-empty{padding:16px 10px;text-align:center;font-size:13px;color:var(--fpt-text-muted,#9a9a9a)}
#fpt-cl-resize{position:absolute;top:0;bottom:0;right:-4px;width:8px;z-index:20;cursor:col-resize;touch-action:none}
#fpt-cl-resize::after{content:"";position:absolute;top:0;bottom:0;left:3px;width:2px;background:transparent;transition:background .15s}
#fpt-cl-resize:hover::after,#fpt-cl-resize.drag::after{background:var(--fpt-cl-accent,${BRAND})}
html.fpt-cl-dragging,html.fpt-cl-dragging *{cursor:col-resize !important;user-select:none !important}
@media (min-width:768px){
html.fpt-cl-sized .chat-full .chat-contacts{flex:none;width:var(--fpt-cl-w) !important;min-width:200px;max-width:calc(75% - 460px)}
html.fpt-cl-sized .chat-full .chat{flex:1 1 auto;width:auto !important;min-width:0}
html.fpt-cl-wide .chat-full-container .container{width:var(--fpt-cl-cw);max-width:calc(100vw - 32px)}
html.fpt-cl-wide .chat-full .chat-detail{flex:0 0 var(--fpt-cl-dw);width:var(--fpt-cl-dw)}
html.fpt-cl-wide .chat-full .chat-contacts{max-width:calc(100% - var(--fpt-cl-dw) - 460px)}
html.fpt-cl-compact .chat-full .chat-contacts{width:${COMPACT_W}px !important;min-width:${COMPACT_W}px;max-width:none}
html.fpt-cl-compact .chat-full-header,html.fpt-cl-compact #fpt-cl-bar .fpt-cl-chips{display:none}
html.fpt-cl-compact #fpt-cl-bar{justify-content:center;padding:0}
html.fpt-cl-compact .chat-full .contact-item{padding:8px 0;height:auto;text-align:center}
html.fpt-cl-compact .chat-full .contact-item-photo{float:none;margin:0 auto;width:50px}
html.fpt-cl-compact .chat-full .contact-item>:not(.contact-item-photo){display:none !important}
}
@media (min-width:768px) and (max-width:991px){html.fpt-cl-sized .chat-full .chat-contacts{max-width:calc(100% - 460px)}}
@media (max-width:767px){#fpt-cl-resize{display:none}}
`;
        (document.head || document.documentElement).appendChild(st);
    }

    // акцент: цвет кастомной темы, если она включена, иначе фирменный голубой
    async function paintAccent() {
        let c = BRAND;
        try {
            if (document.documentElement.classList.contains('fpt-custom-theme-on')) {
                const t = (await chrome.storage.local.get('fpToolsTheme')).fpToolsTheme || {};
                if (/^#[0-9a-f]{3,8}$/i.test(t.bgColor2 || '')) c = t.bgColor2;
            }
        } catch (_) {}
        if (document.documentElement.style.getPropertyValue('--fpt-cl-accent') !== c) document.documentElement.style.setProperty('--fpt-cl-accent', c);
        saveEarly({ accent: c });
    }

    // ---------- панель
    let filter = null;
    try { filter = sessionStorage.getItem(FILTER_SS) || null; } catch (_) {}
    function setFilter(f) {
        filter = f || null;
        try { if (filter === 'dispute') sessionStorage.setItem(FILTER_SS, filter); else sessionStorage.removeItem(FILTER_SS); } catch (_) {}
        if (alive()) chrome.storage.local.set({ [MARKED_KEY]: filter === 'marked' }).catch(() => {});
        saveEarly({ marked: filter === 'marked' });
        render();
        const list = $('.contact-list');
        if (list) list.scrollTop = 0;
    }

    function buildBar() {
        const contacts = $('.chat-contacts');
        const list = $('.contact-list');
        if (!contacts || !list) return null;
        let bar = $('#fpt-cl-bar');
        if (bar && bar.nextElementSibling === list) return bar;
        bar?.remove();
        bar = document.createElement('div');
        bar.id = 'fpt-cl-bar';
        bar.innerHTML = `<div class="fpt-cl-chips"></div><button type="button" id="fp-tools-read-all-btn" class="fp-tooltip-host" data-fp-tooltip="Прочитать все"><span class="material-icons">done_all</span></button>`;
        list.insertAdjacentElement('beforebegin', bar);
        bar.querySelector('.fpt-cl-chips').addEventListener('click', (e) => {
            const b = e.target.closest('.fpt-cl-chip');
            if (b) setFilter(b.dataset.f === filter ? null : (b.dataset.f || null));
        });
        bar.querySelector('#fp-tools-read-all-btn').addEventListener('click', readAll);
        return bar;
    }

    function chipsHtml(nDispute, nMarked) {
        const chip = (f, label, n, extra = '') => `<button type="button" class="fpt-cl-chip${(filter || '') === f ? ' on' : ''}" data-f="${f}"${extra}>${label}${n != null ? ` <b>${n}</b>` : ''}</button>`;
        let h = chip('', 'Все');
        h += chip('dispute', 'Арбитраж', nDispute || null);
        h += chip('marked', '<span class="material-icons">label</span>', nMarked || null, ' id="fp-tools-filter-marked-btn" title="Помеченные"');
        return h;
    }

    let readBusy = false;
    async function readAll() {
        if (readBusy) return;
        const items = $$('.contact-item.unread');
        if (!items.length) { try { showNotification('Непрочитанных нет', false); } catch (_) {} return; }
        readBusy = true;
        const btn = $('#fp-tools-read-all-btn');
        btn?.classList.add('loading');
        const ids = items.map((i) => i.dataset.id).filter(Boolean);
        items.forEach((i) => i.classList.remove('unread'));
        const badge = $('.chat-full-header .badge');
        if (badge) { badge.textContent = '0'; badge.style.display = 'none'; }
        let done = 0;
        for (const id of ids) {
            try { await fetch(`/chat/?node=${encodeURIComponent(id)}`, { credentials: 'same-origin' }); done++; } catch (_) {}
            await new Promise((r) => setTimeout(r, 800));
        }
        btn?.classList.remove('loading');
        readBusy = false;
        try { showNotification(`Прочитано: ${done}`, false); } catch (_) {}
    }

    // ---------- отрисовка
    let rafQ = false;
    function schedule() {
        if (rafQ) return;
        rafQ = true;
        requestAnimationFrame(() => { rafQ = false; render(); });
    }

    function render() {
        const uid = myId();
        const bar = buildBar();
        if (!bar) return;
        let a, disputes;
        if (db) {
            a = uid ? acc(uid) : { chats: {} };
            disputes = Object.entries(a.chats).filter(([, c]) => isActive(c)).sort((x, y) => y[1].d - x[1].d);
            saveEarly({ uid, ids: disputes.map(([id]) => id) });
        } else {
            // chrome.storage ещё не ответил: споры из прошлого захода
            a = { chats: {} };
            disputes = (early.uid === uid && Array.isArray(early.ids) ? early.ids : []).map((id) => [id, {}]);
        }
        const dIds = new Set(disputes.map(([id]) => id));

        const rows = $$('.contact-list a.contact-item:not(.fpt-cl-ghost)');
        let nMarked = 0;
        const visible = new Set();
        for (const row of rows) {
            const id = row.dataset.id;
            visible.add(id);
            const marked = !!row.querySelector('.fp-tools-user-status[data-fp-tooltip]');
            if (marked) nMarked++;
            const isD = dIds.has(id);
            const hide = (filter === 'dispute' && !isD) || (filter === 'marked' && !marked);
            if (row.classList.contains('fpt-cl-hide') !== hide) row.classList.toggle('fpt-cl-hide', hide);
            let tag = row.querySelector(':scope > .fpt-cl-tag');
            if (isD && !tag) {
                tag = document.createElement('span');
                tag.className = 'fpt-cl-tag';
                tag.textContent = 'Арбитраж';
                const msg = row.querySelector(':scope > .contact-item-message');
                if (msg) row.insertBefore(tag, msg); else row.appendChild(tag);
            } else if (!isD && tag) tag.remove();
            // запоминаем аватар для чатов, которые потом уйдут из списка
            if (isD && db) {
                const st = row.querySelector('.avatar-photo')?.getAttribute('style') || '';
                const av = (st.match(/url\(["']?(https:\/\/sfunpay\.com\/[^"')]+)["']?\)/) || [])[1];
                const c = a.chats[id];
                if (av && c.av !== av) { c.av = av; save(); }
            }
        }

        const chips = bar.querySelector('.fpt-cl-chips');
        const sig = `${filter}|${disputes.length}|${nMarked}`;
        if (chips.dataset.sig !== sig) { chips.dataset.sig = sig; chips.innerHTML = chipsHtml(disputes.length, nMarked); }

        // споры, которых нет в загруженном списке чатов
        const list = $('.contact-list');
        let ghosts = list.querySelector(':scope > .fpt-cl-ghosts');
        const need = filter === 'dispute' && db ? disputes.filter(([id]) => !visible.has(id)) : [];
        const gsig = need.map(([id, c]) => id + (c.n || '') + (c.av || '')).join(',');
        if (!need.length) ghosts?.remove();
        else if (!ghosts || ghosts.dataset.sig !== gsig) {
            ghosts?.remove();
            ghosts = document.createElement('div');
            ghosts.className = 'fpt-cl-ghosts';
            ghosts.dataset.sig = gsig;
            for (const [id, c] of need) {
                const el = document.createElement('a');
                el.className = 'contact-item fpt-cl-ghost';
                el.href = `/chat/?node=${encodeURIComponent(id)}`;
                el.dataset.fptGhost = id;
                el.innerHTML = '<div class="contact-item-photo"><div class="avatar-photo"></div></div><div class="media-user-name"></div><span class="fpt-cl-tag">Арбитраж</span><div class="contact-item-message"></div>';
                el.querySelector('.avatar-photo').style.backgroundImage = `url("${c.av || '/img/layout/avatar.png'}")`;
                el.querySelector('.media-user-name').textContent = c.n || `#${id}`;
                ghosts.appendChild(el);
            }
            list.appendChild(ghosts);
        }
        if (filter && !need.length && ![...rows].some((r) => !r.classList.contains('fpt-cl-hide'))) {
            const text = filter === 'dispute' ? 'Не найдены чаты с активными спорами' : 'Нет помеченных чатов';
            let empty = list.querySelector(':scope > .fpt-cl-empty');
            if (!empty) { empty = document.createElement('div'); empty.className = 'fpt-cl-empty'; list.appendChild(empty); }
            if (empty.textContent !== text) empty.textContent = text;
        } else list.querySelector(':scope > .fpt-cl-empty')?.remove();

        // метка в шапке открытого чата
        for (const w of $$('.chat-full .chat[data-id]')) {
            const id = w.dataset.id;
            // имя в шапке FunPay обрезает по ширине, поэтому метка стоит в строке статуса
            const name = $('.chat-header .media-user-status', w) || $('.chat-header .media-user-name', w)?.parentElement;
            let head = w.querySelector('.fpt-cl-head');
            if (!name || !dIds.has(id)) { head?.remove(); continue; }
            if (head && head.dataset.id === id && head.parentElement === name) continue;
            head?.remove();
            head = document.createElement('span');
            head.className = 'fpt-cl-head';
            head.dataset.id = id;
            head.innerHTML = 'Арбитраж<button type="button" aria-label="Убрать из папки Арбитраж">×</button>';
            head.querySelector('button').addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation();
                if (!db) return;
                const c = acc(uid).chats[id];
                if (c) { c.x = c.d; save(); render(); }
            });
            name.appendChild(head);
        }
    }

    // ---------- граница списка чатов
    // Ширина задаётся классами и переменной на <html>, поэтому её можно поставить ещё до того,
    // как FunPay нарисует страницу. Окно на весь экран только когда список шире обычного.
    let width = Number(early.w) || 0;
    // ширина окна чатов у FunPay (без отступов .container) для текущего экрана
    function baseFull() {
        const vw = window.innerWidth;
        return vw >= 1200 ? 1125 : vw >= 992 ? 940 : vw >= 768 ? 720 : vw;
    }
    function natural() {
        return Math.round(baseFull() * (window.innerWidth >= 992 ? 0.2489 : 0.35));
    }
    function setVar(r, k, v) {
        if (r.style.getPropertyValue(k) === v) return;
        if (v) r.style.setProperty(k, v); else r.style.removeProperty(k);
    }
    // Список уже обычного: окно прежнее, переписка становится шире.
    // Список шире обычного: окно растёт ровно на столько же (по центру, до краёв экрана),
    // переписка и правая колонка остаются своей ширины.
    function applyWidth() {
        const r = document.documentElement;
        const on = width > 0;
        const compact = on && width <= COMPACT_W;
        const extra = on && !compact ? width - natural() : 0;
        const wide = extra > 0;
        r.classList.toggle('fpt-cl-sized', on);
        r.classList.toggle('fpt-cl-compact', compact);
        r.classList.toggle('fpt-cl-wide', wide);
        setVar(r, '--fpt-cl-w', on ? width + 'px' : '');
        setVar(r, '--fpt-cl-cw', wide ? (baseFull() + 30 + extra) + 'px' : '');
        setVar(r, '--fpt-cl-dw', wide ? (window.innerWidth >= 992 ? Math.round(baseFull() * 0.2489) : 0) + 'px' : '');
    }
    function saveWidth() {
        saveEarly({ w: width });
        if (alive()) chrome.storage.local.set({ [WIDTH_KEY]: width }).catch(() => {});
    }
    function buildResizer() {
        const contacts = $('.chat-contacts');
        if (!contacts || $('#fpt-cl-resize')) return;
        const h = document.createElement('div');
        h.id = 'fpt-cl-resize';
        h.title = 'Двойной клик: обычная ширина';
        contacts.appendChild(h);
        let startX = 0, startW = 0, left0 = 0;
        // окно растёт в обе стороны от центра, поэтому граница двигается медленнее мыши;
        // ищем такую ширину, при которой граница окажется ровно под курсором
        const edgeAt = (w) => Math.max(31, left0 - Math.max(0, w - natural()) / 2) + w;
        const move = (e) => {
            let w;
            if (startW <= COMPACT_W + 1) w = startW + (e.clientX - startX);
            else {
                let lo = 0, hi = 4000;
                for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (edgeAt(mid) < e.clientX) lo = mid; else hi = mid; }
                w = Math.round(lo);
            }
            width = w < SNAP_W ? COMPACT_W : Math.max(MIN_W, w);
            applyWidth();
        };
        const up = () => {
            h.classList.remove('drag');
            document.documentElement.classList.remove('fpt-cl-dragging');
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            // запоминаем ширину, которая реально получилась (у списка есть предел)
            if (width > COMPACT_W) { width = Math.round(contacts.getBoundingClientRect().width); applyWidth(); }
            saveWidth();
        };
        h.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            startX = e.clientX;
            const rect = contacts.getBoundingClientRect();
            startW = rect.width;
            // левый край списка, если бы окно было обычной ширины
            left0 = rect.left + Math.max(0, rect.width - natural()) / 2;
            h.classList.add('drag');
            document.documentElement.classList.add('fpt-cl-dragging');
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
        });
        h.addEventListener('dblclick', () => {
            width = 0;
            applyWidth();
            saveWidth();
        });
    }

    // ---------- запуск
    let started = false;
    async function init() {
        if (!$('.chat-full') || !$('.contact-list') || !document.body) return;
        if (started) { render(); return; }
        started = true;
        css();
        $$('.chat-full-header > #fp-tools-read-all-btn, .chat-full-header > #fp-tools-filter-marked-btn').forEach((el) => el.remove());
        if (early.marked && !filter) filter = 'marked';
        applyWidth();
        render();
        buildResizer();
        window.addEventListener('resize', () => { if (width) applyWidth(); });

        const ours = (n) => n.nodeType === 1 && (n.classList.contains('fpt-cl-tag') || n.classList.contains('fpt-cl-head') || n.classList.contains('fpt-cl-ghosts') || n.classList.contains('fpt-cl-empty') || n.id === 'fpt-cl-bar' || n.id === 'fpt-cl-resize' || n.closest?.('#fpt-cl-bar'));
        let scanT = 0;
        const mo = new MutationObserver((muts) => {
            for (const m of muts) {
                if (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every((n) => n.nodeType !== 1 || ours(n))) continue;
                if (m.type === 'childList' && ours(m.target)) continue;
                schedule();
                clearTimeout(scanT);
                scanT = setTimeout(() => { const u = myId(); if (u) scan(u); }, 1200);
                buildResizer();
                return;
            }
        });
        mo.observe($('.chat-full'), { childList: true, subtree: true, attributes: true, attributeFilter: ['data-id', 'data-node-msg', 'class'] });
        try {
            chrome.storage.onChanged.addListener((ch, area) => {
                if (area !== 'local') return;
                if (ch.fpToolsTheme) paintAccent();
                if (ch[STORE] && ch[STORE].newValue && !saveT) { db = ch[STORE].newValue; schedule(); }
            });
        } catch (_) {}
        let themeOn = document.documentElement.classList.contains('fpt-custom-theme-on');
        new MutationObserver(() => {
            const on = document.documentElement.classList.contains('fpt-custom-theme-on');
            if (on !== themeOn) { themeOn = on; paintAccent(); }
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

        // данные из chrome.storage (главный источник): фильтр, ширина, споры
        await load();
        try {
            const st = await chrome.storage.local.get([MARKED_KEY, WIDTH_KEY]);
            if (filter !== 'dispute') filter = st[MARKED_KEY] ? 'marked' : null;
            if (st[WIDTH_KEY] !== undefined) width = Number(st[WIDTH_KEY]) || 0;
            saveEarly({ marked: filter === 'marked', w: width });
        } catch (_) {}
        paintAccent();
        applyWidth();
        render();
        const uid = myId();
        if (uid) scan(uid);
    }

    window.fptChatListToolsInit = init;

    // скрипт подключён на document_start: стили и ширину ставим сразу, панель строим,
    // как только в разметке появился список чатов, ещё до первой отрисовки
    if (IS_CHAT) {
        css();
        applyWidth();
        if (early.accent) document.documentElement.style.setProperty('--fpt-cl-accent', early.accent);
        const ready = () => !!($('.chat-full') && $('.contact-list') && document.body);
        if (ready()) init();
        else {
            const mo = new MutationObserver(() => { if (ready()) { mo.disconnect(); init(); } });
            mo.observe(document.documentElement, { childList: true, subtree: true });
            document.addEventListener('DOMContentLoaded', () => { mo.disconnect(); init(); }, { once: true });
        }
    }
})();
