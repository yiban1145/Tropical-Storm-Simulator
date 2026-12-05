/**
 * basin-standards.js
 * 各海域的官方强度分级标准，以及热带气旋盛期的气候态（海温、垂直风切变）。
 *
 * 三条约定（改阈值前先读）：
 * 1. 阈值一律按标准原文的 m/s 书写，载入时换算成节（模型内部统一用节）。
 * 2. 各标准的平均风速时长不同：西北太平洋 2 分钟、东北太平洋/北大西洋 1 分钟、
 *    北印度洋 3 分钟、南半球 10 分钟。本模拟器把显示的风速直接理解为“该海域
 *    标准下的平均风速”，不做跨标准折算 —— 这正是同一天气系统在六个海域会
 *    得到不同等级名的原因（同一个 33 m/s 在西北太平洋是“台风”，在南太平洋
 *    只是“二级热带气旋”）。
 * 3. 副热带风暴 / 温带气旋不属于任何海域标准，仍用通用文案，不参与分级色带。
 */

/** 1 m/s = 1.943844 kt */
const MS_TO_KT = 1.943844;
// [注意] 阈值换算不能四舍五入：32.7 m/s = 63.563 kt，若存成 63.6，
// 恰好等于 32.7 m/s 的样本（63.563）就会掉回上一档。这里保留全精度。
const kt = ms => ms * MS_TO_KT;

/**
 * 生成一个分级条目。
 * @param {string} name      等级全称
 * @param {string} shortName 短名（地图信息框、Best Track、图例用）
 * @param {number} minMs     该等级下限（m/s，含）
 * @param {string} color     色带颜色
 * @param {boolean} [named]  是否属于“已命名”级别（仅作说明用）
 */
function L(name, shortName, minMs, color, named = true) {
    return { name, shortName, minMs, minKt: kt(minMs), color, named };
}

// --- 五套分级标准 ---

/**
 * 西北太平洋（含南海）：中国国家标准 GB/T 19201—2006，2 分钟平均风速，共 6 级。
 * 热带风暴及以上统称“台风”。
 */
const SCALE_WPAC = {
    id: 'wpac',
    standard: 'GB/T 19201—2006',
    agency: '中国气象局 / 中央气象台',
    period: '2 分钟平均风速',
    genericName: '台风',
    levels: [
        L('低压区（热带扰动）', 'LPA', 0, '#9aa4b2', false),
        L('热带低压', 'TD', 10.8, '#6ec1ea'),
        L('热带风暴', 'TS', 17.2, '#4dffff'),
        L('强热带风暴', 'STS', 24.5, '#93e05b'),
        L('台风', 'TY', 32.7, '#fdd34d'),
        L('强台风', 'STY', 41.5, '#fb8f4c'),
        L('超强台风', 'SuperTY', 51.0, '#f0526b')
    ]
};

/**
 * 东北太平洋 / 北大西洋（南大西洋同样参照）：萨菲尔-辛普森飓风分级，
 * 1 分钟平均风速，共 7 级。飓风级（12 级风）及以上会被命名。
 */
const SCALE_SSHWS = {
    id: 'sshws',
    standard: 'Saffir–Simpson 飓风分级',
    agency: '美国国家飓风中心（NHC）',
    period: '1 分钟平均风速',
    genericName: '飓风',
    levels: [
        L('低压区（热带扰动）', 'LPA', 0, '#9aa4b2', false),
        L('热带低压', 'TD', 10.8, '#6ec1ea'),
        L('热带风暴', 'TS', 17.2, '#4dffff'),
        L('一级飓风', 'Cat 1', 32.7, '#fff6a8'),
        L('二级飓风', 'Cat 2', 42.6, '#ffd98c'),
        L('三级飓风（重大）', 'Cat 3', 49.3, '#ff9e59'),
        L('四级飓风（重大）', 'Cat 4', 58.2, '#ff6b6b'),
        L('五级飓风（重大）', 'Cat 5', 69.3, '#c77dff')
    ]
};

/** 北印度洋（阿拉伯海、孟加拉湾）：印度气象局标准，3 分钟平均风速，共 7 级。 */
const SCALE_IMD = {
    id: 'imd',
    standard: 'IMD 气旋风暴分级',
    agency: '印度气象局（IMD）',
    period: '3 分钟平均风速',
    genericName: '气旋风暴',
    levels: [
        L('低压区（热带扰动）', 'LPA', 0, '#9aa4b2', false),
        L('低压', 'D', 10.8, '#6ec1ea'),
        L('深低压', 'DD', 13.9, '#58d5f0'),
        L('气旋风暴', 'CS', 17.2, '#4dffff'),
        L('强气旋风暴', 'SCS', 24.5, '#93e05b'),
        L('特强气旋风暴', 'VSCS', 32.7, '#fdd34d'),
        L('极强气旋风暴', 'ESCS', 46.2, '#fb8f4c'),
        L('超级气旋风暴', 'SuCS', 61.4, '#f0526b')
    ]
};

/**
 * 南太平洋：斐济气象局 / 国际通行标准，10 分钟平均风速，共 6 级。
 * 一级热带气旋及以上会被命名。
 */
const SCALE_SPAC = {
    id: 'spac',
    standard: '南太平洋热带气旋分级',
    agency: '斐济气象局（FMS）',
    period: '10 分钟平均风速',
    genericName: '热带气旋（旋风）',
    levels: [
        L('低压区（热带扰动）', 'LPA', 0, '#9aa4b2', false),
        L('热带低压', 'TD', 10.8, '#6ec1ea'),
        L('一级热带气旋', 'Cat 1', 17.2, '#4dffff'),
        L('二级热带气旋', 'Cat 2', 24.5, '#93e05b'),
        L('三级强热带气旋', 'Cat 3', 32.7, '#fdd34d'),
        L('四级强热带气旋', 'Cat 4', 43.8, '#fb8f4c'),
        L('五级强热带气旋', 'Cat 5', 56.0, '#f0526b')
    ]
};

/**
 * 南印度洋（西南印度洋）：法国留尼汪气象局标准，10 分钟平均风速，共 7 级。
 * 中等热带风暴及以上会被命名。
 */
const SCALE_REUNION = {
    id: 'reunion',
    standard: '留尼汪热带气旋分级',
    agency: '法国留尼汪气象局（Météo-France）',
    period: '10 分钟平均风速',
    genericName: '热带气旋（旋风）',
    levels: [
        L('低压区', 'LPA', 0, '#9aa4b2', false),
        L('热带扰动', 'DIS', 10.8, '#6ec1ea'),
        L('热带低压', 'TD', 13.9, '#58d5f0'),
        L('中等热带风暴', 'MTS', 17.2, '#4dffff'),
        L('强热带风暴', 'STS', 24.5, '#93e05b'),
        L('热带气旋', 'TC', 32.7, '#fdd34d'),
        L('强热带气旋', 'STC', 46.2, '#fb8f4c'),
        L('特强热带气旋', 'VITC', 59.1, '#f0526b')
    ]
};

export const SCALES = {
    wpac: SCALE_WPAC,
    sshws: SCALE_SSHWS,
    imd: SCALE_IMD,
    spac: SCALE_SPAC,
    reunion: SCALE_REUNION
};

/**
 * 海域档案：用哪套标准 + 该海域盛期的真实气候态。
 *
 * climate.sstC / climate.shearKt 是直接喂给模型的“有效值”，
 * climate.realShearMs 是文献上的实测切变（用于界面说明），
 * 两者在多数海域一致，个别海域（南大西洋）刻意放宽，原因写在 note 里。
 */
export const BASIN_PROFILE = {
    WPAC: {
        label: '西北太平洋',
        genericName: '台风',
        scale: 'wpac',
        climate: {
            sstC: 28.9,
            shearKt: 11,
            realShearMs: 5.6,
            season: '7–9 月',
            note: '405 次生成样本的平均海温 28.9℃，200–850 hPa 切变多在 2–10 m/s，快速增强个例平均 5.6 m/s。'
        }
    },
    EPAC: {
        label: '东北太平洋',
        genericName: '飓风',
        scale: 'sshws',
        climate: {
            sstC: 28.3,
            shearKt: 12,
            realShearMs: 6.0,
            season: '7–9 月',
            note: '暖池东伸、切变偏弱（约 5–8 m/s），是全球单位面积台风最活跃的海域。'
        }
    },
    NATL: {
        label: '北大西洋',
        genericName: '飓风',
        scale: 'sshws',
        climate: {
            sstC: 27.7,
            shearKt: 16,
            realShearMs: 8.2,
            season: '8–10 月',
            note: '主发展区（MDR）海温 27–28℃，切变约 7–10 m/s，但受撒哈拉干尘与信风影响，切变比西北太平洋大。'
        }
    },
    NIO: {
        label: '北印度洋',
        genericName: '气旋风暴',
        scale: 'imd',
        climate: {
            sstC: 28.4,
            shearKt: 19,
            realShearMs: 10,
            season: '5 月、10–11 月',
            note: '海温 27–29℃，季风前后切变约 10 m/s；6–9 月季风期切变升到 20–30 m/s，气旋基本无法生成。'
        }
    },
    SHEM: {
        label: '南太平洋',
        genericName: '热带气旋（旋风）',
        scale: 'spac',
        climate: {
            sstC: 27.8,
            shearKt: 17,
            realShearMs: 9,
            season: '11 月–次年 4 月',
            note: '生成海温最优区间 27.5–28.5℃，切变约 8–10 m/s。'
        }
    },
    SIO: {
        label: '南印度洋',
        genericName: '热带气旋（旋风）',
        scale: 'reunion',
        climate: {
            sstC: 27.6,
            shearKt: 17,
            realShearMs: 9,
            season: '11 月–次年 4 月',
            note: '海温 27–28℃，切变约 8–10 m/s；莫桑比克海峡与马达加斯加以东是主要生成区。'
        }
    },
    SATL: {
        label: '南大西洋',
        genericName: '飓风（热带气旋）',
        scale: 'sshws',
        climate: {
            // 真实环境：海温常年 24–26℃、200–850 hPa 切变常年 > 20 m/s，是唯一
            // "几乎不生成热带气旋"的海域。模型取 27.0℃（巴西暖流上的暖异常）/
            // 22 kt：既让样本能在 10–16°S 勉强生成，又保证它们基本长不强。
            sstC: 27.0,
            shearKt: 22,
            realShearMs: 21,
            season: '2–4 月',
            note: '常年海温 24–26℃、200–850 hPa 切变超过 20 m/s，通常不具备热带气旋生成条件，2004 年"卡塔琳娜"是唯一定级为飓风的个例。模型取 27.0℃（巴西暖流上的暖异常）与 22 kt 切变，仍是各海域中最恶劣的一档。'
        }
    }
};

/** 海域顺序（设置面板、图例、回归测试共用） */
export const BASIN_ORDER = ['WPAC', 'EPAC', 'NATL', 'NIO', 'SHEM', 'SIO', 'SATL'];

/** 取某海域使用的分级标准对象 */
export function scaleFor(basin) {
    const profile = BASIN_PROFILE[basin] || BASIN_PROFILE.WPAC;
    return SCALES[profile.scale] || SCALE_WPAC;
}

/** 取某海域的分级表（含“低压区”这类非官方档，便于从 0 起连续覆盖） */
export function levelsFor(basin) {
    return scaleFor(basin).levels;
}

/** 取某海域的气候态 */
export function climateFor(basin) {
    return (BASIN_PROFILE[basin] || BASIN_PROFILE.WPAC).climate;
}

/** 界面上说明分级依据的一行字：标准 · 平均时长 · 通用名称 */
export function describeScale(basin) {
    const profile = BASIN_PROFILE[basin] || BASIN_PROFILE.WPAC;
    const scale = scaleFor(basin);
    return `${profile.label} · ${profile.genericName}｜${scale.standard} · ${scale.period}`;
}

/**
 * 信息面板里拆成两行显示，避免在窄栏里把“平均风速”从中间断开。
 * @returns {{head:string, body:string}}
 */
export function scaleLabel(basin) {
    const profile = BASIN_PROFILE[basin] || BASIN_PROFILE.WPAC;
    const scale = scaleFor(basin);
    return {
        head: `${profile.label} · ${profile.genericName}`,
        body: `${scale.standard} · ${scale.period}`
    };
}

/**
 * 强度分级色带（用于历史强度图的背景条）。
 * 返回 [{from, to, color, name}]，首档从 0 起，末档 to = Infinity。
 */
export function chartBands(basin) {
    const levels = levelsFor(basin);
    return levels.map((level, index) => ({
        from: level.minKt,
        to: index + 1 < levels.length ? levels[index + 1].minKt : Infinity,
        color: level.color,
        name: level.name
    }));
}

/**
 * 按海域标准给出强度等级。
 *
 * @param {number} windKts 风速（kt，该海域标准下的平均风速）
 * @param {string} basin   海域代号（WPAC/EPAC/…），缺省按西北太平洋
 * @param {object} [flags] { isTransitioning, isExtratropical, isSubtropical }
 * @returns {{name:string, shortName:string, color:string, index:number, scaleId:string}}
 */
export function getCategory(windKts, basin = 'WPAC', flags = {}) {
    const { isTransitioning = false, isExtratropical = false, isSubtropical = false, isRemnant = false } = flags || {};

    // 这三类是“性质”而不是“强度等级”，与海域无关
    // 残余低压（登陆减弱后的残余环流）同理：只标性质，不给强度档
    if (isRemnant) return { name: '残余低压', shortName: 'REM', color: '#9ca3af', index: 0, scaleId: 'special' };
    if (isSubtropical) {
        if (windKts < 34) return { name: '副热带低压', shortName: 'SD', color: '#76d7c4', index: 0, scaleId: 'special' };
        return { name: '副热带风暴', shortName: 'SS', color: '#48c9b0', index: 1, scaleId: 'special' };
    }
    if (isExtratropical) return { name: '温带气旋', shortName: 'EXT', color: '#8e44ad', index: 0, scaleId: 'special' };
    if (isTransitioning) return { name: '正在温带转化', shortName: 'ET', color: '#efcdeb', index: 0, scaleId: 'special' };

    const scale = scaleFor(basin);
    const levels = scale.levels;
    // 从高到低找第一个“够得着”的档位
    for (let i = levels.length - 1; i >= 0; i--) {
        if (windKts >= levels[i].minKt) {
            return {
                name: levels[i].name,
                shortName: levels[i].shortName,
                color: levels[i].color,
                index: i,
                scaleId: scale.id
            };
        }
    }
    const first = levels[0];
    return { name: first.name, shortName: first.shortName, color: first.color, index: 0, scaleId: scale.id };
}
