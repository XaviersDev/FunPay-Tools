// FP Tools: избранные лоты других продавцов.
// Раз в час фон спокойно проверяет несколько лотов (каждый не чаще раза в 6 часов, между
// запросами 6-10 секунд): продаётся ли ещё, не удалён ли, какая сейчас цена.
// Хранилище: chrome.storage.local['fptFavorites'] = { [offerId]: {...} }.

import { getFpAuth, reportSessionInvalid } from './fp_auth.js';

const FAV_KEY = 'fptFavorites';
const FAV_ALARM = 'fptFavCheck';
const FAV_EVERY = 6 * 3600 * 1000;
const FAV_PER_RUN = 15;
const HIST_MAX = 40;

let favBusy = false;
let favManual = null; // { done, total } пока идёт ручная проверка

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decode(s) {
    return String(s || '')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ').trim();
}

// разбор страницы lots/offer?id=...
export function parseOfferPage(status, html) {
    if (status === 404 || /<title>\s*(Предложение не найдено|Offer not found)/i.test(html)) return { status: 'removed' };
    if (status !== 200) return null;
    const out = { status: 'inactive' };
    const short = html.match(/<h5>\s*(?:Краткое описание|Short description)\s*<\/h5>\s*<div[^>]*>([\s\S]*?)<\/div>/i);
    if (short) out.title = decode(short[1]).slice(0, 300);
    const seller = html.match(/class="media-user-name">\s*<a href="https:\/\/funpay\.com\/users\/(\d+)\/">([^<]+)<\/a>/);
    if (seller) { out.sellerId = seller[1]; out.seller = decode(seller[2]); }
    const cat = html.match(/class="back-link">[\s\S]*?href="(https:\/\/funpay\.com\/(?:lots|chips)\/\d+\/)"[\s\S]*?<span class="inside">([^<]+)<\/span>/);
    if (cat) { out.catUrl = cat[1]; out.cat = decode(cat[2]); }
    // цены способов оплаты лежат в data-content опций select[name=method]
    // первая строка ("Не выбран: от X") в валюте покупателя, по ней берём валюту;
    // строки в других валютах (Apple Pay в $ и т.п.) не смешиваем
    const rows = [];
    const re = /payment-value&quot;&gt;(?:от|from)?\s*([\d\s.,]+?)\s*([₽$€])/g;
    let m;
    while ((m = re.exec(html))) {
        const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.'));
        if (n > 0) rows.push({ n, u: m[2] });
    }
    if (rows.length) {
        const unit = rows[0].u;
        out.price = Math.min(...rows.filter((r) => r.u === unit).map((r) => r.n));
        out.unit = unit;
    }
    const canBuy = /name="method"/.test(html) && /<button[^>]*type="submit"[^>]*class="btn btn-primary btn-block"[^>]*>\s*(Купить|Buy)/i.test(html);
    if (canBuy) out.status = 'active';
    // не страница лота (вход, блокировка, заглушка): статус не знаем и ничего не меняем
    else if (!short && !/class="param-item"/.test(html)) return null;
    return out;
}

async function readFav() {
    try { return (await chrome.storage.local.get(FAV_KEY))[FAV_KEY] || {}; } catch (_) { return {}; }
}

async function checkOne(id) {
    let res;
    try {
        res = await fetch(`https://funpay.com/lots/offer?id=${encodeURIComponent(id)}`, { credentials: 'include', cache: 'no-store' });
    } catch (_) { return { err: 'net' }; }
    if (/\/account\/(blocked|login)/.test(res.url || '')) { reportSessionInvalid(); return { err: 'paused', stop: true }; }
    if (res.status === 429 || res.status >= 500) return { err: 'busy', http: res.status };
    const html = await res.text();
    return parseOfferPage(res.status, html) || { err: 'http', http: res.status };
}

// записываем результат, перечитывая хранилище прямо перед записью (пользователь мог что-то удалить)
async function applyResult(id, r) {
    const all = await readFav();
    const f = all[id];
    if (!f) return;
    const now = Date.now();
    const first = f.status == null;
    f.lastCheck = now;
    if (r.err) { f.checkError = r.err; await chrome.storage.local.set({ [FAV_KEY]: all }); return; }
    delete f.checkError;
    const prevStatus = f.status;
    const prevPrice = f.lastPrice;
    f.status = r.status;
    if (r.title) f.title = r.title;
    if (r.seller) { f.seller = r.seller; f.sellerId = r.sellerId; }
    if (r.cat) { f.cat = r.cat; f.catUrl = r.catUrl; }
    if (r.price != null) {
        f.lastPrice = r.price;
        f.unit = r.unit || f.unit;
        f.lastSeen = now;
        // цена из списка лотов могла быть в другой валюте или округлена: при первой проверке берём точную
        if (f.addedPrice == null || (first && !f.history?.length)) f.addedPrice = r.price;
        const h = f.history || (f.history = []);
        if (!h.length || h[h.length - 1].p !== r.price) h.push({ t: now, p: r.price });
        if (h.length > HIST_MAX) h.splice(0, h.length - HIST_MAX);
    }
    if (r.status === 'active') f.lastSeen = now;
    const statusChanged = !first && prevStatus && prevStatus !== r.status;
    const priceChanged = !first && prevPrice != null && r.price != null && Math.abs(prevPrice - r.price) >= 0.01;
    if (statusChanged || priceChanged) {
        f.changedAt = now;
        f.unseen = true;
        f.lastChange = statusChanged ? { kind: 'status', from: prevStatus, to: r.status } : { kind: 'price', from: prevPrice, to: r.price };
    }
    await chrome.storage.local.set({ [FAV_KEY]: all });
}

function broadcast(data) {
    try { chrome.runtime.sendMessage({ action: 'favCheckProgress', data }).catch(() => {}); } catch (_) {}
    chrome.tabs.query({ url: '*://funpay.com/*' }, (tabs) => {
        (tabs || []).forEach((t) => chrome.tabs.sendMessage(t.id, { action: 'favCheckProgress', data }).catch(() => {}));
    });
}

async function runChecks(ids, gapMin, gapMax, manual) {
    if (favBusy) return false;
    favBusy = true;
    if (manual) favManual = { done: 0, total: ids.length };
    try {
        for (let k = 0; k < ids.length; k++) {
            // бан или нерабочий ключ: проверку не продолжаем (общая пауза из fp_auth.js)
            const auth = await getFpAuth();
            if (auth.paused || !auth.golden_key) break;
            const r = await checkOne(ids[k]);
            if (r.stop) break;
            await applyResult(ids[k], r);
            if (manual) { favManual.done = k + 1; broadcast({ ...favManual, id: ids[k] }); }
            if (r.err === 'busy') await sleep(60000); // FunPay просит притормозить
            if (k < ids.length - 1) await sleep(gapMin + Math.random() * (gapMax - gapMin));
        }
    } finally {
        favBusy = false;
        if (manual) { broadcast({ ...favManual, finished: true }); favManual = null; }
    }
    return true;
}

async function scheduledCheck() {
    const all = await readFav();
    const now = Date.now();
    const ids = Object.values(all)
        .filter((f) => f.status !== 'removed' && now - (f.lastCheck || 0) > FAV_EVERY)
        .sort((a, b) => (a.lastCheck || 0) - (b.lastCheck || 0))
        .slice(0, FAV_PER_RUN)
        .map((f) => f.id);
    if (ids.length) await runChecks(ids, 6000, 10000, false);
}

async function ensureAlarm() {
    try {
        const a = await chrome.alarms.get(FAV_ALARM);
        if (!a) chrome.alarms.create(FAV_ALARM, { delayInMinutes: 3, periodInMinutes: 60 });
    } catch (_) {}
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === FAV_ALARM) scheduledCheck();
});

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
    if (req.action === 'favCheckNow') {
        readFav().then((all) => {
            let ids = Array.isArray(req.ids) && req.ids.length ? req.ids.map(String) : Object.keys(all);
            ids = ids.filter((id) => all[id]);
            if (favBusy) { sendResponse({ success: false, busy: true, progress: favManual }); return; }
            sendResponse({ success: true, total: ids.length });
            runChecks(ids, 3500, 5500, true);
        });
        return true;
    }
    if (req.action === 'favCheckState') {
        sendResponse({ busy: favBusy, progress: favManual });
        return false;
    }
    if (req.action === 'favCheckOne') {
        // только что добавленный лот: одна проверка, чтобы сразу показать статус
        if (favBusy) { sendResponse({ success: false, busy: true }); return false; }
        checkOne(String(req.id)).then((r) => applyResult(String(req.id), r)).then(() => sendResponse({ success: true }));
        return true;
    }
    return false;
});

ensureAlarm();
