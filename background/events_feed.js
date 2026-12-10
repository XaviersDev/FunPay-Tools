// background/events_feed.js - FunPay Tools: лента событий аккаунта (GET /api/events/get).
//
// Ленту читаем только когда runner вернул объект events с data: true (опрос в chat_runner.js),
// по таймеру не опрашиваем. Курсор хранится отдельно для каждого аккаунта и переживает перезапуск.
// Чтение одно за раз; тег events из того ответа runner передаётся дальше только после того,
// как все страницы прочитаны и обработаны. При ошибке пауза растёт, а следующее чтение
// начинается с последнего сохранённого курсора.

import { setEventsHandler } from './chat_runner.js';

const EVENTS_URL = 'https://funpay.com/api/events/get';
const KNOWN = new Set(['order.paid', 'order.closed', 'order.refunded', 'order.partially_refunded', 'order.reopened']);
const MAX_PAGES = 50;

const handlers = [];
let reading = false;
let fails = 0;
let retryAt = 0;
let okFor = null;      // userId, для которого последнее чтение прошло успешно

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cursorKey = (uid) => `fptEventsCursor:${uid}`;

/** Подписка на события заказов: fn(userId, events[]). Обработчик должен быть безопасен к повторам. */
export function onOrderEvents(fn) { handlers.push(fn); }

/** Лента работает для этого аккаунта: последнее чтение прошло без ошибок. */
export function eventsFeedActive(uid) {
    return okFor != null && String(okFor) === String(uid) && fails === 0;
}

export function resetEventsFeed() { okFor = null; fails = 0; retryAt = 0; }

async function getPage(after) {
    const url = after ? `${EVENTS_URL}?after=${encodeURIComponent(after)}` : EVENTS_URL;
    const res = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`events: HTTP ${res.status}`);
    const body = await res.json().catch(() => null);
    const d = body && body.status === 'SUCCESS' && body.data;
    if (!d || !Array.isArray(d.events) || typeof d.next_cursor !== 'string') throw new Error('events: неожиданный ответ');
    return d;
}

async function readAll(uid) {
    const key = cursorKey(uid);
    let cursor = (await chrome.storage.local.get(key))[key] || null;
    if (!cursor) {
        // первый запуск: лента включается и отдаёт пустую страницу с курсором на текущем конце
        const first = await getPage(null);
        cursor = first.next_cursor;
        await chrome.storage.local.set({ [key]: cursor });
    }
    for (let page = 0; page < MAX_PAGES; page++) {
        const p = await getPage(cursor);
        if (p.cursor_expired) {
            // со старого курсора читать нельзя: начинаем с текущего конца ленты
            cursor = p.next_cursor;
            await chrome.storage.local.set({ [key]: cursor });
            continue;
        }
        const events = p.events.filter((e) => e && KNOWN.has(e.type) && e.order && e.order.order_uid);
        if (events.length) {
            for (const fn of handlers) await fn(String(uid), events);
        }
        // курсор сохраняем только после обработки страницы
        cursor = p.next_cursor;
        await chrome.storage.local.set({ [key]: cursor });
        if (!p.has_more) return;
        await sleep(1500 + Math.random() * 500);
    }
}

// вызывается из chat_runner.js, когда runner вернул events с data: true
setEventsHandler(async (uid) => {
    if (reading || Date.now() < retryAt) return false;
    reading = true;
    try {
        await readAll(uid);
        fails = 0; retryAt = 0; okFor = String(uid);
        return true;
    } catch (e) {
        fails = Math.min(fails + 1, 7);
        const base = Math.min(5000 * Math.pow(2, fails - 1), 5 * 60 * 1000);
        retryAt = Date.now() + base + Math.random() * base * 0.25;
        console.warn('FP Tools: лента событий:', e.message);
        return false;
    } finally {
        reading = false;
    }
});
