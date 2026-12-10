// background/autobump.js
import { getFpAuth } from './fp_auth.js';
import { getCatalog } from './funpay_api.js';

export const BUMP_ALARM_NAME = 'fpToolsAutoBump';

async function logToConsole(message) {
    const timestamp = new Date().toLocaleTimeString();
    const logMessage = `[${timestamp}] ${message}`;
    console.log(`[FP Tools AutoBump] ${logMessage}`);
    try {
        const tabs = await chrome.tabs.query({ url: "*://funpay.com/*" });
        if (tabs.length > 0) {
            tabs.forEach(tab => {
                chrome.tabs.sendMessage(tab.id, {
                    action: 'logToAutoBumpConsole',
                    message: logMessage
                }).catch(e => {});
            });
        }
    } catch (error) {
        console.error("Error sending log message to content script:", error);
    }
}

// --- НОВЫЙ БЛОК: Скопированная функция для связи с offscreen.js ---
async function parseHtmlViaOffscreen(html, action) {
    const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
    });
    if (!existingContexts.length) {
        await chrome.offscreen.createDocument({
            url: OFFSCREEN_DOCUMENT_PATH,
            reasons: ['DOM_PARSER'],
            justification: 'Parsing FunPay page HTML for autobump',
        });
    }
    return await chrome.runtime.sendMessage({ target: 'offscreen', action, html });
}
// --- КОНЕЦ НОВОГО БЛОКА ---

async function getAuthDetails() {
    // пауза (бан или нерабочий ключ) действует на поднятие всегда, даже при открытой вкладке
    const a = await getFpAuth();
    if (a.paused) throw new Error(a.paused === 'banned' ? 'Аккаунт FunPay заблокирован, поднятие на паузе.' : 'FunPay не принимает вход, поднятие на паузе. Войдите заново.');
    if (!a.golden_key) throw new Error('Не удалось найти cookie "golden_key". Вы вошли в свой аккаунт FunPay?');
    const cookies = `golden_key=${a.golden_key}${a.phpsessid ? `; PHPSESSID=${a.phpsessid}` : ''};`;
    // userId и csrf: из вкладки этого же аккаунта или через лёгкий GET /api/account/get (fp_auth.js)
    if (a.userId && a.csrf_token) return { cookies, userId: a.userId, csrfToken: a.csrf_token };
    throw new Error("Не удалось получить данные авторизации (userId/csrf). Откройте вкладку FunPay или войдите заново.");
}


const GAME_MAP_KEY = 'fptBumpGameMap';
const BUMP_NEXT_KEY = 'fptBumpNextByGame';
// Сколько у игры длится перерыв между поднятиями. Успешный ответ FunPay часто приходит без wait,
// и раньше мы ставили час, а у игры перерыв 2-4 часа: следующая попытка получала "Рано" впустую.
// Теперь перерыв запоминаем по ответу "Рано" (сколько прошло с поднятия + сколько ещё ждать).
const BUMP_INTERVAL_KEY = 'fptBumpIntervalByGame';
const BUMP_LASTOK_KEY = 'fptBumpLastOkByGame';
const BUMP_USER_KEY = 'fptBumpUser';
const bumpKeys = (uid) => ({ next: `${BUMP_NEXT_KEY}:${uid}`, interval: `${BUMP_INTERVAL_KEY}:${uid}`, lastOk: `${BUMP_LASTOK_KEY}:${uid}` });
const RAISE_URL = 'https://funpay.com/lots/raise';

// Какой игре принадлежит раздел: каталог из GET /api/catalog/get, раз в сутки.
// У каждого варианта игры (регион, сервер, платформа) свой game_id, поэтому разделы разных
// вариантов не смешиваются. Если раздела в каталоге нет, обновляем сразу, но не чаще раза в час.
async function gameMap(force = false) {
    const saved = (await chrome.storage.local.get(GAME_MAP_KEY))[GAME_MAP_KEY];
    const fresh = saved && saved.v === 2 && saved.nodes;
    if (fresh && !force && Date.now() - (saved.at || 0) < 24 * 3600 * 1000) return saved;
    if (fresh && force && Date.now() - (saved.triedAt || 0) < 3600 * 1000) return saved;
    try {
        const list = await getCatalog('ru');
        const games = {}, nodes = {};
        for (const g of list) {
            if (!g || !g.game_id) continue;
            games[g.game_id] = String(g.name || '');
            for (const sec of g.sections || []) {
                if (sec && sec.type_id === 'lot' && sec.local_id) nodes[`lots:${sec.local_id}`] = String(g.game_id);
            }
        }
        if (Object.keys(nodes).length > 50) {
            const out = { v: 2, at: Date.now(), triedAt: Date.now(), games, nodes };
            await chrome.storage.local.set({ [GAME_MAP_KEY]: out });
            return out;
        }
    } catch (e) {
        console.warn('FP Tools AutoBump: каталог не загрузился:', e.message);
    }
    if (fresh) {
        saved.triedAt = Date.now();
        await chrome.storage.local.set({ [GAME_MAP_KEY]: saved });
        return saved;
    }
    return { games: {}, nodes: {} };
}

async function postRaise(body, csrfToken) {
    const headers = {
        'Accept': '*/*',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
    };
    if (csrfToken) headers['X-Csrf-Token'] = csrfToken;
    const response = await fetch(RAISE_URL, { method: 'POST', headers, body: body.toString(), credentials: 'include' });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: response.status, text, json };
}

// одна игра: все её разделы одним запросом
async function raiseGame(gameId, nodeIds, title, auth) {
    const body = new URLSearchParams();
    body.append('game_id', gameId);
    body.append('node_id', nodeIds[0]);
    nodeIds.forEach(id => body.append('node_ids[]', id));
    let r = await postRaise(body, auth.csrfToken);

    if (r.json && r.json.modal) {
        // FunPay просит выбрать разделы: повторяем, как его собственная кнопка в окне.
        // Игра и раздел берутся из data-game/data-node окна, список разделов только из
        // галочек (другие числа в разметке окна раньше попадали в node_id, и FunPay
        // отвечал "Категория не найдена").
        const modal = String(r.json.modal);
        const box = (modal.match(/<[^>]*class="[^"]*raise-box[^"]*"[^>]*>/) || [''])[0];
        const mGame = (box.match(/data-game="(\d+)"/) || [])[1] || gameId;
        const mNode = (box.match(/data-node="(\d+)"/) || [])[1] || nodeIds[0];
        const offered = Array.from(modal.matchAll(/<input\b[^>]*>/g), m => m[0])
            .filter(t => /type="checkbox"/.test(t))
            .map(t => (t.match(/value="(\d+)"/) || [])[1])
            .filter(Boolean);
        const ids = offered.length ? offered : nodeIds;
        const again = new URLSearchParams();
        again.append('game_id', mGame);
        again.append('node_id', mNode);
        ids.forEach(id => again.append('node_ids[]', id));
        r = await postRaise(again, auth.csrfToken);
    }

    // FunPay: следующую попытку планируем по числовому полю wait из ответа (секунды до следующего
    // поднятия для всей игры). Если wait нет (ошибка раздела, слишком много предложений и т.п.),
    // откладываем хотя бы на 20 минут, а не повторяем каждые несколько секунд.
    const NO_WAIT = 20 * 60;
    const waitOf = (j) => { const w = j && Number(j.wait); return Number.isFinite(w) && w > 0 ? Math.round(w) : 0; };
    if ([403, 429, 502, 503, 504].includes(r.status) || r.status >= 500) {
        const w = waitOf(r.json) || (r.status >= 500 ? 5 * 60 : NO_WAIT);
        await logToConsole(`Не поднято: ${title}. FunPay ответил ${r.status}, повторю через ${formatWait(w)}.`);
        return { ok: false, waitSeconds: w };
    }
    const j = r.json;
    if (!j) {
        await logToConsole(`Не поднято: ${title}. Непонятный ответ FunPay (${r.status}), повторю через ${formatWait(NO_WAIT)}.`);
        return { ok: false, waitSeconds: NO_WAIT };
    }
    const w = waitOf(j);
    if (!j.error && !j.url) {
        await logToConsole(`Поднято: ${title}` + (w ? `. Следующее через ${formatWait(w)}.` : '.'));
        return { ok: true, waitSeconds: w, serverWait: !!w };
    }
    if (j.url) {
        await logToConsole(`Не поднято: ${title}. FunPay просит открыть страницу: ${j.url}`);
        return { ok: false, waitSeconds: w || 3600 };
    }
    const msg = String(j.msg || '').trim();
    if (w) {
        await logToConsole(`Рано: ${title}. ${msg || ''} Следующая попытка через ${formatWait(w)}.`);
        return { ok: false, waitSeconds: w, early: true };
    }
    await logToConsole(`Не поднято: ${title}. Причина: ${msg || JSON.stringify(j).slice(0, 200)}. Повторю через ${formatWait(NO_WAIT)}.`);
    return { ok: false, waitSeconds: NO_WAIT };
}

function formatWait(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h > 0) return `${h} ч ${m} мин`;
    if (m > 0) return `${m} мин`;
    return `${sec} сек`;
}

let _catCache = null;

async function collectCategories(auth, force = false) {
    const { fpToolsSelectiveBumpEnabled, fpToolsSelectedBumpCategories, fpToolsBumpOnlyAutoDelivery } =
        await chrome.storage.local.get(['fpToolsSelectiveBumpEnabled', 'fpToolsSelectedBumpCategories', 'fpToolsBumpOnlyAutoDelivery']);

    // разделы из профиля перечитываем не чаще раза в 30 минут (и сразу по кнопке "Поднять сейчас")
    let categories;
    if (!force && _catCache && _catCache.userId === String(auth.userId) && Date.now() - _catCache.at < 30 * 60 * 1000) {
        categories = _catCache.list.slice();
    } else {
        const userUrl = `https://funpay.com/users/${auth.userId}/`;
        const resp = await fetch(userUrl, { credentials: 'include', cache: 'no-store' });
        // 429/5xx: профиль не загрузился. Пустой список в кэш не кладём и сроки не трогаем.
        if (!resp.ok) throw new Error(`профиль ответил ${resp.status}`);
        if (/\/account\/blocked/.test(resp.url || '')) throw new Error('аккаунт заблокирован');
        const userPageHtml = await resp.text();
        categories = await parseHtmlViaOffscreen(userPageHtml, 'parseUserCategories');
        if (!Array.isArray(categories)) throw new Error('не удалось разобрать профиль');
        _catCache = { userId: String(auth.userId), at: Date.now(), list: categories.slice() };
    }

    if (fpToolsBumpOnlyAutoDelivery) categories = categories.filter(c => c.hasAutoDelivery);

    if (fpToolsSelectiveBumpEnabled && fpToolsSelectedBumpCategories && fpToolsSelectedBumpCategories.length > 0) {
        categories = categories.filter(c => fpToolsSelectedBumpCategories.includes(c.id));
    } else if (fpToolsSelectiveBumpEnabled) {
        return [];
    }
    return categories;
}

// одновременно идёт только один проход: включение автоподнятия, будильник и кнопка
// "Поднять сейчас" могут сработать почти в одну секунду, тогда второй просто ждёт первого
let bumpRunning = null;

export function runBumpCycle(opts = {}) {
    if (bumpRunning) return bumpRunning;
    bumpRunning = bumpCycle(opts).finally(() => { bumpRunning = null; });
    return bumpRunning;
}

let _bumpFails = 0;
async function bumpCycle(opts = {}) {
    const summary = { raised: 0, errors: 0, skipped: 0, nextWaitSeconds: 4 * 3600 };
    try {
        const auth = await getAuthDetails();
        const categories = await collectCategories(auth, !opts.scheduled);
        _bumpFails = 0;

        if (!categories.length) {
            await logToConsole('Нет категорий для поднятия (по настройкам).');
            return summary;
        }

        // разделы → игры: FunPay поднимает игру целиком, один запрос на игру
        let map = await gameMap();
        const groups = new Map();   // game_id → { ids: [], names: [] }
        let chips = 0;
        for (const cat of categories) {
            const m = String(cat.id).match(/\/(lots|chips)\/(\d+)/);
            if (!m) continue;
            const [, kind, nodeId] = m;
            if (kind === 'chips') { chips++; continue; }
            let gid = map.nodes[`${kind}:${nodeId}`];
            if (!gid) {
                map = await gameMap(true);
                gid = map.nodes[`${kind}:${nodeId}`];
            }
            if (!gid) {
                await logToConsole(`Не поднято: ${cat.name || nodeId}. Не удалось определить игру раздела.`);
                summary.errors++;
                continue;
            }
            if (!groups.has(gid)) groups.set(gid, { ids: [], names: [] });
            const g = groups.get(gid);
            if (!g.ids.includes(nodeId)) { g.ids.push(nodeId); g.names.push(cat.name || nodeId); }
        }
        if (chips) await logToConsole(`Валюта (${chips}) не поднимается: у FunPay для неё нет поднятия.`);
        if (!groups.size) {
            summary.nextWaitSeconds = 3600;
            return summary;
        }

        // сроки поднятия свои у каждого аккаунта
        const uid = String(auth.userId);
        const K = bumpKeys(uid);
        const store = await chrome.storage.local.get([K.next, K.interval, K.lastOk]);
        const nextBy = store[K.next] || {};
        const intervalBy = store[K.interval] || {};
        const lastOkBy = store[K.lastOk] || {};
        const now = Date.now();
        let minNextWait = Infinity;
        let nearest = '';
        let first = true;
        const note = (sec, title) => { if (sec < minNextWait) { minNextWait = sec; nearest = title; } };

        for (const [gid, g] of groups) {
            const title = map.games[gid] || g.names.join(', ');
            // по расписанию не стучимся в игру, у которой время ещё не пришло
            if (opts.scheduled && nextBy[gid] && nextBy[gid] > now) {
                note(Math.ceil((nextBy[gid] - now) / 1000), title);
                summary.skipped++;
                continue;
            }
            if (!first) await new Promise(r => setTimeout(r, 3000));
            first = false;
            let result;
            try {
                result = await raiseGame(gid, g.ids, title, auth);
            } catch (e) {
                await logToConsole(`Не поднято: ${title}. Сеть: ${e.message}`);
                result = { ok: false, waitSeconds: 120 };
            }
            const t = Date.now();
            if (result.ok) {
                summary.raised++;
                lastOkBy[gid] = t;
                if (result.serverWait) intervalBy[gid] = result.waitSeconds;
                // без wait в ответе берём перерыв, который уже знаем по этой игре
                if (!result.waitSeconds) result.waitSeconds = intervalBy[gid] || 3600;
            } else if (result.early) {
                summary.skipped++;
                if (lastOkBy[gid] && result.waitSeconds) {
                    const full = Math.round((t - lastOkBy[gid]) / 1000) + result.waitSeconds;
                    if (full >= 15 * 60 && full <= 24 * 3600) intervalBy[gid] = full;
                }
            } else summary.errors++;
            const w = Math.max(60, result.waitSeconds || 3600);
            nextBy[gid] = t + (w + 5) * 1000;
            note(w, title);
        }

        // старые записи про игры, которых больше нет в профиле
        for (const gid of Object.keys(nextBy)) if (!groups.has(gid)) delete nextBy[gid];
        for (const gid of Object.keys(intervalBy)) if (!groups.has(gid)) delete intervalBy[gid];
        for (const gid of Object.keys(lastOkBy)) if (!groups.has(gid)) delete lastOkBy[gid];
        await chrome.storage.local.set({ [K.next]: nextBy, [K.interval]: intervalBy, [K.lastOk]: lastOkBy, [BUMP_USER_KEY]: uid });

        if (!isFinite(minNextWait)) minNextWait = 4 * 3600;
        summary.nextWaitSeconds = minNextWait;
        summary.nearest = nearest;
        summary.total = groups.size;
        return summary;
    } catch (error) {
        await logToConsole(`Не поднято: [Системная ошибка]. ${error.message}`);
        summary.errors++;
        // растущая пауза при сбоях подряд: 10, 20, 40 минут, до 2 часов; сбрасывается после успеха
        _bumpFails = Math.min(_bumpFails + 1, 5);
        summary.nextWaitSeconds = Math.min(7200, 600 * Math.pow(2, _bumpFails - 1));
        return summary;
    }
}

// Каждая игра поднимается по своему таймеру FunPay. Проход запускается, когда подходит срок
// ближайшей игры, и поднимает все игры, у которых срок наступил (между ними 3 секунды).
async function scheduleNext(seconds, summary = {}) {
    const minutes = Math.max(1, Math.ceil((seconds + 15) / 60));
    await chrome.alarms.clear(BUMP_ALARM_NAME);
    await chrome.alarms.create(BUMP_ALARM_NAME, { delayInMinutes: minutes });
    if (summary.total && !summary.raised && !summary.errors && summary.skipped === summary.total && summary.nearest) {
        await logToConsole(`У всех игр (${summary.total}) ещё идёт перерыв FunPay. Ближайшая: ${summary.nearest}, через ${formatWait(minutes * 60)}.`);
    } else {
        await logToConsole(`Следующее поднятие примерно через ${formatWait(minutes * 60)}` + (summary.nearest ? ` (${summary.nearest}).` : '.'));
    }
}

let scheduledRunning = null;

export function runScheduledBump() {
    if (scheduledRunning) return scheduledRunning;
    scheduledRunning = (async () => {
        const { autoBumpEnabled } = await chrome.storage.local.get(['autoBumpEnabled']);
        if (!autoBumpEnabled) { await chrome.alarms.clear(BUMP_ALARM_NAME); return; }
        const summary = await runBumpCycle({ scheduled: true });
        await scheduleNext(summary.nextWaitSeconds, summary);
    })().finally(() => { scheduledRunning = null; });
    return scheduledRunning;
}

// Запуск браузера: восстанавливаем будильник по сохранённым срокам, без немедленного прохода.
// Проход сразу только если срок какой-то игры уже наступил или сроков ещё нет.
export async function restoreBumpAlarm() {
    const { autoBumpEnabled } = await chrome.storage.local.get(['autoBumpEnabled']);
    if (!autoBumpEnabled) return;
    if (await chrome.alarms.get(BUMP_ALARM_NAME)) return;
    const uid = (await chrome.storage.local.get(BUMP_USER_KEY))[BUMP_USER_KEY];
    const key = uid ? bumpKeys(uid).next : BUMP_NEXT_KEY;
    const nextBy = (await chrome.storage.local.get(key))[key] || {};
    const times = Object.values(nextBy).filter((t) => Number.isFinite(t));
    const soonest = times.length ? Math.min(...times) : 0;
    if (soonest > Date.now() + 60 * 1000) {
        await chrome.alarms.create(BUMP_ALARM_NAME, { when: soonest + 15 * 1000 });
        return;
    }
    await runScheduledBump();
}

export async function startAutoBump() {
    await chrome.storage.local.set({ autoBumpEnabled: true });
    await logToConsole('Автоподнятие включено.');
    await runScheduledBump();
}

export async function stopAutoBump() {
    await chrome.storage.local.set({ autoBumpEnabled: false });
    await chrome.alarms.clear(BUMP_ALARM_NAME);
    await logToConsole('Автоподнятие выключено.');
}
