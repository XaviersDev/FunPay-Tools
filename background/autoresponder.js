
import { getOrders as apiGetOrders, getOrder as apiGetOrder, orderTitle, orderSecretsText } from './funpay_api.js';
import { getFpAuth } from './fp_auth.js';
import { getChatBookmarks, eventsAvailable } from './chat_runner.js';
import { eventsFeedActive } from './events_feed.js';

const ORDER_EVENT_TYPES = new Set(['ORDER_PURCHASED', 'ORDER_CONFIRMED', 'NEW_FEEDBACK', 'FEEDBACK_CHANGED']);

// Заказ через официальный FunPay API. null → API недоступен/нет доступа (вызывающий
// откатывается на разбор HTML страницы заказа).
async function apiOrder(orderId) {
    if (!orderId) return null;
    try { return await apiGetOrder(orderId); }
    catch (e) { console.warn(`FP Tools AR: FunPay API для #${orderId} недоступен (${e.message}) - разбираю страницу заказа`); return null; }
}


const BOT_MARKER = '\u2061';
const OLD_BOT_MARKER = '\u2064';
function markOutgoing(text) {
    const t = (text == null) ? '' : String(text);
    if (!t) return t;
    // don't double-mark
    if (t.startsWith(BOT_MARKER) || t.startsWith(OLD_BOT_MARKER)) return t;
    return BOT_MARKER + t;
}


// GET повторяем при 429/5xx с растущей паузой от 5 с (не больше 2 повторов).
// POST повторяем только после 429: такой запрос не выполнялся. После 5xx и обрыва связи
// POST мог выполниться, поэтому ответ возвращается вызывающему, а тот проверяет чат.
async function fetchWithRetry(url, options, { retries = 2, baseDelay = 5000 } = {}) {
    let lastErr;
    // FIX 2.8.1: браузер ИГНОРИРУЕТ заголовок Cookie в fetch() (forbidden header),
    // поэтому полагаемся на реальные куки активной сессии. Для funpay.com принудительно
    // включаем credentials:'include' - иначе у части пользователей golden_key/PHPSESSID
    // не прикладывались и автоответы/раннер работали "через раз".
    const _opts = (options && typeof options === 'object') ? { ...options } : {};
    if (/^https:\/\/(?:[a-z0-9-]+\.)?funpay\.com\//i.test(String(url)) && !_opts.credentials) {
        _opts.credentials = 'include';
    }
    options = _opts;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await fetch(url, options);
            const isGet = !options.method || String(options.method).toUpperCase() === 'GET';
            if (res.status === 429 || (isGet && res.status >= 500)) {
                lastErr = new Error(`HTTP ${res.status}`);
            } else {
                return res;
            }
        } catch (e) {
            lastErr = e;
            if (options.method && String(options.method).toUpperCase() !== 'GET') { e.maybeSent = true; break; }
        }
        if (attempt < retries) {
            const delay = baseDelay * Math.pow(2, attempt) + Math.random() * baseDelay * 0.25;
            await new Promise(r => setTimeout(r, delay));
        }
    }
    throw lastErr || new Error('fetchWithRetry: exhausted');
}

const RX = {

    ORDER_PURCHASED:    /(оплатил заказ|has paid for order) #([A-Z0-9]{8})/i,
    ORDER_CONFIRMED:    /(подтвердил успешное выполнение заказа|has confirmed that order) #([A-Z0-9]{8})/i,
    NEW_FEEDBACK:       /(написал отзыв к заказу|has given feedback to the order) #([A-Z0-9]{8})/i,
    FEEDBACK_CHANGED:   /(изменил отзыв к заказу|has edited their feedback to the order) #([A-Z0-9]{8})/i,
    FEEDBACK_DELETED:   /(удалил отзыв к заказу|has deleted their feedback to the order)/i,
    ORDER_REOPENED:     /(заказ #([A-Z0-9]{8}) открыт повторно|order #([A-Z0-9]{8}) reopened)/i,
    REFUND:             /(вернул деньги покупателю|returned the money to the buyer|refund)/i,
    PARTIAL_REFUND:     /(часть средств по заказу .+ возвращена|part of the funds for order)/i,
    DEAR_VENDORS:       /(уважаемые продавцы|dear vendors|dear sellers)/i,
    ORDER_ID:           /#([A-Z0-9]{8})/,
};

function getMessageType(text) {
    if (!text) return 'NON_SYSTEM';
    if (RX.DEAR_VENDORS.test(text))     return 'DEAR_VENDORS';
    if (RX.ORDER_PURCHASED.test(text))  return 'ORDER_PURCHASED';
    if (RX.ORDER_CONFIRMED.test(text))  return 'ORDER_CONFIRMED';
    if (RX.NEW_FEEDBACK.test(text))     return 'NEW_FEEDBACK';
    if (RX.FEEDBACK_CHANGED.test(text)) return 'FEEDBACK_CHANGED';
    if (RX.FEEDBACK_DELETED.test(text)) return 'FEEDBACK_DELETED';
    if (RX.ORDER_REOPENED.test(text))   return 'ORDER_REOPENED';
    if (RX.REFUND.test(text))           return 'REFUND';
    if (RX.PARTIAL_REFUND.test(text))   return 'PARTIAL_REFUND';
    return 'NON_SYSTEM';
}

async function getAuth() { return getFpAuth(); }

// csrf из открытой давно вкладки может устареть: берём свежий через account/get
async function getFreshAuthFromPage() {
    const a = await getFpAuth({ fresh: true });
    return a.csrf_token ? { csrf_token: a.csrf_token, userId: a.userId } : null;
}

async function parseViaOffscreen(html, action) {
    const OFFSCREEN_PATH = 'offscreen/offscreen.html';
    const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
    });
    if (!existing.length) {
        await chrome.offscreen.createDocument({ url: OFFSCREEN_PATH, reasons: ['DOM_PARSER'], justification: 'parse' });
    }
    return chrome.runtime.sendMessage({ target: 'offscreen', action, html });
}

// Ответ runner на отправку: ошибка, если HTTP 400 и выше, есть error или вместо сообщения
// пришла ссылка url (сессия недействительна).
function runnerFailed(res, json) {
    if (!res.ok) return true;
    if (!json) return true;
    if (json.error || (json.response && (json.response.error || json.response.url))) return true;
    return false;
}

const normMsg = (t) => String(t || '').replace(/[⁡⁤]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// Дошло ли наше сообщение: смотрим последние сообщения чата.
// true - нашли, false - точно нет, null - проверить не удалось.
async function messageArrived(chatId, text, auth) {
    const want = normMsg(text).slice(0, 120);
    if (!want) return null;
    try {
        const r = await fetch(`https://funpay.com/chat/history?node=${encodeURIComponent(chatId)}&last_message=999999999999999999`, {
            credentials: 'include', headers: { 'x-requested-with': 'XMLHttpRequest' }, cache: 'no-store',
        });
        if (!r.ok) return null;
        const j = await r.json().catch(() => null);
        const list = j && j.chat && Array.isArray(j.chat.messages) ? j.chat.messages : null;
        if (!list) return null;
        for (const m of list.slice(-15)) {
            if (auth.userId && String(m.author) !== String(auth.userId)) continue;
            const body = String(m.html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
                .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
            if (normMsg(body).includes(want)) return true;
        }
        return false;
    } catch (_) { return null; }
}

function maybeSentError(chatId, why) {
    const e = new Error(`Не удалось узнать, дошло ли сообщение в чат ${chatId} (${why}). Повторно не отправляю`);
    e.maybeSent = true;
    return e;
}

async function postChatMessage(chatId, markedText, csrf) {
    const payload = {
        objects: '[]',
        request: JSON.stringify({ action: 'chat_message', data: { node: chatId, last_message: -1, content: markedText } }),
        csrf_token: csrf
    };
    const res = await fetchWithRetry('https://funpay.com/runner/', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
        body: new URLSearchParams(payload)
    });
    const json = res.ok || res.status < 500 ? await res.json().catch(() => null) : null;
    return { res, json };
}

async function sendChatMessage(chatId, text, auth) {
    // Отправленное сообщение в ответе не нужно, поэтому объектов не запрашиваем.
    const markedText = markOutgoing(text);
    let res, json;
    try {
        ({ res, json } = await postChatMessage(chatId, markedText, auth.csrf_token));
    } catch (e) {
        if (!e.maybeSent) throw e;
        res = null;
    }
    // 5xx или обрыв: сообщение могло уйти. Проверяем чат, и только если его там нет, шлём ещё раз.
    if (!res || res.status >= 500) {
        const why = res ? `HTTP ${res.status}` : 'нет связи';
        const arrived = await messageArrived(chatId, markedText, auth);
        if (arrived === true) { console.log(`FP Tools AR: → чат ${chatId} (дошло, проверено по чату)`); return; }
        if (arrived === null) throw maybeSentError(chatId, why);
        try { ({ res, json } = await postChatMessage(chatId, markedText, auth.csrf_token)); }
        catch (e) { if (e.maybeSent) throw maybeSentError(chatId, 'нет связи'); throw e; }
        if (res.status >= 500) throw maybeSentError(chatId, `HTTP ${res.status}`);
    }
    // отказ из-за csrf (HTTP 400, error: 1): запрос не выполнялся, берём свежий csrf и пробуем ещё раз
    if (runnerFailed(res, json) && (res.status === 400 || /csrf/i.test(String(json?.error || json?.response?.error || '')))) {
        const fresh = await getFreshAuthFromPage();
        if (fresh?.csrf_token) {
            let r2;
            try { r2 = await postChatMessage(chatId, markedText, fresh.csrf_token); }
            catch (e) { if (e.maybeSent) throw maybeSentError(chatId, 'нет связи'); throw e; }
            if (r2.res.status >= 500) throw maybeSentError(chatId, `HTTP ${r2.res.status}`);
            if (runnerFailed(r2.res, r2.json)) throw new Error(`FunPay runner: ${r2.json?.error || r2.json?.response?.error || r2.json?.response?.url || 'HTTP ' + r2.res.status}`);
            console.log(`FP Tools AR: → чат ${chatId} (со свежим csrf)`);
            return;
        }
    }
    if (runnerFailed(res, json)) throw new Error(`FunPay runner: ${json?.error || json?.response?.error || json?.response?.url || 'HTTP ' + res.status}`);
    console.log(`FP Tools AR: → чат ${chatId}`);
}

// 3.0: upload an image (data URL) to FunPay and send it to a chat, in the background.
async function sendChatImage(chatId, dataUrl, auth) {

    const blob = await (await fetch(dataUrl)).blob();
    const fd = new FormData();
    fd.append('file', new File([blob], 'image.png', { type: blob.type || 'image/png' }));
    fd.append('file_id', '0');

    const upRes = await fetchWithRetry('https://funpay.com/file/addChatImage', {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        body: fd
    });
    if (!upRes.ok) throw new Error(`uploadImage HTTP ${upRes.status}`);
    const upJson = await upRes.json().catch(() => ({}));
    const fileId = upJson.fileId;
    if (!fileId) throw new Error('addChatImage: no fileId');

    const payload = {
        objects: '[]',
        request: JSON.stringify({ action: 'chat_message', data: { node: chatId, last_message: -1, content: '', image_id: fileId } }),
        csrf_token: auth.csrf_token
    };
    let res;
    try {
        res = await fetchWithRetry('https://funpay.com/runner/', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
            body: new URLSearchParams(payload)
        });
    } catch (e) {
        if (e.maybeSent) throw maybeSentError(chatId, 'нет связи, картинка');
        throw e;
    }
    if (res.status >= 500) throw maybeSentError(chatId, `HTTP ${res.status}, картинка`);
    const json = await res.json().catch(() => null);
    if (runnerFailed(res, json)) throw new Error(`FunPay runner: ${json?.error || json?.response?.error || 'HTTP ' + res.status}`);
    console.log(`FP Tools AR: 🖼 → чат ${chatId}`);
}

// 3.0: send autoreply content that may contain [image:dataURL] tags. Pieces are sent in the
// SAME ORDER they appear in the text - so "text [image:...]" sends text then image, and
// "[image:...] text" sends image then text. This is the send-order control (order = position).
async function sendReplyContent(chatId, content, auth, images, sendOrder) {
    const imgs = Array.isArray(images) ? images.filter(Boolean) : [];
    const text = (content || '').trim();
    const order = (sendOrder === 'image_first') ? 'image_first' : 'text_first';

    // текст и картинки не зависят друг от друга: если что-то одно не ушло, второе всё равно отправится
    let textErr = null;
    const sendText = async () => {
        if (!text) return;
        try { await sendChatMessage(chatId, text, auth); }
        catch (e) { textErr = e; console.error('FP Tools AR: текст автоответа не отправился', e.message); }
    };
    const sendImages = async (delayFirst) => {
        for (let i = 0; i < imgs.length; i++) {
            try {
                if (delayFirst || i > 0) await new Promise(r => setTimeout(r, 400));
                await sendChatImage(chatId, imgs[i], auth);
            } catch (e) {
                console.error('FP Tools AR: ошибка отправки картинки автоответа', e.message);
            }
        }
    };

    // Send in the chosen order (text→image OR image→text), in the background.
    if (order === 'image_first') {
        await sendImages(false);
        if (text && imgs.length) await new Promise(r => setTimeout(r, 400));
        await sendText();
    } else {
        await sendText();
        await sendImages(!!text);
    }
    // «не удалось узнать, дошло ли» считаем отправленным: повтор мог бы прислать дубль
    if (textErr && !imgs.length && !textErr.maybeSent) throw textErr;
}

async function sendReviewReply(orderId, text, auth, rating) {

    const stars = (rating >= 1 && rating <= 5) ? rating : '';
    const markedText = text ? (text + BOT_MARKER) : text;
    const payload = new URLSearchParams({ orderId, text: markedText, rating: stars, authorId: auth.userId, csrf_token: auth.csrf_token });
    const res = await fetchWithRetry('https://funpay.com/orders/review', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest', cookie: `golden_key=${auth.golden_key}` },
        body: payload
    });
    if (!res.ok) throw new Error(`sendReviewReply HTTP ${res.status}`);
}

function applyVariables(template, vars = {}) {
    const h = new Date().getHours();
    const greeting = h >= 5 && h < 12 ? 'Доброе утро!' : h >= 12 && h < 18 ? 'Добрый день!' : 'Добрый вечер!';
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateStr = `${pad(now.getDate())}.${pad(now.getMonth()+1)}.${now.getFullYear()}`;
    const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const orderLink = vars.orderId ? `https://funpay.com/orders/${vars.orderId}/` : '';

    return template
        
        .replace(/{buyername}/gi,  vars.buyerName  || '')
        .replace(/{lotname}/gi,    vars.lotName    || '')
        .replace(/{orderid}/gi,    vars.orderId    || '')
        .replace(/{orderlink}/gi,  orderLink)
        .replace(/{welcome}/gi,    greeting)
        .replace(/{date}/gi,       `${dateStr} ${timeStr}`)
        
        .replace(/\$username/g,     vars.buyerName  || '')
        .replace(/\$order_id/g,     vars.orderId    || '')
        .replace(/\$order_link/g,   orderLink)
        .replace(/\$order_title/g,  vars.lotName    || '')
        .replace(/\$order_desc/g,   vars.lotName    || '')
        .replace(/\$game/g,         vars.game       || '')
        .replace(/\$category/g,     vars.category   || '')
        .replace(/\$date/g,         dateStr)
        .replace(/\$time/g,         timeStr)
        .replace(/\$chat_name/g,    vars.buyerName  || '');
}

async function atomicUpdate(updater) {
    const { fpToolsAutoReplies = {} } = await chrome.storage.local.get('fpToolsAutoReplies');
    updater(fpToolsAutoReplies);
    await chrome.storage.local.set({ fpToolsAutoReplies });
}

async function isBlacklisted(username, feature) {
    const { fpToolsBlacklist = [] } = await chrome.storage.local.get('fpToolsBlacklist');
    const entry = fpToolsBlacklist.find(e => e.username.toLowerCase() === username?.toLowerCase());
    if (!entry) return false;
    if (feature === 'delivery'     && entry.blockDelivery)     return true;
    if (feature === 'response'     && entry.blockResponse)     return true;
    if (feature === 'notification' && entry.blockNotification) return true;
    return false;
}

async function handleGreeting(msg, auth, settings) {
    if (!settings.greetingEnabled || !settings.greetingText) return;

    
    if (getMessageType(msg.messageText) === 'DEAR_VENDORS') return;

    
    if (settings.ignoreSystemMessages && getMessageType(msg.messageText) !== 'NON_SYSTEM') return;

    
    if (await isBlacklisted(msg.buyerName, 'response')) return;

    
    const cooldownDays = parseFloat(settings.greetingCooldownDays || 0);
    const greetedTimestamps = settings.greetedTimestamps || {};
    const lastGreeted = greetedTimestamps[msg.chatId] || 0;
    const cooldownMs = cooldownDays * 24 * 60 * 60 * 1000;

    if (cooldownDays > 0 && Date.now() - lastGreeted < cooldownMs) return;

    
    if (settings.onlyNewChats) {
        const greetedUsers = settings.greetedUsers || [];
        if (greetedUsers.includes(msg.chatId)) return;
    } else {
        const greetedUsers = settings.greetedUsers || [];
        if (greetedUsers.includes(msg.chatId) && cooldownDays === 0) return;
    }

    const text = applyVariables(settings.greetingText, { buyerName: msg.buyerName, chatId: msg.chatId });

    try {
        await sendReplyContent(msg.chatId, text, auth, settings.greetingImages, settings.greetingSendOrder);
        await atomicUpdate(s => {
            const arr = s.greetedUsers || [];
            if (!arr.includes(msg.chatId)) arr.push(msg.chatId);
            s.greetedUsers = arr;
            const ts = s.greetedTimestamps || {};
            ts[msg.chatId] = Date.now();
            s.greetedTimestamps = ts;
        });
        console.log(`FP Tools AR: приветствие → ${msg.chatId}`);
    } catch (e) {
        console.error('FP Tools AR: ошибка приветствия', e.message);
    }
}

async function handleKeywords(msg, auth, settings) {
    if (!settings.keywordsEnabled || !settings.keywords?.length) return;
    if (getMessageType(msg.messageText) !== 'NON_SYSTEM') return;
    if (await isBlacklisted(msg.buyerName, 'response')) return;

    // 3.0: strip zero-width identifier chars and collapse whitespace before matching.
    // Bug fix: exact-match ("точно") commands failed because incoming messages can carry
    // invisible zero-width chars (FunPay/identifier signatures) or trailing whitespace, so
    // `lower === kw` never matched even when the message WAS the command. "contains" survived
    // by accident. Now both modes compare against a cleaned string.
    const clean = msg.messageText
        .replace(/[\u200B\u200C\u200D\uFEFF\u2060]/g, '')  // zero-width chars
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    for (const rule of settings.keywords) {
        const kw = rule.keyword
            .replace(/[\u200B\u200C\u200D\uFEFF\u2060]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        if (!kw) continue;
        const matches = rule.matchMode === 'contains' ? clean.includes(kw) : clean === kw;
        if (matches) {
            const text = applyVariables(rule.response, { buyerName: msg.buyerName });
            try {
                await sendReplyContent(msg.chatId, text, auth, rule.images, rule.sendOrder);
                return;
            } catch (e) {
                console.error('FP Tools AR: ошибка keyword', e.message);
            }
        }
    }
}

async function handleReview(msg, auth, settings) {
    if (!settings.autoReviewEnabled && !settings.bonusForReviewEnabled) return;
    const msgType = getMessageType(msg.messageText);
    if (msgType !== 'NEW_FEEDBACK' && msgType !== 'FEEDBACK_CHANGED') return;

    const orderMatch = msg.messageText.match(RX.ORDER_ID);
    if (!orderMatch) return;
    const orderId = orderMatch[1];

    const alreadyReplied = (settings.repliedOrderIds || []).includes(orderId);
    if (alreadyReplied && msgType === 'NEW_FEEDBACK') return;

    try {
        let stars = null;
        let lotName = '';
        const order = await apiOrder(orderId);
        if (order) {
            if (order.role !== 'seller') return;
            const review = order.review;
            if (!review || review.rating == null) return;           // отзыв удалён/ещё не виден
            // На НОВЫЙ отзыв, на который уже есть ответ (ответили вручную или раньше) - не отвечаем повторно.
            if (msgType === 'NEW_FEEDBACK' && review.reply && String(review.reply).trim()) return;
            stars = Number(review.rating);
            lotName = orderTitle(order);
        } else {
            const orderRes = await fetchWithRetry(`https://funpay.com/orders/${orderId}/`);
            if (!orderRes.ok) throw new Error(`HTTP ${orderRes.status}`);
            const orderData = await parseViaOffscreen(await orderRes.text(), 'parseOrderPageForReview');
            if (!orderData) return;
            stars   = typeof orderData === 'object' ? orderData.stars   : orderData;
            lotName = typeof orderData === 'object' ? (orderData.lotName || '') : '';
        }
        if (!(stars >= 1 && stars <= 5)) return;
        const vars = { buyerName: msg.buyerName, lotName, orderId };

        if (settings.autoReviewEnabled && settings.reviewTemplates?.[stars]?.trim()) {
            const text = applyVariables(settings.reviewTemplates[stars], vars);
            try {
                await sendReviewReply(orderId, text, auth, stars);
                await atomicUpdate(s => {
                    const ids = s.repliedOrderIds || [];
                    if (!ids.includes(orderId)) ids.push(orderId);
                    if (ids.length > 500) ids.splice(0, ids.length - 500);
                    s.repliedOrderIds = ids;
                });
                // attached review images go to the chat (the review endpoint can't carry images)
                const rImgs = settings.reviewTemplateImages && settings.reviewTemplateImages[stars];
                if (Array.isArray(rImgs) && rImgs.length) {
                    for (const dataUrl of rImgs) {
                        try { await sendChatImage(msg.chatId, dataUrl, auth); await new Promise(r => setTimeout(r, 400)); }
                        catch (e) { console.error('FP Tools AR: review image error', e.message); }
                    }
                }
            } catch (e) {
                console.error(`FP Tools AR: ошибка ответа на отзыв #${orderId}`, e.message);
            }
        }

        if (settings.bonusForReviewEnabled && stars === 5) {
            let bonusText = '';
            if (settings.bonusMode === 'single' && settings.singleBonusText) bonusText = settings.singleBonusText;
            else if (settings.bonusMode === 'random' && settings.randomBonuses?.length)
                bonusText = settings.randomBonuses[Math.floor(Math.random() * settings.randomBonuses.length)];
            if (bonusText?.trim()) {
                // FIX 2.8.2 (№1): задержка перед отправкой подарка за отзыв.
                // Ответ на отзыв (sendReviewReply) и подарок (сообщение в чат) шли
                // встык - в некоторых случаях FunPay глотал
                // ОТВЕТ НА ОТЗЫВ, если сразу после него летело сообщение. Пауза
                // настраивается (bonusForReviewDelaySec), по умолчанию 4 секунды.
                const delaySec = Number(settings.bonusForReviewDelaySec);
                const delayMs = (Number.isFinite(delaySec) && delaySec >= 0 ? delaySec : 4) * 1000;
                if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
                try { await sendReplyContent(msg.chatId, applyVariables(bonusText, vars), auth); }
                catch (e) { console.error(`FP Tools AR: ошибка бонуса #${orderId}`, e.message); }
            }
        }
    } catch (e) {
        console.error(`FP Tools AR: ошибка обработки отзыва #${orderId}`, e.message);
    }
}

// FIX 2.8.2 (№12): проверка, что в заказе Я - ПРОДАВЕЦ. Кэшируем результат по
// orderId, чтобы не дёргать страницу заказа повторно в одном цикле.
const _sellerCheckCache = new Map();

async function verifyIAmSeller(orderId) {
    if (!orderId) return true; // нет orderId - не блокируем (старое поведение)
    if (_sellerCheckCache.has(orderId)) return _sellerCheckCache.get(orderId);
    const order = await apiOrder(orderId);
    if (order) {
        const ok = order.role === 'seller';
        _sellerCheckCache.set(orderId, ok);
        if (_sellerCheckCache.size > 300) _sellerCheckCache.clear();
        return ok;
    }
    try {
        const res = await fetchWithRetry(`https://funpay.com/orders/${orderId}/`);
        if (!res.ok) return true; // не смогли проверить - не ломаем автоответы
        const html = await res.text();
        const info = await parseViaOffscreen(html, 'parseOrderParticipants');
        // iAmSeller === false → это МОЯ покупка, блокируем. null/undefined → не уверены, пропускаем.
        const ok = !(info && info.iAmSeller === false);
        _sellerCheckCache.set(orderId, ok);
        if (_sellerCheckCache.size > 300) _sellerCheckCache.clear();
        return ok;
    } catch (e) {
        return true; // при ошибке - не блокируем
    }
}

function isMyOwnAction(messageText, myUsername) {
    if (!messageText || !myUsername) return false;
    const clean = String(messageText)
        .replace(/[\u200B\u200C\u200D\uFEFF\u2060\u2061\u2064]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const esc = myUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${esc}([^\\p{L}\\p{N}_]|$)`, 'iu');
    return re.test(clean);
}

async function handleOrderPurchased(msg, auth, settings) {
    if (!settings.newOrderReplyEnabled || !settings.newOrderReplyText) return;

    const orderMatch = msg.messageText.match(RX.ORDER_ID);
    const orderId = orderMatch ? orderMatch[1] : null;
    const vars = { buyerName: msg.buyerName, orderId, orderLink: orderId ? `https://funpay.com/orders/${orderId}/` : '' };
    const text = applyVariables(settings.newOrderReplyText, vars);

    
    if (await isBlacklisted(msg.buyerName, 'response')) return;

    
    const repliedOrders = settings.repliedNewOrders || [];
    if (orderId && repliedOrders.includes(orderId)) return;

    try {
        await sendReplyContent(msg.chatId, text, auth, settings.newOrderReplyImages, settings.newOrderReplySendOrder);
        if (orderId) {
            await atomicUpdate(s => {
                const arr = s.repliedNewOrders || [];
                if (!arr.includes(orderId)) arr.push(orderId);
                if (arr.length > 200) arr.splice(0, arr.length - 200);
                s.repliedNewOrders = arr;
            });
        }
        console.log(`FP Tools AR: ответ на новый заказ #${orderId} → чат ${msg.chatId}`);
    } catch (e) {
        console.error('FP Tools AR: ошибка ответа на новый заказ', e.message);
    }
}

async function handleOrderConfirmed(msg, auth, settings) {
    if (!settings.orderConfirmReplyEnabled || !settings.orderConfirmReplyText) return;

    const orderMatch = msg.messageText.match(RX.ORDER_ID);
    const orderId = orderMatch ? orderMatch[1] : null;
    const vars = { buyerName: msg.buyerName, orderId };
    const text = applyVariables(settings.orderConfirmReplyText, vars);

    
    const replied = settings.repliedConfirmedOrders || [];
    if (orderId && replied.includes(orderId)) return;

    if (await isBlacklisted(msg.buyerName, 'response')) return;

    try {
        await sendReplyContent(msg.chatId, text, auth, settings.orderConfirmReplyImages, settings.orderConfirmReplySendOrder);
        if (orderId) {
            await atomicUpdate(s => {
                const arr = s.repliedConfirmedOrders || [];
                if (!arr.includes(orderId)) arr.push(orderId);
                if (arr.length > 200) arr.splice(0, arr.length - 200);
                s.repliedConfirmedOrders = arr;
            });
        }
        console.log(`FP Tools AR: ответ на подтверждение заказа #${orderId}`);
    } catch (e) {
        console.error('FP Tools AR: ошибка ответа на подтверждение', e.message);
    }
}

async function handleAutoDelivery(msg, auth, settings) {
    if (!settings.autoDeliveryEnabled) return;

    const msgType = getMessageType(msg.messageText);
    if (msgType !== 'ORDER_PURCHASED') return;

    const orderMatch = msg.messageText.match(RX.ORDER_ID);
    if (!orderMatch) return;
    const orderId = orderMatch[1];

    
    if (await isBlacklisted(msg.buyerName, 'delivery')) return;

    
    const delivered = settings.deliveredOrderIds || [];
    if (delivered.includes(orderId)) return;

    try {
        const { fpToolsAutoDeliveryLots = {} } = await chrome.storage.local.get('fpToolsAutoDeliveryLots');
        const hasLotConfigs = Object.keys(fpToolsAutoDeliveryLots).length > 0;

        let secrets = null, lotId = null, buyerChatId = null;
        const order = await apiOrder(orderId);
        if (order) {
            if (order.role !== 'seller') return;
            if (order.status !== 'paid') return;                     // уже возвращён/закрыт - не выдаём
            secrets = orderSecretsText(order) || null;
        }
        // ID лота (offer id) в API нет - страницу заказа читаем только если он реально нужен
        // (есть настройки выдачи по лотам) или API недоступен.
        if (!order || hasLotConfigs) {
            const orderRes = await fetchWithRetry(`https://funpay.com/orders/${orderId}/`);
            if (orderRes.ok) {
                const orderInfo = await parseViaOffscreen(await orderRes.text(), 'parseOrderPageForDelivery');
                if (orderInfo) {
                    lotId = orderInfo.lotId;
                    buyerChatId = orderInfo.buyerChatId;
                    if (!order) secrets = orderInfo.secrets;
                }
            } else if (!order) {
                return;
            }
        }
        const chatId = msg.chatId || buyerChatId;
        const deliveryConfig = lotId ? fpToolsAutoDeliveryLots[String(lotId)] : null;

        let deliveryText = '';

        if (deliveryConfig?.mode === 'template' && deliveryConfig.text) {
            deliveryText = applyVariables(deliveryConfig.text, { buyerName: msg.buyerName, orderId });
        } else if (deliveryConfig?.mode === 'secrets' && secrets) {
            deliveryText = secrets;
        } else if (secrets && !deliveryConfig) {
            
            deliveryText = secrets;
        }

        if (!deliveryText?.trim() || !chatId) return;

        
        const parts = deliveryText.split(/\$sleep=(\d+\.?\d*)/i);
        let sentAny = false;
        try {
            for (let i = 0; i < parts.length; i++) {
                if (/^\d+\.?\d*$/.test(parts[i])) {
                    const sleepSec = parseFloat(parts[i]);
                    await new Promise(r => setTimeout(r, sleepSec * 1000));
                } else if (parts[i].trim()) {
                    await sendChatMessage(chatId, parts[i].trim(), auth);
                    sentAny = true;
                    if (i < parts.length - 1) await new Promise(r => setTimeout(r, 500));
                }
            }
        } catch (e) {
            // Если хоть одна часть дошла или неизвестно, дошла ли, заказ считаем выданным:
            // повторная выдача прислала бы покупателю товар второй раз.
            if (!sentAny && !e.maybeSent) throw e;
            console.error(`FP Tools AR: авто-выдача #${orderId} прервалась, повторно не отправляю:`, e.message);
        }

        await atomicUpdate(s => {
            const arr = s.deliveredOrderIds || [];
            if (!arr.includes(orderId)) arr.push(orderId);
            if (arr.length > 200) arr.splice(0, arr.length - 200);
            s.deliveredOrderIds = arr;
        });
        console.log(`FP Tools AR: авто-выдача → заказ #${orderId}, чат ${chatId}`);

    } catch (e) {
        console.error(`FP Tools AR: ошибка авто-выдачи #${orderId}`, e.message);
    }
}

async function notifyDearVendors(msg) {
    const tabs = await chrome.tabs.query({ url: 'https://funpay.com/*' });
    tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, {
            action: 'fpToolsDearVendors',
            chatId: msg.chatId,
            buyerName: msg.buyerName
        }).catch(() => {});
    });
}

// Ответы на заказы и автовыдача идут по одному: из ленты событий и из списка чатов
// одновременно один и тот же заказ не обработается. Внутри очереди настройки читаются заново,
// чтобы отметки "уже ответили / уже выдали" были свежими.
let _orderQueue = Promise.resolve();
function inOrderQueue(fn) {
    const p = _orderQueue.then(fn, fn);
    _orderQueue = p.catch(() => {});
    return p;
}
async function freshReplies() {
    return (await chrome.storage.local.get('fpToolsAutoReplies')).fpToolsAutoReplies || {};
}

/**
 * События заказов из ленты (/api/events/get): order.paid и order.closed по своим продажам.
 * Актуальный статус берём из /api/orders/get; обработчики не повторяют то, что уже сделали.
 * Ошибка (нет авторизации, API не ответил) пробрасывается: ленту дочитают позже с того же курсора.
 */
export async function handleOrderEvents(uid, events) {
    const s = await freshReplies();
    if (!(s.newOrderReplyEnabled || s.orderConfirmReplyEnabled || s.autoDeliveryEnabled)) return;
    const wanted = events.filter((e) => e.order.role === 'seller' && (e.type === 'order.paid' || e.type === 'order.closed'));
    if (!wanted.length) return;
    const auth = await getAuth();
    if (auth.paused || !auth.csrf_token || String(auth.userId) !== String(uid)) throw new Error('нет авторизации для ленты');
    const orders = await apiGetOrders(wanted.map((e) => e.order.order_uid), { fresh: true });
    for (const e of wanted) {
        const o = orders.get(e.order.order_uid);
        if (!o || o.role !== 'seller' || !o.chat || !o.chat.node_name) continue;
        const paid = e.type === 'order.paid';
        if (paid && o.status !== 'paid') continue;
        const msg = {
            chatId: o.chat.node_name,
            messageId: null,
            messageText: `${paid ? 'оплатил заказ' : 'подтвердил успешное выполнение заказа'} #${o.order_uid}`,
            buyerName: (o.buyer && o.buyer.name) || '',
            msgType: paid ? 'ORDER_PURCHASED' : 'ORDER_CONFIRMED',
        };
        await inOrderQueue(async () => {
            const cur = await freshReplies();
            if (paid) {
                await handleOrderPurchased(msg, auth, cur);
                await handleAutoDelivery(msg, auth, await freshReplies());
            } else {
                await handleOrderConfirmed(msg, auth, cur);
            }
        });
    }
}

const RUNNER_TAG_KEY = 'fpToolsAutoResponderTag';
let __arCycleRunning = false;
let _arDone = { version: -1, userId: null };   // какую версию списка чатов уже обработали

export async function runAutoResponderCycle() {
    if (__arCycleRunning) return;          // a cycle is already in flight - skip this trigger
    __arCycleRunning = true;
    try {
        await _runAutoResponderCycleInner();
    } finally {
        __arCycleRunning = false;
    }
}

async function _runAutoResponderCycleInner() {
    const { fpToolsAutoReplies = {} } = await chrome.storage.local.get('fpToolsAutoReplies');

    const anyEnabled =
        fpToolsAutoReplies.greetingEnabled      ||
        fpToolsAutoReplies.keywordsEnabled      ||
        fpToolsAutoReplies.autoReviewEnabled    ||
        fpToolsAutoReplies.bonusForReviewEnabled||
        fpToolsAutoReplies.newOrderReplyEnabled ||
        fpToolsAutoReplies.orderConfirmReplyEnabled ||
        fpToolsAutoReplies.autoDeliveryEnabled;

    if (!anyEnabled) return;

    const auth = await getAuth();
    if (auth.paused || !auth.golden_key || !auth.csrf_token || !auth.userId) return;

    try {
        // Один общий опрос runner с тегом из прошлого ответа (chat_runner.js). Если список
        // чатов не менялся с прошлой успешной обработки - делать нечего.
        let snap;
        try { snap = await getChatBookmarks(auth); }
        catch (e) { console.warn('FP Tools AR:', e.message); return; }
        if (!snap.html) return;
        if (snap.version === _arDone.version && _arDone.userId === String(auth.userId)) return;

        const chats = await parseViaOffscreen(snap.html, 'parseChatList');
        if (!Array.isArray(chats)) return;
        const { fpToolsAutoReplies: fresh = {} } = await chrome.storage.local.get('fpToolsAutoReplies');

        const lastSeen = fresh.lastSeenMsgIds || {};
        // Состояние «что уже обработано» принадлежит конкретному аккаунту. После
        // переключения аккаунта все его чаты выглядели бы новыми, и автоответчик ответил
        // бы в каждый - поэтому для другого userId сначала молча «засеваем» маркеры.
        const stateOwner = fresh.autoResponderUserId != null ? String(fresh.autoResponderUserId) : null;
        const isFirstRun = !fresh.autoResponderSeeded || (stateOwner !== null && stateOwner !== String(auth.userId));

        const updates = {}; // chatId -> newest msgId to persist
        const textUpdates = {}; // chatId -> last handled message text 

        // оплату и подтверждение берём из ленты событий, а по списку чатов только пока лента не работает
        const feedOn = eventsAvailable(auth.userId) && eventsFeedActive(auth.userId);

        // Все заказы из событий этого цикла - одним запросом к FunPay API (пачки по 10);
        // обработчики ниже берут их из кэша клиента.
        if (!isFirstRun) {
            const uids = [];
            for (const chat of chats) {
                if (chat.lastByBot) continue;
                const seen = lastSeen[chat.chatId] || 0;
                const isNew = chat.nodeMsg != null ? chat.nodeMsg > seen
                    : (chat.isUnread && !((fresh.processedMessageIds || []).includes(chat.msgId)));
                if (!isNew) continue;
                const t = getMessageType(chat.messageText);
                if (feedOn && (t === 'ORDER_PURCHASED' || t === 'ORDER_CONFIRMED')) continue;
                if (ORDER_EVENT_TYPES.has(t)) {
                    const m = String(chat.messageText).match(RX.ORDER_ID);
                    if (m) uids.push(m[1]);
                }
            }
            if (uids.length) {
                try { await apiGetOrders(uids); }
                catch (e) { console.warn('FP Tools AR: FunPay API (пакетно):', e.message); }
            }
        }

        for (const chat of chats) {
            const nodeMsg = chat.nodeMsg;            // last message id in the chat
            const userMsg = chat.userMsg;            // last id the account has read
            const prevSeen = lastSeen[chat.chatId] || 0;

            let hasNew;
            if (nodeMsg != null) {
                hasNew = nodeMsg > prevSeen;
            } else {
                hasNew = chat.isUnread && !( (fresh.processedMessageIds || []).includes(chat.msgId) );
            }
            if (chat.lastByBot) {
                if (nodeMsg != null) updates[chat.chatId] = Math.max(prevSeen, nodeMsg);
                continue;
            }

            if (!hasNew) continue;

            // Always advance our per-chat marker so we never re-handle this id, even on first run.
            if (nodeMsg != null) updates[chat.chatId] = Math.max(prevSeen, nodeMsg);

            if (isFirstRun) continue; 
            const lastText = (fresh.lastHandledText || {})[chat.chatId];
            const isSameText = lastText != null && lastText === chat.messageText;

            const msgType = getMessageType(chat.messageText);
            const msg = {
                chatId:      chat.chatId,
                messageId:   chat.msgId,
                messageText: chat.messageText,
                buyerName:   chat.chatName,
                msgType
            };

            const iAmInitiator = isMyOwnAction(chat.messageText, auth.username);

            if (msgType === 'DEAR_VENDORS') {
                await notifyDearVendors(msg);
            } else if (feedOn && (msgType === 'ORDER_PURCHASED' || msgType === 'ORDER_CONFIRMED')) {
                // заказ обработает лента событий
            } else if (msgType === 'ORDER_PURCHASED' || msgType === 'ORDER_CONFIRMED'
                       || msgType === 'NEW_FEEDBACK' || msgType === 'FEEDBACK_CHANGED') {
                const _oid = (msg.messageText.match(RX.ORDER_ID) || [])[1] || null;
                let iAmSeller = true;
                if (iAmInitiator) {
                    iAmSeller = false;
                } else {
                    iAmSeller = await verifyIAmSeller(_oid);
                }
                if (!iAmSeller) {
                    console.log(`FP Tools AR: пропуск события по заказу #${_oid} - это моя покупка, не реагируем.`);
                } else if (msgType === 'ORDER_PURCHASED') {
                    await inOrderQueue(async () => {
                        await handleOrderPurchased(msg, auth, await freshReplies());
                        await handleAutoDelivery(msg, auth, await freshReplies());
                    });
                } else if (msgType === 'ORDER_CONFIRMED') {
                    await inOrderQueue(async () => handleOrderConfirmed(msg, auth, await freshReplies()));
                } else {
                    await handleReview(msg, auth, fresh);
                }
            } else if (msgType === 'NON_SYSTEM' && !isSameText) {
                await handleGreeting(msg, auth, fresh);
                await handleKeywords(msg, auth, fresh);
            }

            // remember the text we just handled for this chat (text guard above)
            textUpdates[chat.chatId] = chat.messageText;
        }

        if (Object.keys(updates).length > 0 || Object.keys(textUpdates).length > 0 || isFirstRun) {
            await atomicUpdate(s => {
                const m = s.lastSeenMsgIds || {};
                for (const [cid, id] of Object.entries(updates)) {
                    m[cid] = Math.max(m[cid] || 0, id);
                }
                // cap size
                const keys = Object.keys(m);
                if (keys.length > 1000) {
                    // drop the lowest-id (oldest) entries
                    keys.sort((a, b) => m[a] - m[b]).slice(0, keys.length - 1000).forEach(k => delete m[k]);
                }
                s.lastSeenMsgIds = m;

                const t = s.lastHandledText || {};
                for (const [cid, txt] of Object.entries(textUpdates)) t[cid] = txt;
                const tkeys = Object.keys(t);
                if (tkeys.length > 1000) {
                    // drop oldest by id ordering if available, else arbitrary
                    tkeys.slice(0, tkeys.length - 1000).forEach(k => delete t[k]);
                }
                s.lastHandledText = t;

                s.autoResponderSeeded = true;
                s.autoResponderUserId = auth.userId;
            });
        }
        _arDone = { version: snap.version, userId: String(auth.userId) };

    } catch (e) {
        console.error('FP Tools AR: ошибка цикла', e.message);
    }
}

export async function resetAutoResponderState() {
    _arDone = { version: -1, userId: null };
    await chrome.storage.local.remove(RUNNER_TAG_KEY);
    // also clear per-chat tracking so re-enabling re-seeds cleanly
    const { fpToolsAutoReplies = {} } = await chrome.storage.local.get('fpToolsAutoReplies');
    const keys = ['lastSeenMsgIds', 'lastHandledText', 'autoResponderSeeded', 'autoResponderUserId'];
    if (!keys.some(k => k in fpToolsAutoReplies)) return;   // нечего сбрасывать - не пишем
    for (const k of keys) delete fpToolsAutoReplies[k];
    await chrome.storage.local.set({ fpToolsAutoReplies });
}