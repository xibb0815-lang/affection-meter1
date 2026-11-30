import { extension_settings, getContext } from '../../../extensions.js';
import {
    eventSource,
    event_types,
    saveSettingsDebounced,
    setExtensionPrompt,
    extension_prompt_types,
    extension_prompt_roles,
} from '../../../../script.js';

const MODULE_NAME = 'affection_tracker';
const PROMPT_KEY = 'affection_tracker_prompt';

const DEFAULT_SETTINGS = {
    enabled: true,
    autoEvaluate: true,
    injectToPrompt: true, // 是否把好感度实时注入主模型
    injectDepth: 1,       // 插入在距离最新消息 N 条处（1 = 紧贴最新上下文，影响力最强）
    mode: 'sub_api',      // 'sub_api' | 'keyword'
    subApiUrl: 'https://api.openai.com/v1',
    subApiKey: '',
    subApiModel: 'gpt-4o-mini',
    contextMessages: 4,
    minScore: -100,
    maxScore: 100,
    initialScore: 0,
    position: { left: null, top: null },
};

let isEvaluating = false;

function getSettings() {
    if (!extension_settings[MODULE_NAME]) {
        extension_settings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
    }
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (extension_settings[MODULE_NAME][key] === undefined) {
            extension_settings[MODULE_NAME][key] = structuredClone(DEFAULT_SETTINGS[key]);
        }
    }
    return extension_settings[MODULE_NAME];
}

function getChatKey() {
    const ctx = getContext();
    const charId = ctx.characterId ?? 'group_or_none';
    const chatId = ctx.chatId ?? 'default_chat';
    return `${charId}::${chatId}`;
}

function getCurrentPairState() {
    const settings = getSettings();
    if (!settings.chatStates) {
        settings.chatStates = {};
    }
    const key = getChatKey();
    if (!settings.chatStates[key]) {
        settings.chatStates[key] = {
            charToUser: settings.initialScore,
            userToChar: settings.initialScore,
            charReason: '初次相遇，尚未留下深刻印象',
            userReason: '尚未明显表达倾向',
            updatedAt: Date.now(),
        };
    }
    return settings.chatStates[key];
}

function clampScore(val) {
    const { minScore, maxScore } = getSettings();
    const num = Number(val);
    if (Number.isNaN(num)) return 0;
    return Math.max(minScore, Math.min(maxScore, Math.round(num)));
}

function getStageInfo(score) {
    if (score >= 80) {
        return {
            label: '生死相许 / 挚爱',
            behavior: '极度信任与深情，言行充满偏爱、保护欲与亲昵感，愿意毫无保留地接纳对方。',
        };
    }
    if (score >= 50) {
        return {
            label: '深度依恋 / 倾心',
            behavior: '明显心动与在意，语气柔软且主动关心，会下意识照顾对方情绪、流露暧昧或依赖。',
        };
    }
    if (score >= 20) {
        return {
            label: '友善亲近 / 好感',
            behavior: '态度友好轻松，愿意分享话题与配合互动，偶尔会开玩笑或主动释放善意。',
        };
    }
    if (score > -20) {
        return {
            label: '平淡中立 / 观望',
            behavior: '保持正常社交距离与礼貌，客气但不过分热情，仍在观察对方的意图与性格。',
        };
    }
    if (score > -50) {
        return {
            label: '冷淡疏离 / 防备',
            behavior: '明显警惕与不耐烦，回复简短克制，尽量避免肢体接触或深入交流，带有戒心。',
        };
    }
    if (score > -80) {
        return {
            label: '厌恶排斥 / 敌意',
            behavior: '充满反感、嘲讽或抗拒，对对方的言行容易产生负面解读，不愿顺从或合作。',
        };
    }
    return {
        label: '深仇宿怨 / 决裂',
        behavior: '极度憎恶与敌视，言语充满攻击性、冷酷或决绝，视对方为威胁或仇敌。',
    };
}

function scoreToPercent(score) {
    const { minScore, maxScore } = getSettings();
    const span = Math.max(1, maxScore - minScore);
    return Math.max(0, Math.min(100, ((score - minScore) / span) * 100));
}

function getNames() {
    const ctx = getContext();
    const charName = ctx.name2 || 'Char';
    const userName = ctx.name1 || 'User';
    return { charName, userName };
}

/**
 * 把双向好感度 & 行为倾向注入主模型上下文，但不污染聊天记录
 */
function syncPromptInjection() {
    const settings = getSettings();
    if (!settings.enabled || !settings.injectToPrompt) {
        setExtensionPrompt(PROMPT_KEY, '', extension_prompt_types.IN_CHAT, 0);
        return;
    }

    const state = getCurrentPairState();
    const { charName, userName } = getNames();
    const c2uStage = getStageInfo(state.charToUser);
    const u2cStage = getStageInfo(state.userToChar);
    const sign = (n) => (n > 0 ? `+${n}` : `${n}`);

    const promptText = [
        `[实时关系与好感度状态（范围 ${settings.minScore}~${settings.maxScore}，请在扮演 ${charName} 时自然体现，勿直接报出数字）]`,
        `• ${charName} → ${userName}：${sign(state.charToUser)}（${c2uStage.label}）｜近期印象：${state.charReason || '无'}`,
        `• ${userName} → ${charName}：${sign(state.userToChar)}（${u2cStage.label}）｜表现倾向：${state.userReason || '无'}`,
        `• ${charName} 当前态度基准：${c2uStage.behavior}`,
        `• 互动反应规则：若 ${userName} 对 ${charName} 的态度与 ${charName} 自身好感存在明显反差（如一方冷淡另一方热情），请写出符合角色性格的试探、委屈、傲娇、警惕或拉扯感。`,
    ].join('\n');

    const depth = Math.max(0, Math.min(6, Number(settings.injectDepth) || 1));
    setExtensionPrompt(
        PROMPT_KEY,
        promptText,
        extension_prompt_types.IN_CHAT,
        depth,
        false,
        extension_prompt_roles.SYSTEM
    );
}

function renderUI(statusText = '就绪') {
    syncPromptInjection();

    const settings = ge
