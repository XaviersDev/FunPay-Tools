// Заголовок FunPay-Client для запросов расширения к funpay.com (см. background/fpt_client_header.js).
// Мир content-скриптов изолирован, поэтому это касается только запросов FP Tools, а не самого сайта.
(() => {
    if (window.__fptClientHeader) return;
    window.__fptClientHeader = true;
    let ver = '';
    try { ver = chrome.runtime.getManifest().version; } catch (_) {}
    const CLIENT = `FunPayTools/${ver}`;
    const isFunPay = (url) => { try { return new URL(url, location.href).hostname === 'funpay.com'; } catch (_) { return false; } };
    const _fetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        try {
            const url = typeof input === 'string' ? input : (input && input.url) || String(input);
            if (isFunPay(url)) {
                const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
                if (!headers.has('FunPay-Client')) headers.set('FunPay-Client', CLIENT);
                if (input instanceof Request) return _fetch(new Request(input, { ...(init || {}), headers }));
                return _fetch(input, { ...(init || {}), headers });
            }
        } catch (_) {}
        return _fetch(input, init);
    };
    const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, url) { this.__fptFp = isFunPay(url); return XO.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
        if (this.__fptFp) { try { this.setRequestHeader('FunPay-Client', CLIENT); } catch (_) {} }
        return XS.apply(this, arguments);
    };
})();
