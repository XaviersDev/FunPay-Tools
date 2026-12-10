// background/background.js - FunPay Tools 2.8

import './fpt_client_header.js'; // заголовок FunPay-Client для всех запросов к funpay.com
import './sales_db.js'; // FP Tools: IndexedDB-хранилище заказов (self.FPTSalesDB)
import './purchases_db.js'; // FP Tools: IndexedDB-хранилище покупок (self.FPTPurchasesDB)
import './finance_db.js'; // FP Tools: IndexedDB-хранилище финансов (self.FPTFinanceDB)
import './remote_icon.js'; // FP Tools: иконка расширения из репозитория FunPay-Tools
import './favorites.js'; // FP Tools: избранные лоты других продавцов и проверка их статуса
import { fetchAIResponse, fetchAILotGeneration, fetchAITranslation, fetchAIImageGeneration } from './ai.js';
import { BUMP_ALARM_NAME, startAutoBump, stopAutoBump, runScheduledBump, runBumpCycle, restoreBumpAlarm } from './autobump.js';
import { runAutoResponderCycle, resetAutoResponderState } from './autoresponder.js';
import { getOrders as apiGetOrders, orderStatusForStats, getAccount as apiGetAccount, accountBalanceText } from './funpay_api.js';
import { startEngine, stopEngine, onHeartbeat, onKeepalivePing, ENGINE_HEARTBEAT_ALARM } from './fpt_engine.js';
import { getFpAuth } from './fp_auth.js';
import { getChatBookmarks, eventsAvailable } from './chat_runner.js';
import { onOrderEvents, eventsFeedActive } from './events_feed.js';
import { handleOrderEvents } from './autoresponder.js';
import { orderTitle as apiOrderTitle } from './funpay_api.js';

// Лента событий: автоответы на заказы и автовыдача, уведомления о новых заказах в Telegram
onOrderEvents(handleOrderEvents);
onOrderEvents(async (uid, events) => {
    const paid = events.filter((e) => e.type === 'order.paid' && e.order.role === 'seller');
    if (!paid.length) return;
    const cfg = await tgGet();
    if (!cfg.enabled || !cfg.notifyOrders || !cfg.token || !cfg.chatId) return;
    const map = await apiGetOrders(paid.map((e) => e.order.order_uid));
    const sign = { RUB: '₽', USD: '$', EUR: '€' };
    const orders = [...map.values()].filter((o) => o.role === 'seller').map((o) => ({
        id: o.order_uid,
        title: apiOrderTitle(o),
        buyer: (o.buyer && o.buyer.name) || '',
        price: `${o.amount} ${sign[o.currency] || o.currency || ''}`.trim(),
        link: `https://funpay.com/orders/${o.order_uid}/`,
    }));
    if (orders.length) await telegramNotifyNewOrders(orders, { fromEvents: true });
});

// Базы заказов (продажи, покупки, финансы) свои у каждого аккаунта: *_db.js спрашивают,
// какой аккаунт сейчас, и чья старая общая база (по заказам из неё через официальный API).
let _ordersDbUser = null;
self.fptCurrentUserId = async () => {
    try { const a = await getFpAuth(); if (a.userId) _ordersDbUser = String(a.userId); } catch (_) {}
    return _ordersDbUser;
};
self.fptOwnsOrders = async (ids) => {
    try { const m = await apiGetOrders(ids, { include: [], fresh: true }); return m.size > 0; }
    catch (_) { return null; }
};
import {
    TELEGRAM_ALARM, telegramInit, telegramSyncAlarm, telegramPollOnce,
    telegramValidateAndResolve, telegramNotifyNewMessages, telegramNotifyNewOrders, tgSendMessage, tgGet
} from './telegram.js';

// ─────────────────────────────────────────────────────────────────────────────
// FIX 2.8.1 - НАДЁЖНАЯ ОТПРАВКА КУКОВ.
// Браузер ИГНОРИРУЕТ заголовок Cookie, выставленный вручную в fetch() (forbidden
// header). Раньше многие запросы к funpay.com слали только ручной cookie и
// работали лишь у пользователей, чьи куки случайно подхватывались браузером -
// отсюда «у меня картинки/автоответы работают, а у людей нет».
// Оборачиваем глобальный fetch так, чтобы для ВСЕХ запросов к funpay.com по
// умолчанию подставлялись реальные куки активной сессии (credentials:'include').
// Прочие домены (api.telegram.org, *.workers.dev, CDN и т.д.) не затрагиваются.
// Совместимо с подменой golden_key в fptSnapshotForKey (она и так грузит главную
// с credentials:'include' из cookie-jar).
(function () {
    const _origFetch = self.fetch.bind(self);
    self.fetch = function (input, init) {
        try {
            const url = (typeof input === 'string') ? input
                      : (input && input.url) ? input.url : '';
            if (/^https:\/\/(?:[a-z0-9-]+\.)?funpay\.com\//i.test(url)) {
                init = init ? { ...init } : {};
                if (!init.credentials) init.credentials = 'include';
            }
        } catch (_) {}
        return _origFetch(input, init);
    };
})();

const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';

const _imgSendInFlight = new Map();
const _imgSendDone = new Map();
const DISCORD_LOG_ALARM_NAME = 'fpToolsDiscordCheck';
const AUTO_RESPONDER_ALARM_NAME = 'fpToolsAutoResponder';
let lastDiscordChatTag = null;   // версия списка чатов, уже разобранная Discord-циклом
const IMPORT_PROCESS_KEY = 'fpToolsLotImportProcess';
const RETRY_LIMIT = 5;
const RETRY_DELAY = 5000; // 5 секунд

// Защита от ПАРАЛЛЕЛЬНЫХ циклов сбора. Если открыть пару вкладок /orders/ или
// перезагрузить страницу, каждый запуск дёргал свой цикл — два цикла разом удваивают
// нагрузку. Эти флаги не дают запуститься второму циклу.
let _salesCycleRunning = false;
let _purchasesCycleRunning = false;
// "Обновить данные" стирает базу и собирает заново. Если в этот момент уже шёл сбор (например,
// автоматический при открытии статистики), он продолжал со своего места уже в пустую базу, и
// получалась только часть истории. Теперь сброс сначала останавливает идущий сбор.
let _salesAbort = false;
let _purchasesAbort = false;
async function stopCycle(isRunning, setAbort) {
    setAbort(true);
    const t0 = Date.now();
    while (isRunning() && Date.now() - t0 < 60000) await new Promise(r => setTimeout(r, 200));
    setAbort(false);
}
let _financeCycleRunning = false;

// fetch с повтором при сбоях FunPay: растущая пауза от 5 с со случайным разбросом.
// GET повторяется при 429 и 5xx. POST повторяется только после 429: такой запрос не выполнялся,
// а после 5xx и обрыва связи POST (например, создание лота) мог выполниться, и повтор дал бы дубль.
async function fptFetchResilient(url, options, { retries = 2, baseDelay = 5000 } = {}) {
    const isGet = !options || !options.method || String(options.method).toUpperCase() === 'GET';
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await fetch(url, options);
            if (res.status === 429 || (isGet && res.status >= 500)) {
                lastErr = new Error(`HTTP ${res.status}`);
                if (!isGet && attempt === retries) return res;
            } else {
                return res;
            }
        } catch (e) {
            lastErr = e;
            if (!isGet) throw e;
        }
        if (attempt < retries) {
            const d = baseDelay * Math.pow(2, attempt);
            await new Promise(r => setTimeout(r, d + Math.random() * d * 0.25));
        }
    }
    throw lastErr || new Error('fptFetchResilient: исчерпаны попытки');
}

// Создание лотов подряд (клонирование, копирование нескольких лотов) идёт с той же паузой, что импорт
let _lastOfferCreateAt = 0;
async function offerCreateGap() {
    const wait = _lastOfferCreateAt + IMPORT_GAP_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    _lastOfferCreateAt = Date.now();
}

// Темп запросов при сборе истории (продажи, покупки, финансы). Без пауз FunPay на ~20-й
// странице начинает отвечать 429, и сбор у продавцов с тысячами заказов обрывался.
// Первые 4 запроса сразу, дальше 1 запрос в 2 секунды. На 429 общий перерыв
// 5, 10, 15... до 30 секунд, и тот же запрос повторяется, а не бросается.
const _fptPace = { tokens: 4, at: Date.now(), until: 0, strikes: 0 };
async function fptPacedFetch(url, options, tries = 8) {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    let lastErr = null;
    for (let i = 0; i < tries; i++) {
        let left = _fptPace.until - Date.now();
        while (left > 0) { await wait(left); left = _fptPace.until - Date.now(); }
        const now = Date.now();
        _fptPace.tokens = Math.min(4, _fptPace.tokens + (now - _fptPace.at) / 2000);
        _fptPace.at = now;
        if (_fptPace.tokens < 1) {
            await wait(Math.ceil((1 - _fptPace.tokens) * 2000));
            _fptPace.tokens = 1;
            _fptPace.at = Date.now();
        }
        _fptPace.tokens -= 1;
        let res;
        try { res = await fetch(url, options); }
        catch (e) { lastErr = e; await wait(2000 * (i + 1)); continue; }
        if (res.status === 429) {
            _fptPace.strikes++;
            const pause = Math.min(30000, 5000 * _fptPace.strikes);
            _fptPace.until = Math.max(_fptPace.until, Date.now() + pause);
            console.log(`FP Tools: FunPay просит притормозить (429), пауза ${pause / 1000} с.`);
            lastErr = new Error('HTTP 429');
            continue;
        }
        _fptPace.strikes = 0;
        return res;
    }
    throw lastErr || new Error('FunPay не ответил');
}

// --- СБОР СТАТИСТИКИ ПРОДАЖ (IndexedDB) ---
// Данные хранятся в IndexedDB (self.FPTSalesDB), а не в chrome.storage.local,
// поэтому квота ~10 МБ больше не упирается на ~18800 заказах. Между страницами —
// небольшая вежливая пауза, чтобы FunPay не банил IP за флуд.
// Статусы уже сохранённых, но ещё не завершённых заказов (оплачен → закрыт/возврат)
// меняются ПОСЛЕ того, как заказ попал в базу. Инкрементальная догрузка их не видит,
// поэтому статистика «в ожидании/возвраты/заработано» со временем врала. Освежаем
// такие заказы через FunPay API (пачками по 10, самые новые первыми).
async function refreshOpenOrderStatuses(db, label, limit = 300) {
    try {
        const all = await db.getAllAsArray();
        const open = all.filter(o => o && o.orderStatus === 'paid')
            .sort((a, b) => (Number(b.orderDate) || 0) - (Number(a.orderDate) || 0))
            .slice(0, limit);
        if (!open.length) return 0;
        const fresh = await apiGetOrders(open.map(o => o.orderId), { include: [], fresh: true });
        const changed = [];
        for (const o of open) {
            const api = fresh.get(o.orderId);
            if (!api) continue;
            const st = orderStatusForStats(api);
            if (st !== o.orderStatus) changed.push({ ...o, orderStatus: st });
        }
        if (changed.length) await db.putOrders(changed);
        console.log(`FP Tools: ${label}: статусы незавершённых заказов проверены через FunPay API (${open.length}), обновлено ${changed.length}.`);
        return changed.length;
    } catch (e) {
        console.warn(`FP Tools: ${label}: не удалось освежить статусы через FunPay API:`, e && e.message);
        return 0;
    }
}

async function runSalesUpdateCycle() {
    if (_salesCycleRunning) { console.log("FP Tools: цикл продаж уже идёт — пропуск повторного запуска."); return; }
    _salesCycleRunning = true;
    console.log("FP Tools: Запуск полного цикла сбора статистики продаж...");
    try {
        await chrome.storage.local.set({ fpToolsSalesCollecting: true });
        // Однократно переносим старые данные из storage.local в IndexedDB
        // (и освобождаем квоту). Безопасно вызывать каждый раз — отработает один раз.
        await FPTSalesDB.migrateFromLocalStorage();

        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key) throw new Error("Не удалось получить golden_key для сбора статистики.");

        // Гарантируем свежую golden_seal ОДИН раз перед циклом: без неё FunPay отдаёт 428.
        try { await ensureGoldenSeal(); } catch (_) {}

        let firstOrderId = await FPTSalesDB.getMeta('firstOrderId');
        let lastOrderId = await FPTSalesDB.getMeta('lastOrderId');

        // Каждая страница: AJAX-POST, как кнопка "Показать ещё" на самом FunPay, с явно пустым фильтром.
        const fetchAndParseSales = async (continueToken = null) => {
            const url = 'https://funpay.com/orders/trade';
            const params = { id: '', buyer: '', state: '', game: '' };
            if (continueToken) params['continue'] = continueToken;
            const options = {
                method: 'POST',
                credentials: 'include',
                headers: { 'Accept': '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                body: new URLSearchParams(params)
            };
            // 428-aware: если FunPay всё же вернул 428 (устаревшая seal) — обновляем её и повторяем.
            let response;
            for (let attempt = 0; attempt < 5; attempt++) {
                response = await fptPacedFetch(url, options);
                if (response.status === 428) {
                    try { await refreshGoldenSealOnce(); } catch (_) {}
                    await new Promise(r => setTimeout(r, 300));
                    continue;
                }
                if (response.status === 429 || response.status >= 500) {
                    await new Promise(r => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 500));
                    continue;
                }
                break;
            }
            if (!response.ok) throw new Error(`Ошибка сети: ${response.status}`);
            const html = await response.text();
            return await parseHtmlViaOffscreen(html, 'parseSalesPage');
        };

        const commitMeta = async (firstId, lastId) => {
            if (firstId !== undefined) await FPTSalesDB.setMeta('firstOrderId', firstId);
            if (lastId !== undefined) await FPTSalesDB.setMeta('lastOrderId', lastId);
            const now = Date.now();
            await FPTSalesDB.setMeta('lastUpdate', now);
            // Маленькое зеркало для UI, который читает дату из storage.local — это байты, не мегабайты.
            await chrome.storage.local.set({ fpToolsSalesLastUpdate: now });
        };

        // --- Догрузка НОВЫХ заказов сверху (инкрементально) ---
        if (firstOrderId) {
            let continueToken = null;
            let newOrdersFoundInCycle = true;
            while (newOrdersFoundInCycle) {
                if (_salesAbort) break;
                const { nextOrderId, orders } = await fetchAndParseSales(continueToken);
                if (_salesAbort) break;
                if (!orders || orders.length === 0) break;

                const knownOrderIndex = orders.findIndex(o => o.orderId === firstOrderId);
                const newOrders = (knownOrderIndex !== -1) ? orders.slice(0, knownOrderIndex) : orders;

                if (newOrders.length > 0) {
                    await FPTSalesDB.putOrders(newOrders);
                    firstOrderId = newOrders[0].orderId;
                    await commitMeta(firstOrderId, undefined);
                    console.log(`FP Tools: Добавлено ${newOrders.length} новых заказов сверху.`);
                } else {
                    newOrdersFoundInCycle = false;
                }

                if (knownOrderIndex !== -1 || !nextOrderId) break;
                continueToken = nextOrderId;
            }
        }

        // --- Догрузка СТАРЫХ заказов вниз / первичная инициализация ---
        let continueToken = lastOrderId;
        let _emptyPages = 0;
        const MAX_EMPTY_PAGES = 5;
        const _seenTokens = new Set();
        if (lastOrderId) _seenTokens.add(lastOrderId);

        if (!firstOrderId) {
            const { nextOrderId, orders } = await fetchAndParseSales(null);
            if (orders && orders.length > 0) {
                await FPTSalesDB.putOrders(orders);
                firstOrderId = orders[0].orderId;
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(firstOrderId, lastOrderId);
                console.log(`FP Tools: Инициализация статистики с ${orders.length} заказами.`);
                continueToken = nextOrderId;
                if (!nextOrderId) await FPTSalesDB.setMeta('historyComplete', true);
            } else {
                continueToken = null;
            }
        }

        // Множество уже известных orderId грузим ОДИН раз в память (а не с диска
        // на каждой странице) — иначе на 65к заказов проверки тормозили бы.
        const _knownIds = new Set(Object.keys(await FPTSalesDB.getAllAsMap()));

        while (continueToken) {
            if (_salesAbort) { console.log("FP Tools: сбор продаж остановлен для пересборки."); break; }
            const { nextOrderId, orders } = await fetchAndParseSales(continueToken);
            if (_salesAbort) break;
            if (!orders || orders.length === 0) {
                console.log("FP Tools: Достигнут конец истории заказов.");
                await FPTSalesDB.setMeta('historyComplete', true);
                break;
            }

            // Какие из заказов на странице — новые для базы.
            let newOrdersOnPageCount = 0;
            const toPut = [];
            for (const order of orders) {
                if (!_knownIds.has(order.orderId)) { toPut.push(order); _knownIds.add(order.orderId); newOrdersOnPageCount++; }
            }

            if (newOrdersOnPageCount > 0) {
                await FPTSalesDB.putOrders(toPut);
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(undefined, lastOrderId);
                const total = await FPTSalesDB.count();
                console.log(`FP Tools: Добавлено ${newOrdersOnPageCount} старых заказов. Всего: ${total}.`);
                _emptyPages = 0;
            } else {
                _emptyPages++;
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(undefined, lastOrderId);
                console.log(`FP Tools: Страница без новых заказов (${_emptyPages}/${MAX_EMPTY_PAGES}).`);
                if (_emptyPages >= MAX_EMPTY_PAGES) {
                    console.log("FP Tools: Несколько страниц подряд без новых заказов - остановка.");
                    break;
                }
            }

            if (!nextOrderId) await FPTSalesDB.setMeta('historyComplete', true);
            if (!nextOrderId || nextOrderId === continueToken || _seenTokens.has(nextOrderId)) {
                console.log("FP Tools: continue-токен не меняется/повторяется - конец пагинации.");
                break;
            }
            _seenTokens.add(nextOrderId);
            if (_seenTokens.size > 5000) _seenTokens.clear();

            continueToken = nextOrderId;
        }

        if (!_salesAbort) await refreshOpenOrderStatuses(FPTSalesDB, 'Продажи');
    } catch (e) {
        console.error(`FP Tools: Ошибка в цикле сбора статистики: ${e.message}`);
    } finally {
        _salesCycleRunning = false;
        console.log("FP Tools: Сбор статистики продаж завершен.");
        // остановленный ради пересборки сбор не объявляет себя законченным: сразу начнётся новый
        if (!_salesAbort) await chrome.storage.local.set({
            fpToolsSalesLastUpdate: Date.now(),
            fpToolsSalesCollecting: false
        });
    }
}

async function runFinanceUpdateCycle() {
    if (_financeCycleRunning) { console.log("FP Tools: цикл финансов уже идёт — пропуск."); return; }
    _financeCycleRunning = true;
    console.log("FP Tools: Запуск сбора статистики финансов...");
    try {
        await chrome.storage.local.set({ fpToolsFinanceCollecting: true });
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key) throw new Error("Не удалось получить golden_key для сбора финансов.");
        const userId = auth.userId;
        try { await ensureGoldenSeal(); } catch (_) {}

        const fetchPage = async (continueToken) => {
            const url = 'https://funpay.com/users/transactions';
            const params = new URLSearchParams();
            if (userId) params.set('user_id', String(userId));
            params.set('filter', ''); // все операции
            if (continueToken) params.set('continue', continueToken);
            const options = {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest'
                },
                body: params
            };
            let response;
            for (let attempt = 0; attempt < 5; attempt++) {
                response = await fptPacedFetch(url, options);
                if (response.status === 428) {
                    try { await refreshGoldenSealOnce(); } catch (_) {}
                    await new Promise(r => setTimeout(r, 300));
                    continue;
                }
                if (response.status === 429 || response.status >= 500) {
                    await new Promise(r => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 500));
                    continue;
                }
                break;
            }
            if (!response.ok) throw new Error(`Ошибка сети (финансы): ${response.status}`);
            const html = await response.text();
            return await parseHtmlViaOffscreen(html, 'parseFinancePage');
        };

        // Финансовых операций немного — собираем целиком заново каждый раз.
        await FPTFinanceDB.clearAll();
        let continueToken = null;
        const seenIds = new Set();        // все id операций, что уже сохранили
        const seenTokens = new Set();     // continue-токены, что уже использовали
        let lastFirstId = null;           // id первой операции прошлой страницы (детект зацикливания)
        const MAX_PAGES = 600;            // жёсткий предохранитель

        for (let page = 0; page < MAX_PAGES; page++) {
            // защита от повторного использования того же токена (зацикливание)
            if (continueToken && seenTokens.has(continueToken)) {
                console.log("FP Tools: финансы — повтор continue-токена, останавливаемся.");
                break;
            }
            if (continueToken) seenTokens.add(continueToken);

            const { nextId, txns } = await fetchPage(continueToken);
            if (!txns || txns.length === 0) break;

            // оставляем только НОВЫЕ операции (которых ещё не видели)
            const fresh = txns.filter(t => t.id && !seenIds.has(t.id));
            for (const t of fresh) seenIds.add(t.id);

            if (fresh.length > 0) {
                await FPTFinanceDB.putOrders(fresh);
                await chrome.storage.local.set({ fpToolsFinanceCount: seenIds.size });
                const dts = txns.map(t => t.date).filter(Boolean);
                if (dts.length) {
                    const newest = new Date(Math.max(...dts)).toISOString().slice(0, 10);
                    const oldest = new Date(Math.min(...dts)).toISOString().slice(0, 10);
                    console.log(`FP Tools: финансы стр.${page + 1} — ${txns.length} операц. (новых ${fresh.length}), ${newest}…${oldest}, всего уникальных ${seenIds.size}`);
                }
            }

            // Если страница не принесла ни одной новой операции — дальше идти бессмысленно.
            if (fresh.length === 0) {
                console.log("FP Tools: финансы — страница без новых операций, конец.");
                break;
            }

            // Детект зацикливания по содержимому: та же «первая» операция, что и раньше.
            const firstId = txns[0].id;
            if (firstId && firstId === lastFirstId) {
                console.log("FP Tools: финансы — та же страница повторилась, конец.");
                break;
            }
            lastFirstId = firstId;

            // нет следующего токена ИЛИ он совпал с текущим → конец
            if (!nextId || nextId === continueToken) break;
            continueToken = nextId;
        }

        const total = seenIds.size;

        const now = Date.now();
        await FPTFinanceDB.setMeta('lastUpdate', now);
        await chrome.storage.local.set({ fpToolsFinanceLastUpdate: now });
        console.log(`FP Tools: Финансы собраны, операций: ${total}.`);
    } catch (e) {
        console.error(`FP Tools: Ошибка в цикле сбора финансов: ${e.message}`);
    } finally {
        _financeCycleRunning = false;
        await chrome.storage.local.set({
            fpToolsFinanceLastUpdate: Date.now(),
            fpToolsFinanceCollecting: false
        });
    }
}

async function runPurchasesUpdateCycle() {
    if (_purchasesCycleRunning) { console.log("FP Tools: цикл покупок уже идёт — пропуск."); return; }
    _purchasesCycleRunning = true;
    console.log("FP Tools: Запуск полного цикла сбора статистики покупок...");
    try {
        await chrome.storage.local.set({ fpToolsPurchasesCollecting: true });
        // Однократно переносим старые данные из storage.local в IndexedDB
        // (и освобождаем квоту). Безопасно вызывать каждый раз — отработает один раз.
        await FPTPurchasesDB.migrateFromLocalStorage();

        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key) throw new Error("Не удалось получить golden_key для сбора статистики.");

        try { await ensureGoldenSeal(); } catch (_) {}

        let firstOrderId = await FPTPurchasesDB.getMeta('firstOrderId');
        let lastOrderId = await FPTPurchasesDB.getMeta('lastOrderId');

        // так же, как у продаж: AJAX-POST с явно пустым фильтром на каждой странице
        const fetchAndParseSales = async (continueToken = null) => {
            const url = 'https://funpay.com/orders/';
            const params = { id: '', seller: '', state: '', game: '' };
            if (continueToken) params['continue'] = continueToken;
            const options = {
                method: 'POST',
                credentials: 'include',
                headers: { 'Accept': '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                body: new URLSearchParams(params)
            };
            let response;
            for (let attempt = 0; attempt < 5; attempt++) {
                response = await fptPacedFetch(url, options);
                if (response.status === 428) {
                    try { await refreshGoldenSealOnce(); } catch (_) {}
                    await new Promise(r => setTimeout(r, 300));
                    continue;
                }
                if (response.status === 429 || response.status >= 500) {
                    await new Promise(r => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 500));
                    continue;
                }
                break;
            }
            if (!response.ok) throw new Error(`Ошибка сети: ${response.status}`);
            const html = await response.text();
            return await parseHtmlViaOffscreen(html, 'parseSalesPage');
        };

        const commitMeta = async (firstId, lastId) => {
            if (firstId !== undefined) await FPTPurchasesDB.setMeta('firstOrderId', firstId);
            if (lastId !== undefined) await FPTPurchasesDB.setMeta('lastOrderId', lastId);
            const now = Date.now();
            await FPTPurchasesDB.setMeta('lastUpdate', now);
            // Маленькое зеркало для UI, который читает дату из storage.local — это байты, не мегабайты.
            await chrome.storage.local.set({ fpToolsPurchasesLastUpdate: now });
        };

        // --- Догрузка НОВЫХ покупок сверху (инкрементально) ---
        if (firstOrderId) {
            let continueToken = null;
            let newOrdersFoundInCycle = true;
            while (newOrdersFoundInCycle) {
                if (_purchasesAbort) break;
                const { nextOrderId, orders } = await fetchAndParseSales(continueToken);
                if (_purchasesAbort) break;
                if (!orders || orders.length === 0) break;

                const knownOrderIndex = orders.findIndex(o => o.orderId === firstOrderId);
                const newOrders = (knownOrderIndex !== -1) ? orders.slice(0, knownOrderIndex) : orders;

                if (newOrders.length > 0) {
                    await FPTPurchasesDB.putOrders(newOrders);
                    firstOrderId = newOrders[0].orderId;
                    await commitMeta(firstOrderId, undefined);
                    console.log(`FP Tools: Добавлено ${newOrders.length} новых покупок сверху.`);
                } else {
                    newOrdersFoundInCycle = false;
                }

                if (knownOrderIndex !== -1 || !nextOrderId) break;
                continueToken = nextOrderId;
            }
        }

        // --- Догрузка СТАРЫХ заказов вниз / первичная инициализация ---
        let continueToken = lastOrderId;
        let _emptyPages = 0;
        const MAX_EMPTY_PAGES = 5;
        const _seenTokens = new Set();
        if (lastOrderId) _seenTokens.add(lastOrderId);

        if (!firstOrderId) {
            const { nextOrderId, orders } = await fetchAndParseSales(null);
            if (orders && orders.length > 0) {
                await FPTPurchasesDB.putOrders(orders);
                firstOrderId = orders[0].orderId;
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(firstOrderId, lastOrderId);
                console.log(`FP Tools: Инициализация статистики с ${orders.length} заказами.`);
                continueToken = nextOrderId;
            } else {
                continueToken = null;
            }
        }

        // Множество уже известных orderId грузим ОДИН раз в память (а не с диска
        // на каждой странице) — иначе на 65к заказов проверки тормозили бы.
        const _knownIds = new Set(Object.keys(await FPTPurchasesDB.getAllAsMap()));

        while (continueToken) {
            if (_purchasesAbort) { console.log("FP Tools: сбор покупок остановлен для пересборки."); break; }
            const { nextOrderId, orders } = await fetchAndParseSales(continueToken);
            if (_purchasesAbort) break;
            if (!orders || orders.length === 0) {
                console.log("FP Tools: Достигнут конец истории заказов.");
                break;
            }

            // Какие из заказов на странице — новые для базы.
            let newOrdersOnPageCount = 0;
            const toPut = [];
            for (const order of orders) {
                if (!_knownIds.has(order.orderId)) { toPut.push(order); _knownIds.add(order.orderId); newOrdersOnPageCount++; }
            }

            if (newOrdersOnPageCount > 0) {
                await FPTPurchasesDB.putOrders(toPut);
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(undefined, lastOrderId);
                const total = await FPTPurchasesDB.count();
                console.log(`FP Tools: Добавлено ${newOrdersOnPageCount} старых покупок. Всего: ${total}.`);
                _emptyPages = 0;
            } else {
                _emptyPages++;
                lastOrderId = orders[orders.length - 1].orderId;
                await commitMeta(undefined, lastOrderId);
                console.log(`FP Tools: Страница без новых покупок (${_emptyPages}/${MAX_EMPTY_PAGES}).`);
                if (_emptyPages >= MAX_EMPTY_PAGES) {
                    console.log("FP Tools: Несколько страниц подряд без новых покупок - остановка.");
                    break;
                }
            }

            if (!nextOrderId || nextOrderId === continueToken || _seenTokens.has(nextOrderId)) {
                console.log("FP Tools: continue-токен не меняется/повторяется - конец пагинации.");
                break;
            }
            _seenTokens.add(nextOrderId);
            if (_seenTokens.size > 5000) _seenTokens.clear();

            continueToken = nextOrderId;
        }

        if (!_purchasesAbort) await refreshOpenOrderStatuses(FPTPurchasesDB, 'Покупки');
    } catch (e) {
        console.error(`FP Tools: Ошибка в цикле сбора статистики: ${e.message}`);
    } finally {
        _purchasesCycleRunning = false;
        console.log("FP Tools: Сбор статистики покупок завершен.");
        if (!_purchasesAbort) await chrome.storage.local.set({
            fpToolsPurchasesLastUpdate: Date.now(),
            fpToolsPurchasesCollecting: false
        });
    }
}



// --- НИЖЕ ИДЕТ ОСТАЛЬНОЙ КОД ФАЙЛА, ОН ОСТАЕТСЯ БЕЗ ИЗМЕНЕНИЙ ---

// --- НАДЁЖНАЯ ФУНКЦИЯ АУТЕНТИФИКАЦИИ ---
// 3.0: Upload an image to FunPay and send it to a chat via the runner - all in background.
// Ported from FP Tools (Account.upload_image + Account.send_image).
async function fetchFreshCsrf() {
    const a = await getFpAuth({ fresh: true });
    if (!a.csrf_token) throw new Error('csrf: нет данных аккаунта');
    return { csrf_token: a.csrf_token, userId: a.userId, username: a.username };
}

const GOLDEN_SEAL_ERROR = 'Сессия FunPay устарела (golden_seal). Обновите страницу funpay.com или перезайдите в аккаунт и повторите.';

async function checkGoldenSeal() {
    const seal = await chrome.cookies.get({ url: 'https://funpay.com', name: 'golden_seal' });
    if (!seal || !seal.value) return { present: false };
    const parts = seal.value.split('.');
    const exp = parts.length >= 4 ? parseInt(parts[3], 10) : 0;
    const valid = exp > Math.floor(Date.now() / 1000);
    return { present: true, expiresAt: exp, valid, value: seal.value };
}

let _sealRefreshInFlight = null;
async function refreshGoldenSealOnce() {
    if (_sealRefreshInFlight) return _sealRefreshInFlight;
    _sealRefreshInFlight = (async () => {
        try {
            await fetch('https://funpay.com/', { credentials: 'include', cache: 'no-store' });
        } catch (e) {
            console.warn('FP Tools: не удалось обновить golden_seal фоновым запросом:', e && e.message);
        } finally {
            await new Promise(r => setTimeout(r, 150));
        }
    })();
    try { await _sealRefreshInFlight; }
    finally { _sealRefreshInFlight = null; }
}

async function ensureGoldenSeal() {
    let seal = await checkGoldenSeal();
    if (!seal.present || !seal.valid) {
        await refreshGoldenSealOnce();
        seal = await checkGoldenSeal();
    }
    return seal;
}

async function fptFetchWithSeal(url, options = {}) {
    const seal = await ensureGoldenSeal();

    const opts = { ...options, credentials: 'include' };
    if (opts.headers) {
        const h = { ...opts.headers };
        for (const k of Object.keys(h)) {
            if (k.toLowerCase() === 'cookie') delete h[k];
        }
        opts.headers = h;
    }

    let response = await fetch(url, opts);

    // повтор только когда сервер отказал в доступе (400/401/403): запрос не выполнялся.
    // После 5xx и обрыва POST мог выполниться, и повтор прислал бы дубль.
    if (!seal.valid && [400, 401, 403].includes(response.status)) {
        await refreshGoldenSealOnce();
        response = await fetch(url, opts);
    }

    return { response, seal };
}

async function sendChatImageInBackground(chatId, dataUrl, chatName) {
    const blob = await (await fetch(dataUrl)).blob();

    await ensureOffscreenDocument();

    let stage = 'upload';
    async function attempt(force) {
        stage = 'upload';
        const auth = await getAuthDetailsForBackground(force);
        if (!auth.golden_key || !auth.csrf_token) {
            throw new Error('Нет авторизации для отправки изображения.');
        }

        // golden_seal (если она есть) браузер приложит сам через credentials:'include'.
        // Никаких блокирующих проверок/до-запросов ПЕРЕД загрузкой не делаем — это и
        // ломало отправку. При повторе (force) один раз best-effort обновим seal ниже.
        if (force) {
            try { await refreshGoldenSealOnce(); } catch (_) {}
        }

        const fd = new FormData();
        fd.append('file', new File([blob], 'image.png', { type: blob.type || 'image/png' }));
        fd.append('file_id', '0');
        // ВАЖНО: без keepalive. keepalive:true отклоняет запросы с телом > 64 КБ,
        // а картинка всегда больше — из-за этого загрузка падала с "Failed to fetch".
        const upRes = await fetchWithTimeout('https://funpay.com/file/addChatImage', {
            method: 'POST',
            credentials: 'include',
            headers: { 'x-requested-with': 'XMLHttpRequest' },
            body: fd
        }, 25000);
        if (upRes.status === 400) return { retry: true, where: 'upload' };
        if (!upRes.ok) throw new Error(`Загрузка изображения: HTTP ${upRes.status}`);
        const upJson = await upRes.json().catch(() => ({}));
        const fileId = upJson.fileId;
        if (!fileId) throw new Error('FunPay не вернул fileId: ' + (upJson.msg || 'неизвестная ошибка'));

        const request = { action: 'chat_message', data: { node: chatId, last_message: -1, content: '', image_id: fileId } };
        const payload = {
            objects: '[]',
            request: JSON.stringify(request),
            csrf_token: auth.csrf_token
        };
        stage = 'send';
        const sendRes = await fetchWithTimeout('https://funpay.com/runner/', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
            body: new URLSearchParams(payload)
        }, 25000);
        if (sendRes.status === 400) return { retry: true, where: 'runner' };
        // после 5xx картинка могла уйти: повторять нельзя, иначе покупатель получит две
        if (sendRes.status >= 500) throw new Error(`FunPay ответил ${sendRes.status}. Проверьте чат: картинка могла уйти, повторно не отправляю`);
        if (!sendRes.ok) throw new Error(`Отправка изображения: HTTP ${sendRes.status}`);
        const sendJson = await sendRes.json().catch(() => null);
        if (sendJson?.response?.url) throw new Error('Сессия FunPay недействительна, обновите страницу');
        const errMsg = sendJson?.error || sendJson?.response?.error;
        if (errMsg) {
            if (/csrf|обнов|refresh/i.test(String(errMsg))) return { retry: true, where: 'runner-err' };
            throw new Error(`FunPay runner: ${errMsg}`);
        }
        return { ok: true, fileId };
    }

    async function attemptSafe(force) {
        try {
            return await attempt(force);
        } catch (e) {
            const msg = String(e && e.message || e);
            if (e && (e.name === 'AbortError' || /aborted|timed out|Failed to fetch|network/i.test(msg))) {
                // обрыв на загрузке файла безопасно повторить, на отправке в чат - нет
                if (stage === 'send') throw new Error('Связь оборвалась при отправке. Проверьте чат: картинка могла уйти, повторно не отправляю');
                return { retry: true, where: 'network', networkErr: msg };
            }
            throw e;
        }
    }

    let res = await attemptSafe(false);
    if (res && res.retry) {
        console.warn(`FP Tools: повтор загрузки (причина: "${res.where}"${res.networkErr ? ' / ' + res.networkErr : ''}).`);
        await ensureOffscreenDocument();
        res = await attemptSafe(true);
        if (res && res.retry) {
            throw new Error(res.where === 'network'
                ? 'Не удалось отправить изображение: сеть или сессия FunPay. Обновите страницу и попробуйте снова.'
                : 'FunPay вернул 400 даже после обновления csrf.');
        }
    }
    return { fileId: res.fileId };
}

// Авторизация для фоновых задач: из вкладки FunPay или через account/get, без загрузки главной.
// force - FunPay отклонил csrf, нужен свежий.
async function getAuthDetailsForBackground(force) {
    return getFpAuth({ fresh: !!force });
}

// ── Telegram integration deps ─────────────────────────────────────────────────
// Получить последние заказы (детально) для уведомлений/команд.
// strict: при сбое вернуть null, а не [] (чтобы не отметить изменение обработанным)
async function tgFetchOrders(limit, strict = false) {
    const fail = strict ? null : [];
    try {
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key || auth.paused) return fail;
        // credentials:'include' заставляет браузер приложить настоящие cookie
        // активной сессии (ручной заголовок Cookie браузер игнорирует - forbidden header).
        const resp = await fetch('https://funpay.com/orders/trade', {
            credentials: 'include',
            cache: 'no-store'
        });
        if (!resp.ok) return fail;
        // Если нас разлогинило/редиректнуло на страницу входа - не считаем это заказами.
        if (/\/account\/(login|blocked)/.test(resp.url)) return fail;
        const html = await resp.text();
        const orders = await parseHtmlViaOffscreen(html, 'parseOrdersDetailed');
        if (!Array.isArray(orders)) return fail;
        return (limit && limit > 0) ? orders.slice(0, limit) : orders;
    } catch (e) {
        console.error('FP Tools: tgFetchOrders error:', e.message);
        return fail;
    }
}

// Получить базовую информацию профиля (имя, баланс).
async function tgFetchProfileInfo() {
    try {
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key) return null;
        let info = null;
        try { const acc = await apiGetAccount(); info = { username: acc.username, balance: accountBalanceText(acc) }; } catch (_) {}
        const orders = await tgFetchOrders(0);
        // "Активные" = заказы, требующие действия (оплачен/в работе), а не вся история.
        const activeStatuses = ['paid', 'active', 'pending', 'оплачен', 'в работе'];
        const activeCount = orders.filter(o => {
            const s = String(o.status || o.orderStatus || '').toLowerCase();
            if (!s) return false;
            return activeStatuses.some(a => s.includes(a));
        }).length;
        return {
            username: (info && info.username) || auth.username || '',
            balance: (info && info.balance) || '',
            activeOrders: activeCount
        };
    } catch (e) {
        return null;
    }
}

// Получить список чатов (для команды /chats) - переиспользуем runner как Discord.
async function tgFetchChatList() {
    try {
        const auth = await getAuthDetailsForBackground();
        if (auth.paused || !auth.golden_key || !auth.csrf_token || !auth.userId) return [];
        const snap = await getChatBookmarks(auth, { maxAgeMs: 25000 });
        if (!snap.html) return [];
        const chats = await parseHtmlViaOffscreen(snap.html, 'parseChatList');
        return Array.isArray(chats) ? chats : [];
    } catch (e) {
        return [];
    }
}

// Запустить поднятие лотов по команде /bump.
async function tgRunBump() {
    try {
        const res = await runBumpCycle();
        if (res && typeof res === 'object') {
            return { raised: res.raised || 0, errors: res.errors || 0, skipped: res.skipped || 0 };
        }
        return { raised: 0, errors: 0 };
    } catch (e) {
        return { raised: 0, errors: 1 };
    }
}

// Сводка продаж для команды /sales.
async function tgSalesSummary() {
    try {
        const all = await FPTSalesDB.getAllAsArray();
        if (!all.length) return null;
        const now = Date.now(), day = 864e5;
        const t0 = new Date(); const todayStart = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate()).getTime();
        const sym = { RUB: '₽', USD: '$', EUR: '€' };
        const bucket = (since) => {
            let count = 0; const rev = {};
            for (const o of all) {
                if (since && o.orderDate < since) continue;
                count++;
                if (o.orderStatus === 'closed' || o.orderStatus === 'paid') {
                    rev[o.currency] = (rev[o.currency] || 0) + (o.price || 0);
                }
            }
            const revStr = Object.entries(rev).map(([c, v]) => `${Math.round(v).toLocaleString('ru-RU')} ${sym[c] || c}`).join(' · ') || '0 ₽';
            return { count, revenue: revStr };
        };
        return {
            today: bucket(todayStart),
            week: bucket(now - 7 * day),
            month: bucket(now - 30 * day),
            all: bucket(null)
        };
    } catch (_) { return null; }
}

// Список лотов для команды /lots.
async function tgGetLots(limit) {
    try {
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key || !auth.userId) return [];
        const resp = await fetch(`https://funpay.com/users/${auth.userId}/`, { credentials: 'include', cache: 'no-store' });
        if (!resp.ok) return [];
        const html = await resp.text();
        const lots = await parseHtmlViaOffscreen(html, 'parseUserLotsList').catch(() => null);
        if (Array.isArray(lots)) return limit ? lots.slice(0, limit) : lots;
        return [];
    } catch (_) { return []; }
}

// Поддержать онлайн для команды /online.
async function tgKeepOnline() {
    try {
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key) return false;
        const resp = await fetch('https://funpay.com/', { credentials: 'include', cache: 'no-store' });
        return resp.ok;
    } catch (_) { return false; }
}

telegramInit({
    getOrders: tgFetchOrders,
    getProfileInfo: tgFetchProfileInfo,
    getChatList: tgFetchChatList,
    runBump: tgRunBump,
    getSalesSummary: tgSalesSummary,
    getLots: tgGetLots,
    keepOnline: tgKeepOnline
});

// Полный цикл Telegram: приём команд (getUpdates) + уведомления (сообщения/заказы).
let _tgOrdersSeen = null;   // версия счётчиков заказов, по которой уже проверили заказы
async function runTelegramCheckCycle() {
    const { fpToolsTelegram } = await chrome.storage.local.get('fpToolsTelegram');
    const cfg = fpToolsTelegram || {};
    if (!cfg.enabled || !cfg.token) return;

    // 1) команды из бота
    try { await telegramPollOnce(); } catch (e) { console.error('FP Tools: TG poll:', e.message); }

    // 2) уведомления о новых сообщениях (если Discord-цикл не активен, тянем сами)
    if (cfg.notifyMessages) {
        try {
            const { fpToolsDiscord } = await chrome.storage.local.get('fpToolsDiscord');
            const discordActive = fpToolsDiscord && fpToolsDiscord.enabled && fpToolsDiscord.webhookUrl;
            // Если Discord активен - он уже кормит Telegram внутри runDiscordCheckCycle.
            if (!discordActive) {
                const chats = await tgFetchChatList();
                if (chats.length) await telegramNotifyNewMessages(chats);
            }
        } catch (e) { console.error('FP Tools: TG msg notify:', e.message); }
    }

    // 3) уведомления о новых заказах: страницу заказов грузим, только когда в runner
    //    поменялись счётчики заказов (orders_counters), а не каждые 30 секунд
    if (cfg.notifyOrders) {
        try {
            const auth = await getAuthDetailsForBackground();
            if (!auth.paused && auth.csrf_token && auth.userId) {
                // опрос runner заодно запускает чтение ленты событий, которая и присылает новые заказы
                const snap = await getChatBookmarks(auth, { maxAgeMs: 25000 });
                const feedOn = eventsAvailable(auth.userId) && eventsFeedActive(auth.userId);
                const key = `${auth.userId}:${snap.countersVersion}`;
                if (feedOn) {
                    _tgOrdersSeen = key;
                } else if (snap.countersVersion && key !== _tgOrdersSeen) {
                    // изменение отмечаем обработанным только после успешной загрузки страницы
                    const orders = await tgFetchOrders(0, true);
                    if (orders) {
                        if (orders.length) await telegramNotifyNewOrders(orders);
                        _tgOrdersSeen = key;
                    }
                }
            }
        } catch (e) { console.error('FP Tools: TG order notify:', e.message); }
    }
}

// Функция для парсинга HTML через offscreen документ
async function parseHtmlViaOffscreen(html, action, extra = {}) {
    await ensureOffscreenDocument();

    return await chrome.runtime.sendMessage({
        target: 'offscreen',
        action: action,
        html: html,
        ...extra
    });
}

async function ensureOffscreenDocument() {
    try {
        const existingContexts = await chrome.runtime.getContexts({
            contextTypes: ['OFFSCREEN_DOCUMENT'],
            documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
        });
        if (existingContexts.length) return true;
        await chrome.offscreen.createDocument({
            url: OFFSCREEN_DOCUMENT_PATH,
            reasons: ['DOM_PARSER'],
            justification: 'Keepalive + parsing FunPay page HTML',
        });
        return true;
    } catch (e) {
        if (String(e && e.message || '').includes('Only a single offscreen')) return true;
        console.warn('FP Tools: не удалось создать offscreen-документ:', e && e.message);
        return false;
    }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function cloneBuildFieldsInternal(auth, nodeId, attributes, attributePairs) {
    if (!nodeId) throw new Error('Неизвестна подкатегория (node) лота.');
    
    // Язык разметки задаёт адрес (/en/...), если есть заголовок X-Requested-With. Язык аккаунта
    // через ?setlocale больше не переключаем: это меняло настройки пользователя на сайте.
    const editUrl = `https://funpay.com/en/lots/offerEdit?node=${nodeId}`;
    const { response: resp, seal } = await fptFetchWithSeal(editUrl, { headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    if (!resp.ok) {
        if (seal.present && !seal.valid) throw new Error(GOLDEN_SEAL_ERROR);
        throw new Error(`Не удалось открыть форму категории: ${resp.status}`);
    }
    const html = await resp.text();
    if (/account\/login|name="login"/i.test(html) && !/form-offer-editor/i.test(html)) {
        throw new Error(GOLDEN_SEAL_ERROR);
    }

    const fields = await parseHtmlViaOffscreen(html, 'solveCloneForm', { attributes: attributes || [], attributePairs: attributePairs || [] });
    if (!fields) throw new Error('Не удалось разобрать форму категории.');
    fields.node_id = String(nodeId);
    fields.offer_id = '0';
    return fields;
}

// 3.0: «чистая» цена продавца с учётом комиссии - повторяет Account.calc()+commission_coefficient.
// calc(price=100) возвращает методы оплаты с ценой ПОКУПАТЕЛЯ в разных валютах. Коэффициент =
// (минимальная цена покупателя в нужной валюте) / 100. Чистая цена = желаемая цена / коэффициент.
// Валюта берётся из списка лотов продавца (rub/usd/eur), как в get_coefficient(account_currency).
async function cloneCalcNetPrice(auth, nodeId, buyerPrice, currencyCode) {
    if (!buyerPrice || buyerPrice <= 0) return null;
    const headers = {
        'accept': '*/*',
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-requested-with': 'XMLHttpRequest',
        'Cookie': `golden_key=${auth.golden_key}`
    };
    const base = 100; // как в плагине
    const body = new URLSearchParams({ nodeId: String(nodeId), price: String(base) });
    const r = await fptFetchResilient('https://funpay.com/lots/calc', { method: 'POST', headers, body });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || j.error) return null;

    const want = (currencyCode || '').toLowerCase(); // 'rub' | 'usd' | 'eur' | ''

    // Собираем цены методов с их валютой (по unit или data-cy).
    let buyerForBase = Infinity;
    if (Array.isArray(j.methods)) {
        for (const m of j.methods) {
            const p = parseFloat(String(m.price).replace(/\s/g, '').replace(',', '.'));
            if (Number.isNaN(p)) continue;
            const unit = String(m.unit || '');
            let mcur = '';
            if (unit.includes('₽')) mcur = 'rub';
            else if (unit.includes('$')) mcur = 'usd';
            else if (unit.includes('€')) mcur = 'eur';
            // если знаем нужную валюту - берём только методы в ней; иначе минимум по всем
            if (want && mcur && mcur !== want) continue;
            buyerForBase = Math.min(buyerForBase, p);
        }
    }
    // если по нужной валюте ничего не нашли - пробуем minPrice
    if (!Number.isFinite(buyerForBase) && typeof j.minPrice === 'string') {
        const mp = parseFloat(j.minPrice.replace(/\s/g, '').replace(',', '.'));
        if (!Number.isNaN(mp)) buyerForBase = mp;
    }
    if (!Number.isFinite(buyerForBase) || buyerForBase <= 0) return null;

    const coeff = buyerForBase / base;     // commission_coefficient в нужной валюте
    if (coeff <= 0) return null;
    const net = buyerPrice / coeff;
    return Math.round(net * 100) / 100;
}

// --- СЕКЦИЯ РАБОТЫ С DISCORD ---
async function sendDiscordNotification(chat, settings) {
    let content = "";
    if (settings.pingEveryone) content += "@everyone ";
    if (settings.pingHere) content += "@here ";

    const payload = {
        content: content.trim(),
        embeds: [{
            author: {
                name: chat.chatName,
                url: `https://funpay.com/chat/?node=${chat.chatId}`,
                icon_url: chat.avatarUrl || 'https://funpay.com/img/layout/avatar.png'
            },
            description: chat.messageText.substring(0, 2000),
            color: 5814783,
            footer: {
                text: `FP Tools • ${new Date().toLocaleTimeString()}`
            }
        }]
    };

    try {
        const response = await fetch(settings.webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            console.error('FP Tools: Не удалось отправить сообщение в Discord, статус:', response.status);
        } else {
            console.log(`FP Tools: Уведомление о сообщении от ${chat.chatName} отправлено в Discord.`);
        }
    } catch (error) {
        console.error('FP Tools: Ошибка при отправке сообщения в Discord:', error);
    }
}

async function runDiscordCheckCycle() {
    const { fpToolsDiscord, fpToolsProcessedDiscordIds } = await chrome.storage.local.get(['fpToolsDiscord', 'fpToolsProcessedDiscordIds']);

    if (!fpToolsDiscord || !fpToolsDiscord.enabled || !fpToolsDiscord.webhookUrl) {
        chrome.alarms.clear(DISCORD_LOG_ALARM_NAME);
        return;
    }
    
    const processedDiscordMessageIds = new Set(fpToolsProcessedDiscordIds || []);

    try {
        const auth = await getAuthDetailsForBackground();
        if (!auth.golden_key || !auth.csrf_token || !auth.userId) throw new Error("Нет данных авторизации для Discord-цикла.");

        if (auth.paused) return;
        const snap = await getChatBookmarks(auth, { maxAgeMs: 25000 });
        if (!snap.html || snap.version === lastDiscordChatTag) return;

        const parsedChats = await parseHtmlViaOffscreen(snap.html, 'parseChatList');
        if (!Array.isArray(parsedChats)) return;
        const discordVersion = snap.version;

        // Telegram: уведомления о новых сообщениях (тот же источник, что и Discord).
        try { await telegramNotifyNewMessages(parsedChats); } catch (e) { console.error('FP Tools: TG notify msgs:', e.message); }

        // 3.0: stop Discord spam. Two fixes:
        //  (1) First-run seeding - if we've never recorded ids, just record current unread ids
        //      and DON'T notify (otherwise enabling Discord blasts every existing unread chat).
        //  (2) Only notify when the chat's last message is genuinely new inbound
        //      (nodeMsg > userMsg), not merely flagged unread.
        const { fpToolsDiscordSeeded } = await chrome.storage.local.get('fpToolsDiscordSeeded');
        const isFirstDiscordRun = !fpToolsDiscordSeeded;

        let newMessagesToSend = false;
        for (const chat of parsedChats) {
            const genuinelyNew = (chat.nodeMsg != null && chat.userMsg != null)
                ? (chat.nodeMsg > chat.userMsg)
                : chat.isUnread;
            if (!genuinelyNew) continue;
            if (processedDiscordMessageIds.has(chat.msgId)) continue;

            if (!isFirstDiscordRun) {
                await sendDiscordNotification(chat, fpToolsDiscord);
            }
            processedDiscordMessageIds.add(chat.msgId);
            newMessagesToSend = true;
        }

        if (newMessagesToSend || isFirstDiscordRun) {
            let idsToStore = Array.from(processedDiscordMessageIds);
            if (idsToStore.length > 200) {
                idsToStore = idsToStore.slice(-200);
            }
            await chrome.storage.local.set({ fpToolsProcessedDiscordIds: idsToStore, fpToolsDiscordSeeded: true });
        }
        lastDiscordChatTag = discordVersion;

    } catch (e) {
        console.error(`FP Tools: Ошибка в цикле проверки Discord: ${e.message}`);
    }
}


// --- ИМПОРТ ЛОТОВ ---
//
// Раньше весь импорт (все лоты целиком со всеми полями) хранился одним объектом: после каждого
// лота он заново записывался в хранилище и целиком рассылался во все вкладки, а меню
// перерисовывало список всех лотов. На тысячах лотов это и давало лаги.
// Теперь данные разделены:
//   fpToolsLotImportProcess - короткая сводка (состояние, позиция, токен, кэш форм);
//   fptImportLots           - сами лоты, пишутся один раз при старте, в памяти воркера кэшируются;
//   fptImportState          - статус каждого лота одной буквой (p в очереди, s создан, e ошибка, k пропущен),
//                             тексты ошибок и число попыток только у тех, у кого они есть;
//   fptImportLog            - журнал последних ответов FunPay (настоящий текст ответа).
// Во вкладки уходит только маленький пакет: счётчики, текущий лот и новая строка журнала.

const IMPORT_LOTS_KEY = 'fptImportLots';
const IMPORT_STATE_KEY = 'fptImportState';
const IMPORT_LOG_KEY = 'fptImportLog';
const IMPORT_LOG_MAX = 400;
const IMPORT_ALARM = 'fptLotImportNext';
const IMPORT_GAP_MS = 4000;          // пауза между созданием лотов
const IMPORT_GAP_MAX_MS = 15000;
const IMPORT_POSTPONE_MS = 24 * 3600 * 1000;
let importBusy = false;
let _impLots = null;                 // { id, list } - кэш лотов текущего импорта
let _impState = null;                // { id, codes: [], err: {}, tries: {} }
let _impLog = null;                  // { id, list }

function impCounts(codes) {
    const c = { ok: 0, err: 0, skip: 0, pending: 0 };
    for (const x of codes) {
        if (x === 's') c.ok++; else if (x === 'e') c.err++; else if (x === 'k') c.skip++; else c.pending++;
    }
    return c;
}

// старый формат (process.lots со всеми полями) переводим в новый один раз
async function impMigrate(meta) {
    if (!meta || !Array.isArray(meta.lots)) return meta;
    const id = meta.id || ('imp' + Date.now());
    const list = meta.lots.map((l) => ({ t: l.sourceTitle || '', c: l.sourceCategory || '', d: l.data || {} }));
    const codes = meta.lots.map((l) => l.status === 'success' ? 's' : l.status === 'error' ? 'e' : l.status === 'skipped' ? 'k' : 'p').join('');
    const err = {}, tries = {};
    meta.lots.forEach((l, i) => { if (l.error) err[i] = String(l.error); if (l.retries) tries[i] = l.retries; });
    const next = { v: 2, id, name: meta.name || 'Импорт', state: meta.state === 'postponed' ? 'postponed' : 'running',
        total: list.length, currentIndex: meta.currentIndex || 0, createdAt: Date.now(), gap: meta.gap, csrf: null, forms: {} };
    await chrome.storage.local.set({ [IMPORT_PROCESS_KEY]: next, [IMPORT_LOTS_KEY]: { id, list },
        [IMPORT_STATE_KEY]: { id, codes, err, tries }, [IMPORT_LOG_KEY]: { id, list: [] } });
    _impLots = { id, list }; _impState = { id, codes: codes.split(''), err, tries }; _impLog = { id, list: [] };
    return next;
}

async function impLoad() {
    let meta = (await chrome.storage.local.get(IMPORT_PROCESS_KEY))[IMPORT_PROCESS_KEY];
    if (!meta) return null;
    meta = await impMigrate(meta);
    if (!_impLots || _impLots.id !== meta.id) {
        const v = (await chrome.storage.local.get(IMPORT_LOTS_KEY))[IMPORT_LOTS_KEY];
        _impLots = v && v.id === meta.id ? v : { id: meta.id, list: [] };
    }
    if (!_impState || _impState.id !== meta.id) {
        const v = (await chrome.storage.local.get(IMPORT_STATE_KEY))[IMPORT_STATE_KEY];
        _impState = v && v.id === meta.id
            ? { id: meta.id, codes: String(v.codes || '').split(''), err: v.err || {}, tries: v.tries || {}, verify: v.verify || {} }
            : { id: meta.id, codes: Array(meta.total).fill('p'), err: {}, tries: {} };
    }
    if (!_impLog || _impLog.id !== meta.id) {
        const v = (await chrome.storage.local.get(IMPORT_LOG_KEY))[IMPORT_LOG_KEY];
        _impLog = v && v.id === meta.id ? v : { id: meta.id, list: [] };
    }
    return meta;
}

async function impSave(meta, { lots = false } = {}) {
    const o = { [IMPORT_PROCESS_KEY]: meta,
        [IMPORT_STATE_KEY]: { id: meta.id, codes: _impState.codes.join(''), err: _impState.err, tries: _impState.tries, verify: _impState.verify || {} },
        [IMPORT_LOG_KEY]: _impLog };
    if (lots) o[IMPORT_LOTS_KEY] = _impLots;
    await chrome.storage.local.set(o);
}

async function impClear() {
    _impLots = _impState = _impLog = null;
    try { await chrome.alarms.clear(IMPORT_ALARM); } catch (_) {}
    await chrome.storage.local.remove([IMPORT_PROCESS_KEY, IMPORT_LOTS_KEY, IMPORT_STATE_KEY, IMPORT_LOG_KEY]);
}

function impLogAdd(entry) {
    const e = { t: Date.now(), ...entry };
    _impLog.list.push(e);
    if (_impLog.list.length > IMPORT_LOG_MAX) _impLog.list.splice(0, _impLog.list.length - IMPORT_LOG_MAX);
    return e;
}

function impSummary(meta, extra = {}) {
    const lots = (_impLots && _impLots.list) || [];
    const i = meta.currentIndex;
    const cur = lots[i] ? { i, title: lots[i].t, code: _impState.codes[i], error: _impState.err[i] || null, tries: _impState.tries[i] || 0 } : null;
    return { id: meta.id, name: meta.name, state: meta.state, total: meta.total, currentIndex: i, nextAt: meta.nextAt || 0,
        gap: meta.gap || IMPORT_GAP_MS, counts: impCounts(_impState.codes), current: cur, ...extra };
}

async function sendImportProgressUpdate(data) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: "https://funpay.com/*" }); } catch (_) {}
    tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, { action: 'lotImportProgressUpdate', data }).catch(() => {});
    });
}

// короткие паузы ждём здесь, длинные через будильник: воркер может уснуть
function scheduleLotImport(ms) {
    if (ms <= 20000) setTimeout(processNextLotImport, ms);
    else chrome.alarms.create(IMPORT_ALARM, { when: Date.now() + ms });
}

function importFormBody(data, csrf) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(data || {})) {
        if (v === undefined || v === null) continue;
        if (Array.isArray(v)) body.set(k, k === 'fields[images]' ? v.join(',') : v.join('\n'));
        else if (typeof v === 'boolean') body.set(k, v ? 'on' : '');
        else body.set(k, String(v));
    }
    body.delete('location');
    body.delete('query');
    body.set('csrf_token', csrf);
    body.set('offer_id', '0');
    body.set('active', 'on');
    return body;
}

async function processNextLotImport() {
    if (importBusy) return;
    importBusy = true;
    let next = null;
    try {
        next = await importStep();
    } catch (e) {
        console.warn('FP Tools import step failed:', e);
        next = 30000;
    } finally {
        importBusy = false;
    }
    if (next != null) scheduleLotImport(next);
}

// один шаг импорта; возвращает, через сколько мс делать следующий (или null)
// Есть ли среди своих лотов раздела лот с таким названием. После ответа 5xx или обрыва связи
// на offerSave лот мог создаться, поэтому перед повтором смотрим список лотов.
// true - нашли, false - точно нет, null - проверить не удалось.
function impNorm(t) {
    return String(t || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
}
async function impVerifyCreated(node, title) {
    const want = impNorm(title);
    if (!want) return null;
    try {
        const r = await fetch(`https://funpay.com/lots/${encodeURIComponent(node)}/trade`, { credentials: 'include', cache: 'no-store' });
        if (!r.ok) return null;
        const html = await r.text();
        const re = /class="tc-desc-text"[^>]*>([\s\S]*?)<\/div>/g;
        let m;
        while ((m = re.exec(html))) if (impNorm(m[1]) === want) return true;
        return /tc-item|offer-list|showcase/.test(html) ? false : null;
    } catch (_) { return null; }
}

async function importStep() {
    const meta = await impLoad();
    if (!meta) return null;
    if (meta.state === 'paused') return null;
    if (meta.state === 'postponed') {
        if (!meta.nextAt || Date.now() < meta.nextAt) return meta.nextAt ? Math.max(60000, meta.nextAt - Date.now()) : null;
        meta.state = 'running';
        meta.nextAt = 0;
        const e = impLogAdd({ kind: 'info', msg: 'Прошли сутки, импорт продолжается.' });
        await impSave(meta);
        sendImportProgressUpdate(impSummary(meta, { log: e }));
    }

    const lots = _impLots.list;
    const codes = _impState.codes;
    while (meta.currentIndex < meta.total && (codes[meta.currentIndex] === 's' || codes[meta.currentIndex] === 'k' || codes[meta.currentIndex] === 'e')) {
        meta.currentIndex++;
    }
    if (meta.currentIndex >= meta.total) {
        const c = impCounts(codes);
        meta.state = 'finished';
        const e = impLogAdd({ kind: 'info', msg: `Импорт закончен: создано ${c.ok}, ошибок ${c.err}, пропущено ${c.skip}.` });
        await impSave(meta);
        sendImportProgressUpdate(impSummary(meta, { log: e, finished: true }));
        return null;
    }

    const i = meta.currentIndex;
    const lot = lots[i] || { t: '', d: {} };
    const title = lot.t || `Лот #${i + 1}`;
    const tries = _impState.tries;
    const err = _impState.err;
    const report = async (entry, opts = {}) => {
        const e = entry ? impLogAdd({ i, title, ...entry }) : null;
        await impSave(meta);
        sendImportProgressUpdate(impSummary(meta, { log: e, ...opts }));
    };

    if ((tries[i] || 0) >= RETRY_LIMIT && !(_impState.verify && _impState.verify[i])) {
        codes[i] = 'e';
        err[i] = err[i] || `Превышен лимит попыток (${RETRY_LIMIT}).`;
        meta.currentIndex++;
        await report({ kind: 'err', msg: err[i] });
        return 500;
    }
    if (!lot.d || !lot.d.node_id) {
        codes[i] = 'e';
        err[i] = 'В файле у лота нет раздела (node_id).';
        meta.currentIndex++;
        await report({ kind: 'err', msg: err[i] });
        return 500;
    }

    if (!meta.csrf) {
        const auth = await getAuthDetailsForBackground();
        if (!auth.csrf_token) {
            err[i] = 'Нет авторизации FunPay, повтор через минуту.';
            await report({ kind: 'wait', msg: err[i] });
            return 60000;
        }
        meta.csrf = auth.csrf_token;
    }

    const gap = Math.min(IMPORT_GAP_MAX_MS, Math.max(meta.gapBase || IMPORT_GAP_MS, meta.gap || IMPORT_GAP_MS));
    const node = String(lot.d.node_id);
    meta.forms = meta.forms || {};
    let tpl = meta.forms[node];
    if (!tpl || Date.now() - tpl.at > 10 * 60 * 1000) {
        try {
            const r = await fetch(`https://funpay.com/lots/offerEdit?node=${encodeURIComponent(node)}`, { credentials: 'include', cache: 'no-store' });
            if ([429, 502, 503, 504].includes(r.status)) {
                meta.busy = (meta.busy || 0) + 1;
                const wait = Math.min(300000, 30000 * meta.busy);
                err[i] = `FunPay ответил ${r.status} на форму раздела, жду ${Math.round(wait / 1000)} сек`;
                await report({ kind: 'wait', http: r.status, msg: err[i] });
                return wait;
            }
            const html = await r.text();
            const fields = /form-offer-editor/.test(html) ? await parseHtmlViaOffscreen(html, 'parseLotEditPage') : null;
            if (!fields) {
                const lead = (html.match(/<p class="lead">([\s\S]*?)<\/p>/) || [])[1];
                codes[i] = 'e';
                err[i] = lead ? lead.replace(/<[^>]+>/g, '').trim() : `Раздел ${node} недоступен для этого аккаунта.`;
                meta.currentIndex++;
                await report({ kind: 'err', http: r.status, msg: err[i] });
                return gap;
            }
            tpl = { at: Date.now(), fields };
            meta.forms[node] = tpl;
            if (fields.csrf_token) meta.csrf = fields.csrf_token;
        } catch (e) {
            tpl = null;
        }
    }
    const lotFields = tpl ? { ...tpl.fields, ...lot.d } : { ...lot.d };
    if (tpl && tpl.fields.form_created_at) lotFields.form_created_at = tpl.fields.form_created_at;
    lotFields.deleted = '';

    const verify = _impState.verify || (_impState.verify = {});
    if (verify[i]) {
        const found = await impVerifyCreated(node, lotFields['fields[summary][ru]'] || lot.t);
        if (found === true) {
            delete verify[i];
            codes[i] = 's';
            delete err[i];
            delete tries[i];
            meta.currentIndex++;
            await report({ kind: 'ok', msg: 'Лот уже был создан, повторно не отправляю' });
            return gap;
        }
        if (found === null) {
            meta.busy = (meta.busy || 0) + 1;
            const wait = Math.min(300000, 15000 * meta.busy);
            err[i] = `Не удалось проверить, создан ли лот, проверю снова через ${Math.round(wait / 1000)} сек`;
            await report({ kind: 'wait', msg: err[i] });
            return wait;
        }
        delete verify[i];
    }

    let response, result = null, text = '';
    try {
        ({ response } = await fptFetchWithSeal('https://funpay.com/lots/offerSave', {
            method: 'POST',
            headers: { 'Accept': '*/*', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: importFormBody(lotFields, meta.csrf)
        }));
        text = await response.text();
        try { result = JSON.parse(text); } catch (_) {}
    } catch (e) {
        // запрос мог дойти до FunPay: перед повтором проверим список лотов
        meta.busy = (meta.busy || 0) + 1;
        verify[i] = true;
        tries[i] = (tries[i] || 0) + 1;
        const wait = Math.min(300000, 15000 * meta.busy);
        err[i] = `Нет связи с FunPay (${e.message}), через ${Math.round(wait / 1000)} сек проверю, создан ли лот`;
        await report({ kind: 'wait', msg: err[i] });
        return wait;
    }
    const raw = text.length > 800 ? text.slice(0, 800) + '…' : text;

    // 429: запрос не выполнялся, повтор после паузы безопасен.
    // 5xx: лот мог создаться, поэтому перед повтором проверяем список лотов.
    if (response.status === 429 || response.status >= 500) {
        meta.busy = (meta.busy || 0) + 1;
        meta.gap = Math.min(IMPORT_GAP_MAX_MS, Math.round(gap * 1.5));
        const wait = Math.min(300000, 30000 * Math.pow(2, Math.min(meta.busy - 1, 3)));
        if (response.status >= 500) { verify[i] = true; tries[i] = (tries[i] || 0) + 1; }
        err[i] = response.status === 429
            ? `FunPay ответил 429, жду ${Math.round(wait / 1000)} сек`
            : `FunPay ответил ${response.status}, через ${Math.round(wait / 1000)} сек проверю, создан ли лот`;
        await report({ kind: 'wait', http: response.status, msg: err[i], raw: /<html/i.test(raw) ? '' : raw });
        return wait;
    }
    meta.busy = 0;

    if (response.status === 400 || response.status === 403 || /csrf/i.test(text.slice(0, 500))) {
        meta.csrf = null;
        delete meta.forms[node];
        tries[i] = (tries[i] || 0) + 1;
        err[i] = 'FunPay отклонил токен, обновляю авторизацию';
        await report({ kind: 'wait', http: response.status, msg: err[i], raw: /<html/i.test(raw) ? '' : raw });
        return 3000;
    }

    const fieldName = (k) => {
        const key = String(k || '').replace(/^fields\[/, '').replace(/\].*$/, '');
        return ({ summary: 'название', desc: 'описание', payment_msg: 'сообщение покупателю', price: 'цена',
                  amount: 'количество', secrets: 'товары автовыдачи', images: 'картинки' })[key] || key;
    };
    const errs = result && Array.isArray(result.errors)
        ? result.errors.map(e => Array.isArray(e) ? `${fieldName(e[0])}: ${e[1]}` : String(e)).filter(Boolean) : [];
    if (result && !result.error && !errs.length) {
        codes[i] = 's';
        delete err[i];
        delete tries[i];
        meta.currentIndex++;
        if (meta.gap && meta.gap > (meta.gapBase || IMPORT_GAP_MS)) meta.gap = Math.max(meta.gapBase || IMPORT_GAP_MS, Math.round(meta.gap * 0.9));
        await report({ kind: 'ok', http: response.status, msg: 'Лот создан', raw });
        return gap;
    }

    tries[i] = (tries[i] || 0) + 1;
    const msg = errs.join('; ') || (result && (result.msg || (typeof result.error === 'string' ? result.error : ''))) ||
        (result ? '' : `Непонятный ответ FunPay (${response.status})`);
    err[i] = msg || 'FunPay вернул ошибку без текста';
    if (tries[i] >= RETRY_LIMIT) {
        codes[i] = 'e';
        meta.currentIndex++;
        await report({ kind: 'err', http: response.status, msg: `${err[i]} (попыток: ${tries[i]})`, raw });
        return gap;
    }
    await report({ kind: 'retry', http: response.status, msg: `${err[i]} (попытка ${tries[i]} из ${RETRY_LIMIT})`, raw });
    return RETRY_DELAY + gap;
}

async function importStart(lots, name, gapSec) {
    await impClear();
    const id = 'imp' + Date.now();
    const list = lots.map((l) => ({ t: String(l.sourceTitle || ''), c: String(l.sourceCategory || ''), d: l.data || {} }));
    const base = Math.max(IMPORT_GAP_MS, Math.min(IMPORT_GAP_MAX_MS, (Number(gapSec) || 4) * 1000));
    const meta = { v: 2, id, name: name || `Импорт от ${new Date().toLocaleString()}`, state: 'running',
        total: list.length, currentIndex: 0, createdAt: Date.now(), gapBase: base, gap: base, csrf: null, forms: {} };
    _impLots = { id, list };
    _impState = { id, codes: Array(list.length).fill('p'), err: {}, tries: {}, verify: {} };
    _impLog = { id, list: [] };
    const e = impLogAdd({ kind: 'info', msg: `Импорт запущен: ${list.length} лотов, пауза между лотами ${Math.round(base / 1000)} сек.` });
    await impSave(meta, { lots: true });
    sendImportProgressUpdate(impSummary(meta, { log: e }));
    processNextLotImport();
}

async function importControl(cmd, arg) {
    const meta = await impLoad();
    if (!meta) return { success: false, error: 'Импорт не найден.' };
    let e = null;
    if (cmd === 'pause') {
        meta.state = 'paused';
        try { await chrome.alarms.clear(IMPORT_ALARM); } catch (_) {}
        e = impLogAdd({ kind: 'info', msg: 'Импорт на паузе.' });
    } else if (cmd === 'resume') {
        meta.state = 'running'; meta.nextAt = 0; meta.busy = 0;
        e = impLogAdd({ kind: 'info', msg: 'Импорт продолжается.' });
    } else if (cmd === 'retryErrors') {
        let n = 0, first = -1;
        _impState.codes.forEach((c, i) => { if (c === 'e') { _impState.codes[i] = 'p'; delete _impState.tries[i]; n++; if (first < 0) first = i; } });
        if (first >= 0 && first < meta.currentIndex) meta.currentIndex = first;
        if (meta.state === 'finished') meta.state = 'running';
        e = impLogAdd({ kind: 'info', msg: n ? `Лоты с ошибками (${n}) снова в очереди.` : 'Лотов с ошибками нет.' });
    } else if (cmd === 'postpone') {
        meta.state = 'postponed'; meta.nextAt = Date.now() + IMPORT_POSTPONE_MS;
        try { await chrome.alarms.clear(IMPORT_ALARM); } catch (_) {}
        chrome.alarms.create(IMPORT_ALARM, { when: meta.nextAt });
        e = impLogAdd({ kind: 'info', msg: 'Импорт отложен на 24 часа и продолжится сам.' });
    } else if (cmd === 'skip') {
        const i = Number(arg);
        if (!(i >= 0 && i < meta.total)) return { success: false, error: 'Лот не найден.' };
        _impState.codes[i] = 'k';
        e = impLogAdd({ kind: 'info', i, title: (_impLots.list[i] || {}).t, msg: 'Пропущен вручную.' });
    } else if (cmd === 'gap') {
        const base = Math.max(IMPORT_GAP_MS, Math.min(IMPORT_GAP_MAX_MS, (Number(arg) || 4) * 1000));
        meta.gapBase = base; meta.gap = Math.max(meta.gap || base, base);
        e = impLogAdd({ kind: 'info', msg: `Пауза между лотами: ${Math.round(base / 1000)} сек.` });
    }
    await impSave(meta);
    sendImportProgressUpdate(impSummary(meta, { log: e }));
    if (meta.state === 'running' && ['resume', 'retryErrors', 'skip'].includes(cmd)) processNextLotImport();
    return { success: true };
}

async function importFullState() {
    const meta = await impLoad();
    if (!meta) return null;
    return {
        ...impSummary(meta),
        titles: _impLots.list.map((l) => l.t),
        cats: _impLots.list.map((l) => l.c),
        codes: _impState.codes.join(''),
        err: _impState.err,
        log: _impLog.list,
    };
}

async function importRest(which) {
    const meta = await impLoad();
    if (!meta) return [];
    const want = which === 'errors' ? ['e'] : ['e', 'p'];
    return _impLots.list
        .map((l, i) => ({ l, c: _impState.codes[i] }))
        .filter((x) => want.includes(x.c))
        .map((x) => ({ sourceTitle: x.l.t, sourceCategory: x.l.c, data: x.l.d }));
}

// воркер перезапустился посреди импорта: продолжаем с того же места
(async () => {
    try {
        const meta = await impLoad();
        if (!meta) return;
        if (meta.state === 'postponed' && meta.nextAt) {
            if (!(await chrome.alarms.get(IMPORT_ALARM))) chrome.alarms.create(IMPORT_ALARM, { when: Math.max(Date.now() + 60000, meta.nextAt) });
            return;
        }
        if (meta.state !== 'running' || meta.currentIndex >= meta.total) return;
        if (!(await chrome.alarms.get(IMPORT_ALARM))) scheduleLotImport(5000);
    } catch (_) {}
})();

// --- КОНЕЦ ИМПОРТА ЛОТОВ ---

// =====================================================================
// Снимок аккаунта (аватар/баланс/непрочитанные) для вкладки мультиаккаунтов.
//
// Раньше для снимка ЧУЖОГО аккаунта временно подменялась живая кука golden_key:
// пока шёл запрос, все остальные запросы (открытые вкладки, автоответчик,
// автоподнятие) уходили под чужим аккаунтом, ответ FunPay перезаписывал
// PHPSESSID/golden_seal, а «возвращённая» кука теряла HttpOnly - сессии путались.
// Живая сессия теперь не подменяется никогда:
//   • текущий аккаунт - обычный запрос его же сессией;
//   • другой аккаунт - изолированный запрос: fetch с credentials:'omit' (браузер
//     не прикладывает и не сохраняет ни одной куки), а нужный golden_key
//     подставляет одноразовое session-правило declarativeNetRequest. Работает,
//     только если у сборки есть разрешение declarativeNetRequestWithHostAccess
//     (Firefox). Без него (Chrome) снимок другого аккаунта не делается: вкладка
//     «Аккаунты» показывает его последние значения до переключения на него.
// =====================================================================
let _fptSnapChain = Promise.resolve();
let _fptSnapRuleSeq = 0;

function fptCanIsolatedFetch() {
    return !!(chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateSessionRules);
}

async function fptIsolatedFetchHome(key, path = '/') {
    const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const url = `https://funpay.com${path}?fpt_snap=${nonce}`;
    const ruleId = 900000 + (++_fptSnapRuleSeq % 90000);
    await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
            id: ruleId,
            priority: 1,
            condition: { urlFilter: `|${url}|`, resourceTypes: ['xmlhttprequest'] },
            action: {
                type: 'modifyHeaders',
                requestHeaders: [{ header: 'cookie', operation: 'set', value: `golden_key=${key}` }],
                responseHeaders: [{ header: 'set-cookie', operation: 'remove' }]
            }
        }]
    });
    try {
        const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
        return await resp.text();
    } finally {
        try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }); } catch (_) {}
    }
}

function fptSnapshotForKey(key) {
    const run = async () => {
        let current = null;
        try { current = await chrome.cookies.get({ url: 'https://funpay.com', name: 'golden_key' }); } catch (_) {}
        const isCurrent = !!current && current.value === key;
        if (!isCurrent && !fptCanIsolatedFetch()) return null;
        try {
            // имя, аватар, баланс и блокировка - из FunPay API (GET /api/account/get);
            // главная страница нужна только для счётчика непрочитанных
            let acc = null;
            try {
                acc = isCurrent ? await apiGetAccount({ fresh: true }) : JSON.parse(await fptIsolatedFetchHome(key, '/api/account/get')).data;
            } catch (_) {}
            const html = isCurrent
                ? await (await fetch('https://funpay.com/', { credentials: 'include', cache: 'no-store' })).text()
                : await fptIsolatedFetchHome(key);
            const snap = (await parseHtmlViaOffscreen(html, 'parseAccountSnapshot')) || {};
            if (acc && acc.username) {
                snap.username = acc.username; snap.loggedIn = true;
                if (acc.avatar && acc.avatar.small_url) snap.avatar = acc.avatar.small_url;
                const bal = accountBalanceText(acc); if (bal) snap.balance = bal;
                snap.banned = !!acc.banned; snap.userId = acc.user_id;
            }
            return snap;
        } catch (e) {
            console.warn('FP Tools: снимок аккаунта не получен:', e && e.message);
            return null;
        }
    };
    const next = _fptSnapChain.then(run, run);
    _fptSnapChain = next.catch(() => {});
    return next;
}

// Сессионные куки FunPay. При смене аккаунта их нужно убрать ВСЕ: PHPSESSID и
// golden_seal привязаны к прежнему golden_key; FunPay выдаст новые на первом запросе.
const FUNPAY_SESSION_COOKIES = ['golden_key', 'PHPSESSID', 'golden_seal'];

async function fptRemoveFunPayCookies(names) {
    for (const name of names) {
        let list = [];
        try { list = await chrome.cookies.getAll({ name, domain: 'funpay.com' }); } catch (_) {}
        for (const c of list) {
            const host = String(c.domain || 'funpay.com').replace(/^\./, '');
            const details = { url: `https://${host}${c.path || '/'}`, name, storeId: c.storeId };
            if (c.partitionKey) details.partitionKey = c.partitionKey;
            try { await chrome.cookies.remove(details); } catch (_) {}
        }
    }
}

async function fptSetGoldenKeyCookie(key) {
    const base = {
        url: 'https://funpay.com/', name: 'golden_key', value: key, path: '/',
        secure: true, httpOnly: true, sameSite: 'lax',
        expirationDate: Math.floor(Date.now() / 1000) + (365 * 24 * 60 * 60)
    };
    let res = null;
    try { res = await chrome.cookies.set({ ...base, domain: '.funpay.com' }); } catch (_) {}
    if (!res) res = await chrome.cookies.set(base);
    return res;
}


// --- Главный обработчик сообщений ---
// Курсы валют для себестоимости (lot_profit.js): сколько единиц валюты за 1 USD, кэш на 6 часов.
async function fptGetRates() {
    const KEY = 'fptRatesCache';
    try {
        const c = (await chrome.storage.local.get(KEY))[KEY];
        if (c && Date.now() - c.t < 6 * 3600 * 1000) return c.rates;
    } catch (_) {}
    let rates = null;
    try {
        const r = await fetch('https://open.er-api.com/v6/latest/USD');
        const j = await r.json();
        if (j && j.rates && j.rates.RUB) rates = j.rates;
    } catch (_) {}
    if (!rates) {
        // запасной источник: ЦБ РФ (курсы к рублю)
        try {
            const r = await fetch('https://www.cbr-xml-daily.ru/daily_json.js');
            const j = await r.json();
            const usdRub = j.Valute.USD.Value / j.Valute.USD.Nominal;
            rates = { USD: 1, RUB: usdRub };
            for (const [code, v] of Object.entries(j.Valute)) rates[code] = usdRub / (v.Value / v.Nominal);
        } catch (_) {}
    }
    if (rates) { try { await chrome.storage.local.set({ [KEY]: { t: Date.now(), rates } }); } catch (_) {} }
    return rates;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request && request.action === 'fptGetRates') {
        fptGetRates().then((rates) => sendResponse({ rates })).catch(() => sendResponse({ rates: null }));
        return true;
    }
    // Поднять все лоты по кнопке с профиля
    if (request && request.action === 'fptRaiseAllNow') {
        runBumpCycle()
            .then(res => sendResponse({ ok: true, summary: res || {} }))
            .catch(e => sendResponse({ ok: false, error: e && e.message }));
        return true;
    }
    // 3.0: offscreen keepalive ping - receiving it resets the worker idle timer.
    if (request && request.target === 'background' && request.action === 'fptEngineKeepalive') {
        onKeepalivePing();
        sendResponse({ ok: true });
        return true;
    }
    // Relay parse requests from content scripts to the offscreen document
    if (request.target === 'offscreen') {
        parseHtmlViaOffscreen(request.html, request.action)
            .then(result => sendResponse(result))
            .catch(() => sendResponse(null));
        return true;
    }

    // 3.0: Background image send (ported from FP Tools upload_image + send_image).
    // Uploads the image to FunPay, then sends it via the runner with image_id - entirely
    // in the background, so it never touches the visible chat input.
    //
    if (request.action === 'fptSendImage') {
        (async () => {
            const sendId = request.sendId || (request.chatId + ':' + (request.dataUrl || '').slice(0, 64));
            try {
                if (_imgSendInFlight.has(sendId)) {
                    const result = await _imgSendInFlight.get(sendId);
                    sendResponse({ ok: true, result, deduped: true });
                    return;
                }
                const doneAt = _imgSendDone.get(sendId);
                if (doneAt && Date.now() - doneAt.ts < 60000) {
                    sendResponse({ ok: true, result: doneAt.result, deduped: true });
                    return;
                }
                const p = sendChatImageInBackground(request.chatId, request.dataUrl, request.chatName);
                _imgSendInFlight.set(sendId, p);
                let result;
                try { result = await p; }
                finally { _imgSendInFlight.delete(sendId); }
                _imgSendDone.set(sendId, { ts: Date.now(), result });
                if (_imgSendDone.size > 200) {
                    const cutoff = Date.now() - 60000;
                    for (const [k, v] of _imgSendDone) if (v.ts < cutoff) _imgSendDone.delete(k);
                }
                sendResponse({ ok: true, result });
            } catch (e) {
                _imgSendInFlight.delete(sendId);
                sendResponse({ ok: false, error: e.message });
            }
        })();
        return true;
    }

    // 3.0: send plain text to a chat in the background (used for ordered template parts).
    // Текст шаблона с картинкой раньше молча терялся: при устаревшем csrf FunPay отвечал 400,
    // картинка повторялась со свежей авторизацией и уходила, а текст нет. Теперь у текста
    // тот же повтор, что у картинки, и ошибка возвращается вызывающему.
    if (request.action === 'fptSendChatText') {
        (async () => {
            async function attempt(force) {
                const auth = await getAuthDetailsForBackground(force);
                if (!auth.golden_key || !auth.csrf_token) throw new Error('Нет авторизации.');
                if (force) { try { await refreshGoldenSealOnce(); } catch (_) {} }
                const payload = {
                    objects: '[]',
                    request: JSON.stringify({ action: 'chat_message', data: { node: request.chatId, last_message: -1, content: request.text } }),
                    csrf_token: auth.csrf_token
                };
                const res = await fetchWithTimeout('https://funpay.com/runner/', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
                    body: new URLSearchParams(payload)
                }, 25000);
                if (res.status === 400 || res.status === 428) return { retry: true };
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const json = await res.json().catch(() => null);
                const err = json?.error || json?.response?.error;
                if (err) {
                    if (/csrf|обнов|refresh/i.test(String(err))) return { retry: true };
                    throw new Error(String(err));
                }
                return { ok: true };
            }
            try {
                let r = await attempt(false);
                if (r.retry) r = await attempt(true);
                if (r.retry) throw new Error('FunPay не принял сообщение, обновите страницу');
                sendResponse({ ok: true });
            } catch (e) {
                sendResponse({ ok: false, error: e.message });
            }
        })();
        return true;
    }

    // RMTHUB PROXY (bypasses CORS - content scripts can't fetch cross-origin)
    if (request.action === 'rmthubFetch') {
        (async () => {
            const API = 'https://fptools-ai-server.vercel.app/api';
            try {
                const res = await fetch(`${API}/rmthub?username=${encodeURIComponent(request.username)}`);
                if (res.status === 404) { sendResponse({ ok: false, notFound: true }); return; }
                if (!res.ok) { sendResponse({ ok: false, status: res.status }); return; }
                const json = await res.json();
                if (json.error) { sendResponse({ ok: false, notFound: true }); return; }
                // Fetch avatar
                let avatar = 'https://funpay.com/img/layout/avatar.png';
                const uid = String(json.user?.id || '');
                if (uid) {
                    try {
                        const ar = await fetch(`${API}/avatar?user_id=${uid}`);
                        const aj = await ar.json();
                        if (aj.avatar && aj.avatar !== avatar) avatar = aj.avatar;
                    } catch (_) {}
                }
                sendResponse({ ok: true, data: json, avatar });
            } catch (e) {
                sendResponse({ ok: false, error: String(e) });
            }
        })();
        return true;
    }

    // Рамки и баннеры профиля (decor.json пишет воркер fpt-promo)
    if (request.action === 'fetchDecorAsset') {
        (async () => {
            const file = String(request.file || '');
            if (!/^(frames|banners)\/[a-z0-9_]+\.webp$/.test(file)) return sendResponse({ success: false });
            const sources = [
                `https://cdn.jsdelivr.net/gh/XaviersDev/FunPayTools-Site@main/decor/${file}`,
                `https://raw.githubusercontent.com/XaviersDev/FunPayTools-Site/main/decor/${file}`,
                `https://funpay.tools/decor/${file}`,
            ];
            for (const url of sources) {
                try {
                    const res = await fetch(url);
                    if (!res.ok) continue;
                    const buf = new Uint8Array(await res.arrayBuffer());
                    let bin = '';
                    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
                    return sendResponse({ success: true, data: 'data:image/webp;base64,' + btoa(bin) });
                } catch (_) {}
            }
            sendResponse({ success: false });
        })();
        return true;
    }
    // Каталог рамок и баннеров: новые появляются без обновления расширения
    if (request.action === 'fetchDecorCatalog') {
        (async () => {
            const bust = Date.now() + '_' + Math.random().toString(36).slice(2);
            const sources = [
                `https://raw.githubusercontent.com/XaviersDev/FunPayTools-Site/main/decor/catalog.json?t=${bust}`,
                `https://cdn.jsdelivr.net/gh/XaviersDev/FunPayTools-Site@main/decor/catalog.json?t=${bust}`,
            ];
            for (const url of sources) {
                try {
                    const res = await fetch(url, { cache: 'no-store' });
                    if (!res.ok) continue;
                    const data = await res.json();
                    if (data && typeof data === 'object' && Array.isArray(data.frames)) return sendResponse({ success: true, data });
                } catch (_) {}
            }
            sendResponse({ success: false });
        })();
        return true;
    }
    if (request.action === 'fetchDecor') {
        (async () => {
            const bust = Date.now() + '_' + Math.random().toString(36).slice(2);
            const sources = [
                `https://raw.githubusercontent.com/XaviersDev/FunPayTools-Site/main/decor.json?t=${bust}`,
                `https://cdn.jsdelivr.net/gh/XaviersDev/FunPayTools-Site@main/decor.json?t=${bust}`,
            ];
            for (const url of sources) {
                try {
                    const res = await fetch(url, { cache: 'no-store' });
                    if (!res.ok) continue;
                    const data = await res.json();
                    if (data && typeof data === 'object') return sendResponse({ success: true, data });
                } catch (_) {}
            }
            sendResponse({ success: false });
        })();
        return true;
    }
    if (request.action === 'fetchDonaters') {
        (async () => {
            // Уникальный bust на каждый запрос: пробивает и HTTP-кэш браузера,
            // и залипший edge-кэш jsdelivr по @main.
            const bust = Date.now() + '_' + Math.random().toString(36).slice(2);

            // Несколько источников по очереди. raw github отдаёт актуальное
            // сразу после коммита и не кэшируется как CDN, поэтому он первый.
            // Дальше - оба репозитория через оба способа, на всякий случай.
            const sources = [
                `https://raw.githubusercontent.com/XaviersDev/FunPayTools-Site/main/donaters.json?t=${bust}`,
                `https://raw.githubusercontent.com/XaviersDev/FunPay-Tools/main/donaters.json?t=${bust}`,
                `https://cdn.jsdelivr.net/gh/XaviersDev/FunPayTools-Site@main/donaters.json?t=${bust}`,
                `https://cdn.jsdelivr.net/gh/XaviersDev/FunPay-Tools@main/donaters.json?t=${bust}`
            ];

            const fetchOpts = {
                method: 'GET',
                cache: 'no-store',          // запрет HTTP-кэша браузера
                headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }
            };

            let lastErr = null;
            for (const url of sources) {
                try {
                    const res = await fetch(url, fetchOpts);
                    if (!res.ok) { lastErr = new Error(`HTTP ${res.status} @ ${url}`); continue; }
                    const json = await res.json();
                    // Принимаем только непустой объект - отсекаем битые/пустые ответы.
                    if (json && typeof json === 'object' && Object.keys(json).length > 0) {
                        sendResponse({ success: true, data: json });
                        return;
                    }
                    lastErr = new Error(`Empty/invalid JSON @ ${url}`);
                } catch (e) {
                    lastErr = e;
                }
            }
            sendResponse({ success: false, error: String(lastErr) });
        })();
        return true;
    }

    // AI HANDLERS
    if (request.action === "getAIProcessedText") {
        fetchAIResponse(request.text, request.context, request.myUsername, request.type).then(sendResponse);
        return true;
    }
    if (request.action === "generateAILot") {
        fetchAILotGeneration(request.data).then(sendResponse);
        return true;
    }
    if (request.action === "translateLotText") {
        fetchAITranslation(request.data).then(sendResponse);
        return true;
    }
    if (request.action === "getAIImageSettings") {
        fetchAIImageGeneration(request.prompt).then(sendResponse);
        return true;
    }

    // AUTOBUMP HANDLERS
    if (request.action === 'startAutoBump') {
        startAutoBump().then(() => sendResponse({ success: true }));
        return true;
    }
    if (request.action === 'stopAutoBump') {
        stopAutoBump().then(() => sendResponse({ success: true }));
        return true;
    }
    if (request.action === 'getUserCategories') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.userId) throw new Error("Не удалось получить ID пользователя.");
                const userUrl = `https://funpay.com/users/${auth.userId}/`;
                const userPageResponse = await fetch(userUrl, { headers: { 'Cookie': `golden_key=${auth.golden_key}` } });
                if (!userPageResponse.ok) throw new Error(`Ошибка сети: ${userPageResponse.status}`);
                const userPageHtml = await userPageResponse.text();
                const categories = await parseHtmlViaOffscreen(userPageHtml, 'parseUserCategories');
                sendResponse({success: true, data: categories});
            } catch (e) {
                console.error("Error in getUserCategories:", e);
                sendResponse({success: false, error: e.message}); 
            }
        })();
        return true;
    }
    
    // --- ИЗМЕНЕННЫЙ БЛОК: LOT IO HANDLERS ---
    if (request.action === 'getLotForExport') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                const editUrl = `https://funpay.com/lots/offerEdit?node=${request.nodeId}&offer=${request.offerId}`;
                const { response, seal } = await fptFetchWithSeal(editUrl, {});
                if (!response.ok) {
                    if (seal.present && !seal.valid) throw new Error(GOLDEN_SEAL_ERROR);
                    throw new Error(`Network Error: ${response.status}`);
                }
                const html = await response.text();
                if (/account\/login|name="login"/i.test(html) && !/form-offer-editor/i.test(html)) {
                    throw new Error(GOLDEN_SEAL_ERROR);
                }
                const data = await parseHtmlViaOffscreen(html, 'parseLotEditPage');
                sendResponse({ success: true, data: data });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // FIX 2.9.1: импорт СВОИХ лотов. Раньше превью своих лотов шло через cloneGetSource,
    // который читает ПУБЛИЧНУЮ страницу (без payment_msg/secrets) и переключает локаль.
    // Здесь читаем форму offerEdit владельца НАПРЯМУЮ (одна загрузка, без смены локали) -
    // там есть ВСЁ: цена, сообщение покупателю (ru/en), товары автовыдачи, галка автовыдачи.
    if (request.action === 'getOwnLotFull') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.golden_key) throw new Error('Не авторизован (нет golden_key).');
                const offerId = request.offerId;
                if (!offerId) throw new Error('Не передан ID лота.');

                // node не обязателен: offerEdit?offer=ID сам отдаёт нужную форму
                const editUrl = request.nodeId
                    ? `https://funpay.com/lots/offerEdit?node=${request.nodeId}&offer=${offerId}`
                    : `https://funpay.com/lots/offerEdit?offer=${offerId}`;
                const { response: resp, seal } = await fptFetchWithSeal(editUrl, {});
                if (!resp.ok) {
                    if (seal.present && !seal.valid) throw new Error(GOLDEN_SEAL_ERROR);
                    throw new Error(`Ошибка загрузки лота: ${resp.status}`);
                }
                const html = await resp.text();
                if (/account\/login|name="login"/i.test(html) && !/form-offer-editor/i.test(html)) {
                    throw new Error(GOLDEN_SEAL_ERROR);
                }
                const data = await parseHtmlViaOffscreen(html, 'parseLotEditPage');
                if (!data) throw new Error('Не удалось разобрать форму лота.');

                // Формируем source для превью импорта из полного набора полей формы.
                const g = (k) => (data[k] != null ? data[k] : '');
                const source = {
                    isOwn: true,
                    offerId: String(offerId),
                    nodeId: data.node_id || request.nodeId || '',
                    summary_ru: g('fields[summary][ru]'),
                    summary_en: g('fields[summary][en]'),
                    desc_ru: g('fields[desc][ru]'),
                    desc_en: g('fields[desc][en]'),
                    payment_msg_ru: g('fields[payment_msg][ru]'),
                    payment_msg_en: g('fields[payment_msg][en]'),
                    rawPrice: g('price'),
                    amount: g('amount'),
                    secrets: g('secrets'),
                    autoDelivery: !!data.auto_delivery,
                    fullData: data    // полный набор для вставки/импорта без потерь
                };
                sendResponse({ success: true, source });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // =====================================================================================
    // 3.0 SERVER-SIDE LOT CLONING - фоновые обработчики
    // -------------------------------------------------------------------------------------
    // cloneGetSource:  читает публичную страницу чужого лота и (если найден node) сразу
    //                  строит черновик полей на основе НАШЕЙ пустой формы offerEdit?node=...
    // cloneCreateLot:  собирает финальный payload и постит lots/offerSave (offer_id=0).
    // =====================================================================================
    if (request.action === 'cloneGetSource') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.golden_key) throw new Error('Не авторизован (нет golden_key).');

                const offerId = request.offerId;
                if (!offerId) throw new Error('Не передан ID лота.');

                // Язык страницы задаёт адрес: без префикса русский, /en/ английский. С заголовком
                // X-Requested-With сайт не перенаправляет на язык аккаунта, и язык аккаунта не меняется.
                const ck = { 'X-Requested-With': 'XMLHttpRequest' };

                // 1) русская версия: названия и описания
                let ruResp;
                try {
                    ruResp = await fptFetchResilient(`https://funpay.com/lots/offer?id=${offerId}`, { headers: ck, credentials: 'include' });
                } catch (_) {
                    throw new Error('FunPay не отвечает (похоже, временные неполадки сайта — 502/таймаут). Попробуйте ещё раз через минуту.');
                }
                if (ruResp.status >= 500) throw new Error(`FunPay вернул ошибку сервера (${ruResp.status}) — это со стороны FunPay. Повторите позже.`);
                if (!ruResp.ok) throw new Error(`Ошибка загрузки лота: ${ruResp.status}`);
                const ruHtml = await ruResp.text();
                const ru = await parseHtmlViaOffscreen(ruHtml, 'parsePublicLotForClone');
                if (!ru) throw new Error('Не удалось разобрать страницу лота.');
                if (ru.notFound) throw new Error('Предложение не найдено.');

                let en = null;
                try {
                    // английская версия: атрибуты для формы
                    const enResp = await fetch(`https://funpay.com/en/lots/offer?id=${offerId}`, { headers: ck, credentials: 'include' });
                    if (enResp.ok) {
                        const enHtml = await enResp.text();
                        en = await parseHtmlViaOffscreen(enHtml, 'parsePublicLotForClone');
                        if (en && en.notFound) en = null;
                    }
                } catch (_) { /* en необязателен */ }

                // Цена.
                // 1) ЛУЧШИЙ источник: data-factors на странице покупки (цена продавца нетто).
                //    parsePublicLotForClone уже положил её в ru.price + ru.priceIsSellerNet.
                let rawPrice = '';
                let priceCurrency = '';
                let priceAlreadyNet = false;
                if (ru.price && ru.priceIsSellerNet) {
                    rawPrice = String(ru.price);
                    priceCurrency = ru.priceCurrencyHint || 'rub';
                    priceAlreadyNet = true;
                }

                // 2) Иначе — цена из списка лотов продавца (это цена ПОКУПАТЕЛЯ, нужен пересчёт).
                if (!rawPrice && ru.sellerId) {
                    try {
                        const upResp = await fetch(`https://funpay.com/users/${ru.sellerId}/`, { headers: ck, credentials: 'include' });
                        if (upResp.ok) {
                            const upHtml = await upResp.text();
                            const pr = await parseHtmlViaOffscreen(upHtml, 'parseSellerLotPrice', { offerId });
                            if (pr && pr.price) { rawPrice = pr.price; priceCurrency = pr.currency || ''; }
                        }
                    } catch (_) {}
                }

                // 3) FALLBACK для СВОИХ лотов: цена из формы offerEdit (input[name=price]) —
                //    это тоже цена продавца нетто. И заодно точный node_id формы.
                // форма редактирования открывается только у своих лотов: у чужого это лишний запрос
                if (ru.sellerId && auth.userId && String(ru.sellerId) === String(auth.userId)) {
                    try {
                        const edResp = await fptFetchResilient(
                            `https://funpay.com/lots/offerEdit?offer=${offerId}&location=offer`,
                            { headers: ck, credentials: 'include' });
                        if (edResp.ok) {
                            const edHtml = await edResp.text();
                            const pr = await parseHtmlViaOffscreen(edHtml, 'parseOfferEditPrice');
                            if (pr) {
                                if (!rawPrice && pr.price) { rawPrice = pr.price; priceCurrency = pr.currency || priceCurrency; priceAlreadyNet = true; }
                                if (pr.nodeId && /^\d+$/.test(pr.nodeId)) ru.nodeId = pr.nodeId;
                            }
                        }
                    } catch (_) {}
                }

                const source = {
                    ...ru,
                    summary_ru: ru.summary || '',
                    desc_ru: ru.description || '',
                    summary_en: (en && en.summary) || '',
                    desc_en: (en && en.description) || '',
                    enDiffers: !!((en && en.summary && en.summary !== ru.summary) || (en && en.description && en.description !== ru.description)),
                    rawPrice,
                    priceCurrency,
                    matchAttributes: Array.from(new Set([
                        ...((en && en.attributes) || []),
                        ...(ru.attributes || [])
                    ].map(a => String(a).toLowerCase()))),
                    // пары заголовок→значение для заполнения свободных текстовых полей
                    // (RU-пары приоритетнее: на RU-форме заголовки полей по-русски)
                    matchPairs: [
                        ...((ru && ru.attributePairs) || []),
                        ...((en && en.attributePairs) || [])
                    ]
                };

                let fields = null;
                let formError = null;
                if (source.nodeId && !source.isChips) {
                    try {
                        fields = await cloneBuildFieldsInternal(auth, source.nodeId, source.matchAttributes, source.matchPairs);

                        if (rawPrice) {
                            const rawNum = parseFloat(String(rawPrice).replace(',', '.'));
                            if (priceAlreadyNet) {
                                // цена уже нетто (продавца) — берём как есть
                                source.finalPrice = (!Number.isNaN(rawNum) && rawNum > 0) ? rawNum : null;
                            } else {
                                try {
                                    const net = await cloneCalcNetPrice(auth, source.nodeId, rawNum, priceCurrency);
                                    // если пересчёт дал мусор (<=0 или NaN) — используем исходную цену
                                    source.finalPrice = (net != null && !Number.isNaN(net) && net > 0) ? net : ((!Number.isNaN(rawNum) && rawNum > 0) ? rawNum : null);
                                } catch (_) {
                                    source.finalPrice = (!Number.isNaN(rawNum) && rawNum > 0) ? rawNum : null;
                                }
                            }
                        }
                    } catch (e) {
                        formError = e.message;
                    }
                }

                sendResponse({ success: true, source, fields, formError, csrf: auth.csrf_token });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }


    // FP Tools: построить форму создания лота из данных страницы КУПЛЕННОГО заказа.
    // На странице заказа нет offerId исходного лота, но есть nodeId (категория) и
    // тексты/автовыдача. Строим ту же форму категории, что и обычное клонирование,
    // и возвращаем { source, fields, csrf } в формате визарда openCloneWizard.
    if (request.action === 'orderBuildClone') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.golden_key) throw new Error('Не авторизован (golden_key).');
                const d = request.data || {};
                const nodeId = String(d.nodeId || '').trim();
                if (!nodeId || !/^\d+$/.test(nodeId)) throw new Error('Не удалось определить категорию (node) лота.');

                // строим пустую форму категории (с CSRF, обяз. полями и т.д.)
                const fields = await cloneBuildFieldsInternal(auth, nodeId, [], []);

                // секреты автовыдачи: кладём в форму + включаем авто-выдачу
                if (d.secrets) {
                    fields['secrets'] = d.secrets;
                    fields['auto_delivery'] = 'on';
                }

                const source = {
                    nodeId,
                    isChips: false,
                    summary_ru: d.summary_ru || '',
                    desc_ru: d.desc_ru || '',
                    summary_en: d.summary_en || '',
                    desc_en: d.desc_en || '',
                    enDiffers: !!((d.summary_en && d.summary_en !== d.summary_ru) || (d.desc_en && d.desc_en !== d.desc_ru)),
                    categoryName: d.categoryName || '',
                    sellerName: d.sellerName || '',
                    sellerId: d.sellerId || '',
                    images: [],
                    secrets: d.secrets || '',
                    rawPrice: d.rawPrice || null,
                    priceCurrency: d.priceCurrency || '',
                    finalPrice: null,
                    attributePairs: d.attributePairs || []
                };

                // цена: на странице заказа это цена ПОКУПАТЕЛЯ — пересчитаем в нетто продавца
                if (d.rawPrice) {
                    const rawNum = parseFloat(String(d.rawPrice).replace(',', '.'));
                    if (!Number.isNaN(rawNum) && rawNum > 0) {
                        try {
                            const net = await cloneCalcNetPrice(auth, nodeId, rawNum, d.priceCurrency);
                            source.finalPrice = (net != null && net > 0) ? net : rawNum;
                        } catch (_) { source.finalPrice = rawNum; }
                    }
                }

                sendResponse({ success: true, source, fields, csrf: auth.csrf_token });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    if (request.action === 'cloneUploadImages') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.golden_key) throw new Error('Не авторизован.');
                const urls = Array.isArray(request.urls) ? request.urls : [];
                if (!urls.length) { sendResponse({ success: true, ids: [] }); return; }

                const ids = [];
                const errors = [];
                for (const url of urls) {
                    try {
                        // 1) скачиваем картинку (публичный sfunpay.com)
                        const imgResp = await fetch(url, { headers: { 'Cookie': `golden_key=${auth.golden_key}` } });
                        if (!imgResp.ok) throw new Error(`download ${imgResp.status}`);
                        const blob = await imgResp.blob();

                        // 2) перезаливаем на FunPay как изображение лота - file/addOfferImage,
                        //    поля file + file_id=0, как в Account.upload_image(type_="offer").
                        const fd = new FormData();
                        const ext = (blob.type && blob.type.includes('png')) ? 'png' : 'jpg';
                        fd.append('file', blob, `image.${ext}`);
                        fd.append('file_id', '0');

                        const upResp = await fetch('https://funpay.com/file/addOfferImage', {
                            method: 'POST',
                            headers: {
                                'Accept': '*/*',
                                'X-Requested-With': 'XMLHttpRequest',
                                'Cookie': `golden_key=${auth.golden_key}`
                            },
                            body: fd
                        });
                        if (!upResp.ok) {
                            let m = `upload ${upResp.status}`;
                            try { const j = await upResp.json(); if (j.msg) m = j.msg; } catch (_) {}
                            throw new Error(m);
                        }
                        const j = await upResp.json();
                        const fileId = j && j.fileId;
                        if (!fileId) throw new Error('нет fileId в ответе');
                        ids.push(parseInt(fileId, 10));
                    } catch (e) {
                        errors.push(`${url}: ${e.message}`);
                    }
                }
                sendResponse({ success: true, ids, errors });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    if (request.action === 'cloneCreateLot') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.csrf_token) throw new Error('Нет CSRF-токена.');

                const payload = { ...(request.fields || {}) };
                payload.offer_id = '0';
                payload.csrf_token = auth.csrf_token;
                if (request.location) payload.location = request.location;

                const body = new URLSearchParams(payload);
                await offerCreateGap();
                // POST в EN-локали - ровно как в плагине: method("post", "lots/offerSave", ..., locale="en")
                let response;
                try {
                    response = await fptFetchResilient('https://funpay.com/en/lots/offerSave', {
                        method: 'POST',
                        headers: {
                            'X-Requested-With': 'XMLHttpRequest',
                            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                            'Accept': 'application/json, text/javascript, */*; q=0.01',
                            'Cookie': `golden_key=${auth.golden_key}`
                        },
                        body
                    });
                } catch (netErr) {
                    throw new Error('FunPay не отвечает (возможно, у сайта временные неполадки — 502/таймаут). Лот мог НЕ создаться. Подождите минуту и проверьте список лотов перед повторной попыткой.');
                }
                if (response.status >= 500) {
                    throw new Error(`FunPay вернул ошибку сервера (${response.status}). Это проблема на стороне FunPay, не расширения. Лот мог не создаться — проверьте список лотов перед повтором.`);
                }
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const rawText = await response.text();
                let result;
                try { result = JSON.parse(rawText); }
                catch { throw new Error('FunPay вернул не-JSON ответ (возможно, требуется повторный вход).'); }

                const hasError = result && (result.error === 1 || result.error === true ||
                    (result.errors && (Array.isArray(result.errors) ? result.errors.length : Object.keys(result.errors).length)));

                if (result && !hasError) {
                    // пробуем вытащить ID нового лота
                    let newId = null;
                    const txt = JSON.stringify(result);
                    let m = txt.match(/"offer_id"\s*:\s*"?(\d+)"?/) || txt.match(/id=(\d+)/);
                    if (m) newId = m[1];
                    if (!newId && result.url) {
                        const um = String(result.url).match(/id=(\d+)/);
                        if (um) newId = um[1];
                    }
                    sendResponse({ success: true, newId });
                } else {
                    let msg = result.msg || 'Ошибка сохранения лота';
                    if (result.errors) {
                        const parts = Array.isArray(result.errors)
                            ? result.errors.map(e => Array.isArray(e) ? e[1] : e)
                            : Object.values(result.errors);
                        if (parts.length) msg = parts.join('; ');
                    }
                    throw new Error(msg);
                }
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    if (request.action === 'cloneDeleteLot') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.csrf_token) throw new Error('Нет CSRF-токена.');
                if (!request.offerId) throw new Error('Не передан ID лота.');
                const body = new URLSearchParams({
                    offer_id: String(request.offerId),
                    deleted: '1',
                    csrf_token: auth.csrf_token
                });
                const { response, seal } = await fptFetchWithSeal('https://funpay.com/lots/offerSave', {
                    method: 'POST',
                    headers: {
                        'X-Requested-With': 'XMLHttpRequest',
                        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
                    },
                    body
                });
                if (!response.ok) {
                    if (seal.present && !seal.valid) throw new Error(GOLDEN_SEAL_ERROR);
                    throw new Error(`HTTP ${response.status}`);
                }
                sendResponse({ success: true });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // 2.9: Save/update a single lot (used by bulk editor)
    if (request.action === 'saveSingleLot') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                if (!auth.csrf_token) throw new Error('Нет CSRF токена');

                let payload = { ...request.data };

                // If the caller only sent a partial payload (e.g. the inline price editor
                // sends just { offer_id, price }), FunPay's offerSave would blank every
                // field that isn't present. Detect that and merge onto the full current
                // form so we only change what was intended.
                const looksPartial = !Object.keys(payload).some(k => k.startsWith('fields['));
                if (looksPartial && payload.offer_id && payload.offer_id !== '0') {
                    try {
                        let nodeId = request.nodeId || payload.node_id;
                        // node is needed for offerEdit; try to discover it if absent
                        const editUrl = nodeId
                            ? `https://funpay.com/lots/offerEdit?node=${nodeId}&offer=${payload.offer_id}`
                            : `https://funpay.com/lots/offerEdit?offer=${payload.offer_id}`;
                        const { response: r } = await fptFetchWithSeal(editUrl, {});
                        if (r.ok) {
                            const html = await r.text();
                            const full = await parseHtmlViaOffscreen(html, 'parseLotEditPage');
                            if (full && typeof full === 'object') {
                                payload = { ...full, ...payload }; // overrides win
                            }
                        }
                    } catch (mergeErr) {
                        // fall through with partial payload if the edit page can't be loaded
                        console.warn('saveSingleLot: could not merge full form:', mergeErr.message);
                    }
                }

                const formData = new URLSearchParams(payload);
                formData.set('csrf_token', auth.csrf_token);

                const { response, seal } = await fptFetchWithSeal('https://funpay.com/lots/offerSave', {
                    method: 'POST',
                    headers: {
                        'X-Requested-With': 'XMLHttpRequest',
                        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
                    },
                    body: formData
                });

                if (!response.ok) {
                    if (seal.present && !seal.valid) throw new Error(GOLDEN_SEAL_ERROR);
                    throw new Error(`HTTP ${response.status}`);
                }
                const result = await response.json();

                // FunPay returns { error: 0 } on success, or { error: 1, errors: {...} }
                // / { msg: "..." } on failure. The old check treated any non-true error as
                // success in some cases; now we explicitly require error to be falsy AND
                // surface field-level errors so the bulk editor can show why nothing changed.
                const hasError = result && (result.error === 1 || result.error === true ||
                    (result.errors && (Array.isArray(result.errors) ? result.errors.length : Object.keys(result.errors).length)));

                if (result && !hasError && (result.error === 0 || result.error === false || result.error === undefined)) {
                    sendResponse({ success: true });
                } else {
                    let msg = result.msg || 'Неизвестная ошибка API';
                    if (result.errors) {
                        const parts = Array.isArray(result.errors)
                            ? result.errors.map(e => Array.isArray(e) ? e[1] : e)
                            : Object.values(result.errors);
                        if (parts.length) msg = parts.join('; ');
                    }
                    throw new Error(msg);
                }
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // 2.9: Get unconfirmed (pending) balance
    if (request.action === 'getUnconfirmedBalance') {
        (async () => {
            try {
                const auth = await getAuthDetailsForBackground();
                const res = await fetch('https://funpay.com/orders/trade?status=paid', {
                    method: 'GET',
                    credentials: 'include',
                    headers: {
                        'Cookie': `golden_key=${auth.golden_key}`
                    }
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const html = await res.text();
                const data = await parseHtmlViaOffscreen(html, 'parseUnconfirmedBalance');
                sendResponse({ success: true, data });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    if (request.action === 'startLotImport') {
        importStart(request.lots || [], request.fileName, request.gapSec)
            .then(() => sendResponse({ success: true }))
            .catch((e) => sendResponse({ success: false, error: e.message }));
        return true;
    }
    if (request.action === 'getLotImportState') {
        importFullState().then((d) => sendResponse({ success: true, data: d })).catch((e) => sendResponse({ success: false, error: e.message }));
        return true;
    }
    if (request.action === 'getLotImportRest') {
        importRest(request.which).then((d) => sendResponse({ success: true, data: d })).catch((e) => sendResponse({ success: false, error: e.message }));
        return true;
    }
    const IMPORT_CMDS = { pauseLotImport: 'pause', resumeLotImport: 'resume', retryLotImportErrors: 'retryErrors',
        postponeLotImport: 'postpone', skipLotImportItem: 'skip', setLotImportGap: 'gap' };
    if (IMPORT_CMDS[request.action]) {
        importControl(IMPORT_CMDS[request.action], request.index != null ? request.index : request.gapSec)
            .then((r) => sendResponse(r)).catch((e) => sendResponse({ success: false, error: e.message }));
        return true;
    }
    if (request.action === 'cancelLotImport') {
        impClear().then(() => sendResponse({ success: true }));
        return true;
    }
    // --- КОНЕЦ ИЗМЕНЕННОГО БЛОКА ---

    // ACCOUNT & COOKIE HANDLERS
    if (request.action === 'getGoldenKey') {
        (async () => {
            const cookie = await chrome.cookies.get({ url: "https://funpay.com", name: "golden_key" });
            sendResponse({ success: !!cookie, key: cookie ? cookie.value : null });
        })();
        return true;
    }
    if (request.action === 'setGoldenKey') {
        (async () => {
            try {
                const key = String(request.key || '').trim();
                if (!/^[a-z0-9]{16,64}$/i.test(key)) throw new Error('Некорректный golden_key: ожидаются только латинские буквы и цифры.');
                await fptRemoveFunPayCookies(FUNPAY_SESSION_COOKIES);
                const setResult = await fptSetGoldenKeyCookie(key);
                if (!setResult) throw new Error('Не удалось записать куку аккаунта (cookies.set вернул null).');
                const tabId = sender.tab && sender.tab.id;
                if (tabId != null) chrome.tabs.reload(tabId);
                sendResponse({ success: true });
            } catch (e) {
                console.error('FP Tools: setGoldenKey error:', e);
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }
    if (request.action === 'getAccountSnapshot') {
        (async () => {
            try {
                const key = request.key;
                if (!key) { sendResponse({ ok: false, error: 'no key' }); return; }
                const snap = await fptSnapshotForKey(key);
                sendResponse({ ok: true, snapshot: snap || {} });
            } catch (e) {
                sendResponse({ ok: false, error: e.message });
            }
        })();
        return true;
    }

    // TELEGRAM HANDLERS
    if (request.action === 'telegramValidate') {
        (async () => {
            const res = await telegramValidateAndResolve(request.token);
            sendResponse(res);
        })();
        return true;
    }
    if (request.action === 'telegramTest') {
        (async () => {
            try {
                const r = await tgSendMessage('✅ FP Tools подключён к этому чату. Уведомления и управление работают.');
                sendResponse({ ok: !!(r && r.ok), error: r && r.description });
            } catch (e) {
                sendResponse({ ok: false, error: e.message });
            }
        })();
        return true;
    }

    if (request.action === 'deleteCookiesAndReload') {
        (async () => {
            const allCookies = await chrome.cookies.getAll({ url: "https://funpay.com" });
            for (const cookie of allCookies) {
                await chrome.cookies.remove({ url: "https://funpay.com", name: cookie.name, storeId: cookie.storeId });
            }
            chrome.tabs.reload(sender.tab.id);
        })();
        return true;
    }
    
    // SALES STATS HANDLERS
    // ── Итоги года: данные для карточек ──────────────────────────────────────
    // Перед подсчётом дотягиваем историю заказов тем же сбором, что и статистика,
    // чтобы итоги не посчитались по неполной базе.
    if (request.action === 'fptWrappedPrepare') {
        (async () => {
            try {
                // Долгий сбор не держим в одном сообщении: запускаем цикл и отвечаем pending, страница опрашивает.
                if (_salesCycleRunning) { sendResponse({ success: true, pending: true }); return; }
                if (request.kick) { runSalesUpdateCycle(); sendResponse({ success: true, pending: true }); return; }
                const all = await FPTSalesDB.getAllAsArray();
                const from = Date.UTC(2025, 0, 1) - 3 * 3600 * 1000;
                let oldest = Infinity;
                const orders = [];
                for (const o of all) {
                    if (!o) continue;
                    const d = Number(o.orderDate) || 0;
                    if (d && d < oldest) oldest = d;
                    if (d >= from) orders.push({ id: o.orderId, d, p: Number(o.price) || 0, c: o.currency, s: o.orderStatus, b: o.buyerId || 0, bn: o.buyerUsername || '', cat: o.subcategoryName || '' });
                }
                const historyComplete = !!(await FPTSalesDB.getMeta('historyComplete'));
                let account = null;
                try { account = await apiGetAccount({ fresh: true }); } catch (_) {}
                let rates = null;
                try { rates = await fptGetRates(); } catch (_) {}
                sendResponse({ success: true, orders, total: all.length, oldest: Number.isFinite(oldest) ? oldest : null, historyComplete, account: account ? { user_id: account.user_id, username: account.username, avatar: account.avatar, currency: account.currency } : null, rates });
            } catch (e) {
                sendResponse({ success: false, error: e && e.message });
            }
        })();
        return true;
    }
    if (request.action === 'fptImageData') {
        (async () => {
            try {
                const u = new URL(String(request.url || ''));
                if (u.protocol !== 'https:' || !/(^|\.)(funpay\.com|sfunpay\.com)$/.test(u.hostname)) throw new Error('host');
                const r = await fetch(u.href, { credentials: 'omit', cache: 'force-cache' });
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const buf = new Uint8Array(await r.arrayBuffer());
                if (buf.length > 3 * 1024 * 1024) throw new Error('too big');
                let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
                sendResponse({ success: true, dataUrl: `data:${r.headers.get('content-type') || 'image/jpeg'};base64,${btoa(bin)}` });
            } catch (e) {
                sendResponse({ success: false, error: e && e.message });
            }
        })();
        return true;
    }
    if (request.action === 'fptUserAvatar') {
        (async () => {
            try {
                const id = parseInt(request.userId, 10);
                if (!(id > 0)) throw new Error('id');
                const html = await (await fetch(`https://funpay.com/users/${id}/`, { credentials: 'include', cache: 'no-store' })).text();
                const m = html.match(/class="avatar-photo"[^>]*style="[^"]*url\(([^)]+)\)/) || html.match(/avatar-photo[^>]*url\(([^)]+)\)/);
                let url = m ? m[1].replace(/&#0?39;|&quot;/g, '').replace(/^\s*['"]?|['"]?\s*$/g, '') : '';
                if (url && url.startsWith('/')) url = 'https://funpay.com' + url;
                sendResponse({ success: true, url: /\/img\/layout\/avatar\.png/.test(url) ? '' : url });
            } catch (e) {
                sendResponse({ success: false, error: e && e.message });
            }
        })();
        return true;
    }
    if (request.action === 'getSalesOrders') {
        (async () => {
            try {
                await FPTSalesDB.migrateFromLocalStorage(); // на случай первого запуска
                const orders = await FPTSalesDB.getAllAsArray();
                sendResponse({ success: true, orders });
            } catch (e) {
                sendResponse({ success: false, error: e.message, orders: [] });
            }
        })();
        return true;
    }
    if (request.action === 'getSalesCount') {
        (async () => {
            try {
                await FPTSalesDB.migrateFromLocalStorage();
                const c = await FPTSalesDB.count();
                sendResponse({ success: true, count: c });
            } catch (e) {
                sendResponse({ success: false, error: e.message, count: 0 });
            }
        })();
        return true;
    }
    if (request.action === 'updateSales') {
        runSalesUpdateCycle().then(() => sendResponse({success: true})).catch(e => sendResponse({success: false, error: e.message}));
        return true;
    }
    if (request.action === 'resetSalesStorage') {
        (async () => {
            try {
                if (_salesCycleRunning) await stopCycle(() => _salesCycleRunning, (v) => { _salesAbort = v; });
                await FPTSalesDB.clearAll();
                await FPTSalesDB.setMeta('migratedFromLocal', true); // не тянуть старьё обратно
                await chrome.storage.local.remove([
                    'fpToolsSalesData', 'fpToolsFirstOrderId', 'fpToolsLastOrderId', 'fpToolsSalesLastUpdate'
                ]);
                sendResponse({ success: true });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // PURCHASES STATS HANDLERS (зеркало продаж, отдельная база покупок)
    if (request.action === 'getPurchaseOrders') {
        (async () => {
            try {
                const orders = await FPTPurchasesDB.getAllAsArray();
                sendResponse({ success: true, orders });
            } catch (e) {
                sendResponse({ success: false, error: e.message, orders: [] });
            }
        })();
        return true;
    }
    if (request.action === 'getPurchaseCount') {
        (async () => {
            try {
                const c = await FPTPurchasesDB.count();
                sendResponse({ success: true, count: c });
            } catch (e) {
                sendResponse({ success: false, error: e.message, count: 0 });
            }
        })();
        return true;
    }
    if (request.action === 'updatePurchases') {
        runPurchasesUpdateCycle().then(() => sendResponse({success: true})).catch(e => sendResponse({success: false, error: e.message}));
        return true;
    }
    if (request.action === 'resetPurchasesStorage') {
        (async () => {
            try {
                if (_purchasesCycleRunning) await stopCycle(() => _purchasesCycleRunning, (v) => { _purchasesAbort = v; });
                await FPTPurchasesDB.clearAll();
                await chrome.storage.local.remove(['fpToolsPurchasesLastUpdate']);
                sendResponse({ success: true });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }

    // FINANCE STATS HANDLERS (отдельная база финансов)
    if (request.action === 'getFinanceTxns') {
        (async () => {
            try {
                const txns = await FPTFinanceDB.getAllAsArray();
                sendResponse({ success: true, txns });
            } catch (e) {
                sendResponse({ success: false, error: e.message, txns: [] });
            }
        })();
        return true;
    }
    if (request.action === 'getFinanceCount') {
        (async () => {
            try {
                const c = await FPTFinanceDB.count();
                sendResponse({ success: true, count: c });
            } catch (e) {
                sendResponse({ success: false, error: e.message, count: 0 });
            }
        })();
        return true;
    }
    if (request.action === 'updateFinance') {
        runFinanceUpdateCycle().then(() => sendResponse({ success: true })).catch(e => sendResponse({ success: false, error: e.message }));
        return true;
    }
    if (request.action === 'resetFinanceStorage') {
        (async () => {
            try {
                await FPTFinanceDB.clearAll();
                await chrome.storage.local.remove(['fpToolsFinanceLastUpdate', 'fpToolsFinanceCount']);
                sendResponse({ success: true });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }



    // IMPORT & GLOBAL SEARCH HANDLERS
    if (request.action === 'parseUserLotsHtml') {
        parseHtmlViaOffscreen(String(request.html || ''), 'parseUserLotsList').then(sendResponse, () => sendResponse(null));
        return true;
    }
    if (request.action === 'getUserLotsList') {
        (async () => {
            try {
                const response = await fetch(`https://funpay.com/users/${request.userId}/`);
                const html = await response.text();
                const lots = await parseHtmlViaOffscreen(html, 'parseUserLotsList');
                sendResponse(lots);
            } catch (e) {
                sendResponse(null);
            }
        })();
        return true;
    }
    if (request.action === 'searchGames') {
        (async () => {
            try {
                const response = await fetch('https://funpay.com/games/promoFilter', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                    body: new URLSearchParams({ query: request.query })
                });
                const data = await response.json();
                const games = await parseHtmlViaOffscreen(data.html, 'parseGameSearchResults');
                sendResponse(games);
            } catch (e) {
                console.error("Error in searchGames:", e);
                sendResponse([]);
            }
        })();
        return true;
    }
    if (request.action === 'getCategoryList' || request.action === 'getLotList') {
        (async () => {
            try {
                const response = await fetch(request.url);
                const html = await response.text();
                const action = request.action === 'getCategoryList' ? 'parseCategoryPage' : 'parseLotListPage';
                const items = await parseHtmlViaOffscreen(html, action);
                sendResponse(items);
            } catch (e) {
                console.error(`Error in ${request.action}:`, e);
                sendResponse([]);
            }
        })();
        return true;
    }

    // ── Support / Tickets handlers ────────────────────────────────────────────
    if (request.action === 'supportGetTickets' || request.action === 'supportGetCategories' ||
        request.action === 'supportGetFields' || request.action === 'supportCreateTicket' ||
        request.action === 'getUnconfirmedOrders' || request.action === 'supportGetTicketDetails' ||
        request.action === 'supportAddComment' || request.action === 'supportCloseTicket') {
        (async () => {
            try {
                const gkCookie = await chrome.cookies.get({ url: 'https://funpay.com', name: 'golden_key' });
                const phpCookie = await chrome.cookies.get({ url: 'https://funpay.com', name: 'PHPSESSID' });
                if (!gkCookie) { sendResponse({ success: false, error: 'Не авторизован на FunPay' }); return; }
                const baseCookie = `golden_key=${gkCookie.value}${phpCookie ? '; PHPSESSID=' + phpCookie.value : ''}`;
                const supportBase = 'https://support.funpay.com';

                async function sfetch(url, opts = {}) {
                    // SSO: first go through funpay.com/support/sso to get support session cookies
                    const resp = await fetch(url, {
                        ...opts,
                        headers: { ...(opts.headers || {}), 'Cookie': baseCookie }
                    });
                    return resp;
                }

                async function sfetchSupport(url, opts = {}) {
                    // For support.funpay.com we need to do SSO first to get the session
                    const ssoResp = await fetch('https://funpay.com/support/sso?return_to=' + encodeURIComponent(url.replace(supportBase, '')), {
                        redirect: 'follow',
                        headers: { 'Cookie': baseCookie }
                    });
                    // The SSO sets a cookie on support.funpay.com - but we can't read cross-domain cookies
                    // Instead use the direct URL with the same golden_key (funpay SSO shares session)
                    const finalResp = await fetch(url, {
                        ...opts,
                        headers: { ...(opts.headers || {}), 'Cookie': baseCookie }
                    });
                    return finalResp;
                }

                if (request.action === 'getUnconfirmedOrders') {
                    // Раньше бралась только первая страница и все заказы подряд, без учёта возраста.
                    // Теперь: все страницы оплаченных заказов, только старше порога, сначала самые старые.
                    const ageMin = Math.max(1, parseInt(request.ageHours, 10) || 24) * 60;
                    const max = Math.min(20, Math.max(1, parseInt(request.maxOrders, 10) || 5));
                    const all = new Map();
                    let next = null;
                    for (let page = 0; page < 10; page++) {
                        const r = next
                            ? await sfetch('https://funpay.com/orders/trade', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                                body: new URLSearchParams({ state: 'paid', continue: next }).toString()
                            })
                            : await sfetch('https://funpay.com/orders/trade?state=paid');
                        if (!r.ok) break;
                        const res = await parseHtmlViaOffscreen(await r.text(), 'parseUnconfirmedOrders');
                        (res?.orders || []).forEach(o => { if (!all.has(o.id)) all.set(o.id, o); });
                        if (!res?.next || res.next === next) break;
                        next = res.next;
                        await new Promise(r => setTimeout(r, 400));
                    }
                    // FunPay запомнил фильтр "Оплачен": сбрасываем, иначе он мешает статистике и списку заказов
                    try { await sfetch('https://funpay.com/orders/trade?id=&buyer=&state=&game='); } catch (_) {}
                    const list = [...all.values()];
                    const old = list.filter(o => o.ageMin != null && o.ageMin >= ageMin).sort((a, b) => b.ageMin - a.ageMin);
                    sendResponse({
                        success: true,
                        orderIds: old.slice(0, max).map(o => o.id),
                        totalUnconfirmed: list.length,
                        olderCount: old.length
                    });
                    return;
                }

                if (request.action === 'supportGetTickets') {
                    // FIX 2.9.1: грузим заявки ДВУМЯ наборами - status=all И status=active,
                    // постранично, затем объединяем по id. Причина: в выдаче status=all
                    // FunPay может показывать открытые заявки не на первой странице
                    // (порядок last_answered), и при ранней остановке пагинации активная
                    // заявка терялась - фильтр "Актуальные" оказывался пустым. Отдельная
                    // загрузка status=active гарантирует, что все открытые заявки в кэше.
                    const all = [];
                    const seen = new Set();
                    const MAX_PAGES = 30;

                    const loadStatus = async (status) => {
                        for (let page = 1; page <= MAX_PAGES; page++) {
                            let pageTickets = null;
                            try {
                                const r = await sfetchSupport(`${supportBase}/tickets?status=${status}&order=last_answered&page=${page}`);
                                const html = await r.text();
                                pageTickets = await parseHtmlViaOffscreen(html, 'parseSupportTickets');
                            } catch (pageErr) {
                                if (page === 1 && status === 'all') throw pageErr;
                                break;
                            }
                            if (!pageTickets || !pageTickets.length) break;
                            let added = 0;
                            for (const t of pageTickets) {
                                if (t && t.id != null && !seen.has(t.id)) {
                                    seen.add(t.id);
                                    all.push(t);
                                    added++;
                                }
                            }
                            if (added === 0) break;
                        }
                    };

                    await loadStatus('all');
                    // активные догружаем отдельно (их обычно немного - 1-2 страницы)
                    try { await loadStatus('active'); } catch (_) {}

                    sendResponse({ success: true, tickets: all });
                    return;
                }

                if (request.action === 'supportGetCategories') {
                    const r = await sfetchSupport(`${supportBase}/tickets/new`);
                    const html = await r.text();
                    const categories = await parseHtmlViaOffscreen(html, 'parseSupportCategories');
                    sendResponse({ success: true, categories: categories || [] });
                    return;
                }

                if (request.action === 'supportGetFields') {
                    const r = await sfetchSupport(`${supportBase}/tickets/new/${request.categoryId}`);
                    const html = await r.text();
                    const fields = await parseHtmlViaOffscreen(html, 'parseSupportFields');
                    sendResponse({ success: true, fields: fields || [] });
                    return;
                }

                if (request.action === 'supportCreateTicket') {
                    const { categoryId, fieldValues, message } = request;
                    const formResp = await sfetchSupport(`${supportBase}/tickets/new/${categoryId}`);
                    const formHtml = await formResp.text();
                    const token = await parseHtmlViaOffscreen(formHtml, 'parseSupportFormToken');
                    if (!token) { sendResponse({ success: false, error: 'Не удалось получить токен формы (возможно, не авторизован в ТП)' }); return; }
                    const params = new URLSearchParams();
                    Object.entries(fieldValues || {}).forEach(([k, v]) => { if (v) params.set(k, v); });
                    if (message) params.set('ticket[comment][body_html]', `<p>${message}</p>`);
                    params.set('ticket[comment][attachments]', '');
                    params.set('ticket[_token]', token);
                    const createResp = await fetch(`${supportBase}/tickets/create/${categoryId}`, {
                        method: 'POST',
                        headers: { 'Cookie': baseCookie, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json', 'Referer': `${supportBase}/tickets/new/${categoryId}` },
                        body: params.toString()
                    });
                    const body = await createResp.text();
                    let ticketId = null;
                    try { ticketId = JSON.parse(body)?.action?.url?.split('/').pop(); } catch (_) {}
                    if (!createResp.ok && createResp.status >= 400) {
                        let errMsg = `Ошибка ${createResp.status}`;
                        try { errMsg = JSON.parse(body)?.error || errMsg; } catch (_) {}
                        sendResponse({ success: false, error: errMsg }); return;
                    }
                    sendResponse({ success: true, ticketId });
                    return;
                }


                if (request.action === 'supportGetTicketDetails') {
                    const r = await fetch(`${supportBase}/tickets/${request.ticketId}`, {
                        headers: { 'Cookie': baseCookie }
                    });
                    const html = await r.text();
                    const details = await parseHtmlViaOffscreen(html, 'parseTicketDetails');
                    sendResponse({ success: true, ...details });
                    return;
                }

                if (request.action === 'supportAddComment') {
                    const { ticketId, message, token } = request;
                    const params = new URLSearchParams();
                    params.set('add_comment[comment][body_html]', `<p>${message}</p>`);
                    params.set('add_comment[comment][attachments]', '');
                    params.set('add_comment[_token]', token);
                    const r = await fetch(`${supportBase}/tickets/${ticketId}/comments/create`, {
                        method: 'POST',
                        headers: { 'Cookie': baseCookie, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json', 'Referer': `${supportBase}/tickets/${ticketId}` },
                        body: params.toString()
                    });
                    if (!r.ok) {
                        let err = `Ошибка ${r.status}`;
                        try { const b = await r.text(); err = JSON.parse(b)?.error || err; } catch(_) {}
                        sendResponse({ success: false, error: err }); return;
                    }
                    sendResponse({ success: true });
                    return;
                }

                if (request.action === 'supportCloseTicket') {
                    const { ticketId } = request;
                    // Get token from ticket page
                    const pageResp = await fetch(`${supportBase}/tickets/${ticketId}`, {
                        headers: { 'Cookie': baseCookie }
                    });
                    const pageHtml = await pageResp.text();
                    // Parse token: try close_ticket[_token] input, fallback to data-app-config csrfToken
                    let token = null;
                    const tokenMatch = pageHtml.match(/name="close_ticket\[_token\]"[^>]*value="([^"]+)"/);
                    if (tokenMatch) token = tokenMatch[1];
                    if (!token) {
                        const cfgMatch = pageHtml.match(/data-app-config="([^"]+)"/);
                        if (cfgMatch) {
                            try { token = JSON.parse(cfgMatch[1].replace(/&quot;/g, '"'))?.csrfToken || null; } catch(_) {}
                        }
                    }
                    if (!token) { sendResponse({ success: false, error: 'Не удалось получить токен' }); return; }
                    const closeResp = await fetch(`${supportBase}/tickets/${ticketId}/close`, {
                        method: 'POST',
                        headers: { 'Cookie': baseCookie, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' },
                        body: new URLSearchParams({ csrf_token: token }).toString()
                    });
                    sendResponse({ success: closeResp.ok });
                    return;
                }

                sendResponse({ success: false, error: 'Unknown action' });
            } catch (e) {
                console.error('[FPTools Support]', e);
                sendResponse({ success: false, error: e.message });
            }
        })();
        return true;
    }
    return false;
});

// --- Обработчики будильников ---
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === BUMP_ALARM_NAME) {
        await runScheduledBump();
    }
    if (alarm.name === DISCORD_LOG_ALARM_NAME) {
        await runDiscordCheckCycle();
    }
    if (alarm.name === TELEGRAM_ALARM) {
        await runTelegramCheckCycle();
    }
    // <-- НОВЫЙ ОБРАБОТЧИК -->
    if (alarm.name === AUTO_RESPONDER_ALARM_NAME) {
        await runAutoResponderCycle();
    }
    // 3.0: engine heartbeat - resurrects the active polling loop after the worker is killed
    if (alarm.name === ENGINE_HEARTBEAT_ALARM) {
        await onHeartbeat();
    }
    if (alarm.name === IMPORT_ALARM) {
        processNextLotImport();
    }
    if (alarm.name === 'fpToolsAutoRestore') {
        // Проверку делает одна вкладка, а не все открытые сразу (каждая грузила бы профиль)
        const tabs = (await chrome.tabs.query({ url: "https://funpay.com/*" })).filter(t => !t.discarded);
        tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
        for (const tab of tabs) {
            try { await chrome.tabs.sendMessage(tab.id, { action: 'fpToolsCheckRestoreLots' }); break; }
            catch (_) {}
        }
    }
});

function setupInitialAlarms() {
    // FIX: раньше ключи автовосстановления не запрашивались, и будильник
    // fpToolsAutoRestore после перезапуска браузера не создавался никогда.
    chrome.storage.local.get(['autoBumpEnabled', 'fpToolsDiscord', 'fpToolsAutoReplies', 'fpToolsAutoRestoreEnabled', 'fpToolsAutoDisableEnabled'], (settings) => {
        if (settings.autoBumpEnabled) {
            restoreBumpAlarm();
        }
        // 3.0: Periodic lot restore/disable check (every 5 minutes)
        const AUTO_RESTORE_ALARM = 'fpToolsAutoRestore';
        if (settings.fpToolsAutoRestoreEnabled || settings.fpToolsAutoDisableEnabled) {
            chrome.alarms.create(AUTO_RESTORE_ALARM, {
                delayInMinutes: 1,
                periodInMinutes: 5
            });
        }

        if (settings.fpToolsDiscord && settings.fpToolsDiscord.enabled && settings.fpToolsDiscord.webhookUrl) {
            chrome.alarms.create(DISCORD_LOG_ALARM_NAME, {
                delayInMinutes: 1,
                periodInMinutes: 1
            });
            runDiscordCheckCycle();
        }
        // Telegram: запускаем опрос, если включён и есть токен.
        telegramSyncAlarm();
        // <-- НОВЫЙ БЛОК ДЛЯ АВТООТВЕТЧИКА -->
        const autoReplies = settings.fpToolsAutoReplies || {};
        const arAnyEnabled = autoReplies.greetingEnabled || autoReplies.keywordsEnabled ||
            autoReplies.autoReviewEnabled || autoReplies.bonusForReviewEnabled ||
            autoReplies.newOrderReplyEnabled || autoReplies.orderConfirmReplyEnabled ||
            autoReplies.autoDeliveryEnabled;
        if (arAnyEnabled) {
            // 3.0: start the MV3-safe active loop instead of the broken 0.25-min alarm.
            startEngine();
        }
    });
}

chrome.runtime.onStartup.addListener(setupInitialAlarms);

chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === 'install') {
        chrome.storage.local.set({ 
            autoBumpEnabled: false, 
            autoBumpCooldown: 245,
            showSalesStats: true,
            hideBalance: false,
            viewSellersPromo: true,
            enableCustomTheme: false,
            fpToolsDisabledFeatures: [],
            fpToolsDiscord: { enabled: false, webhookUrl: '', pingEveryone: false, pingHere: false }
        });
    }
    
    setupInitialAlarms();
});


chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes.fpToolsDiscord) {
        const newValue = changes.fpToolsDiscord.newValue;
        const isEnabled = newValue && newValue.enabled && newValue.webhookUrl;

        chrome.alarms.get(DISCORD_LOG_ALARM_NAME, (alarm) => {
            if (isEnabled && !alarm) {
                chrome.alarms.create(DISCORD_LOG_ALARM_NAME, { delayInMinutes: 1, periodInMinutes: 1 });
                runDiscordCheckCycle();
            } else if (!isEnabled && alarm) {
                chrome.alarms.clear(DISCORD_LOG_ALARM_NAME);
            }
        });
    }

    // Автовосстановление/автоотключение лотов: будильник раз в 5 минут.
    if (changes.fpToolsAutoRestoreEnabled || changes.fpToolsAutoDisableEnabled) {
        chrome.storage.local.get(['fpToolsAutoRestoreEnabled', 'fpToolsAutoDisableEnabled'], (s) => {
            if (s.fpToolsAutoRestoreEnabled || s.fpToolsAutoDisableEnabled) {
                chrome.alarms.get('fpToolsAutoRestore', (a) => {
                    if (!a) chrome.alarms.create('fpToolsAutoRestore', { delayInMinutes: 1, periodInMinutes: 5 });
                });
            } else {
                chrome.alarms.clear('fpToolsAutoRestore');
            }
        });
    }

    // Telegram: включение/выключение и смена токена → пересоздаём/убираем опрос.
    if (changes.fpToolsTelegram) {
        telegramSyncAlarm();
    }

    // <-- НОВЫЙ БЛОК ДЛЯ УПРАВЛЕНИЯ БУДИЛЬНИКОМ АВТООТВЕТЧИКА -->
    if (changes.fpToolsAutoReplies) {
        // Автоответчик сам пишет свои маркеры (lastSeenMsgIds и т.п.) в этот же ключ
        // каждый цикл. Реагируем только на смену «включён/выключен», иначе движок
        // перезапускался каждые 5 секунд, а при выключении reset писал в storage снова.
        const arOn = (x) => !!(x && (x.greetingEnabled || x.keywordsEnabled || x.autoReviewEnabled || x.bonusForReviewEnabled ||
            x.newOrderReplyEnabled || x.orderConfirmReplyEnabled || x.autoDeliveryEnabled));
        const isEnabled = arOn(changes.fpToolsAutoReplies.newValue);
        const wasEnabled = arOn(changes.fpToolsAutoReplies.oldValue);

        if (isEnabled === wasEnabled) {
            // не переключение - ничего не делаем
        } else if (isEnabled) {
            startEngine();
        } else {
            stopEngine();
            chrome.alarms.clear(AUTO_RESPONDER_ALARM_NAME);
            resetAutoResponderState();
        }
    }
    if (changes.autoBumpEnabled) {
        if (changes.autoBumpEnabled.newValue) {
            runScheduledBump();
        } else {
            chrome.alarms.clear(BUMP_ALARM_NAME);
        }
    }
});

chrome.runtime.onUpdateAvailable.addListener(function(details) {
    console.log("FP Tools: доступно обновление до версии " + details.version + ". применение...");
    chrome.runtime.reload();
});