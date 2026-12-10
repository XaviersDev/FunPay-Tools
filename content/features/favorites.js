// content/features/favorites.js
// Избранные лоты других продавцов: кнопка на странице лота, пункт в меню по правой кнопке
// и вкладка "Избранное" в меню FP Tools с заметками, статусом (продаётся, снят, удалён)
// и последней ценой. Проверку статуса делает фон (background/favorites.js).
//
// window.FPTFav:
//   await FPTFav.all()              -> { offerId: {...} }
//   await FPTFav.has(offerId)
//   await FPTFav.add({ offerId, title, seller, sellerId, price, unit, cat })
//   await FPTFav.remove(offerId)

(function (root) {
    'use strict';
    if (root.FPTFav) return;

    const KEY = 'fptFavorites';
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const notify = (m, e) => { try { showNotification(m, !!e); } catch (_) {} };

    async function all() {
        try { return (await chrome.storage.local.get(KEY))[KEY] || {}; } catch (_) { return {}; }
    }
    async function save(map) {
        try { await chrome.storage.local.set({ [KEY]: map }); } catch (_) {}
    }
    async function has(id) { return !!(await all())[String(id)]; }
    async function add(lot) {
        const id = String(lot.offerId || '');
        if (!/^\d+$/.test(id)) return false;
        const map = await all();
        if (!map[id]) {
            const p = Number(lot.price);
            map[id] = {
                id, title: lot.title || '', seller: lot.seller || '', sellerId: lot.sellerId || '',
                cat: lot.cat || '', addedAt: Date.now(),
                addedPrice: p > 0 ? p : null, lastPrice: p > 0 ? p : null, unit: lot.unit || '',
                history: p > 0 ? [{ t: Date.now(), p }] : [], status: null,
            };
            await save(map);
        }
        try { chrome.runtime.sendMessage({ action: 'favCheckOne', id }).catch(() => {}); } catch (_) {}
        document.dispatchEvent(new CustomEvent('fpt-fav-changed'));
        return true;
    }
    async function remove(id) {
        const map = await all();
        delete map[String(id)];
        await save(map);
        document.dispatchEvent(new CustomEvent('fpt-fav-changed'));
    }
    root.FPTFav = { all, has, add, remove };

    const money = (n, u) => n == null ? '' : `${Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${u || ''}`.trim();
    function ago(t) {
        if (!t) return 'ещё не проверялся';
        const m = Math.round((Date.now() - t) / 60000);
        if (m < 1) return 'проверен только что';
        if (m < 60) return `проверен ${m} мин назад`;
        const h = Math.round(m / 60);
        if (h < 24) return `проверен ${h} ч назад`;
        return `проверен ${Math.round(h / 24)} дн назад`;
    }
    const STATUS = {
        active: ['Продаётся', 'ok'],
        inactive: ['Не продаётся', 'warn'],
        removed: ['Удалён', 'bad'],
    };

    // ---------- страница лота: кнопка "В избранное"
    function offerPagePrice() {
        const opt = document.querySelector('select[name="method"] option');
        const html = opt ? (opt.getAttribute('data-content') || '') : '';
        const m = html.match(/payment-value">(?:от|from)?\s*([\d\s.,]+?)\s*([₽$€])/);
        return m ? { price: parseFloat(m[1].replace(/\s/g, '').replace(',', '.')), unit: m[2] } : {};
    }
    function offerPageInfo() {
        const id = (location.search.match(/[?&]id=(\d+)/) || [])[1];
        let title = '';
        document.querySelectorAll('.param-item').forEach((it) => {
            const h = (it.querySelector('h5')?.textContent || '').trim().toLowerCase();
            if (!title && (h === 'краткое описание' || h === 'short description')) title = (it.querySelector('div')?.textContent || '').trim();
        });
        const sel = document.querySelector('.media-user-name a[href*="/users/"]');
        const cat = document.querySelector('.back-link .inside');
        return {
            offerId: id, title, seller: sel?.textContent.trim() || '',
            sellerId: ((sel?.getAttribute('href') || '').match(/users\/(\d+)/) || [])[1] || '',
            cat: cat?.textContent.trim() || '', ...offerPagePrice(),
        };
    }
    async function initOfferButton() {
        if (!/^\/(en\/)?lots\/offer/.test(location.pathname)) return;
        const buy = document.querySelector('form button.btn-primary.btn-block[type="submit"]');
        if (!buy || document.getElementById('fptf-offer-btn')) return;
        const info = offerPageInfo();
        if (!info.offerId) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'fptf-offer-btn';
        btn.className = 'btn btn-default btn-block';
        btn.style.marginTop = '8px';
        const hint = document.createElement('p');
        hint.className = 'help-block';
        hint.id = 'fptf-offer-hint';
        hint.style.marginBottom = '0';
        const paint = async () => {
            const f = (await all())[info.offerId];
            btn.textContent = f ? '★ В избранном' : '☆ В избранное';
            hint.textContent = f && f.addedPrice != null ? `Цена при добавлении ${money(f.addedPrice, f.unit)}` : '';
            hint.style.display = hint.textContent ? '' : 'none';
        };
        btn.addEventListener('click', async () => {
            if (await has(info.offerId)) { await remove(info.offerId); notify('Убрано из избранного'); }
            else { await add(info); notify('Добавлено в избранное'); }
            paint();
        });
        buy.insertAdjacentElement('afterend', btn);
        btn.insertAdjacentElement('afterend', hint);
        paint();
    }

    // ---------- вкладка в меню
    let tabState = { q: '', f: 'all', sort: 'changed' };
    let progress = null;

    function ensureStyles() {
        if (document.getElementById('fptf-css')) return;
        const st = document.createElement('style');
        st.id = 'fptf-css';
        st.textContent = `
.fptf{--a:var(--fptm-accent,#1b75bb);--bg:var(--fptm-bg,#fff);--bd:var(--fptm-border,#dadce0);--tx:var(--fptm-text,#202124);--mu:var(--fptm-muted,#5f6368);--fa:var(--fptm-faint,#80868b);--hv:var(--fptm-hover,#f1f3f4);--fd:var(--fptm-field,#fff);display:flex;flex-direction:column;gap:12px;color:var(--tx)}
.fptf *{box-sizing:border-box}
.fptf-top{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.fptf-in{flex:1;min-width:180px;background:var(--fd);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:8px 11px;font-size:13px;outline:none}
.fptf-in:focus{border-color:var(--a);box-shadow:inset 0 0 0 1px var(--a)}
.fptf-b{border:1px solid var(--bd);background:var(--bg);color:var(--a);border-radius:4px;padding:7px 14px;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap}
.fptf-b:hover{background:var(--hv)}
.fptf-b.pri{background:var(--a);border-color:var(--a);color:var(--fptm-on-accent,#fff)}
.fptf-b.pri:hover{box-shadow:0 1px 2px rgba(60,64,67,.3),0 1px 3px 1px rgba(60,64,67,.15)}
.fptf-b:disabled{opacity:.6;cursor:default}
.fptf-sel{background:var(--fd);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:7px 9px;font-size:13px}
.fptf-chips{display:flex;gap:6px;flex-wrap:wrap}
.fptf-chip{border:1px solid var(--bd);background:var(--bg);color:var(--tx);border-radius:4px;padding:4px 10px;font-size:13px;cursor:pointer}
.fptf-chip:hover{background:var(--hv)}
.fptf-chip.on{border-color:var(--a);color:var(--a);background:var(--fptm-accent-soft,rgba(27,117,187,.08))}
.fptf-prog{font-size:12px;color:var(--mu)}
.fptf-list{border:1px solid var(--bd);border-radius:4px;overflow:hidden}
.fptf-card{padding:12px 16px;border-bottom:1px solid var(--bd);display:grid;grid-template-columns:1fr auto;gap:3px 16px;background:var(--bg)}
.fptf-card:last-child{border-bottom:0}
.fptf-card:hover{background:var(--hv)}
.fptf-card.unseen{box-shadow:inset 3px 0 0 var(--a)}
.fptf-card.gone .fptf-t,.fptf-card.gone .fptf-pr{color:var(--fa)}
.fptf-t{font-weight:500;font-size:14px;color:var(--tx);text-decoration:none;min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.fptf-t:hover{color:var(--a);text-decoration:underline}
.fptf-pr{text-align:right;font-weight:500;font-size:14px;color:var(--tx);white-space:nowrap;font-variant-numeric:tabular-nums}
.fptf-meta{font-size:12px;color:var(--mu);display:flex;gap:12px;flex-wrap:wrap;min-width:0}
.fptf-meta a{color:inherit;text-decoration:none}
.fptf-meta a:hover{color:var(--a);text-decoration:underline}
.fptf-was{text-align:right;font-size:12px;color:var(--mu);white-space:nowrap}
.fptf-was .dn{color:#188038}.fptf-was .up{color:#d93025}
.fptf-row{grid-column:1/-1;display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:2px;min-height:26px}
.fptf-st{font-size:12px;color:var(--mu);display:inline-flex;align-items:center;gap:6px}
.fptf-st::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--fa)}
.fptf-st.ok{color:#188038}.fptf-st.ok::before{background:#188038}
.fptf-st.warn{color:#b06000}.fptf-st.warn::before{background:#e37400}
.fptf-st.bad{color:#d93025}.fptf-st.bad::before{background:#d93025}
.fptf-chg{font-size:12px;color:var(--a);font-weight:500}
.fptf-when{font-size:12px;color:var(--fa)}
.fptf-sp{flex:1}
.fptf-lnk{border:0;background:none;color:var(--a);font-size:12px;font-weight:500;cursor:pointer;padding:4px 8px;border-radius:4px}
.fptf-lnk:hover{background:var(--fptm-accent-soft,rgba(27,117,187,.08))}
.fptf-lnk:disabled{color:var(--fa);cursor:default}
.fptf-note{grid-column:1/-1;font-size:13px;color:var(--mu);border-left:2px solid var(--bd);padding:1px 0 1px 10px;margin:4px 0 2px;white-space:pre-wrap;overflow-wrap:anywhere;cursor:text}
.fptf-note:hover{border-left-color:var(--a)}
.fptf-note-ta{grid-column:1/-1;width:100%;min-height:60px;resize:vertical;background:var(--fd);color:var(--tx);border:1px solid var(--a);box-shadow:inset 0 0 0 1px var(--a);border-radius:4px;padding:7px 10px;font:inherit;font-size:13px;outline:none;margin:4px 0}
.fptf-spark{color:var(--fa);flex:none}
.fptf-empty{padding:32px 16px;text-align:center;color:var(--mu);font-size:13px}
`;
        document.head.appendChild(st);
    }

    function spark(h) {
        if (!h || h.length < 2) return '';
        const ps = h.map((x) => x.p), mn = Math.min(...ps), mx = Math.max(...ps), w = 90, ht = 22;
        const pts = ps.map((p, i) => `${(i / (ps.length - 1) * w).toFixed(1)},${(mx === mn ? ht / 2 : ht - 2 - (p - mn) / (mx - mn) * (ht - 4)).toFixed(1)}`).join(' ');
        return `<svg class="fptf-spark" width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" opacity=".7"/></svg>`;
    }

    function changeText(f) {
        const c = f.lastChange;
        if (!c) return '';
        if (c.kind === 'price') return `цена ${c.to < c.from ? 'снизилась' : 'выросла'}: было ${money(c.from, f.unit)}`;
        return `статус: ${(STATUS[c.from] || ['?'])[0].toLowerCase()} ➦ ${(STATUS[c.to] || ['?'])[0].toLowerCase()}`;
    }

    function cardHtml(f, note) {
        const st = STATUS[f.status] || ['Проверяется', ''];
        let was = '';
        if (f.addedPrice != null && f.lastPrice != null && Math.abs(f.addedPrice - f.lastPrice) >= 0.01) {
            const pct = Math.round((f.lastPrice - f.addedPrice) / f.addedPrice * 100);
            was = `<div class="fptf-was">при добавлении ${esc(money(f.addedPrice, f.unit))} <span class="${pct < 0 ? 'dn' : 'up'}">${pct > 0 ? '+' : ''}${pct}%</span></div>`;
        } else was = '<div class="fptf-was"></div>';
        const url = `https://funpay.com/lots/offer?id=${encodeURIComponent(f.id)}`;
        const seller = f.seller ? (f.sellerId ? `<a href="https://funpay.com/users/${encodeURIComponent(f.sellerId)}/" target="_blank">${esc(f.seller)}</a>` : esc(f.seller)) : '';
        return `<div class="fptf-card${f.unseen ? ' unseen' : ''}${f.status === 'removed' ? ' gone' : ''}" data-id="${esc(f.id)}">
  <a class="fptf-t" href="${url}" target="_blank" title="${esc(f.title)}">${esc(f.title || 'Лот #' + f.id)}</a>
  <div class="fptf-pr">${esc(money(f.lastPrice, f.unit)) || '<span class="fptf-when">цена неизвестна</span>'}</div>
  <div class="fptf-meta">${seller ? `<span>${seller}</span>` : ''}${f.cat ? `<span>${esc(f.cat)}</span>` : ''}</div>
  ${was}
  ${note ? `<div class="fptf-note" data-act="note">${esc(note)}</div>` : ''}
  <div class="fptf-row">
    <span class="fptf-st ${st[1]}">${st[0]}</span>
    ${f.unseen && f.lastChange ? `<span class="fptf-chg">${esc(changeText(f))}</span>` : ''}
    <span class="fptf-when">${esc(f.checkError ? 'не удалось проверить' : ago(f.lastCheck))}</span>
    <span class="fptf-sp"></span>
    ${spark(f.history)}
    ${note ? '' : '<button class="fptf-lnk" data-act="note">Заметка</button>'}
    <button class="fptf-lnk" data-act="check">Проверить</button>
    <button class="fptf-lnk" data-act="del">Убрать</button>
  </div>
</div>`;
    }

    async function renderTab() {
        const host = document.getElementById('fptFavoritesRoot');
        if (!host) return;
        ensureStyles();
        if (!host.dataset.built) {
            host.dataset.built = '1';
            host.innerHTML = `<div class="fptf">
  <div class="fptf-top">
    <input class="fptf-in" data-k="add" placeholder="Ссылка на лот">
    <button class="fptf-b" data-k="addbtn">Добавить</button>
  </div>
  <div class="fptf-top">
    <input class="fptf-in" data-k="q" type="search" placeholder="Поиск по названию, продавцу и заметкам">
    <select class="fptf-sel" data-k="sort">
      <option value="changed">Сначала изменения</option><option value="added">Недавно добавленные</option>
      <option value="cheap">Сначала дешёвые</option><option value="exp">Сначала дорогие</option>
    </select>
    <button class="fptf-b pri" data-k="checkall">Проверить все</button>
  </div>
  <div class="fptf-chips"></div>
  <div class="fptf-prog" hidden></div>
  <div class="fptf-list"></div>
</div>`;
            const $ = (k) => host.querySelector(`[data-k="${k}"]`);
            $('q').addEventListener('input', (e) => { tabState.q = e.target.value.trim().toLowerCase(); renderList(); });
            $('sort').addEventListener('change', (e) => { tabState.sort = e.target.value; renderList(); });
            $('checkall').addEventListener('click', async () => {
                const r = await chrome.runtime.sendMessage({ action: 'favCheckNow' }).catch(() => null);
                if (r && r.busy) notify('Проверка уже идёт');
                else if (r && r.success) { progress = { done: 0, total: r.total }; paintProgress(); }
            });
            const addFromInput = async () => {
                const v = $('add').value.trim();
                const id = (v.match(/[?&]id=(\d+)/) || v.match(/^(\d{4,})$/) || [])[1];
                if (!id) { notify('Вставьте ссылку вида funpay.com/lots/offer?id=…', true); return; }
                await add({ offerId: id });
                $('add').value = '';
                notify('Добавлено в избранное');
            };
            $('addbtn').addEventListener('click', addFromInput);
            $('add').addEventListener('keydown', (e) => { if (e.key === 'Enter') addFromInput(); });
            host.querySelector('.fptf-chips').addEventListener('click', (e) => {
                const b = e.target.closest('.fptf-chip');
                if (b) { tabState.f = b.dataset.f; renderList(); }
            });
            host.querySelector('.fptf-list').addEventListener('click', onListClick);
            chrome.runtime.sendMessage({ action: 'favCheckState' }).then((r) => { if (r && r.progress) { progress = r.progress; paintProgress(); } }).catch(() => {});
        }
        await renderList();
        // показали изменения: снимаем отметку "новое" (подсветка остаётся до следующего открытия)
        const map = await all();
        let touched = false;
        Object.values(map).forEach((f) => { if (f.unseen) { f.unseen = false; touched = true; } });
        if (touched) { await save(map); paintBadge(); }
    }

    let lastMap = {};
    async function renderList() {
        const host = document.getElementById('fptFavoritesRoot');
        if (!host || !host.dataset.built) return;
        // пока пишут заметку, список не перерисовываем
        if (document.activeElement && document.activeElement.classList.contains('fptf-note-ta') && host.contains(document.activeElement)) return;
        const map = await all();
        lastMap = map;
        const notes = (window.FPTNotes ? await window.FPTNotes.all() : {}) || {};
        const items = Object.values(map);
        const changed = (f) => f.changedAt && Date.now() - f.changedAt < 7 * 86400000 && f.lastChange;
        const cnt = {
            all: items.length,
            active: items.filter((f) => f.status === 'active').length,
            changed: items.filter(changed).length,
            inactive: items.filter((f) => f.status === 'inactive').length,
            removed: items.filter((f) => f.status === 'removed').length,
        };
        const names = { all: 'Все', active: 'Продаются', changed: 'Изменились за неделю', inactive: 'Не продаются', removed: 'Удалены' };
        host.querySelector('.fptf-chips').innerHTML = Object.keys(names)
            .filter((k) => k === 'all' || cnt[k])
            .map((k) => `<button class="fptf-chip${tabState.f === k ? ' on' : ''}" data-f="${k}">${names[k]} ${cnt[k]}</button>`).join('');
        if (tabState.f !== 'all' && !cnt[tabState.f]) tabState.f = 'all';
        const q = tabState.q;
        let list = items.filter((f) => {
            if (tabState.f === 'changed' ? !changed(f) : (tabState.f !== 'all' && f.status !== tabState.f)) return false;
            if (!q) return true;
            const n = notes[f.id] ? notes[f.id].text : '';
            return `${f.title} ${f.seller} ${f.cat} ${n}`.toLowerCase().includes(q);
        });
        const s = tabState.sort;
        list.sort((a, b) => s === 'cheap' ? (a.lastPrice ?? 1e15) - (b.lastPrice ?? 1e15)
            : s === 'exp' ? (b.lastPrice ?? -1) - (a.lastPrice ?? -1)
            : s === 'added' ? b.addedAt - a.addedAt
            : ((b.unseen ? 1 : 0) - (a.unseen ? 1 : 0)) || ((b.changedAt || 0) - (a.changedAt || 0)) || (b.addedAt - a.addedAt));
        const box = host.querySelector('.fptf-list');
        if (!items.length) {
            box.innerHTML = '<div class="fptf-empty">Избранных лотов пока нет</div>';
            return;
        }
        box.innerHTML = list.length ? list.map((f) => cardHtml(f, notes[f.id] && notes[f.id].text)).join('') : '<div class="fptf-empty">Ничего не найдено</div>';
    }

    async function onListClick(e) {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const card = b.closest('.fptf-card');
        const id = card && card.dataset.id;
        if (!id) return;
        const act = b.dataset.act;
        if (act === 'del') { await remove(id); renderList(); }
        if (act === 'check') {
            b.disabled = true; b.textContent = 'Проверяю…';
            const r = await chrome.runtime.sendMessage({ action: 'favCheckOne', id }).catch(() => null);
            if (r && r.busy) notify('Уже идёт проверка');
            renderList();
        }
        if (act === 'note') {
            if (card.querySelector('.fptf-note-ta')) return;
            const cur = window.FPTNotes ? await window.FPTNotes.get(id) : null;
            const ta = document.createElement('textarea');
            ta.className = 'fptf-note-ta';
            ta.placeholder = 'Заметка';
            ta.value = cur ? cur.text : '';
            const old = card.querySelector('.fptf-note');
            if (old) old.replaceWith(ta); else card.querySelector('.fptf-row').insertAdjacentElement('beforebegin', ta);
            ta.focus();
            const done = async () => {
                ta.removeEventListener('blur', done);
                if (window.FPTNotes) await window.FPTNotes.set(id, ta.value, (lastMap[id] || {}).title || '');
                renderList();
            };
            ta.addEventListener('blur', done);
            ta.addEventListener('keydown', (ev) => {
                if (ev.key === 'Escape') { ta.value = cur ? cur.text : ''; ta.blur(); }
                if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) ta.blur();
            });
        }
    }

    function paintProgress() {
        const el = document.querySelector('#fptFavoritesRoot .fptf-prog');
        const btn = document.querySelector('#fptFavoritesRoot [data-k="checkall"]');
        if (!el) return;
        if (progress && !progress.finished) {
            el.hidden = false;
            el.textContent = `Проверено ${progress.done} из ${progress.total}`;
            if (btn) btn.disabled = true;
        } else {
            el.hidden = true;
            if (btn) btn.disabled = false;
        }
    }

    // счётчик изменений у пункта меню
    async function paintBadge() {
        const li = document.querySelector('.fp-tools-popup li[data-page="favorites"] a');
        if (!li) return;
        const n = Object.values(await all()).filter((f) => f.unseen).length;
        let b = li.querySelector('.fptf-badge');
        if (!n) { b?.remove(); return; }
        if (!b) {
            b = document.createElement('span');
            b.className = 'fptf-badge';
            b.style.cssText = 'margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--fptm-accent,#3d8bfd);color:var(--fptm-on-accent,#fff);font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center';
            li.appendChild(b);
        }
        b.textContent = String(n);
    }

    chrome.runtime.onMessage.addListener((req) => {
        if (req.action !== 'favCheckProgress') return;
        progress = req.data;
        paintProgress();
        clearTimeout(root.__fptfT);
        root.__fptfT = setTimeout(() => { renderList(); paintBadge(); }, req.data.finished ? 50 : 600);
    });
    try {
        chrome.storage.onChanged.addListener((ch, area) => {
            if (area !== 'local' || !ch[KEY]) return;
            clearTimeout(root.__fptfB);
            root.__fptfB = setTimeout(() => { paintBadge(); if (!progress || progress.finished) renderList(); }, 400);
        });
    } catch (_) {}
    document.addEventListener('fpt-notes-changed', () => renderList());

    root.initializeFavoritesTab = renderTab;
    root.fptFavPaintBadge = paintBadge;

    function boot() {
        initOfferButton();
        let n = 0;
        const iv = setInterval(() => { if (document.querySelector('.fp-tools-popup li[data-page="favorites"]') || ++n > 40) { clearInterval(iv); paintBadge(); } }, 500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})(window);
