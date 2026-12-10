// background/remote_icon.js - иконка расширения из репозитория FunPay-Tools (icon.png), проверка раз в 5 минут

const ICON_ALARM = 'fptRemoteIcon';
const ICON_KEY = 'fptRemoteIcon';
const ICON_SOURCES = [
    'https://cdn.jsdelivr.net/gh/XaviersDev/FunPay-Tools@main/icon.png',
    'https://raw.githubusercontent.com/XaviersDev/FunPay-Tools/main/icon.png',
];
const DEFAULT_ICON = 'icons/icon128.png';

function toBase64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

function fromBase64(b64) {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

async function hashOf(buf) {
    const h = await crypto.subtle.digest('SHA-256', buf);
    return toBase64(h);
}

// картинку в 16 и 32 пикселя, Chrome сам берёт нужный размер под экран
async function imageDataFrom(bytes) {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const out = {};
    for (const size of [16, 32]) {
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, 0, 0, size, size);
        out[size] = ctx.getImageData(0, 0, size, size);
    }
    bmp.close();
    return out;
}

async function applyBytes(bytes) {
    await chrome.action.setIcon({ imageData: await imageDataFrom(bytes) });
}

async function resetIcon() {
    try { await chrome.action.setIcon({ path: DEFAULT_ICON }); } catch (_) {}
}

// null: ни один источник не ответил (сеть), 'missing': файла в репозитории нет, иначе байты
async function download() {
    let missing = 0;
    for (const base of ICON_SOURCES) {
        try {
            const res = await fetch(`${base}?t=${Math.floor(Date.now() / 300000)}`, { cache: 'no-store' });
            if (res.status === 404) { missing++; continue; }
            if (!res.ok) continue;
            const buf = await res.arrayBuffer();
            if (buf.byteLength < 8 || buf.byteLength > 512 * 1024) continue;
            return buf;
        } catch (_) {}
    }
    return missing === ICON_SOURCES.length ? 'missing' : null;
}

let busy = false;

export async function checkRemoteIcon() {
    if (busy) return;
    busy = true;
    try {
        const got = await download();
        if (got === null) return; // нет сети: оставляем как есть
        const saved = (await chrome.storage.local.get(ICON_KEY))[ICON_KEY];
        if (got === 'missing') {
            if (saved) {
                await chrome.storage.local.remove(ICON_KEY);
                await resetIcon();
            }
            return;
        }
        const hash = await hashOf(got);
        if (saved && saved.hash === hash) {
            // та же картинка, но после перезапуска браузера иконку нужно поставить заново
            if (!self.__fptIconApplied) { await applyBytes(got); self.__fptIconApplied = true; }
            return;
        }
        await applyBytes(got);
        self.__fptIconApplied = true;
        await chrome.storage.local.set({ [ICON_KEY]: { hash, png: toBase64(got), at: Date.now() } });
    } catch (e) {
        console.warn('FP Tools: иконка из репозитория не применилась', e);
    } finally {
        busy = false;
    }
}

// при запуске сразу ставим сохранённую иконку, не дожидаясь сети
async function applySaved() {
    try {
        const saved = (await chrome.storage.local.get(ICON_KEY))[ICON_KEY];
        if (saved && saved.png) {
            await applyBytes(fromBase64(saved.png));
            self.__fptIconApplied = true;
        }
    } catch (_) {}
}

async function ensureAlarm() {
    const a = await chrome.alarms.get(ICON_ALARM);
    if (!a || a.periodInMinutes !== 5) chrome.alarms.create(ICON_ALARM, { delayInMinutes: 5, periodInMinutes: 5 });
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ICON_ALARM) checkRemoteIcon();
});

chrome.runtime.onStartup.addListener(() => { applySaved().then(checkRemoteIcon); ensureAlarm(); });
chrome.runtime.onInstalled.addListener(() => { applySaved().then(checkRemoteIcon); ensureAlarm(); });

// service worker просыпается и без onStartup: проверяем, что будильник на месте
applySaved();
ensureAlarm();
