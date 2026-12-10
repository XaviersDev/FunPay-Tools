// background/fp_auth.js - FunPay Tools: общая авторизация для фоновых задач.
//
// user_id, csrf и ник берём бесплатно из открытой вкладки FunPay, а если вкладок нет -
// один раз через лёгкий GET /api/account/get и держим в памяти, пока не сменится golden_key
// или FunPay не отклонит запрос (тогда вызывающий просит fresh). Главную страницу по таймеру
// больше не скачиваем.
//
// Если golden_key недействителен или аккаунт заблокирован, все фоновые циклы получают
// paused и молчат; перепроверяем раз в 20 минут или сразу после смены golden_key.

import { getAccount, FunPayApiError } from './funpay_api.js';

const RECHECK_MS = 20 * 60 * 1000;
const PAUSE_KEY = 'fptAccountPaused';

let _auth = null;   // { key, csrf_token, userId, username }
let _pause = null;  // { key, until, reason }
let _authFails = 0; // сколько раз подряд FunPay отказал в доступе (401/403)
let _keyUser = null; // { key, userId } - чей это golden_key по данным account/get
let _apiFail = { n: 0, until: 0 }; // растущая пауза после сбоев account/get

async function cookie(name) {
    try { const c = await chrome.cookies.get({ url: 'https://funpay.com', name }); return c?.value || ''; }
    catch (_) { return ''; }
}

// Данные вкладки берём, только если в ней открыт тот же аккаунт, что у текущего golden_key:
// старая вкладка другого аккаунта иначе подсунула бы чужие userId и csrf.
async function fromTabs(wantUserId) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: 'https://funpay.com/*' }); } catch (_) { return null; }
    for (const tab of tabs) {
        if (tab.discarded || /\/account\/blocked/.test(tab.url || '')) continue;
        try {
            const r = await chrome.tabs.sendMessage(tab.id, { action: 'getAppData' });
            const d = r?.success ? (Array.isArray(r.data) ? r.data[0] : r.data) : null;
            if (d?.['csrf-token'] && d.userId && String(d.userId) === String(wantUserId)) return { csrf_token: d['csrf-token'], userId: d.userId, username: d.userName };
        } catch (_) {}
    }
    return null;
}

// Разовый отказ (сбой FunPay или Cloudflare) не повод молчать 20 минут: после первого
// отказа ждём 2 минуты и проверяем снова, долгая пауза только после второго подряд.
// Явный бан (banned: true или /account/blocked) - сразу долгая пауза.
async function setPause(key, reason, definite = false) {
    _authFails++;
    if (!definite && _authFails < 2) {
        _pause = { key, until: Date.now() + 2 * 60 * 1000, reason, soft: true };
        _auth = null;
        return;
    }
    const first = !_pause || _pause.soft || _pause.key !== key || _pause.reason !== reason;
    _pause = { key, until: Date.now() + RECHECK_MS, reason };
    _auth = null;
    if (first) {
        console.warn(reason === 'banned'
            ? 'FP Tools: аккаунт FunPay заблокирован. Фоновые задачи остановлены, проверю снова через 20 минут.'
            : 'FP Tools: FunPay не принимает golden_key. Фоновые задачи остановлены до повторного входа.');
        // вкладки FunPay один раз покажут пользователю, почему фоновые функции молчат
        try { await chrome.storage.local.set({ [PAUSE_KEY]: { reason, at: Date.now(), shown: false } }); } catch (_) {}
    }
}

async function clearPause() {
    _authFails = 0;
    if (!_pause) return;
    _pause = null;
    try { await chrome.storage.local.remove(PAUSE_KEY); } catch (_) {}
}

async function csrfFromPage() {
    try {
        const res = await fetch('https://funpay.com/', { credentials: 'include', cache: 'no-store' });
        const m = (await res.text()).match(/<body[^>]*data-app-data="([^"]+)"/);
        if (!m) return null;
        const d = JSON.parse(m[1].replace(/&quot;/g, '"'));
        const u = Array.isArray(d) ? d[0] : d;
        return (u && u['csrf-token']) || null;
    } catch (_) { return null; }
}

export function invalidateFpAuth() { _auth = null; }

/**
 * { golden_key, phpsessid, csrf_token?, userId?, username?, paused? }
 * paused: 'banned' | 'auth' - аккаунт заблокирован или ключ не работает, запросы слать не нужно.
 * fresh: true - не верить вкладкам и памяти (FunPay отклонил csrf).
 */
export async function getFpAuth({ fresh = false } = {}) {
    const key = await cookie('golden_key');
    if (!key) return {};
    const base = { golden_key: key, phpsessid: await cookie('PHPSESSID') };

    if (_pause && _pause.key !== key) await clearPause();
    if (_pause) {
        if (Date.now() < _pause.until) return { ...base, paused: _pause.reason };
        fresh = true;
    }
    const known = () => (_auth && _auth.key === key) ? { ...base, csrf_token: _auth.csrf_token, userId: _auth.userId, username: _auth.username } : base;
    if (!fresh) {
        if (_keyUser && _keyUser.key === key) {
            const t = await fromTabs(_keyUser.userId);
            if (t) { _auth = { key, ...t }; return { ...base, ...t }; }
        }
        if (_auth && _auth.key === key) return known();
    }
    // после сбоя account/get не спрашиваем снова на каждом шаге: пауза от 5 с с удвоением до 5 минут
    if (Date.now() < _apiFail.until) return known();
    try {
        const acc = await getAccount({ fresh: true });
        _apiFail = { n: 0, until: 0 };
        if (acc.banned) { await setPause(key, 'banned', true); return { ...base, paused: 'banned' }; }
        let csrf = (acc.session && acc.session.csrf_token) || acc.csrf_token;
        if (!acc.user_id) return base;
        if (!csrf) {
            // в ответе API нет csrf: один раз берём его со страницы, как раньше, и держим в памяти
            const page = await csrfFromPage();
            if (!page) return base;
            csrf = page;
        }
        await clearPause();
        _keyUser = { key, userId: acc.user_id };
        _auth = { key, csrf_token: csrf, userId: acc.user_id, username: acc.username };
        return { ...base, csrf_token: csrf, userId: acc.user_id, username: acc.username };
    } catch (e) {
        if (e instanceof FunPayApiError && e.auth) {
            await setPause(key, e.banned ? 'banned' : 'auth', !!e.banned);
            return { ...base, paused: _pause.reason };
        }
        // временная ошибка сети/сервера: растущая пауза и работаем на том, что уже знаем
        const n = Math.min(_apiFail.n + 1, 7);
        const d = Math.min(5000 * Math.pow(2, n - 1), 5 * 60 * 1000);
        _apiFail = { n, until: Date.now() + d + Math.random() * d * 0.25 };
        return known();
    }
}

/** Ответ runner/страницы показал, что сессия не действует: перепроверить через account/get. */
let _lastReport = 0;
export async function reportSessionInvalid() {
    _auth = null;
    if (Date.now() - _lastReport < 5 * 60 * 1000) return getFpAuth();
    _lastReport = Date.now();
    return getFpAuth({ fresh: true });
}
