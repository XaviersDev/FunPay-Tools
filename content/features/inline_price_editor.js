// content/features/inline_price_editor.js
// Inline price editing directly on the /trade page

(function () {
    'use strict';

    function getAppData() {
        try {
            const raw = document.body.dataset.appData;
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed[0] : parsed;
        } catch (_) { return {}; }
    }

    function getCurrentUserId() {
        try {
            const raw = document.body?.dataset?.appData;
            if (!raw) return null;
            const d = JSON.parse(raw);
            return String((Array.isArray(d) ? d[0] : d)?.userId || '');
        } catch (_) { return null; }
    }

    // ── Popup anchored to body to escape <a> click bubbling ──────────────────

    let _activePopup = null;

    function closeActivePopup() {
        if (_activePopup) { _activePopup.remove(); _activePopup = null; }
    }

    function getTradeNodeId() {
        const m = location.pathname.match(/\/lots\/(\d+)\//);
        return m ? m[1] : null;
    }

    function createPopup(anchorEl, currentPrice, onSave) {
        closeActivePopup();

        const popup = document.createElement('div');
        popup.className = 'fp-ipe-popup';
        popup.innerHTML = `
            <span class="fp-ipe-label">Новая цена</span>
            <input type="number" class="fp-ipe-input" value="${currentPrice.toFixed(2)}" step="0.01" min="0.01">
            <button class="fp-ipe-save" title="Сохранить">✓</button>
            <button class="fp-ipe-cancel" title="Отмена">✕</button>
            <div class="fp-ipe-buyer" title="Сколько заплатит покупатель по самому дешёвому способу"></div>
        `;

        const input = popup.querySelector('.fp-ipe-input');
        const buyerHint = popup.querySelector('.fp-ipe-buyer');

        const nodeId = getTradeNodeId();
        let buyerReqId = 0;
        async function updateBuyerHint() {
            if (!buyerHint) return;
            const sp = parseFloat(input.value);
            if (!nodeId || !window.FPTCommission || !Number.isFinite(sp) || sp <= 0) {
                buyerHint.textContent = '';
                return;
            }
            const myReq = ++buyerReqId;
            buyerHint.textContent = 'Покупатель заплатит ≈ …';
            try {
                const bp = await window.FPTCommission.buyerPrice(nodeId, sp);
                const cu = window.FPTCommission.unit ? await window.FPTCommission.unit(nodeId) : '₽';
                if (myReq !== buyerReqId) return;
                buyerHint.textContent = (bp != null)
                    ? `Покупатель заплатит ≈ ${bp.toFixed(2).replace('.', ',')} ${cu}`
                    : '';
            } catch (_) {
                if (myReq === buyerReqId) buyerHint.textContent = '';
            }
        }
        input.addEventListener('input', updateBuyerHint);
        updateBuyerHint();

        // Position under the anchor element
        function reposition() {
            const rect = anchorEl.getBoundingClientRect();
            popup.style.top  = (rect.bottom + window.scrollY + 4) + 'px';
            popup.style.left = Math.max(8, rect.left + window.scrollX - 10) + 'px';
        }

        document.body.appendChild(popup);
        reposition();
        _activePopup = popup;

        input.focus();
        input.select();

        popup.querySelector('.fp-ipe-cancel').addEventListener('click', (e) => {
            e.stopPropagation();
            closeActivePopup();
        });

        const doSave = async () => {
            const newPrice = parseFloat(input.value);
            if (isNaN(newPrice) || newPrice <= 0) {
                input.classList.add('fp-ipe-error');
                input.focus(); return;
            }
            const saveBtn = popup.querySelector('.fp-ipe-save');
            saveBtn.textContent = '…'; saveBtn.disabled = true;
            input.disabled = true;
            const ok = await onSave(newPrice);
            if (!ok) {
                saveBtn.textContent = '✓'; saveBtn.disabled = false;
                input.disabled = false; input.focus();
            } else {
                closeActivePopup();
            }
        };

        popup.querySelector('.fp-ipe-save').addEventListener('click', (e) => {
            e.stopPropagation();
            doSave();
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter')  { e.preventDefault(); doSave(); }
            if (e.key === 'Escape') { e.preventDefault(); closeActivePopup(); }
        });

        // Prevent popup clicks from bubbling to document
        popup.addEventListener('click', e => e.stopPropagation());
        popup.addEventListener('mousedown', e => e.stopPropagation());

        return popup;
    }

    // ── Chip attachment ───────────────────────────────────────────────────────

    function offerIdOf(lotLink) {
        return lotLink.getAttribute('data-offer') ||
            (lotLink.getAttribute('href') || '').match(/(?:offer|id)=(\d+)/)?.[1] || null;
    }

    function priceOf(priceEl) {
        // на странице цена округлена (4591 вместо 4591.16), точная лежит в data-s
        const exact = parseFloat(priceEl.dataset.s);
        if (Number.isFinite(exact)) return exact;
        const div = priceEl.querySelector('div') || priceEl;
        const m = div.textContent.replace(/\s+/g, '').replace(',', '.').match(/(\d+(?:\.\d+)?)/);
        return m ? parseFloat(m[1]) : NaN;
    }

    // только помечаем ячейку: сам клик ловит один общий обработчик, поэтому
    // перерисовка или копирование строк другими функциями ему не мешает
    function createPriceChip(lotLink) {
        const priceEl = lotLink.querySelector('.tc-price');
        if (!priceEl || priceEl.classList.contains('fp-ipe-trigger')) return;
        if (!offerIdOf(lotLink) || !Number.isFinite(priceOf(priceEl))) return;
        priceEl.classList.add('fp-ipe-trigger');
        priceEl.title = 'Нажмите для редактирования цены';
    }

    function onPriceClick(e) {
        const priceEl = e.target.closest && e.target.closest('a.tc-item .tc-price.fp-ipe-trigger');
        if (!priceEl || e.target.closest('.fpt-open-lot')) return;
        const lotLink = priceEl.closest('a.tc-item');
        const offerId = lotLink && offerIdOf(lotLink);
        if (!offerId) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const currentPrice = priceOf(priceEl);
        createPopup(priceEl, Number.isFinite(currentPrice) ? currentPrice : 0, async (newPrice) => {
            return await saveLotPrice(offerId, newPrice, priceEl);
        });
    }

    // ── Lot form ──────────────────────────────────────────────────────────────

    // Поля формы редактирования лота прямо здесь, без фонового документа
    function parseOfferForm(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const form = doc.querySelector('form.form-offer-editor');
        if (!form) {
            const lead = doc.querySelector('p.lead');
            throw new Error(lead ? lead.textContent.trim() : 'Форма лота не найдена');
        }
        const data = {};
        form.querySelectorAll('input[name]').forEach(el => {
            const type = (el.getAttribute('type') || '').toLowerCase();
            if (type === 'radio') {
                if (el.hasAttribute('checked')) data[el.name] = el.getAttribute('value') || 'on';
                return;
            }
            if (type === 'checkbox') {
                if (el.hasAttribute('checked')) data[el.name] = el.getAttribute('value') || 'on';
                else if (!(el.name in data)) data[el.name] = '';
                return;
            }
            data[el.name] = el.getAttribute('value') || '';
        });
        form.querySelectorAll('textarea[name]').forEach(el => { data[el.name] = el.textContent || ''; });
        form.querySelectorAll('select[name]').forEach(el => {
            const group = el.closest('.form-group');
            if (group && group.classList.contains('hidden')) return;
            const opt = el.querySelector('option[selected]') || el.querySelector('option');
            data[el.name] = opt ? (opt.getAttribute('value') ?? opt.textContent) : '';
        });
        return data;
    }

    // ── Save ──────────────────────────────────────────────────────────────────

    async function saveLotPrice(offerId, newPrice, priceEl) {
        try {
            const lotEditUrl = `https://funpay.com/lots/offerEdit?offer=${offerId}`;
            const editResp = await fetch(lotEditUrl, { credentials: 'include' });
            if (!editResp.ok) throw new Error('Не удалось загрузить форму');
            const editHtml = await editResp.text();

            const formData = parseOfferForm(editHtml);
            if (!('price' in formData)) throw new Error('В форме лота нет поля цены');

            formData.price = newPrice.toFixed(2);
            delete formData.location;

            const appData = getAppData();
            const csrf = formData.csrf_token || appData['csrf-token'] || appData.csrf_token;
            if (!csrf) throw new Error('CSRF-токен не найден');
            formData.csrf_token = csrf;

            const saveResp = await fetch('https://funpay.com/lots/offerSave', {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest'
                },
                body: new URLSearchParams(formData).toString()
            });

            if (!saveResp.ok) throw new Error(`Ошибка сервера: ${saveResp.status}`);
            const result = await saveResp.json().catch(() => ({}));
            if (result.error || (result.errors && result.errors.length)) {
                const list = Array.isArray(result.errors) ? result.errors.map(e => Array.isArray(e) ? e[1] : e).join('; ') : '';
                throw new Error(list || (typeof result.error === 'string' ? result.error : 'FunPay не сохранил лот'));
            }

            // Update displayed price
            const priceDiv = priceEl.querySelector('div');
            if (priceDiv) {
                const unitSpan = priceDiv.querySelector('.unit');
                const unitHtml = unitSpan ? unitSpan.outerHTML : '<span class="unit">₽</span>';
                priceDiv.innerHTML = `${newPrice.toFixed(2)} ${unitHtml}`;
            }
            priceEl.dataset.s = String(Number(newPrice.toFixed(2)));

            showNotification(`Цена обновлена: ${newPrice.toFixed(2)} ₽`);
            return true;
        } catch (err) {
            showNotification(`Ошибка: ${err.message}`, true);
            return false;
        }
    }

    // ── Init ──────────────────────────────────────────────────────────────────

    function attachChipsToPage() {
        document.querySelectorAll('a.tc-item[data-offer], a.tc-item[href*="offer"]').forEach(createPriceChip);
    }

    function initInlinePriceEditor() {
        if (!window.location.pathname.includes('/trade')) return;

        attachChipsToPage();

        const root = document.getElementById('content') || document.body;
        new MutationObserver(() => attachChipsToPage())
            .observe(root, { childList: true, subtree: true });

        document.addEventListener('click', onPriceClick, true);

        // Close popup on outside click
        document.addEventListener('click', (e) => {
            if (_activePopup && !_activePopup.contains(e.target)) {
                closeActivePopup();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initInlinePriceEditor);
    } else {
        initInlinePriceEditor();
    }
})();