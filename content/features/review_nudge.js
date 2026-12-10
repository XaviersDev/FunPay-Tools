// FunPay Tools: просьба оценить расширение в Chrome Web Store.
// Небольшая карточка в углу funpay.com. Крестик показывает на весь экран большое "ОК",
// которое само плавно исчезает за 2.5 секунды; карточка вернётся через 14 дней. "Оценить": страница отзывов, снова через 90 дней.
// "Уже оценил" появляется только у тех, кто уже хотя бы раз закрывал карточку, и прячет её навсегда.
// Никаких наград за отзыв (это запрещено правилами магазина).
(function () {
    'use strict';
    if (window.__fptReviewNudge) return;
    window.__fptReviewNudge = true;

    // только Chrome-версия: в Firefox свой магазин
    try { if (chrome.runtime.getURL('').startsWith('moz-extension://')) return; } catch (_) { return; }
    if (window.top !== window) return;

    const KEY = 'fptReviewNudge';
    const DAY = 24 * 3600 * 1000;
    const FIRST_DELAY = 3 * DAY;     // первый раз через 3 дня после установки
    const AFTER_CLOSE = 14 * DAY;
    const AFTER_RATE = 90 * DAY;
    const REVIEWS_URL = 'https://chromewebstore.google.com/detail/funpay-tools/pibmnjjfpojnakckilflcboodkndkibb/reviews';

    const save = (st) => { try { chrome.storage.local.set({ [KEY]: st }); } catch (_) {} };

    chrome.storage.local.get(KEY, (res) => {
        const now = Date.now();
        let st = res && res[KEY];
        if (!st || typeof st !== 'object') {
            save({ nextAt: now + FIRST_DELAY });
            return;
        }
        if (st.done || !(st.nextAt <= now)) return;
        // не мешаем при наборе сообщения и на страницах оплаты
        if (/\/(orders\/\d|account\/|withdraw)/.test(location.pathname)) return;
        setTimeout(() => show(st), 6000);
    });

    function show(st) {
        if (document.getElementById('fpt-review-nudge')) return;
        const css = document.createElement('style');
        css.textContent = `
#fpt-review-nudge{position:fixed;left:18px;bottom:18px;z-index:2147483000;width:300px;max-width:calc(100vw - 36px);
 background:#fff;color:#2a2a2a;border:1px solid #e1e1e1;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.14);
 padding:14px 16px 14px;font:14px/1.4 "Helvetica Neue",Helvetica,Arial,sans-serif;transform:translateY(16px);opacity:0;transition:transform .25s ease,opacity .25s ease}
#fpt-review-nudge.fpt-in{transform:none;opacity:1}
#fpt-review-nudge .fpt-rn-t{font-weight:700;font-size:15px;margin:0 22px 4px 0}
#fpt-review-nudge .fpt-rn-d{color:#6b6b6b;font-size:13px;margin:0 0 12px}
#fpt-review-nudge .fpt-rn-stars{color:#f5b301;font-size:18px;letter-spacing:2px;margin-bottom:6px}
#fpt-review-nudge .fpt-rn-x{position:absolute;top:8px;right:10px;border:0;background:none;color:#9a9a9a;font-size:18px;line-height:1;cursor:pointer;padding:2px}
#fpt-review-nudge .fpt-rn-x:hover{color:#444}
#fpt-review-nudge .fpt-rn-row{display:flex;gap:8px;align-items:center}
#fpt-review-nudge .fpt-rn-go{background:#1f7ae0;color:#fff;border:0;border-radius:6px;padding:7px 14px;font-weight:600;cursor:pointer}
#fpt-review-nudge .fpt-rn-go:hover{background:#1667c2}
#fpt-review-nudge .fpt-rn-done{background:none;border:0;color:#8a8a8a;cursor:pointer;font-size:12.5px;padding:7px 4px}
#fpt-review-nudge .fpt-rn-done:hover{color:#444}
#fpt-rn-ok{position:fixed;inset:0;z-index:2147483001;background:rgba(10,10,12,.72);display:flex;align-items:center;justify-content:center;
 pointer-events:none;opacity:1;transition:opacity 2.5s ease}
#fpt-rn-ok.fpt-out{opacity:0}
#fpt-rn-ok span{color:#fff;font:900 min(42vw,58vh)/1 "Helvetica Neue",Helvetica,Arial,sans-serif;letter-spacing:-.04em}
html.dark-theme #fpt-review-nudge,body.dark-theme #fpt-review-nudge,[data-fpt-theme="dark"] #fpt-review-nudge{background:#1f2128;color:#e6e6e6;border-color:#2e313a}`;
        document.head.appendChild(css);

        const box = document.createElement('div');
        box.id = 'fpt-review-nudge';
        box.setAttribute('role', 'dialog');
        box.innerHTML = `
<button class="fpt-rn-x" title="Закрыть" aria-label="Закрыть">×</button>
<div class="fpt-rn-stars">★★★★★</div>
<div class="fpt-rn-t">Нравится FunPay Tools?</div>
<div class="fpt-rn-d">Оцените расширение в Chrome Web Store. Это минута, а нам очень помогает.</div>
<div class="fpt-rn-row"><button class="fpt-rn-go">Оценить</button>${(st.closes || 0) > 0 ? '<button class="fpt-rn-done">Уже оценил</button>' : ''}</div>`;
        document.body.appendChild(box);
        requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('fpt-in')));

        const hide = () => { box.classList.remove('fpt-in'); setTimeout(() => box.remove(), 260); };
        const rate = () => {
            save({ ...st, nextAt: Date.now() + AFTER_RATE, rated: Date.now() });
            window.open(REVIEWS_URL, '_blank', 'noopener');
        };
        box.querySelector('.fpt-rn-x').addEventListener('click', () => {
            hide();
            // закрыл: карточка вернётся через 14 дней, на экране коротко "ОК"
            st = { ...st, nextAt: Date.now() + AFTER_CLOSE, closes: (st.closes || 0) + 1 };
            save(st);
            okFlash();
        });
        box.querySelector('.fpt-rn-go').addEventListener('click', () => { rate(); hide(); });
        box.querySelector('.fpt-rn-done')?.addEventListener('click', () => { save({ ...st, done: true }); hide(); });
    }

    function okFlash() {
        const g = document.createElement('div');
        g.id = 'fpt-rn-ok';
        g.innerHTML = '<span>ОК</span>';
        document.body.appendChild(g);
        // кадр с затемнением, затем плавное исчезновение за 2.5 с; клики проходят сквозь
        requestAnimationFrame(() => requestAnimationFrame(() => g.classList.add('fpt-out')));
        setTimeout(() => g.remove(), 2700);
    }
})();
