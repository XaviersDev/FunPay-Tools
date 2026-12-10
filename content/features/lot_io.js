// content/features/lot_io.js

const IMPORT_PROCESS_KEY = 'fpToolsLotImportProcess'; // <-- ДОБАВЛЕНА ЭТА СТРОКА

// --- Функции для управления UI прогресс-бара экспорта ---

function createExportProgressBar() {
    // Удаляем старый бар, если он вдруг остался
    document.getElementById('fp-tools-export-progress-bar')?.remove();

    const bar = createElement('div', { id: 'fp-tools-export-progress-bar' });
    bar.innerHTML = `
        <div class="progress-bar-fill"></div>
        <div class="progress-bar-text">Подготовка к экспорту...</div>
    `;
    document.body.appendChild(bar);

    // Небольшая задержка перед анимацией появления
    requestAnimationFrame(() => {
        bar.style.transform = 'translateY(0)';
    });
}

function updateExportProgressBar(current, total, lotTitle) {
    const bar = document.getElementById('fp-tools-export-progress-bar');
    if (!bar) return;

    const fill = bar.querySelector('.progress-bar-fill');
    const text = bar.querySelector('.progress-bar-text');
    const percentage = total > 0 ? (current / total) * 100 : 0;

    fill.style.width = `${percentage}%`;
    text.textContent = `Экспорт [${current}/${total}]: ${lotTitle}`;
}

function removeExportProgressBar() {
    const bar = document.getElementById('fp-tools-export-progress-bar');
    if (!bar) return;
    
    // Анимация исчезновения
    bar.style.transform = 'translateY(100%)';
    // Удаляем элемент из DOM после завершения анимации
    setTimeout(() => bar.remove(), 500);
}


function initializeLotIO() {
    // Проверяем, был ли уже инициализирован
    const page = document.querySelector('.fp-tools-page-content[data-page="lot_io"]');
    if (!page || page.dataset.initialized) return;

    const exportBtn = document.getElementById('lot-io-export-btn');
    const importBtn = document.getElementById('lot-io-import-btn');
    const hiddenFileInput = document.getElementById('lot-io-import-file');

    exportBtn.addEventListener('click', showExportModal);
    importBtn.addEventListener('click', () => hiddenFileInput.click());
    hiddenFileInput.addEventListener('change', handleFileImport);

    renderPendingImports();

    page.dataset.initialized = 'true';
}

async function showExportModal() {
    const modal = document.getElementById('lot-io-export-modal');
    const listContainer = modal.querySelector('.lot-io-category-list');
    modal.style.display = 'flex';
    listContainer.innerHTML = '<div class="fp-import-loader"></div>';

    try {
        const response = await chrome.runtime.sendMessage({ action: 'getUserCategories' });
        if (!response.success) throw new Error(response.error);

        const categories = response.data;
        if (categories && categories.length > 0) {
            listContainer.innerHTML = categories.map(cat => `
                <label class="lot-io-category-item">
                    <input type="checkbox" data-id="${cat.id}">
                    <span>${cat.name} (${cat.lots.length} лотов)</span>
                </label>
            `).join('');

            modal.querySelector('#lot-io-select-all').onclick = () => {
                const firstCheckbox = listContainer.querySelector('input');
                if (!firstCheckbox) return;
                const isChecked = firstCheckbox.checked;
                listContainer.querySelectorAll('input').forEach(cb => cb.checked = !isChecked);
            };

            modal.querySelector('#lot-io-export-confirm').onclick = async () => {
                const selectedCategoryIds = Array.from(listContainer.querySelectorAll('input:checked')).map(cb => cb.dataset.id);
                if (selectedCategoryIds.length === 0) {
                    showNotification('Выберите хотя бы одну категорию для экспорта.', true);
                    return;
                }
                modal.style.display = 'none';
                await startExportProcess(categories, selectedCategoryIds);
            };

        } else {
            listContainer.innerHTML = '<div class="fp-import-empty">Не найдено категорий на вашем профиле.</div>';
        }
    } catch (error) {
        listContainer.innerHTML = `<div class="fp-import-empty">Ошибка загрузки категорий: ${error.message}</div>`;
    }

    modal.querySelector('.fp-tools-modal-close').onclick = () => modal.style.display = 'none';
}

async function startExportProcess(allCategories, selectedCategoryIds) {
    const lotsToExport = [];
    allCategories.forEach(cat => {
        if (selectedCategoryIds.includes(cat.id)) {
            lotsToExport.push(...cat.lots);
        }
    });
    
    if (lotsToExport.length === 0) {
        showNotification('В выбранных категориях нет лотов для экспорта.', true);
        return;
    }

    createExportProgressBar();

    const exportedData = [];
    let processedCount = 0;
    const totalLots = lotsToExport.length;

    try {
        for (const lot of lotsToExport) {
            processedCount++;
            updateExportProgressBar(processedCount, totalLots, lot.title);

            try {
                const response = await chrome.runtime.sendMessage({
                    action: 'getLotForExport',
                    offerId: lot.id,
                    nodeId: lot.nodeId
                });
                if (response.success) {
                    exportedData.push({
                        sourceTitle: lot.title,
                        sourceCategory: lot.categoryName,
                        data: response.data
                    });
                } else {
                    throw new Error(response.error);
                }
            } catch (e) {
                console.error(`Ошибка при экспорте лота "${lot.title}": ${e.message}`);
                // Можно добавить маркер ошибки в UI, если нужно
            }
            await new Promise(resolve => setTimeout(resolve, 300)); // Задержка между запросами
        }

        if (exportedData.length > 0) {
            const blob = new Blob([JSON.stringify(exportedData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `funpay_lots_export_${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showNotification(`Экспорт ${exportedData.length} лотов завершен!`, false);
        } else {
            showNotification('Не удалось экспортировать ни одного лота.', true);
        }
    } finally {
        removeExportProgressBar();
    }
}


// Файл лотов в любом из известных видов → [{ sourceTitle, sourceCategory, data }]
function normalizeImportedLots(raw) {
    let list = raw;
    if (!Array.isArray(list)) {
        list = raw && (raw.lots || raw.data || raw.items || raw.offers);
        if (!list && raw && typeof raw === 'object') {
            const vals = Object.values(raw);
            list = vals.length && vals.every(v => v && typeof v === 'object') ? vals : [raw];
        }
    }
    if (!Array.isArray(list)) return [];

    const clean = (fields) => {
        const data = {};
        for (const [k, v] of Object.entries(fields || {})) {
            if (v === undefined || v === null || typeof v === 'object' && !Array.isArray(v)) continue;
            if (Array.isArray(v)) data[k] = k === 'fields[images]' ? v.join(',') : v.join('\n');
            else if (typeof v === 'boolean') data[k] = v ? 'on' : '';
            else data[k] = String(v);
        }
        if (!data.node_id && fields && (fields.nodeId || fields.node)) data.node_id = String(fields.nodeId || fields.node);
        if (typeof data.answer === 'string') {
            if (data.answer.trim() && !(data['fields[payment_msg][ru]'] || '').trim()) data['fields[payment_msg][ru]'] = data.answer;
            delete data.answer;
        }
        if ((data.secrets || '').trim() && data.auto_delivery === undefined) data.auto_delivery = 'on';
        ['query', 'location', 'csrf_token', 'nodeId', 'node', 'order_msg'].forEach(k => delete data[k]);
        data.offer_id = '0';
        return data;
    };

    return list.map((item, i) => {
        if (!item || typeof item !== 'object') return null;
        const wrapped = item.data && typeof item.data === 'object' && !Array.isArray(item.data);
        const data = clean(wrapped ? item.data : item);
        if (!data.node_id) return null;
        const title = (wrapped && item.sourceTitle) || data['fields[summary][ru]'] || data['fields[summary][en]'] || `Лот #${i + 1}`;
        return { sourceTitle: title, sourceCategory: (wrapped && item.sourceCategory) || data.node_id, data };
    }).filter(Boolean);
}

function handleFileImport(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const raw = JSON.parse(String(e.target.result).replace(/^\uFEFF/, ''));
            const lots = normalizeImportedLots(raw);
            if (lots.length === 0) {
                throw new Error("В файле не нашлось лотов (у каждого лота должен быть раздел node_id).");
            }
            fptImpPreview(lots, file.name);
        } catch (error) {
            showNotification(`Ошибка чтения файла: ${error.message}`, true);
        }
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = ''; // Сбрасываем input
}

// ============================================================================
// Импорт лотов: окно предпросмотра, окно прогресса с журналом ответов FunPay
// и списком лотов (рисуются только видимые строки, поэтому 100 000 лотов не тормозят).
// ============================================================================

const FPT_IMP_STATUS = { p: 'В очереди', s: 'Создан', e: 'Ошибка', k: 'Пропущен' };
let fptImp = null;          // полное состояние для окна: { titles, cats, codes[], err, log[], ...summary }
let fptImpFilter = 'all';
let fptImpQuery = '';
let fptImpView = null;      // индексы, которые сейчас показывает список лотов
let fptImpTab = 'log';
let fptImpReloadT = 0;

function fptImpEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function fptImpDur(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return 'меньше минуты';
    const dd = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    if (dd) return `${dd} дн ${h} ч`;
    return h ? `${h} ч ${mm} мин` : `${mm} мин`;
}
function fptImpTime(t) {
    try { return new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (_) { return ''; }
}

// цвета окна берём у меню FP Tools, чтобы окно было в той же теме
function fptImpTheme(el) {
    const pop = document.querySelector('.fp-tools-popup');
    if (!pop) return;
    const cs = getComputedStyle(pop);
    ['bg', 'head', 'text', 'muted', 'faint', 'border', 'surface', 'surface-2', 'hover', 'field', 'accent', 'accent-soft', 'on-accent', 'shadow']
        .forEach((k) => { const v = cs.getPropertyValue('--fptm-' + k); if (v) el.style.setProperty('--fptm-' + k, v.trim()); });
}

function fptImpStyles() {
    if (document.getElementById('fpt-imp-css')) return;
    const st = document.createElement('style');
    st.id = 'fpt-imp-css';
    st.textContent = `
.fpt-imp-ov{position:fixed;inset:0;z-index:2147483000;background:rgba(32,33,36,.5);display:flex;align-items:center;justify-content:center;padding:16px;font:14px/1.45 Roboto,"Segoe UI",Arial,sans-serif}
.fpt-imp{--a:var(--fptm-accent,#1b75bb);--bg:var(--fptm-bg,#fff);--bd:var(--fptm-border,#dadce0);--tx:var(--fptm-text,#202124);--mu:var(--fptm-muted,#5f6368);--fa:var(--fptm-faint,#80868b);--hv:var(--fptm-hover,#f1f3f4);--fd:var(--fptm-field,#fff);
 width:min(820px,100%);max-height:min(92vh,880px);display:flex;flex-direction:column;background:var(--bg);color:var(--tx);border-radius:8px;box-shadow:0 1px 3px rgba(60,64,67,.3),0 4px 12px 4px rgba(60,64,67,.15);overflow:hidden}
.fpt-imp *{box-sizing:border-box}
.fpt-imp-hd{display:flex;align-items:center;gap:12px;padding:18px 24px 10px}
.fpt-imp-hd h3{margin:0;font-size:18px;font-weight:500;color:var(--tx);flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fpt-imp-chip{font-size:13px;color:var(--mu);white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
.fpt-imp-chip::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--fa)}
.fpt-imp-chip.run::before{background:var(--a)}.fpt-imp-chip.ok::before{background:#188038}.fpt-imp-chip.warn::before{background:#e37400}
.fpt-imp-x{border:0;background:none;color:var(--mu);font-size:22px;line-height:1;cursor:pointer;width:36px;height:36px;border-radius:50%;margin-right:-8px}
.fpt-imp-x:hover{background:var(--hv);color:var(--tx)}
.fpt-imp-bd{padding:6px 24px 8px;overflow:auto;display:flex;flex-direction:column;gap:14px;min-height:0}
.fpt-imp-bar{height:4px;background:var(--hv);overflow:hidden;display:flex;border-radius:2px}
.fpt-imp-bar i{display:block;height:100%}
.fpt-imp-bar .b-s{background:var(--a)}.fpt-imp-bar .b-e{background:#d93025}.fpt-imp-bar .b-k{background:var(--fa)}
.fpt-imp-stats{display:flex;flex-wrap:wrap;gap:6px 28px}
.fpt-imp-st{display:flex;align-items:baseline;gap:6px;min-width:0}
.fpt-imp-st b{order:2;font-size:15px;font-weight:500;color:var(--tx);font-variant-numeric:tabular-nums}
.fpt-imp-st span{order:1;font-size:13px;color:var(--mu)}
.fpt-imp-st.e b{color:#d93025}
.fpt-imp-now{font-size:13px;color:var(--mu);display:flex;flex-direction:column;gap:1px;padding-left:12px;border-left:2px solid var(--a)}
.fpt-imp-now strong{color:var(--tx);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fpt-imp-tabs{display:flex;gap:4px;border-bottom:1px solid var(--bd);align-items:center}
.fpt-imp-tabs .sp{flex:1}
.fpt-imp-tab{border:0;background:none;color:var(--mu);font-weight:500;font-size:14px;padding:10px 12px;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}
.fpt-imp-tab:hover{color:var(--tx)}
.fpt-imp-tab.on{color:var(--a);border-bottom-color:var(--a)}
.fpt-imp-lnk{border:0;background:none;color:var(--a);font-size:13px;font-weight:500;cursor:pointer;padding:6px 8px;border-radius:4px;white-space:nowrap}
.fpt-imp-lnk:hover{background:var(--hv)}
.fpt-imp-lnk[hidden]{display:none}
.fpt-imp-pane{display:none;flex-direction:column;gap:10px;min-height:0}
.fpt-imp-pane.on{display:flex}
.fpt-imp-log{height:300px;overflow:auto;border:1px solid var(--bd);border-radius:4px}
.fpt-imp-li{padding:7px 12px;border-bottom:1px solid var(--bd)}
.fpt-imp-li:last-child{border-bottom:0}
.fpt-imp-li.has-raw{cursor:pointer}
.fpt-imp-li.has-raw:hover{background:var(--hv)}
.fpt-imp-li .l1{display:flex;gap:10px;align-items:baseline;font-size:13px;min-width:0}
.fpt-imp-li .tm{color:var(--fa);font-variant-numeric:tabular-nums;flex:none;font-size:12px}
.fpt-imp-li .dot{width:6px;height:6px;border-radius:50%;flex:none;align-self:center;background:var(--fa)}
.fpt-imp-li.ok .dot{background:#188038}.fpt-imp-li.err .dot{background:#d93025}.fpt-imp-li.retry .dot,.fpt-imp-li.wait .dot{background:#e37400}.fpt-imp-li.info .dot{background:var(--a)}
.fpt-imp-li.err .ms{color:#d93025}
.fpt-imp-li .ti{color:var(--tx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:45%}
.fpt-imp-li .ms{color:var(--mu);min-width:0;overflow-wrap:anywhere}
.fpt-imp-li .hc{color:var(--fa);font-size:11px;flex:none;margin-left:auto}
.fpt-imp-li pre{display:none;margin:6px 0 2px;padding:8px 10px;background:var(--hv);border-radius:4px;color:var(--tx);font:12px/1.45 "Roboto Mono",Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
.fpt-imp-li.open pre{display:block}
.fpt-imp-empty{padding:28px;text-align:center;color:var(--fa);font-size:13px}
.fpt-imp-filters{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.fpt-imp-f{border:1px solid var(--bd);background:var(--bg);color:var(--tx);font-size:13px;border-radius:4px;padding:4px 10px;cursor:pointer}
.fpt-imp-f:hover{background:var(--hv)}
.fpt-imp-f.on{border-color:var(--a);color:var(--a);background:var(--fptm-accent-soft,rgba(27,117,187,.08))}
.fpt-imp-q{flex:1;min-width:160px;background:var(--fd);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:6px 10px;font-size:13px;outline:none}
.fpt-imp-q:focus{border-color:var(--a);box-shadow:inset 0 0 0 1px var(--a)}
.fpt-imp-list{height:300px;overflow:auto;border:1px solid var(--bd);border-radius:4px;position:relative}
.fpt-imp-row{position:absolute;left:0;right:0;height:34px;display:flex;align-items:center;gap:10px;padding:0 12px;border-bottom:1px solid var(--bd);font-size:13px}
.fpt-imp-row:hover{background:var(--hv)}
.fpt-imp-row .n{color:var(--fa);width:56px;flex:none;font-variant-numeric:tabular-nums;font-size:12px}
.fpt-imp-row .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--tx)}
.fpt-imp-row .s{flex:none;font-size:12px;color:var(--mu);max-width:40%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fpt-imp-row.c-s .s{color:#188038}.fpt-imp-row.c-e .s{color:#d93025}.fpt-imp-row.c-k .s{color:var(--fa)}
.fpt-imp-row.cur{background:var(--fptm-accent-soft,rgba(27,117,187,.08))}
.fpt-imp-row button{flex:none;border:0;background:none;color:var(--a);border-radius:4px;font-size:12px;font-weight:500;padding:3px 6px;cursor:pointer}
.fpt-imp-row button:hover{background:var(--hv)}
.fpt-imp-ft{display:flex;flex-wrap:wrap;gap:8px;padding:12px 24px 18px;align-items:center}
.fpt-imp-ft .sp{flex:1}
.fpt-imp-btn{border:0;background:none;color:var(--a);border-radius:4px;padding:8px 12px;font-size:14px;font-weight:500;cursor:pointer;white-space:nowrap}
.fpt-imp-btn:hover{background:var(--hv)}
select.fpt-imp-btn{border:1px solid var(--bd);color:var(--tx);background:var(--fd);padding:7px 8px;font-weight:400}
.fpt-imp-btn.pri{background:var(--a);color:var(--fptm-on-accent,#fff);padding:8px 18px}
.fpt-imp-btn.pri:hover{box-shadow:0 1px 2px rgba(60,64,67,.3),0 1px 3px 1px rgba(60,64,67,.15)}
.fpt-imp-btn.dng{color:#d93025}
.fpt-imp-btn[hidden]{display:none}
.fpt-imp-btn:disabled{opacity:.6;cursor:default}
.fpt-imp-cats{border:1px solid var(--bd);border-radius:4px;max-height:220px;overflow:auto}
.fpt-imp-cat{display:flex;justify-content:space-between;gap:10px;padding:7px 12px;border-bottom:1px solid var(--bd);font-size:13px}
.fpt-imp-cat:last-child{border-bottom:0}
.fpt-imp-cat span:last-child{color:var(--mu);flex:none;font-variant-numeric:tabular-nums}
.fpt-imp-row2{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px;color:var(--mu)}
.fpt-imp-row2 select{background:var(--fd);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:5px 8px;font-size:13px}
.fpt-imp-note{font-size:12px;color:var(--fa)}
@media (max-width:640px){.fpt-imp-hd,.fpt-imp-bd,.fpt-imp-ft{padding-left:16px;padding-right:16px}.fpt-imp-tabs{flex-wrap:wrap}.fpt-imp-li .tm{display:none}.fpt-imp-row button{display:none}.fpt-imp-row .n{width:44px}.fpt-imp-li .ti{max-width:35%}}
`;
    document.head.appendChild(st);
}

function fptImpShell(id, title) {
    fptImpStyles();
    document.getElementById(id)?.remove();
    const ov = document.createElement('div');
    ov.className = 'fpt-imp-ov';
    ov.id = id;
    ov.innerHTML = `<div class="fpt-imp" role="dialog" aria-modal="true"><div class="fpt-imp-hd"><h3></h3><span class="fpt-imp-chip" hidden></span><button class="fpt-imp-x" title="Закрыть" aria-label="Закрыть">×</button></div><div class="fpt-imp-bd"></div><div class="fpt-imp-ft"></div></div>`;
    ov.querySelector('h3').textContent = title;
    fptImpTheme(ov.querySelector('.fpt-imp'));
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('.fpt-imp-x').onclick = close;
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    return ov;
}

// ---------- предпросмотр файла перед запуском
function fptImpPreview(lots, fileName) {
    const ov = fptImpShell('fpt-imp-preview', 'Импорт лотов');
    const bd = ov.querySelector('.fpt-imp-bd');
    const byCat = new Map();
    lots.forEach((l) => { const k = String(l.sourceCategory || l.data.node_id); byCat.set(k, (byCat.get(k) || 0) + 1); });
    const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
    bd.innerHTML = `
      <div class="fpt-imp-stats">
        <div class="fpt-imp-st"><b>${lots.length.toLocaleString('ru-RU')}</b><span>Лотов в файле</span></div>
        <div class="fpt-imp-st"><b>${cats.length.toLocaleString('ru-RU')}</b><span>Разделов</span></div>
      </div>
      <div class="fpt-imp-cats">${cats.slice(0, 300).map(([k, n]) => `<div class="fpt-imp-cat"><span>${fptImpEsc(/^\d+$/.test(k) ? 'Раздел ' + k : k)}</span><span>${n}</span></div>`).join('')}${cats.length > 300 ? `<div class="fpt-imp-cat"><span>И ещё ${cats.length - 300} разделов</span><span></span></div>` : ''}</div>
      <div class="fpt-imp-row2">Пауза между лотами
        <select class="fpt-imp-gap"><option value="4">4 сек</option><option value="6">6 сек</option><option value="10">10 сек</option><option value="15">15 сек</option></select>
        <span class="fpt-imp-eta"></span></div>`;
    const name = bd.parentElement.parentElement.querySelector('h3');
    name.textContent = fileName ? `Импорт: ${fileName}` : 'Импорт лотов';
    const sel = bd.querySelector('.fpt-imp-gap');
    const eta = bd.querySelector('.fpt-imp-eta');
    const upd = () => { eta.textContent = `займёт примерно ${fptImpDur(lots.length * Number(sel.value) * 1000)}`; };
    sel.onchange = upd; upd();
    const ft = ov.querySelector('.fpt-imp-ft');
    ft.innerHTML = `<span class="sp"></span><button class="fpt-imp-btn" data-a="no">Отмена</button><button class="fpt-imp-btn pri" data-a="go">Начать импорт</button>`;
    ft.querySelector('[data-a=no]').onclick = () => ov.remove();
    ft.querySelector('[data-a=go]').onclick = async (e) => {
        e.target.disabled = true;
        e.target.textContent = 'Запускаю…';
        try {
            const r = await chrome.runtime.sendMessage({ action: 'startLotImport', lots, fileName, gapSec: Number(sel.value) });
            if (r && r.success === false) throw new Error(r.error || 'не удалось запустить');
            ov.remove();
            fptImpOpen();
        } catch (err) {
            e.target.disabled = false;
            e.target.textContent = 'Начать импорт';
            showNotification('Импорт не запустился: ' + err.message, true);
        }
    };
}

// ---------- окно прогресса
async function fptImpOpen() {
    let r;
    try { r = await chrome.runtime.sendMessage({ action: 'getLotImportState' }); } catch (_) {}
    const d = r && r.data;
    if (!d) { showNotification('Сейчас импорта нет.', false); renderPendingImports(); return; }
    fptImp = { ...d, codes: d.codes.split(''), seq: 0 };
    fptImpView = null;
    const ov = fptImpShell('fpt-imp-progress', d.name || 'Импорт лотов');
    const bd = ov.querySelector('.fpt-imp-bd');
    bd.innerHTML = `
      <div class="fpt-imp-bar"><i class="b-s"></i><i class="b-e"></i><i class="b-k"></i></div>
      <div class="fpt-imp-stats">
        <div class="fpt-imp-st s"><b data-k="ok">0</b><span>Создано</span></div>
        <div class="fpt-imp-st e"><b data-k="err">0</b><span>Ошибки</span></div>
        <div class="fpt-imp-st"><b data-k="skip">0</b><span>Пропущено</span></div>
        <div class="fpt-imp-st"><b data-k="pending">0</b><span>В очереди</span></div>
      </div>
      <div class="fpt-imp-now"><strong class="nw-t"></strong><span class="nw-s"></span></div>
      <div class="fpt-imp-tabs"><button class="fpt-imp-tab" data-t="log">Ответы FunPay</button><button class="fpt-imp-tab" data-t="lots">Все лоты</button><span class="sp"></span><button class="fpt-imp-lnk" data-a="log">Скачать журнал</button><button class="fpt-imp-lnk" data-a="rest">Скачать несозданные</button></div>
      <div class="fpt-imp-pane" data-p="log"><div class="fpt-imp-log"></div></div>
      <div class="fpt-imp-pane" data-p="lots">
        <div class="fpt-imp-filters">
          <button class="fpt-imp-f" data-f="all">Все</button><button class="fpt-imp-f" data-f="p">В очереди</button>
          <button class="fpt-imp-f" data-f="s">Созданы</button><button class="fpt-imp-f" data-f="e">Ошибки</button><button class="fpt-imp-f" data-f="k">Пропущены</button>
          <input class="fpt-imp-q" placeholder="Поиск по названию" type="search">
        </div>
        <div class="fpt-imp-list"><div class="fpt-imp-sp"></div></div>
      </div>`;
    const ft = ov.querySelector('.fpt-imp-ft');
    ft.innerHTML = `
      <button class="fpt-imp-btn dng" data-a="cancel">Отменить импорт</button>
      <span class="sp"></span>
      <select class="fpt-imp-btn" data-a="gap" title="Пауза между лотами"><option value="4">Пауза 4 сек</option><option value="6">Пауза 6 сек</option><option value="10">Пауза 10 сек</option><option value="15">Пауза 15 сек</option></select>
      <button class="fpt-imp-btn" data-a="postpone">Отложить на сутки</button>
      <button class="fpt-imp-btn" data-a="retry" hidden>Повторить ошибки</button>
      <button class="fpt-imp-btn pri" data-a="pause">Пауза</button>
      <button class="fpt-imp-btn pri" data-a="resume" hidden>Продолжить</button>`;
    const send = (action, extra) => chrome.runtime.sendMessage({ action, ...(extra || {}) }).catch(() => {});
    ft.querySelector('[data-a=pause]').onclick = () => send('pauseLotImport');
    ft.querySelector('[data-a=resume]').onclick = () => send('resumeLotImport');
    ft.querySelector('[data-a=retry]').onclick = () => send('retryLotImportErrors');
    ft.querySelector('[data-a=postpone]').onclick = () => send('postponeLotImport');
    const gapSel = ft.querySelector('[data-a=gap]');
    gapSel.value = String(Math.round((d.gap || 4000) / 1000)) in { 4: 1, 6: 1, 10: 1, 15: 1 } ? String(Math.round((d.gap || 4000) / 1000)) : '4';
    gapSel.onchange = () => send('setLotImportGap', { gapSec: Number(gapSel.value) });
    bd.querySelector('[data-a=log]').onclick = fptImpDownloadLog;
    bd.querySelector('[data-a=rest]').onclick = fptImpDownloadRest;
    ft.querySelector('[data-a=cancel]').onclick = async () => {
        const fin = fptImp && fptImp.state === 'finished';
        if (!fin && !confirm('Отменить импорт?')) return;
        await send('cancelLotImport');
        ov.remove();
        fptImp = null;
        renderPendingImports();
    };
    bd.querySelectorAll('.fpt-imp-tab').forEach((b) => b.onclick = () => { fptImpTab = b.dataset.t; fptImpRender(); });
    bd.querySelectorAll('.fpt-imp-f').forEach((b) => b.onclick = () => { fptImpFilter = b.dataset.f; fptImpView = null; fptImpRender(); });
    const q = bd.querySelector('.fpt-imp-q');
    q.value = fptImpQuery;
    q.oninput = () => { fptImpQuery = q.value.trim().toLowerCase(); fptImpView = null; fptImpRenderList(true); };
    bd.querySelector('.fpt-imp-list').addEventListener('scroll', () => fptImpRenderList(false));
    bd.querySelector('.fpt-imp-log').addEventListener('click', (e) => {
        const li = e.target.closest('.fpt-imp-li.has-raw');
        if (li) li.classList.toggle('open');
    });
    bd.querySelector('.fpt-imp-list').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-skip]');
        if (b) send('skipLotImportItem', { index: Number(b.dataset.skip) });
    });
    fptImpRender();
}

let fptImpRaf = 0;
function fptImpRender() {
    if (fptImpRaf) return;
    fptImpRaf = requestAnimationFrame(() => { fptImpRaf = 0; fptImpRenderNow(); });
}

function fptImpRenderNow() {
    const ov = document.getElementById('fpt-imp-progress');
    if (!ov || !fptImp) return;
    const d = fptImp;
    const c = d.counts || { ok: 0, err: 0, skip: 0, pending: 0 };
    const total = d.total || 1;
    const chip = ov.querySelector('.fpt-imp-chip');
    const st = { running: ['Идёт', 'run'], paused: ['Пауза', 'warn'], postponed: ['Отложен', 'warn'], finished: ['Готово', 'ok'] }[d.state] || ['', ''];
    chip.hidden = !st[0]; chip.textContent = st[0]; chip.className = 'fpt-imp-chip ' + st[1];
    const bar = ov.querySelectorAll('.fpt-imp-bar i');
    bar[0].style.width = (c.ok / total * 100) + '%';
    bar[1].style.width = (c.err / total * 100) + '%';
    bar[2].style.width = (c.skip / total * 100) + '%';
    ov.querySelectorAll('.fpt-imp-st b').forEach((b) => { b.textContent = (c[b.dataset.k] || 0).toLocaleString('ru-RU'); });

    const nt = ov.querySelector('.nw-t'), ns = ov.querySelector('.nw-s');
    if (d.state === 'finished') {
        nt.textContent = 'Импорт закончен';
        ns.textContent = '';
    } else if (d.state === 'postponed') {
        nt.textContent = 'Импорт отложен';
        ns.textContent = d.nextAt ? `Продолжится через ${fptImpDur(d.nextAt - Date.now())}` : '';
    } else if (d.current) {
        nt.textContent = `#${d.current.i + 1} ${d.current.title || ''}`;
        const left = c.pending * (d.gap || 4000);
        const s = d.state === 'paused' ? 'На паузе' : (d.current.error ? d.current.error : 'Создаю лот');
        ns.textContent = `${s}${d.state === 'running' && c.pending ? `. Осталось примерно ${fptImpDur(left)}` : ''}`;
    }

    const ft = ov.querySelector('.fpt-imp-ft');
    const running = d.state === 'running';
    ft.querySelector('[data-a=pause]').hidden = !running;
    ft.querySelector('[data-a=resume]').hidden = running || d.state === 'finished';
    ft.querySelector('[data-a=retry]').hidden = !c.err;
    ft.querySelector('[data-a=postpone]').hidden = d.state === 'finished' || d.state === 'postponed';
    ft.querySelector('[data-a=gap]').hidden = d.state === 'finished';
    ov.querySelector('.fpt-imp-tabs [data-a=rest]').hidden = !(c.err + c.pending);
    ft.querySelector('[data-a=cancel]').textContent = d.state === 'finished' ? 'Закрыть и очистить' : 'Отменить импорт';
    ft.querySelector('[data-a=cancel]').classList.toggle('dng', d.state !== 'finished');

    ov.querySelectorAll('.fpt-imp-tab').forEach((b) => b.classList.toggle('on', b.dataset.t === fptImpTab));
    ov.querySelectorAll('.fpt-imp-pane').forEach((p) => p.classList.toggle('on', p.dataset.p === fptImpTab));
    const cnt = { all: total, p: c.pending, s: c.ok, e: c.err, k: c.skip };
    const names = { all: 'Все', p: 'В очереди', s: 'Созданы', e: 'Ошибки', k: 'Пропущены' };
    ov.querySelectorAll('.fpt-imp-f').forEach((b) => { b.classList.toggle('on', b.dataset.f === fptImpFilter); b.textContent = `${names[b.dataset.f]} ${cnt[b.dataset.f].toLocaleString('ru-RU')}`; });
    if (fptImpTab === 'log') fptImpRenderLog(); else fptImpRenderList(true);
}

function fptImpLogRow(e) {
    const raw = e.raw ? `<pre>${fptImpEsc(e.raw)}</pre>` : '';
    const who = e.i != null ? `<span class="ti">#${e.i + 1} ${fptImpEsc(e.title || '')}</span>` : '';
    return `<div class="fpt-imp-li ${fptImpEsc(e.kind)}${raw ? ' has-raw' : ''}"><div class="l1"><span class="tm">${fptImpTime(e.t)}</span><span class="dot"></span>${who}<span class="ms">${fptImpEsc(e.msg || '')}</span>${e.http ? `<span class="hc">HTTP ${e.http}</span>` : ''}</div>${raw}</div>`;
}

function fptImpRenderLog() {
    const box = document.querySelector('#fpt-imp-progress .fpt-imp-log');
    if (!box) return;
    const list = fptImp.log || [];
    if (!list.length) { box.innerHTML = '<div class="fpt-imp-empty">Ответов пока нет</div>'; delete box.dataset.seq; return; }
    const fresh = fptImp.seq - Number(box.dataset.seq || 0);
    if (box.dataset.seq && box.dataset.id === fptImp.id && fresh >= 0 && fresh < list.length) {
        // дописываем только новые строки сверху, раскрытые строки не сворачиваются
        const html = fresh ? list.slice(-fresh).reverse().map(fptImpLogRow).join('') : '';
        if (html) box.insertAdjacentHTML('afterbegin', html);
        while (box.children.length > 400) box.lastElementChild.remove();
    } else {
        box.innerHTML = list.slice().reverse().map(fptImpLogRow).join('');
    }
    box.dataset.seq = String(fptImp.seq);
    box.dataset.id = fptImp.id;
}

const FPT_IMP_ROW = 34;
function fptImpRenderList(rebuild) {
    const box = document.querySelector('#fpt-imp-progress .fpt-imp-list');
    if (!box || fptImpTab !== 'lots' || !fptImp) return;
    if (!fptImpView) {
        const out = [];
        const codes = fptImp.codes, titles = fptImp.titles, q = fptImpQuery;
        for (let i = 0; i < codes.length; i++) {
            if (fptImpFilter !== 'all' && codes[i] !== fptImpFilter) continue;
            if (q && !String(titles[i] || '').toLowerCase().includes(q)) continue;
            out.push(i);
        }
        fptImpView = out;
        box.scrollTop = Math.min(box.scrollTop, Math.max(0, out.length * FPT_IMP_ROW - box.clientHeight));
    }
    const view = fptImpView;
    let sp = box.querySelector('.fpt-imp-sp');
    sp.style.height = (view.length * FPT_IMP_ROW) + 'px';
    if (!view.length) { box.querySelectorAll('.fpt-imp-row').forEach((r) => r.remove()); if (!box.querySelector('.fpt-imp-empty')) box.insertAdjacentHTML('beforeend', '<div class="fpt-imp-empty">Ничего не найдено</div>'); return; }
    box.querySelector('.fpt-imp-empty')?.remove();
    const first = Math.max(0, Math.floor(box.scrollTop / FPT_IMP_ROW) - 5);
    const last = Math.min(view.length, Math.ceil((box.scrollTop + box.clientHeight) / FPT_IMP_ROW) + 5);
    let html = '';
    for (let k = first; k < last; k++) {
        const i = view[k], code = fptImp.codes[i];
        const status = code === 'e' || (code === 'p' && fptImp.err[i]) ? (fptImp.err[i] || FPT_IMP_STATUS[code]) : FPT_IMP_STATUS[code];
        const canSkip = code === 'p' || code === 'e';
        html += `<div class="fpt-imp-row c-${code}${i === fptImp.currentIndex && fptImp.state !== 'finished' ? ' cur' : ''}" style="top:${k * FPT_IMP_ROW}px"><span class="n">#${i + 1}</span><span class="t" title="${fptImpEsc(fptImp.titles[i])}">${fptImpEsc(fptImp.titles[i] || 'Без названия')}</span><span class="s" title="${fptImpEsc(status)}">${fptImpEsc(status)}</span>${canSkip ? `<button data-skip="${i}">Пропустить</button>` : ''}</div>`;
    }
    box.querySelectorAll('.fpt-imp-row').forEach((r) => r.remove());
    box.insertAdjacentHTML('beforeend', html);
}

// пришёл маленький пакет из фона: обновляем счётчики и одну строку, без перезагрузки всего списка
function fptImpOnUpdate(u) {
    renderPendingImportsSoon();
    if (!fptImp || !document.getElementById('fpt-imp-progress')) return;
    if (u.id !== fptImp.id) { fptImpOpen(); return; }
    Object.assign(fptImp, { state: u.state, counts: u.counts, current: u.current, currentIndex: u.currentIndex, nextAt: u.nextAt, gap: u.gap });
    if (u.finished) fptImp.state = 'finished';
    const e = u.log;
    if (e) {
        fptImp.log.push(e);
        fptImp.seq++;
        if (fptImp.log.length > 400) fptImp.log.splice(0, fptImp.log.length - 400);
        if (e.i != null) {
            const before = fptImp.codes[e.i];
            if (e.kind === 'ok') { fptImp.codes[e.i] = 's'; delete fptImp.err[e.i]; }
            else if (e.kind === 'err') { fptImp.codes[e.i] = 'e'; fptImp.err[e.i] = e.msg; }
            else if (e.kind === 'retry' || e.kind === 'wait') fptImp.err[e.i] = e.msg;
            else if (e.kind === 'info' && /Пропущен/.test(e.msg || '')) fptImp.codes[e.i] = 'k';
            if (before !== fptImp.codes[e.i] && fptImpFilter !== 'all') fptImpView = null;
        } else if (e.kind === 'info') {
            // массовые изменения (повтор ошибок): перечитываем состояние целиком, не чаще раза в секунду
            clearTimeout(fptImpReloadT);
            fptImpReloadT = setTimeout(async () => {
                try {
                    const r = await chrome.runtime.sendMessage({ action: 'getLotImportState' });
                    if (r && r.data && fptImp && r.data.id === fptImp.id) { fptImp = { ...r.data, codes: r.data.codes.split(''), seq: 0 }; fptImpView = null; const b = document.querySelector('#fpt-imp-progress .fpt-imp-log'); if (b) delete b.dataset.seq; fptImpRender(); }
                } catch (_) {}
            }, 800);
        }
    }
    if (fptImp.current && fptImp.current.error) fptImp.err[fptImp.current.i] = fptImp.current.error;
    fptImpRender();
}

function fptImpSave(name, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function fptImpDownloadLog() {
    if (!fptImp) return;
    const lines = (fptImp.log || []).map((e) => {
        let s = `[${new Date(e.t).toLocaleString('ru-RU')}] ${e.kind.toUpperCase()}${e.http ? ' HTTP ' + e.http : ''}`;
        if (e.i != null) s += ` #${e.i + 1} ${e.title || ''}`;
        s += `\n  ${e.msg || ''}`;
        if (e.raw) s += `\n  Ответ FunPay: ${e.raw}`;
        return s;
    });
    fptImpSave(`funpay_import_log_${new Date().toISOString().slice(0, 10)}.txt`, `${fptImp.name}\n\n${lines.join('\n\n')}\n`, 'text/plain;charset=utf-8');
}

async function fptImpDownloadRest() {
    try {
        const r = await chrome.runtime.sendMessage({ action: 'getLotImportRest', which: 'rest' });
        const list = (r && r.data) || [];
        if (!list.length) { showNotification('Несозданных лотов нет.', false); return; }
        fptImpSave(`funpay_lots_not_created_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(list, null, 2), 'application/json');
    } catch (e) { showNotification('Не удалось собрать файл: ' + e.message, true); }
}

let fptImpPendT = 0;
function renderPendingImportsSoon() {
    clearTimeout(fptImpPendT);
    fptImpPendT = setTimeout(renderPendingImports, 400);
}

async function renderPendingImports() {
    const container = document.getElementById('lot-io-pending-imports-list');
    if (!container) return;
    let s = null;
    try {
        const [meta, st] = await Promise.all([
            chrome.storage.local.get(IMPORT_PROCESS_KEY).then((r) => r[IMPORT_PROCESS_KEY]),
            chrome.storage.local.get('fptImportState').then((r) => r.fptImportState),
        ]);
        s = meta;
        if (s && st && st.id === s.id) {
            const c = { ok: 0, err: 0, skip: 0, pending: 0 };
            for (const x of String(st.codes || '')) { if (x === 's') c.ok++; else if (x === 'e') c.err++; else if (x === 'k') c.skip++; else c.pending++; }
            s.counts = c;
        }
    } catch (_) {}
    if (!s) {
        container.innerHTML = '<p class="template-info">Сейчас импорта нет</p>';
        return;
    }
    const total = s.total || (s.lots ? s.lots.length : 0);
    const c = s.counts;
    const stName = { running: 'идёт', paused: 'на паузе', postponed: 'отложен', finished: 'закончен' }[s.state] || s.state;
    container.innerHTML = `<div class="pending-import-item"><span class="pending-import-name"></span><div class="pending-import-actions"><button class="btn open-import-btn">Открыть</button></div></div>`;
    container.querySelector('.pending-import-name').textContent = `${s.name || 'Импорт'}: ${stName}` + (c ? `, создано ${c.ok} из ${total}${c.err ? `, ошибок ${c.err}` : ''}` : '');
    container.querySelector('.open-import-btn').onclick = () => fptImpOpen();
}

// прогресс импорта от background.js (один слушатель на страницу, окно может быть открыто и без меню)
if (!window.__fptImpListener) {
    window.__fptImpListener = true;
    chrome.runtime.onMessage.addListener((request) => {
        if (request.action === 'lotImportProgressUpdate') fptImpOnUpdate(request.data);
    });
}
