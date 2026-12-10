// background/chat_runner.js - FunPay Tools: один общий опрос списка чатов через POST /runner/.
//
// Автоответчик, Discord и Telegram раньше опрашивали runner каждый сам по себе и со
// случайными или нулевыми тегами, из-за чего FunPay каждый раз заново собирал весь список
// чатов. Теперь опрос один: тег из прошлого ответа передаётся обратно, и если ничего не
// изменилось, сервер просто не включает объект в ответ. Список и тег хранятся в памяти
// worker'а; после его перезапуска первый запрос уходит с пустым тегом.
//
// Каждый потребитель запоминает version, которую уже обработал, и отмечает её только после
// успешной обработки: если обработка упала, тот же список разберётся на следующем шаге.

import { reportSessionInvalid } from './fp_auth.js';

const RUNNER_URL = 'https://funpay.com/runner/';
const FULL_REFRESH_MS = 10 * 60 * 1000;   // страховка: раз в 10 минут берём список целиком

let st = fresh(null);

function fresh(userId) {
    return {
        userId, tag: '', html: null, version: 0, fetchedAt: 0, fullAt: 0,
        ordersTag: '', savedOrdersTag: '', counters: null, countersVersion: 0,
        evTag: '', evDead: false, evBusy: false,
        fails: 0, backoffUntil: 0, inflight: null,
    };
}

export function resetChatRunner() { st = fresh(null); }

// Лента событий (events_feed.js): обработчик читает /api/events/get, когда runner вернул events с data: true.
let eventsHandler = null;
export function setEventsHandler(fn) { eventsHandler = fn; }
/** Runner отдаёт объект events этому аккаунту (не было data: false). */
export function eventsAvailable(uid) { return !!eventsHandler && String(st.userId) === String(uid) && !st.evDead; }

function snapshot(changed) {
    return { html: st.html, version: st.version, counters: st.counters, countersVersion: st.countersVersion, changed: !!changed };
}

function backoff() {
    st.fails = Math.min(st.fails + 1, 7);
    const base = Math.min(5000 * Math.pow(2, st.fails - 1), 5 * 60 * 1000);
    st.backoffUntil = Date.now() + base + Math.random() * base * 0.25;
}

/**
 * Список чатов (HTML из chat_bookmarks) и счётчики заказов.
 * maxAgeMs > 0 - вернуть уже полученный список, если он не старше этого срока (для редких
 * потребителей вроде Discord/Telegram, чтобы не слать лишний запрос рядом с автоответчиком).
 * Бросает ошибку, только если списка нет вообще и получить его не удалось.
 */
export async function getChatBookmarks(auth, { maxAgeMs = 0 } = {}) {
    if (!auth || !auth.userId || !auth.csrf_token) throw new Error('runner: нет авторизации');
    if (String(st.userId) !== String(auth.userId)) st = fresh(auth.userId);
    if (st.html && maxAgeMs > 0 && Date.now() - st.fetchedAt < maxAgeMs) return snapshot(false);
    if (Date.now() < st.backoffUntil) {
        if (st.html) return snapshot(false);
        throw new Error('runner: пауза после ошибок');
    }
    if (st.inflight) return st.inflight;
    st.inflight = poll(auth).finally(() => { st.inflight = null; });
    return st.inflight;
}

async function poll(auth) {
    const mine = st;   // если пока идёт запрос сменится аккаунт, ответ в новое состояние не попадёт
    const full = !st.html || Date.now() - st.fullAt > FULL_REFRESH_MS;
    const uid = String(auth.userId);
    const objects = [
        { type: 'chat_bookmarks', id: uid, tag: full ? '' : st.tag, data: false },
        { type: 'orders_counters', id: uid, tag: full ? '' : st.ordersTag, data: false },
    ];
    // events: тег из последнего полностью обработанного чтения ленты; при старте пустой
    if (eventsHandler && !st.evDead) objects.push({ type: 'events', id: uid, tag: st.evTag });
    const body = new URLSearchParams({
        objects: JSON.stringify(objects),
        request: false,
        csrf_token: auth.csrf_token,
    });
    let res;
    try {
        res = await fetch(RUNNER_URL, {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
            body,
        });
    } catch (e) {
        backoff();
        if (st.html) return snapshot(false);
        throw e;
    }
    if (!res.ok) {
        backoff();
        if (st.html) return snapshot(false);
        throw new Error(`Runner HTTP ${res.status}`);
    }
    if (st !== mine) throw new Error('Runner: аккаунт сменился во время запроса');
    let data;
    try { data = await res.json(); }
    catch (e) {
        // структура ответа поменялась или пришла страница вместо JSON: пауза, а не повтор на каждом шаге
        backoff();
        if (st.html) return snapshot(false);
        throw new Error('Runner: ответ не JSON');
    }
    if (st !== mine) throw new Error('Runner: аккаунт сменился во время запроса');
    st.fails = 0; st.backoffUntil = 0;
    const objs = Array.isArray(data && data.objects) ? data.objects : [];
    const find = (type) => objs.find((o) => o && o.type === type && String(o.id) === uid);

    // Счётчики заказов считаем изменившимися, только если пришёл тег, отличный от сохранённого
    // (а не от отправленного: при полном обновлении мы шлём пустой), или другие данные.
    const cnt = find('orders_counters');
    if (cnt) {
        if (cnt.data === false) {
            st.ordersTag = '';
            await reportSessionInvalid();
        } else {
            const changed = (cnt.tag || '') !== st.savedOrdersTag || JSON.stringify(cnt.data) !== JSON.stringify(st.counters);
            st.counters = cnt.data; st.ordersTag = cnt.tag || ''; st.savedOrdersTag = st.ordersTag;
            if (changed) st.countersVersion++;
        }
    }

    const ev = find('events');
    if (ev) {
        if (ev.data === false) {
            // лента недоступна в этой сессии: больше не запрашиваем, аккаунт проверит fp_auth
            st.evDead = true; st.evTag = '';
            await reportSessionInvalid();
        } else if (ev.data === true && !st.evBusy && eventsHandler) {
            // новый тег берём только после того, как дочитали ленту; пока идёт чтение, второе не начинаем
            const tag = ev.tag || '';
            st.evBusy = true;
            Promise.resolve(eventsHandler(uid))
                .then((ok) => { if (ok && st === mine) st.evTag = tag; })
                .catch(() => {})
                .finally(() => { mine.evBusy = false; });
        }
    }

    const cb = find('chat_bookmarks');
    if (cb && cb.data === false) {
        // список недоступен в этой сессии: сбрасываем и проверяем аккаунт через account/get
        const userId = st.userId; st = fresh(userId);
        await reportSessionInvalid();
        throw new Error('Runner: список чатов недоступен (сессия или бан)');
    }
    st.fetchedAt = Date.now();
    if (full) st.fullAt = st.fetchedAt;
    if (cb && cb.data && typeof cb.data.html === 'string') {
        const changed = cb.data.html !== st.html;
        st.html = cb.data.html; st.tag = cb.tag || '';
        if (changed) st.version++;
        return snapshot(changed);
    }
    // объекта нет в ответе - ничего не изменилось, работаем с сохранённым списком
    if (!st.html) throw new Error('Runner: пустой ответ без списка чатов');
    return snapshot(false);
}
