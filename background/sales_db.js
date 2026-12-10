/*
 * FP Tools — хранилище заказов в IndexedDB.
 *
 * Зачем: раньше все заказы лежали одним объектом в chrome.storage.local,
 * который ограничен ~10 МБ. На ~18800 заказах квота кончалась
 * (Resource::kQuotaBytes quota exceeded) и сбор статистики падал.
 * IndexedDB такого лимита не имеет — туда влезают все 65к+ заказов.
 *
 * Экспортирует глобальный объект FPTSalesDB со следующим API:
 *   await FPTSalesDB.putOrders(arrayOfOrders)   — добавить/обновить заказы (ключ orderId)
 *   await FPTSalesDB.getAllAsMap()              — { orderId: order, ... } (как старый fpToolsSalesData)
 *   await FPTSalesDB.getAllAsArray()            — [order, ...]
 *   await FPTSalesDB.count()                    — число заказов
 *   await FPTSalesDB.getMeta(key)               — служебное значение (firstOrderId/lastOrderId/lastUpdate)
 *   await FPTSalesDB.setMeta(key, value)
 *   await FPTSalesDB.clearAll()                 — стереть всё
 *   await FPTSalesDB.migrateFromLocalStorage()  — однократный перенос старых данных из chrome.storage.local
 */
(function (root) {
    'use strict';

    const DB_NAME = 'fpt-sales-db';
    const DB_VERSION = 1;
    const STORE_ORDERS = 'orders';
    const STORE_META = 'meta';

    const KEY_PATH = 'orderId';
    const INDEXES = [['orderDate', 'orderDate']];
    // Своя база у каждого аккаунта FunPay. Старая общая база (DB_NAME) остаётся за аккаунтом,
    // которому она принадлежит; остальные аккаунты получают базу DB_NAME-<userId>.
    const _dbPromises = new Map();
    const OWNER_KEY = 'fptOrdersDbOwner:' + DB_NAME;
    let _ownerCheck = null;

    function openByName(name) {
        if (_dbPromises.has(name)) return _dbPromises.get(name);
        const p = new Promise((resolve, reject) => {
            const req = indexedDB.open(name, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_ORDERS)) {
                    const os = db.createObjectStore(STORE_ORDERS, { keyPath: KEY_PATH });
                    INDEXES.forEach(([n, k]) => os.createIndex(n, k, { unique: false }));
                }
                if (!db.objectStoreNames.contains(STORE_META)) {
                    db.createObjectStore(STORE_META, { keyPath: 'k' });
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => { db.close(); _dbPromises.delete(name); };
                db.onclose = () => { _dbPromises.delete(name); };
                resolve(db);
            };
            req.onerror = () => { _dbPromises.delete(name); reject(req.error); };
            req.onblocked = () => { _dbPromises.delete(name); reject(new Error('IndexedDB open blocked')); };
        });
        _dbPromises.set(name, p);
        return p;
    }

    async function sampleKeys(db) {
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE_ORDERS, 'readonly').objectStore(STORE_ORDERS).getAllKeys(null, 5);
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => resolve([]);
            } catch (_) { resolve([]); }
        });
    }

    // чья старая общая база: решаем один раз и запоминаем
    async function legacyOwner(uid) {
        const saved = (await chrome.storage.local.get(OWNER_KEY))[OWNER_KEY];
        if (saved) return saved;
        if (_ownerCheck) return _ownerCheck;
        _ownerCheck = (async () => {
            const db = await openByName(DB_NAME);
            const keys = await sampleKeys(db);
            let owner = null;
            if (!keys.length) owner = String(uid);
            else if (true && typeof root.fptOwnsOrders === 'function') {
                const own = await root.fptOwnsOrders(keys.map(String));
                if (own === true) owner = String(uid);
                else if (own === false) owner = 'other';
            } else owner = String(uid);
            if (owner) await chrome.storage.local.set({ [OWNER_KEY]: owner });
            return owner;
        })().finally(() => { _ownerCheck = null; });
        return _ownerCheck;
    }

    async function openDB() {
        const uid = typeof root.fptCurrentUserId === 'function' ? await root.fptCurrentUserId() : null;
        if (!uid) return openByName(DB_NAME);
        const owner = await legacyOwner(uid);
        // не удалось проверить (нет связи): работаем в своей базе, старую не трогаем
        return openByName(owner === String(uid) ? DB_NAME : `${DB_NAME}-${uid}`);
    }

    function txDone(tx) {
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error || new Error('tx aborted'));
            tx.onerror = () => reject(tx.error);
        });
    }

    async function putOrders(orders) {
        if (!orders || !orders.length) return;
        const db = await openDB();
        const tx = db.transaction(STORE_ORDERS, 'readwrite');
        const store = tx.objectStore(STORE_ORDERS);
        for (const o of orders) {
            if (o && typeof o.orderId === 'string') store.put(o);
        }
        await txDone(tx);
    }

    async function getAllAsArray() {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const req = db.transaction(STORE_ORDERS, 'readonly').objectStore(STORE_ORDERS).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    async function getAllAsMap() {
        const arr = await getAllAsArray();
        const map = {};
        for (const o of arr) map[o.orderId] = o;
        return map;
    }

    async function count() {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const req = db.transaction(STORE_ORDERS, 'readonly').objectStore(STORE_ORDERS).count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async function getMeta(key) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const req = db.transaction(STORE_META, 'readonly').objectStore(STORE_META).get(key);
            req.onsuccess = () => resolve(req.result ? req.result.v : null);
            req.onerror = () => reject(req.error);
        });
    }

    async function setMeta(key, value) {
        const db = await openDB();
        const tx = db.transaction(STORE_META, 'readwrite');
        tx.objectStore(STORE_META).put({ k: key, v: value });
        await txDone(tx);
    }

    async function clearAll() {
        const db = await openDB();
        const tx = db.transaction([STORE_ORDERS, STORE_META], 'readwrite');
        tx.objectStore(STORE_ORDERS).clear();
        tx.objectStore(STORE_META).clear();
        await txDone(tx);
    }

    // Однократный перенос старых данных из chrome.storage.local в IndexedDB.
    // Возвращает число перенесённых заказов. Если в IndexedDB уже что-то есть
    // или мигрировать нечего — возвращает 0 и ничего не трогает.
    async function migrateFromLocalStorage() {
        try {
            const already = await count();
            const flag = await getMeta('migratedFromLocal');
            if (flag) return 0;
            if (already > 0) { await setMeta('migratedFromLocal', true); return 0; }

            const data = await chrome.storage.local.get([
                'fpToolsSalesData', 'fpToolsFirstOrderId', 'fpToolsLastOrderId', 'fpToolsSalesLastUpdate'
            ]);
            const old = data.fpToolsSalesData;
            if (!old || typeof old !== 'object') { await setMeta('migratedFromLocal', true); return 0; }

            const orders = Object.values(old).filter(o => o && typeof o.orderId === 'string');
            if (orders.length) await putOrders(orders);

            if (data.fpToolsFirstOrderId) await setMeta('firstOrderId', data.fpToolsFirstOrderId);
            if (data.fpToolsLastOrderId) await setMeta('lastOrderId', data.fpToolsLastOrderId);
            if (data.fpToolsSalesLastUpdate) await setMeta('lastUpdate', data.fpToolsSalesLastUpdate);
            await setMeta('migratedFromLocal', true);

            // Освобождаем квоту: убираем гигантский объект из storage.local.
            // Оставляем lastUpdate как маленькое значение для обратной совместимости UI.
            try {
                await chrome.storage.local.remove(['fpToolsSalesData', 'fpToolsFirstOrderId', 'fpToolsLastOrderId']);
            } catch (_) {}

            console.log(`FP Tools: перенесено ${orders.length} заказов из storage.local в IndexedDB. Квота освобождена.`);
            return orders.length;
        } catch (e) {
            console.warn('FP Tools: миграция заказов в IndexedDB не удалась:', e && e.message);
            return 0;
        }
    }

    const api = {
        putOrders,
        getAllAsArray,
        getAllAsMap,
        count,
        getMeta,
        setMeta,
        clearAll,
        migrateFromLocalStorage,
    };

    root.FPTSalesDB = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
