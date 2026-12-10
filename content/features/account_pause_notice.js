// content/features/account_pause_notice.js
// Если FunPay заблокировал аккаунт или не принимает golden_key, фоновые функции FP Tools
// встают на паузу (background/fp_auth.js). Здесь об этом один раз сообщаем пользователю.
(function () {
    'use strict';
    if (window.top !== window || window.__fptPauseNotice) return;
    window.__fptPauseNotice = true;
    const KEY = 'fptAccountPaused';
    function show(p) {
        if (!p || p.shown) return;
        const text = p.reason === 'banned'
            ? 'FunPay заблокировал аккаунт. Автоподнятие, автоответчик и другие фоновые функции FP Tools на паузе, пока блокировка не закончится'
            : 'FunPay не принимает вход. Фоновые функции FP Tools на паузе, войдите в аккаунт заново';
        try { showNotification(text, true); } catch (_) { return; }
        chrome.storage.local.set({ [KEY]: { ...p, shown: true } }).catch(() => {});
    }
    chrome.storage.local.get(KEY).then((r) => show(r[KEY])).catch(() => {});
    chrome.storage.onChanged.addListener((ch, area) => {
        if (area === 'local' && ch[KEY] && ch[KEY].newValue) show(ch[KEY].newValue);
    });
})();
