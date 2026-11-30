const MODULE_NAME = 'affection-meter';

const DIR_CHAR = 'char';
const DIR_USER = 'user';
const DIRS = [DIR_CHAR, DIR_USER];

const DEFAULT_SETTINGS = {
    enabled: true,
    displayMode: 'both',
    injectPrompt: true,
    min: 0,
    max: 100,
    step: 5,
    variablePathChar: '',
    variablePathUser: '',
    deltaTag: 'auto',
    parseFromText: false,
};

const CANDIDATE_KEYS = {
    char: ['好感度', 'affection', 'Affection', 'affection_value', 'affectionValue', 'char_affection', 'affection_char', 'love'],
    user: ['user_affection', 'affection_user', 'userAffection', 'user_love', 'userLove', 'userFavor'],
};

const ctx = () => SillyTavern.getContext();
const th = () => globalThis.TavernHelper || globalThis.tavernHelper || null;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function getSettings() {
    const { extensionSettings, lodash } = ctx();
    extensionSettings[MODULE_NAME] = lodash.merge(
        structuredClone(DEFAULT_SETTINGS),
        extensionSettings[MODULE_NAME] || {},
    );
    return extensionSettings[MODULE_NAME];
}

function normalizeNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
    return null;
}

function getByPath(obj, path) {
    if (!obj || !path) return undefined;
    return path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

function setByPath(obj, path, value) {
    const seg = path.split('.');
    let cur = obj;
    for (let i = 0; i < seg.length - 1; i++) {
        if (!cur[seg[i]] || typeof cur[seg[i]] !== 'object') cur[seg[i]] = {};
        cur = cur[seg[i]];
    }
    cur[seg[seg.length - 1]] = value;
    return obj;
}

function getLastAiMessageId() {
    const { chat } = ctx();
    if (!Array.isArray(chat)) return -1;
    for (let i = chat.length - 1; i >= 0; i--) if (!chat[i].is_user) return i;
    return -1;
}

function directionLabel(d) {
    return d === DIR_USER ? '💙 我→角色' : '❤️ 角色→我';
}

function directionShort(d) {
    return d === DIR_USER ? '我→角色' : '角色→我';
}

function findAffectionIn(vars, preferredPath, direction) {
    if (!vars || typeof vars !== 'object') return null;
    if (preferredPath) {
        const v = normalizeNumber(getByPath(vars, preferredPath));
        if (v !== null) return { value: v, path: preferredPath };
    }
    for (const key of CANDIDATE_KEYS[direction]) {
        const v = normalizeNumber(vars[key]);
        if (v !== null) return { value: v, path: key };
    }
    if (vars.stat_data && typeof vars.stat_data === 'object') {
        for (const key of CANDIDATE_KEYS[direction]) {
            const v = normalizeNumber(vars.stat_data[key]);
            if (v !== null) return { value: v, path: 'stat_data.' + key };
        }
    }
    return null;
}

function makeTavernHelperSources(direction, preferredPath) {
    const api = th();
    if (!api?.getVariables) return [];
    return [
        {
            id: 'tavern-message',
            label: '酒馆助手 · 消息变量',
            probe() {
                const msgId = getLastAiMessageId();
                if (msgId < 0) return null;
                let vars;
                try { vars = api.getVariables({ type: 'message', message_id: msgId }); } catch { return null; }
                const found = findAffectionIn(vars, preferredPath, direction);
                if (!found) return null;
                const read = () => {
                    try {
                        const id = getLastAiMessageId();
                        if (id < 0) return found.value;
                        const fresh = api.getVariables({ type: 'message', message_id: id });
                        const f2 = findAffectionIn(fresh, preferredPath, direction);
                        return f2 ? f2.value : found.value;
                    } catch { return found.value; }
                };
                const set = (n) => {
                    try {
                        const id = getLastAiMessageId();
                        if (id < 0) return false;
                        const cur = api.getVariables({ type: 'message', message_id: id }) || {};
                        const next = structuredClone(cur);
                        setByPath(next, found.path, n);
                        api.replaceVariables(next, { type: 'message', message_id: id });
                        return true;
                    } catch (e) { console.warn('[Affection] write msg var', e); return false; }
                };
                return { read, set };
            },
        },
        {
            id: 'tavern-chat',
            label: '酒馆助手 · 聊天变量',
            probe() {
                let vars;
                try { vars = api.getVariables({ type: 'chat' }); } catch { return null; }
                const found = findAffectionIn(vars, preferredPath, direction);
                if (!found) return null;
                const read = () => {
                    try {
                        const fresh = api.getVariables({ type: 'chat' });
                        const f2 = findAffectionIn(fresh, preferredPath, direction);
                        return f2 ? f2.value : found.value;
                    } catch { return found.value; }
                };
                const set = (n) => {
                    try {
                        const cur = api.getVariables({ type: 'chat' }) || {};
                        const next = structuredClone(cur);
                        setByPath(next, found.path, n);
                        api.replaceVariables(next, { type: 'chat' });
                        return true;
                    } catch (e) { console.warn('[Affection] write chat var', e); return false; }
                };
                return { read, set };
            },
        },
    ];
}

function makeMetadataSources(direction, preferredPath) {
    return [
        {
            id: 'metadata-statdata',
            label: '聊天元数据 · stat_data',
            probe() {
                const cm = ctx().chatMetadata;
                if (!cm?.stat_data) return null;
                const found = findAffectionIn({ stat_data: cm.stat_data }, preferredPath, direction);
                if (!found) return null;
                const read = () => {
                    const f2 = findAffectionIn({ stat_data: ctx().chatMetadata?.stat_data }, preferredPath, direction);
                    return f2 ? f2.value : found.value;
                };
                const set = (n) => {
                    const { chatMetadata, saveMetadata } = ctx();
                    if (!chatMetadata) return false;
                    if (!chatMetadata.stat_data) chatMetadata.stat_data = {};
                    setByPath(chatMetadata, found.path, n);
                    saveMetadata?.();
                    return true;
                };
                return { read, set };
            },
        },
        {
            id: 'metadata-top',
            label: '聊天元数据',
            probe() {
                const found = findAffectionIn(ctx().chatMetadata, preferredPath, direction);
                if (!found || found.path.startsWith('stat_data.')) return null;
                const read = () => {
                    const f2 = findAffectionIn(ctx().chatMetadata, preferredPath, direction);
                    return f2 ? f2.value : found.value;
                };
                const set = (n) => {
                    const { chatMetadata, saveMetadata } = ctx();
                    if (!chatMetadata) return false;
                    setByPath(chatMetadata, found.path, n);
                    saveMetadata?.();
                    return true;
                };
                return { read, set };
            },
        },
    ];
}

function makeTextSource(direction) {
    if (direction !== DIR_CHAR) {
        return { id: 'text-skip', label: '', probe: () => null };
    }
    return {
        id: 'text-regex',
        label: '文本解析（只读）',
        probe() {
            if (!getSettings().parseFromText) return null;
            const { chat } = ctx();
            const id = getLastAiMessageId();
            if (id < 0) return null;
            const text = chat[id]?.mes || '';
            const m = text.match(/好感度\s*[:：=]?\s*(-?\d+)/) || text.match(/affection\s*[:：=]?\s*(-?\d+)/i);
            if (!m) return null;
            const value = parseInt(m[1], 10);
            return {
                read: () => value,
                set: () => {
                    window.toastr?.warning?.('该好感度来自文本，无法自动写回', 'Affection Meter');
                    return false;
                },
            };
        },
    };
}

function makeOwnSource(direction) {
    const key = direction === DIR_USER ? 'affection_user' : 'affection';
    return {
        id: 'own',
        label: '插件内置',
        probe() {
            const read = () => normalizeNumber(ctx().chatMetadata?.[key]) ?? 50;
            const set = (n) => {
                const { chatMetadata, saveMetadata } = ctx();
                if (!chatMetadata) return false;
                chatMetadata[key] = n;
                saveMetadata?.();
                return true;
            };
            return { read, set };
        },
    };
}

function resolveBinding(direction) {
    const s = getSettings();
    const preferred = direction === DIR_USER ? s.variablePathUser : s.variablePathChar;
    const sources = [
        ...makeTavernHelperSources(direction, preferred),
        ...makeMetadataSources(direction, preferred),
        makeTextSource(direction),
        makeOwnSource(direction),
    ];
    for (const src of sources) {
        let b = null;
        try { b = src.probe(); } catch (e) { console.warn('[Affection] probe', src.id, e); }
        if (b) {
            b.sourceId = src.id;
            b.sourceLabel = src.label;
            return b;
        }
    }
    return null;
}

function readAffection(direction) {
    const s = getSettings();
    const b = resolveBinding(direction);
    const raw = b ? b.read() : 50;
    return clamp(Math.round(raw), s.min, s.max);
}

function writeAffection(direction, value) {
    const s = getSettings();
    const v = clamp(Math.round(value), s.min, s.max);
    const b = resolveBinding(direction);
    if (b) b.set(v);
    updateMeterUI();
    return v;
}

function bootstrapAffection() {
    const { chatMetadata, characters, characterId, saveMetadata } = ctx();
    if (!chatMetadata) return;

    if (!chatMetadata.__affectionBootstrappedChar) {
        let hasExternal = false;
        for (const src of [...makeTavernHelperSources(DIR_CHAR, getSettings().variablePathChar),
                           ...makeMetadataSources(DIR_CHAR, getSettings().variablePathChar),
                           makeTextSource(DIR_CHAR)]) {
            try { if (src.probe()) { hasExternal = true; break; } } catch { }
        }
        if (!hasExternal) {
            const card = characters?.[characterId];
            const texts = [
                card?.description, card?.personality, card?.scenario, card?.first_mes,
                card?.data?.description, card?.data?.personality, card?.data?.scenario, card?.data?.first_mes,
            ];
            let initial = null;
            for (const t of texts) {
                if (typeof t !== 'string') continue;
                const m = t.match(/好感度\s*[:：=]?\s*(-?\d+)/) || t.match(/affection\s*[:：=]?\s*(-?\d+)/i);
                if (m) { initial = parseInt(m[1], 10); break; }
            }
            const s = getSettings();
            chatMetadata.affection = initial !== null ? clamp(initial, s.min, s.max) : 50;
        }
        chatMetadata.__affectionBootstrappedChar = true;
    }

    if (!chatMetadata.__affectionBootstrappedUser) {
        const hasOwn = normalizeNumber(chatMetadata.affection_user) !== null;
        const s = getSettings();
        if (!hasOwn) chatMetadata.affection_user = clamp(50, s.min, s.max);
        chatMetadata.__affectionBootstrappedUser = true;
    }

    saveMetadata?.();
}

function ensureMeterUI() {
    if (document.getElementById('affection-meter-container')) return;
    const container = document.createElement('div');
    container.id = 'affection-meter-container';
    container.innerHTML = `
        <div class="affection-row" data-dir="char" style="display:none">
            <span class="aff-label" style="color:#e07b6e">${directionLabel('char')}</span>
            <button class="aff-btn aff-dec" title="减少（Shift=1）">−</button>
            <span class="aff-value" title="点击输入">50</span>
            <button class="aff-btn aff-inc" title="增加（Shift=1）">+</button>
            <div class="aff-track"><div class="aff-bar"></div></div>
            <span class="aff-source"></span>
        </div>
        <div class="affection-row" data-dir="user" style="display:none">
            <span class="aff-label" style="color:#6ba3e0">${directionLabel('user')}</span>
            <button class="aff-btn aff-dec" title="减少（Shift=1）">−</button>
            <span class="aff-value" title="点击输入">50</span>
            <button class="aff-btn aff-inc" title="增加（Shift=1）">+</button>
            <div class="aff-track"><div class="aff-bar"></div></div>
            <span class="aff-source"></span>
        </div>
    `;
    (document.getElementById('chat') || document.body).prepend(container);

    container.querySelectorAll('.affection-row').forEach(row => {
        const dir = row.dataset.dir;
        row.querySelector('.aff-inc').addEventListener('click', e => {
            const delta = e.shiftKey ? 1 : getSettings().step;
            writeAffection(dir, readAffection(dir) + delta);
        });
        row.querySelector('.aff-dec').addEventListener('click', e => {
            const delta = e.shiftKey ? 1 : getSettings().step;
            writeAffection(dir, readAffection(dir) - delta);
        });
        row.querySelector('.aff-value').addEventListener('click', () => {
            const cur = readAffection(dir);
            const input = window.prompt(`设置「${directionShort(dir)}」好感度（${getSettings().min}-${getSettings().max}）`, String(cur));
            if (input === null) return;
            const n = parseInt(input, 10);
            if (Number.isNaN(n)) { window.toastr?.warning?.('请输入数字', 'Affection Meter'); return; }
            writeAffection(dir, n);
        });
    });
}

function updateMeterUI() {
    const s = getSettings();
    const container = document.getElementById('affection-meter-container');
    if (!container) return;

    container.style.display = s.enabled ? '' : 'none';

    DIRS.forEach(dir => {
        const row = container.querySelector(`.affection-row[data-dir="${dir}"]`);
        if (!row) return;

        const visible = s.displayMode === 'both' || s.displayMode === dir;
        row.style.display = visible ? '' : 'none';
        if (!visible) return;

        const b = resolveBinding(dir);
        const value = readAffection(dir);
        const pct = clamp(((value - s.min) / (s.max - s.min)) * 100, 0, 100);

        const bar = row.querySelector('.aff-bar');
        bar.style.width = `${pct}%`;
        if (pct < 30) bar.style.background = 'linear-gradient(90deg,#e74c3c,#c0392b)';
        else if (pct < 60) bar.style.background = 'linear-gradient(90deg,#f39c12,#e67e22)';
        else bar.style.background = 'linear-gradient(90deg,#2ecc71,#27ae60)';

        row.querySelector('.aff-value').textContent = value;
        row.querySelector('.aff-source').textContent = b ? b.sourceLabel : '';
    });
}

const TAG_CHAR = /\[AFFECTION_CHAR\s*:\s*([+-]?\d+)\]/gi;
const TAG_CHAR_ALT = /\[AFFECTION\s*:\s*char\s*:\s*([+-]?\d+)\]/gi;
const TAG_USER = /\[AFFECTION_USER\s*:\s*([+-]?\d+)\]/gi;
const TAG_USER_ALT = /\[AFFECTION\s*:\s*user\s*:\s*([+-]?\d+)\]/gi;
const TAG_PLAIN = /\[AFFECTION\s*:\s*([+-]?\d+)\]/gi;

function maybeApplyDeltaTag(messageId) {
    const s = getSettings();
    if (s.deltaTag === 'off') return;

    const { chat } = ctx();
    const msg = chat?.[messageId];
    if (!msg || msg.is_user) return;
    const text = msg.mes || '';
    if (!text.includes('[AFFECTION')) return;

    const apply = (dir, delta) => {
        if (!delta) return;
        const b = resolveBinding(dir);
        if (!b) return;
        if (s.deltaTag === 'auto' && b.sourceId !== 'own') return;
        const next = writeAffection(dir, readAffection(dir) + delta);
        window.toastr?.info?.(`${directionShort(dir)} ${delta > 0 ? '+' : ''}${delta} → ${next}`, 'Affection Meter');
    };

    for (const m of text.matchAll(TAG_USER)) apply(DIR_USER, parseInt(m[1], 10));
    for (const m of text.matchAll(TAG_USER_ALT)) apply(DIR_USER, parseInt(m[1], 10));
    for (const m of text.matchAll(TAG_CHAR)) apply(DIR_CHAR, parseInt(m[1], 10));
    for (const m of text.matchAll(TAG_CHAR_ALT)) apply(DIR_CHAR, parseInt(m[1], 10));
    for (const m of text.matchAll(TAG_PLAIN)) apply(DIR_CHAR, parseInt(m[1], 10));
}

function onMessageEvent(messageId) {
    updateMeterUI();
    maybeApplyDeltaTag(messageId);
    setTimeout(updateMeterUI, 600);
}

function onGenerateBefore() {
    const s = getSettings();
    if (!s.enabled || !s.injectPrompt) return;
    const cm = ctx().chatMetadata;
    if (!cm) return;
    cm.__affectionMeter = {
        char: readAffection(DIR_CHAR),
        user: readAffection(DIR_USER),
    };
}

function registerSlashCommand() {
    const { SlashCommandParser, SlashCommand } = ctx();
    const parseDirection = (arg) => (arg === 'char' || arg === 'user') ? arg : null;

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'affection',
        callback: (namedArgs, unnamedArgs) => {
            const raw = (unnamedArgs || '').trim();
            const parts = raw ? raw.split(/\s+/) : [];

            if (parts.length === 0) {
                const c = readAffection(DIR_CHAR);
                const u = readAffection(DIR_USER);
                window.toastr?.info?.(`角色→我：${c}　我→角色：${u}`, 'Affection Meter');
                return `char=${c} user=${u}`;
            }

            const only = parseDirection(parts[0]);
            if (only && parts.length === 1) {
                const v = readAffection(only);
                window.toastr?.info?.(`${directionShort(only)}：${v}`, 'Affection Meter');
                return String(v);
            }

            const action = parts[0];
            if (action === 'set' || action === 'add') {
                let dir = DIR_CHAR;
                let nStr;
                if (parts.length === 2) nStr = parts[1];
                else if (parts.length === 3) { dir = parseDirection(parts[1]) || DIR_CHAR; nStr = parts[2]; }
                else return '用法：/affection set [char|user] <n> | /affection add [char|user] <n>';

                const n = parseInt(nStr, 10);
                if (Number.isNaN(n)) return '数值无效';
                const cur = readAffection(dir);
                const next = writeAffection(dir, action === 'set' ? n : cur + n);
                return `${directionShort(dir)} 已设为 ${next}`;
            }

            return '用法：/affection | /affection char|user | /affection set [char|user] <n> | /affection add [char|user] <n>';
        },
        helpString: '查看/修改好感度。可指定 char（角色→我）或 user（我→角色），默认 char。',
        returns: '当前好感度或操作结果',
    }));
}

async function injectSettingsPanel() {
    const { renderExtensionTemplateAsync, saveSettingsDebounced } = ctx();
    try {
        const html = await renderExtensionTemplateAsync(`third-party/${MODULE_NAME}`, 'settings', {});
        $('#extensions_settings2').append(html);
    } catch (e) {
        console.warn('[Affection] settings template load failed', e);
        return;
    }

    const s = getSettings();

    $('#affection_enabled').prop('checked', s.enabled).on('change', function () {
        s.enabled = $(this).prop('checked'); saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_display_mode').val(s.displayMode).on('change', function () {
        s.displayMode = $(this).val(); saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_inject_prompt').prop('checked', s.injectPrompt).on('change', function () {
        s.injectPrompt = $(this).prop('checked'); saveSettingsDebounced();
    });
    $('#affection_parse_text').prop('checked', s.parseFromText).on('change', function () {
        s.parseFromText = $(this).prop('checked'); saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_step').val(s.step).on('change', function () {
        s.step = Math.max(1, Number($(this).val()) || 5); saveSettingsDebounced();
    });
    $('#affection_min').val(s.min).on('change', function () {
        s.min = Number($(this).val()) || 0; saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_max').val(s.max).on('change', function () {
        s.max = Number($(this).val()) || 100; saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_variable_path_char').val(s.variablePathChar).on('input', function () {
        s.variablePathChar = $(this).val().trim(); saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_variable_path_user').val(s.variablePathUser).on('input', function () {
        s.variablePathUser = $(this).val().trim(); saveSettingsDebounced(); updateMeterUI();
    });
    $('#affection_delta_tag').val(s.deltaTag).on('change', function () {
        s.deltaTag = $(this).val(); saveSettingsDebounced();
    });
    $('#affection_reset_btn').on('click', () => {
        writeAffection(DIR_CHAR, 50);
        writeAffection(DIR_USER, 50);
        window.toastr?.success?.('双边好感度已重置为 50', 'Affection Meter');
    });
}

let initialized = false;

async function init() {
    if (initialized) return;
    initialized = true;

    getSettings();
    ensureMeterUI();
    bootstrapAffection();
    updateMeterUI();

    const { eventSource, event_types } = ctx();
    eventSource.on(event_types.CHAT_CHANGED, () => {
        bootstrapAffection();
        updateMeterUI();
    });
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageEvent);
    eventSource.on(event_types.MESSAGE_UPDATED, onMessageEvent);
    eventSource.on(event_types.MESSAGE_SWIPED, onMessageEvent);
    if (event_types.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, onGenerateBefore);
    }
    if (event_types.GENERATION_ENDED) {
        eventSource.on(event_types.GENERATION_ENDED, () => setTimeout(updateMeterUI, 300));
    }

    const api = th();
    if (api?.eventOn && api?.tavern_events?.VARIABLE_UPDATE_ENDED) {
        try { api.eventOn(api.tavern_events.VARIABLE_UPDATE_ENDED, () => updateMeterUI()); } catch { }
    }

    registerSlashCommand();
    await injectSettingsPanel();
    console.log('[Affection Meter] initialized');
}

export async function onActivate() {
    await init();
                }
