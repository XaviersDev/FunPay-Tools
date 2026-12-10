// content/navbar_early.js - FunPay Tools: настройки шапки сайта (document_start).
// Ширина (компактная / во всю ширину) и расстояние между кнопками задаются
// классом и CSS-переменной на <html>, стили - css/navbar_float.css.
(function () {
    'use strict';
    if (window.top !== window) return;

    const KEY = 'fpToolsNavbar';
    const DEFAULTS = { width: 'compact', gap: 6 };
    const clampGap = (g) => Math.min(15, Math.max(2, Math.round(Number(g)) || DEFAULTS.gap));

    function apply(cfg) {
        const c = Object.assign({}, DEFAULTS, cfg || {});
        const root = document.documentElement;
        root.style.setProperty('--fpt-nav-gap', clampGap(c.gap) + 'px');
        root.classList.toggle('fpt-nav-wide', c.width === 'wide');
    }

    // настройки шапки с прошлого захода: ставим сразу, чтобы шапка не перестраивалась после загрузки
    const LS = 'fpt_navbar_v1';
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LS) || 'null'); } catch (_) {}
    apply(saved);
    try {
        chrome.storage.local.get(KEY, (s) => {
            const v = (s && s[KEY]) || null;
            apply(v);
            try { localStorage.setItem(LS, JSON.stringify(v)); } catch (_) {}
        });
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes[KEY]) {
                apply(changes[KEY].newValue);
                try { localStorage.setItem(LS, JSON.stringify(changes[KEY].newValue || null)); } catch (_) {}
            }
        });
    } catch (_) {}

    // шрифты особых ников с прошлой страницы: грузятся параллельно со страницей, а не после неё
    try {
        const nf = localStorage.getItem('fpt_nick_fonts');
        if (nf && /^https:\/\/fonts\.googleapis\.com\/css2\?/.test(nf) && !document.getElementById('fpt-nick-fonts')) {
            const l = document.createElement('link');
            l.id = 'fpt-nick-fonts'; l.rel = 'stylesheet'; l.href = nf;
            (document.head || document.documentElement).appendChild(l);
        }
    } catch (_) {}

    // Кнопки FP Tools в шапке ставим сразу, как только шапка дочитана, а не через пару секунд,
    // когда загрузятся все скрипты расширения. Тогда шапка с первого кадра такая же, как в конце.
    // Скрипты расширения потом подключают к этим кнопкам свои действия (content_script.js,
    // misc.js, rmthub_search.js) на том же месте, без перерисовки.
    function placeEarly() {
        // ждём, пока шапка дочитана целиком (начался #content), иначе парсер допишет пункты после наших
        if (!document.getElementById('content') && document.readyState === 'loading') return false;
        const right = document.querySelector('.nav.navbar-nav.navbar-right.logged .user-link[data-toggle="dropdown"]');
        const left = document.querySelector('#navbar > .nav.navbar-nav');
        if (!right || !left) return false;
        if (!document.getElementById('fpToolsButton')) {
            const li = document.createElement('li');
            li.innerHTML = '<a style="font-weight: bold; cursor: pointer; user-select: none;" id="fpToolsButton">FP Tools<span></span></a>';
            right.parentElement.insertAdjacentElement('afterend', li);
        }
        if (!document.querySelector('.menu-item-fp-games')) {
            const li = document.createElement('li');
            li.className = 'dropdown menu-item-fp-games';
            li.dataset.fptEarly = '1';
            li.innerHTML = '<a href="#" class="dropdown-toggle" role="button">Игры <span class="caret"></span></a>';
            left.appendChild(li);
        }
        if (!document.getElementById('fp-rmthub-form')) {
            const anchor = document.querySelector('form.navbar-form.promo-games-filter') || document.querySelector('form.navbar-form.navbar-left');
            if (anchor) {
                const form = document.createElement('form');
                form.id = 'fp-rmthub-form';
                form.dataset.fptEarly = '1';
                form.action = 'javascript:void(0)';
                form.className = 'navbar-form navbar-left dropdown fp-rmthub-form';
                form.innerHTML = '<div class="form-group fp-rmthub-wrap" style="position:relative;display:inline-block">'
                    + '<input type="text" class="form-control dropdown-toggle" placeholder="Продавец" autocomplete="off" style="width:95px;padding-right:21px">'
                    + '<button type="button" class="btn btn-link" style="position:absolute;right:0;top:0;height:100%;padding:0 8px;color:#777;outline:none;border:none;background:transparent;z-index:5"><i class="fa fa-user"></i></button>'
                    + '</div>';
                anchor.insertAdjacentElement('afterend', form);
            }
        }
        return true;
    }
    if (!placeEarly()) {
        // шапка идёт в начале страницы: как только она дочитана (или начался #content), перестаём следить
        const mo = new MutationObserver(() => {
            if (document.getElementById('content')) { mo.disconnect(); placeEarly(); }
        });
        mo.observe(document.documentElement, { childList: true, subtree: true });
        document.addEventListener('DOMContentLoaded', () => { mo.disconnect(); placeEarly(); }, { once: true });
    }

    window.fptNavbarDefaults = DEFAULTS;
    window.fptApplyNavbar = apply;
    window.fptClampNavGap = clampGap;
})();
