// FunPay просит подписывать все запросы к funpay.com заголовком FunPay-Client: <программа>/<версия>,
// чтобы при проблемах с конкретной версией написать разработчику, а не резать трафик.
// User-Agent не трогаем: он должен оставаться браузерным и одинаковым во всех запросах.
const FPT_CLIENT = `FunPayTools/${chrome.runtime.getManifest().version}`;
const _fetch = globalThis.fetch.bind(globalThis);

function isFunPay(url) {
    try { return new URL(url, 'https://funpay.com/').hostname === 'funpay.com'; } catch (_) { return false; }
}

globalThis.fetch = function (input, init) {
    try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (isFunPay(url)) {
            const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
            if (!headers.has('FunPay-Client')) headers.set('FunPay-Client', FPT_CLIENT);
            if (input instanceof Request) return _fetch(new Request(input, { ...(init || {}), headers }));
            return _fetch(input, { ...(init || {}), headers });
        }
    } catch (_) {}
    return _fetch(input, init);
};

export { FPT_CLIENT };
