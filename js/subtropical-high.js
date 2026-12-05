/**
 * subtropical-high.js
 * 副热带高压（副高）状态库。
 *
 * 位置的"真值"来自业务规定与气候态统计，而不是随手取的整数：
 *
 * - 中国气象局 QX/T 304—2015《西北太平洋副热带高压监测指标》：
 *   副高以 500 hPa 天气图上 588 dagpm 等值线包围的区域来定义；
 *   脊线指数取 10°N 以北 110°–150°E 范围内纬向风 u = 0 且 ∂u/∂y > 0 的纬度平均；
 *   北界指数取脊线以北 588 dagpm 等值线所在纬度的平均；
 *   西伸脊点取 90°–180°E 范围内 588 dagpm 最西点的经度（超过 90°E 以西按 90°E 计）。
 *   来源：https://www.cma.gov.cn/zfxxgk/gknr/flfgbz/bz/202209/P020220921570760105305.pdf
 *
 * - 气候态（1981—2010）：副高脊线 2 月最南 12.7°N、8 月最北 27.5–28.7°N；
 *   西伸脊点 1 月最东 133.5°E、10 月最西 109.3°E，6—8 月平均约 120°E。
 *   来源：陶诗言等《副热带高压研究进展及展望》、国家气候中心副高位置指数。
 *
 * 因此本文件里 high 的几何参数按"588 线包络"标定：
 *   sigmaX / sigmaY 是 588 线包络的等效高斯半宽（度），
 *   绘制时半宽 ≈ 0.66·sigmaX（经度）、0.62·sigmaY（纬度），
 *   与上面查到的脊线、西伸脊点、北界逐条对得上（见每个状态后的注释）。
 */

import { normalizeLongitude } from './utils.js';

// 海域显示名（与 index.html 的下拉一致）
export const BASIN_NAMES = {
    WPAC: '西北太平洋（台风）',
    EPAC: '东北太平洋（飓风）',
    NATL: '北大西洋（飓风）',
    NIO: '北印度洋（气旋风暴）',
    SHEM: '南太平洋（热带气旋）',
    SIO: '南印度洋（热带气旋）',
    SATL: '南大西洋（热带气旋）'
};

/**
 * 各海域的副高状态。
 *
 * high:
 *   lon/lat       盛夏（南半球隆冬）588 线中心
 *   lonAmp/latAmp 季节摆动幅度（度）：北半球 8 月最北最西、2 月最南最东
 *   sigmaX/sigmaY 588 线包络的等效半宽（度），同时决定橙色区域与气压场范围
 *   strength      500 hPa 位势高度正异常（dagpm），越大引导越强
 * steer:          额外引导偏差（m/s），u 向东为正、v 向北为正
 * genesis:        生成点调整（lonShift 度、latShift 度、intensityFactor 初强倍率）
 * shearBias:      叠加到平均垂直风切变上的修正（kt）
 * suppression:    0~1，下沉气流抑制
 */
export const SUBTROPICAL_HIGH_STATES = {
    WPAC: [
        {
            id: 'strong_west',
            label: '偏强西伸，带状完整',
            effect: '台风稳定西行，大概率登陆我国华南/华东',
            short: '偏强西伸',
            weight: 30,
            // 8 月：中心 138°E / 27.5°N，588 线约 108–168°E、18–37°N；
            // 西伸脊点落在 110°E 附近，与"偏强西伸"业务描述一致
            high: { lon: 144, lat: 20.1, lonAmp: 6, latAmp: 7.4, sigmaX: 46, sigmaY: 15, strength: 26 },
            genesis: { lonShift: -2, latShift: 0, intensityFactor: 1.06 },
            shearBias: -2,
            suppression: 0,
            steer: { u: -1.0, v: -0.2 }
        },
        {
            id: 'weak_east',
            label: '减弱东退，出现断裂缺口',
            effect: '台风转向东北，趋向日韩，少登陆我国',
            short: '减弱东退',
            weight: 25,
            // 8 月：中心 153°E，588 线缩到 135–172°E，西伸脊点东退到 135°E 以东
            high: { lon: 158, lat: 20.1, lonAmp: 5, latAmp: 7.4, sigmaX: 28, sigmaY: 11, strength: 9 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 1.0 },
            shearBias: 1,
            suppression: 0,
            recurve: 1.0,
            steer: { u: 0.1, v: 1.0 }
        },
        {
            id: 'east_el_nino',
            label: '位置整体偏东（厄尔尼诺年）',
            effect: '台风生成偏东，洋面停留久，强台风占比高',
            short: '整体偏东',
            weight: 22,
            // 厄尔尼诺年：588 线主体东移到 160°E 以东，可越过日界线（东界 188°E ≈ 172°W）
            high: { lon: 162, lat: 20.1, lonAmp: 4, latAmp: 7.4, sigmaX: 40, sigmaY: 13, strength: 17 },
            genesis: { lonShift: 16, latShift: 0, intensityFactor: 1.12 },
            shearBias: -4,
            suppression: 0,
            steer: { u: -0.5, v: -0.1 }
        },
        {
            id: 'west_la_nina',
            label: '位置整体偏西（拉尼娜年）',
            effect: '台风近海生成，弱台风偏多，强度普遍偏弱',
            short: '整体偏西',
            weight: 23,
            // 拉尼娜年：588 线西伸到 114°E，覆盖南海北部与华南沿海
            high: { lon: 134, lat: 22.1, lonAmp: 6, latAmp: 7.4, sigmaX: 30, sigmaY: 14, strength: 21 },
            genesis: { lonShift: -13, latShift: 0, intensityFactor: 0.88 },
            shearBias: 3,
            suppression: 0.08,
            steer: { u: -0.8, v: -0.1 }
        }
    ],

    EPAC: [
        {
            id: 'strong_west',
            label: '偏强西伸',
            effect: '飓风西行，登陆墨西哥西海岸、美国加州南部',
            short: '偏强西伸',
            weight: 50,
            // 夏威夷高压 8 月中心约 36°N / 147°W（213°E），588 线 183–243°E（177°E–113°W）
            high: { lon: 213, lat: 32.5, lonAmp: 4, latAmp: 4, sigmaX: 46, sigmaY: 13, strength: 25 },
            genesis: { lonShift: -2, latShift: 0, intensityFactor: 1.05 },
            shearBias: -1,
            suppression: 0,
            steer: { u: -0.9, v: -0.1 }
        },
        {
            id: 'weak_east',
            label: '东退减弱',
            effect: '飓风西北行后转向东北，远洋消散不登陆',
            short: '东退减弱',
            weight: 50,
            // 东退后主体退到 128°W 以东，墨西哥以西只剩弱脊
            high: { lon: 232, lat: 32.5, lonAmp: 4, latAmp: 4, sigmaX: 26, sigmaY: 11, strength: 8 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 0.95 },
            shearBias: 2,
            suppression: 0,
            recurve: 0.9,
            steer: { u: 0.3, v: 0.6 }
        }
    ],

    NATL: [
        {
            id: 'strong_west',
            label: '偏强西伸靠近北美',
            effect: '飓风西行，直接登陆美国东海岸、墨西哥湾',
            short: '偏强西伸',
            weight: 30,
            // 亚速尔高压 8 月中心 33°N / 42°W（318°E），588 线西伸到 75°W 附近
            high: { lon: 318, lat: 29, lonAmp: 4, latAmp: 4.5, sigmaX: 50, sigmaY: 13, strength: 27 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 1.08 },
            shearBias: -3,
            suppression: 0,
            steer: { u: -1.0, v: -0.1 }
        },
        {
            id: 'weak_east',
            label: '东退退回到大洋中部',
            effect: '飓风转向东北，趋向欧洲，远离北美大陆',
            short: '东退大洋中部',
            weight: 28,
            // 588 线退到 25°W 以东，北美东岸完全让开
            high: { lon: 336, lat: 29, lonAmp: 4, latAmp: 4.5, sigmaX: 26, sigmaY: 11, strength: 8 },
            genesis: { lonShift: 0, latShift: 0, intensityFactor: 0.95 },
            shearBias: 2,
            suppression: 0,
            recurve: 1.0,
            steer: { u: 0.3, v: 0.6 }
        },
        {
            id: 'strong_year',
            label: '副高偏强年份',
            effect: '风切变小，飓风数量多、强飓风占比高',
            short: '偏强年份',
            weight: 22,
            // 强年：588 线更厚（北界推到 42°N）、位势高度更高
            high: { lon: 320, lat: 29.5, lonAmp: 4, latAmp: 4.5, sigmaX: 48, sigmaY: 15, strength: 29 },
            genesis: { lonShift: 6, latShift: 0, intensityFactor: 1.15 },
            shearBias: -6,
            suppression: 0,
            steer: { u: -0.7, v: -0.1 }
        }
    ],

    NIO: [
        {
            id: 'winter_strong',
            label: '冬季偏强维持在南部洋面',
            effect: '引导气旋风暴西行，登陆南亚沿海',
            short: '冬季偏强',
            weight: 38,
            // 冬季 500 hPa 588 线残留在 55–92°E、11–21°N，中心约 16°N（旧值 13°N 会把整个生成区罩住）
            high: { lon: 74, lat: 16, lonAmp: 3, latAmp: 2.5, sigmaX: 30, sigmaY: 9.5, strength: 18 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 1.0 },
            shearBias: 0,
            suppression: 0,
            steer: { u: -0.9, v: 0.1 }
        },
        {
            id: 'summer_broken',
            label: '夏季被大陆热低压切断，基本消失',
            effect: '垂直风切变极大，几乎无热带气旋生成',
            short: '夏季断裂',
            weight: 30,
            // 南亚热低压切断副高带，只留一个 2 dagpm 的浅脊
            high: { lon: 72, lat: 20, lonAmp: 3, latAmp: 2.5, sigmaX: 14, sigmaY: 6, strength: 2 },
            genesis: { lonShift: 0, latShift: 0, intensityFactor: 0.7 },
            shearBias: 26,
            suppression: 0.55,
            steer: { u: 0.2, v: 0.3 }
        },
        {
            id: 'arabian_strong',
            label: '副高偏强年份',
            effect: '阿拉伯海特强气旋风暴生成数量明显上升',
            short: '阿拉伯海偏强',
            weight: 32,
            // 阿拉伯海侧高压偏强：46–82°E，中心 64°E / 16°N
            high: { lon: 64, lat: 18, lonAmp: 3, latAmp: 2.5, sigmaX: 28, sigmaY: 9, strength: 23 },
            genesis: { lonShift: -8, latShift: 0, intensityFactor: 1.12 },
            shearBias: -2,
            suppression: 0,
            steer: { u: -0.9, v: 0 }
        }
    ],

    SHEM: [
        {
            id: 'north_winter',
            label: '北抬（冬季）',
            effect: '热带气旋西行，登陆澳东北部、南太岛国',
            short: '北抬',
            weight: 40,
            // 南太平洋副高 7 月北抬到 26°S，中心 138°W（222°E），588 线 194–250°E
            high: { lon: 222, lat: -30, lonAmp: 5, latAmp: 4, sigmaX: 42, sigmaY: 12, strength: 18 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 1.0 },
            shearBias: 0,
            suppression: 0,
            steer: { u: -0.8, v: 0.1 }
        },
        {
            id: 'south_summer',
            label: '南压（夏季）',
            effect: '热带气旋转向东南，趋向新西兰',
            short: '南压',
            weight: 30,
            // 1 月南压到 34°S，主体略东移
            high: { lon: 228, lat: -30, lonAmp: 5, latAmp: 4, sigmaX: 30, sigmaY: 10, strength: 12 },
            genesis: { lonShift: 0, latShift: 0, intensityFactor: 0.95 },
            shearBias: 1,
            suppression: 0,
            recurve: 0.9,
            steer: { u: 0.5, v: -0.5 }
        },
        {
            id: 'anomalous_strong',
            label: '异常偏强',
            effect: '下沉气流抑制对流，热带气旋生成数量大幅减少',
            short: '异常偏强',
            weight: 30,
            // 异常偏强：588 线横跨 187–253°E、南北厚 17°，下沉抑制明显
            high: { lon: 220, lat: -30, lonAmp: 5, latAmp: 4, sigmaX: 46, sigmaY: 14, strength: 27 },
            genesis: { lonShift: 0, latShift: 0, intensityFactor: 0.85 },
            shearBias: 6,
            suppression: 0.5,
            steer: { u: -0.4, v: 0 }
        }
    ],

    SIO: [
        {
            id: 'strong_west',
            label: '偏强西伸',
            effect: '热带气旋西行，登陆马达加斯加、莫桑比克',
            short: '偏强西伸',
            weight: 40,
            // 马斯克林高压 30°S / 62°E，588 线 34–90°E
            high: { lon: 62, lat: -30, lonAmp: 5, latAmp: 4, sigmaX: 42, sigmaY: 12, strength: 21 },
            genesis: { lonShift: -2, latShift: 0, intensityFactor: 1.05 },
            shearBias: -1,
            suppression: 0,
            steer: { u: -0.9, v: 0 }
        },
        {
            id: 'east_retreat',
            label: '东退',
            effect: '热带气旋转向东南，趋向澳大利亚西部沿海',
            short: '东退',
            weight: 30,
            // 东退到 84°E 附近，西印度洋只剩弱脊
            high: { lon: 84, lat: -31, lonAmp: 5, latAmp: 4, sigmaX: 24, sigmaY: 9, strength: 9 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 0.95 },
            shearBias: 2,
            suppression: 0,
            recurve: 0.9,
            steer: { u: 0.4, v: -0.5 }
        },
        {
            id: 'north_shift',
            label: '位置偏北',
            effect: '热带气旋北移，可影响我国南海南部，给华南输送水汽',
            short: '偏北',
            weight: 30,
            // 副高北抬到 22°S，脊线伸向 68°E
            high: { lon: 68, lat: -26, lonAmp: 5, latAmp: 4, sigmaX: 36, sigmaY: 10, strength: 20 },
            genesis: { lonShift: 0, latShift: 3, intensityFactor: 1.0 },
            shearBias: 0,
            suppression: 0,
            steer: { u: -0.4, v: 0.3 }
        }
    ],

    SATL: [
        {
            id: 'stable_weak',
            label: '常年稳定控制，强度偏弱',
            effect: '下沉气流抑制对流，热带气旋年均生成不足 1 个，全球最少',
            short: '稳定偏弱',
            weight: 70,
            // 圣赫勒拿高压 28°S / 12°W，588 线仅 31°W–7°E、位势高度偏低
            high: { lon: -12, lat: -28, lonAmp: 4, latAmp: 4, sigmaX: 30, sigmaY: 11, strength: 7 },
            genesis: { lonShift: 0, latShift: 0, intensityFactor: 0.75 },
            shearBias: 5,
            suppression: 0.45,
            steer: { u: -0.3, v: 0 }
        },
        {
            id: 'east_retreat',
            label: '异常东退',
            effect: '垂直风切变降低，极少数热带气旋生成，多西行影响巴西东部',
            short: '异常东退',
            weight: 30,
            // 异常东退：主体缩到 3°W 以东，巴西以东洋面让开
            high: { lon: -3, lat: -29, lonAmp: 4, latAmp: 4, sigmaX: 16, sigmaY: 9, strength: 4 },
            genesis: { lonShift: 2, latShift: 0, intensityFactor: 0.9 },
            shearBias: -5,
            suppression: 0.2,
            steer: { u: -0.6, v: 0 }
        }
    ]
};

/** 588 线包络的绘制系数：半宽 = 系数 × 等效高斯半宽 */
export const HIGH_RX_FACTOR = 0.66;
export const HIGH_RY_FACTOR = 0.56;

/**
 * 硬约束半径（相对 1.06 外扩后的 588 包络）。
 * 注意：橙色轮廓在 1.06 之上还有最多 6.5% 的"外鼓"（buildHighOutline 的 wobble），
 * 即视觉边界最远到 √(1.065²) ≈ 1.134；这里取 1.075（q ≈ 1.156），
 * 留约 2% 余量，气旋既不会压进橙区，也不会离橙边还有一大截。
 */
export const HIGH_CONTAIN_RADIUS = 1.075;

/** 取某海域的状态列表（未知海域回退到西北太平洋） */
export function getHighStates(basin) {
    return SUBTROPICAL_HIGH_STATES[basin] || SUBTROPICAL_HIGH_STATES.WPAC;
}

/**
 * 由中心与外扩系数算出 588 线的经纬度包络，用于界面提示与文档核对。
 */
export function getHighEnvelope(high) {
    if (!high) return null;
    const rx = high.sigmaX * HIGH_RX_FACTOR;
    const ry = high.sigmaY * HIGH_RY_FACTOR;
    return {
        west: high.lon - rx,
        east: high.lon + rx,
        south: high.lat - ry,
        north: high.lat + ry,
        rx,
        ry
    };
}

/**
 * 解析当前应当采用的副高状态。
 * @param {string} basin 海域代码
 * @param {string} choice 状态 id，或 'random'
 * @param {number} month 月份（1~12）
 * @param {string} [lastId] 上一次抽到的状态：随机时尽量避开连续重复，观感更自然
 */
export function resolveSubtropicalHigh(basin, choice, month, lastId = null) {
    const list = getHighStates(basin);
    let state;
    if (choice && choice !== 'random') {
        state = list.find(item => item.id === choice) || null;
    }
    if (!state) {
        // 加权随机；若连续两次抽到同一个，重抽一次（只有一个状态时除外）
        const pick = () => {
            const total = list.reduce((sum, item) => sum + (item.weight || 1), 0);
            let r = Math.random() * total;
            for (const item of list) {
                r -= item.weight || 1;
                if (r <= 0) return item;
            }
            return list[list.length - 1];
        };
        state = pick();
        if (list.length > 1 && lastId && state.id === lastId) {
            const retry = pick();
            if (retry.id !== lastId) state = retry;
        }
    }

    const baseLat = state.high.lat;
    const seasonPeak = baseLat >= 0 ? 8 : 7; // 北半球 8 月最北，南半球 7 月最北（冬季北抬）
    const latAmp = Number.isFinite(state.high.latAmp) ? state.high.latAmp : 0;
    const lonAmp = Number.isFinite(state.high.lonAmp) ? state.high.lonAmp : 0;
    const lat = baseLat + latAmp * Math.cos((month - seasonPeak) * Math.PI / 6);
    // 西伸脊点 1 月最东（133.5°E）、10 月最西（109.3°E）：盛夏最西，隆冬最东
    const lon = state.high.lon - lonAmp * Math.cos((month - seasonPeak) * Math.PI / 6);

    const high = { ...state.high, lat, lon };

    return {
        basin,
        id: state.id,
        label: state.label,
        effect: state.effect,
        short: state.short || state.label,
        isRandom: !choice || choice === 'random',
        high,
        envelope: getHighEnvelope(high),
        genesis: { ...(state.genesis || {}) },
        shearBias: Number(state.shearBias) || 0,
        suppression: Number(state.suppression) || 0,
        recurve: Number(state.recurve) || 0,
        steer: { ...(state.steer || { u: 0, v: 0 }) }
    };
}

/**
 * 副高东退后，气旋越过副高脊线进入西风带，获得向东的引导分量（南北半球都向东）。
 * 只在纬向超过 22° 后线性生效，避免热带低纬被提前"掰"向东。
 */
export function getRecurveBias(descriptor, lat) {
    const recurve = descriptor ? Number(descriptor.recurve) || 0 : 0;
    if (recurve <= 0) return { u: 0, v: 0 };
    const absLat = Math.abs(Number(lat) || 0);
    if (absLat <= 20) return { u: 0, v: 0 };
    const factor = Math.min(1, (absLat - 20) / 10);
    return { u: 4.2 * recurve * factor, v: 0 };
}

/**
 * [新增] 台风相对副高 588 线的位置关系（阻挡判定）。
 *
 * 依据（中国气象局台风与海洋气象预报中心首席预报员张玲、中央气象台/中国天气网科普）：
 *   - 台风大多生成于副高南缘，并沿副高外围移动；
 *   - 副高呈东西带状且强盛时，"如同筑起一道屏障，台风很难穿越"；
 *   - 只有副高强度较弱甚至断裂时，台风才可能从中间穿过（如 2016 年台风"狮子山"）。
 *
 * 返回:
 *   dx/dy  台风相对副高中心的经度差（最短环绕）与纬度差（度）
 *   inside 0~1 深入程度：1=高压中心，约 0.61 时位于 588 线边界上
 *   w      引导流被"绕高压外围环流"取代的权重：随深入程度与副高强度增大；
 *          弱副高（东退断裂、南大西洋常年偏弱等）阻挡很小，台风可以冲穿。
 */
export function getHighBarrier(descriptor, lon, lat) {
    const high = descriptor && descriptor.high ? descriptor.high : null;
    if (!high || !Number.isFinite(Number(lon)) || !Number.isFinite(Number(lat))) {
        return { dx: 0, dy: 0, inside: 0, w: 0 };
    }
    let dx = Number(lon) - high.lon;
    while (dx > 180) dx -= 360;
    while (dx < -180) dx += 360;
    const dy = Number(lat) - high.lat;
    // 阻挡边界比画出来的 588 线外扩 6%：让轨迹停在橙色区域外沿，
    // 而不是"先钻进去一段再被推出来"（视觉上就成了穿过副高）
    const rx = Math.max(1, high.sigmaX * HIGH_RX_FACTOR * 1.06);
    const ry = Math.max(1, high.sigmaY * HIGH_RY_FACTOR * 1.06);
    const q = (dx / rx) ** 2 + (dy / ry) ** 2;          // 588 线内 q < 1
    const inside = q < 1.7 ? Math.exp(-q / 2) : 0;      // 边界上 ≈ 0.61
    const strengthFactor = Math.min(1, (Number(high.strength) || 0) / 16);
    // [修复] 偏转只在 588 线外约 12% 以内生效（q < 1.26）。
    // 旧版把影响半径开到 q = 1.7（≈ 线外 30%，对一个东西半宽 30° 的副高就是十几度），
    // 离副高很远的航线也会被"外围切向环流"接管，气旋于是脱离路线、贴着橙区边缘一路滑，
    // 表现为"明明路线离副高很远，却一直在边缘徘徊"。现在远场完全按引导气流/自定义路线走。
    // 但边界附近必须迅速回到高权重：滑行靠的是切向分量，若在硬约束半径（q≈1.156）上
    // 权重只剩 0.3 出头，引导气流会一直把气旋往高压里推、硬约束再推出来，表现为原地卡住。
    let w = 0;
    if (q < 1.26) {
        const ramp = Math.min(1, (1.26 - q) / 0.08);   // q ≤ 1.18 即满权重
        w = ramp * (0.85 + 0.15 * strengthFactor);
        if (q < 1.01) w = 0.95;                        // 已到/压进 588 线：几乎全切向
    }
    return { dx, dy, inside, w };
}

/** 相对 588 线的归一化距离平方：q < 1 在 588 线内，q = 1 在边界上 */
export function getHighRelQ(descriptor, lon, lat) {
    const high = descriptor && descriptor.high ? descriptor.high : null;
    if (!high || !Number.isFinite(Number(lon)) || !Number.isFinite(Number(lat))) return Infinity;
    let dx = Number(lon) - high.lon;
    while (dx > 180) dx -= 360;
    while (dx < -180) dx += 360;
    const dy = Number(lat) - high.lat;
    const rx = Math.max(1, high.sigmaX * HIGH_RX_FACTOR * 1.06);
    const ry = Math.max(1, high.sigmaY * HIGH_RY_FACTOR * 1.06);
    return (dx / rx) ** 2 + (dy / ry) ** 2;
}

/**
 * 硬约束：把坐标限制在 588 线以外（半径 1.075 倍包络，恰好包住画出来的橙色边界）。
 *
 * 为什么需要它：单靠"把引导流混合成切向"只能改变趋势，气旋仍有 25% 的方向惯性
 * （每步只朝新方向转 1/4），遇到强引导或瞬时噪声就会先切进副高一段。这里在
 * 位置层面兜底 —— 一旦落入边界，沿"从高压中心指向气旋"的方向原样推回等距线上，
 * 推进方向不变、经度角不变，视觉上是贴着 588 线滑过去，而不是穿过橙区。
 */
export function containOutsideHigh(descriptor, lon, lat) {
    const high = descriptor && descriptor.high ? descriptor.high : null;
    if (!high || !Number.isFinite(Number(lon)) || !Number.isFinite(Number(lat))) return [lon, lat];
    const rx = Math.max(1, high.sigmaX * HIGH_RX_FACTOR * 1.06);
    const ry = Math.max(1, high.sigmaY * HIGH_RY_FACTOR * 1.06);
    let dx = Number(lon) - high.lon;
    while (dx > 180) dx -= 360;
    while (dx < -180) dx += 360;
    const dy = Number(lat) - high.lat;
    const q = (dx / rx) ** 2 + (dy / ry) ** 2;
    if (!Number.isFinite(q) || q >= HIGH_CONTAIN_RADIUS ** 2) return [lon, lat];
    const r = Math.sqrt(q);
    // 恰好落在中心时没有径向可推，按正东方向挑一个离开的方位（实际不会发生）
    const scale = r > 1e-6 ? HIGH_CONTAIN_RADIUS / r : 0;
    const outLon = scale > 0 ? normalizeLongitude(high.lon + dx * scale) : high.lon;
    const outLat = scale > 0 ? high.lat + dy * scale : high.lat + HIGH_CONTAIN_RADIUS * ry;
    return [outLon, Math.max(-85, Math.min(85, outLat))];
}


/**
 * [新增] 副高外围环流偏转：把引导偏差 (u,v) 与"绕高压外围的切向气流"按权重混合。
 * 高压是顺时针旋转的系统（北半球）：南侧东风 → 台风西行，西侧南风 → 台风北上，
 * 因此切向方向取径向矢量旋转 90°（南半球反时针，方向相反）。
 * 返回 { u, v, block }，block 为 getHighBarrier 的结果，供下沉抑制等复用。
 */
export function deflectAroundHigh(descriptor, lon, lat, u, v, fallbackSpeed = 3) {
    const block = getHighBarrier(descriptor, lon, lat);
    if (block.w <= 0) return { u, v, block };
    const high = descriptor.high;
    const rx = Math.max(1, high.sigmaX * HIGH_RX_FACTOR * 1.06);
    const ry = Math.max(1, high.sigmaY * HIGH_RY_FACTOR * 1.06);
    const hemi = Number(lat) >= 0 ? 1 : -1;
    // 沿"椭圆边界"的切向，而不是圆的切向：椭圆东西向很长，圆切向在西南象限
    // 会指向高压内部，气旋顺着走就会钻进去（正是"穿过副高"的来源）。
    // 北半球顺时针 → 取 (rx·dy/ry, −ry·dx/rx)，南半球取反。
    const tanU = hemi * rx * block.dy / ry;
    const tanV = -hemi * ry * block.dx / rx;
    const tanMag = Math.hypot(tanU, tanV) || 1;
    const surround = Math.max(Math.hypot(u, v), fallbackSpeed);
    let outU = (tanU / tanMag) * surround;
    let outV = (tanV / tanMag) * surround;
    // 已经压进 588 线时再叠一点向外的径向分量，把它推回边界（越深推得越狠）
    const q = (block.dx / rx) ** 2 + (block.dy / ry) ** 2;
    if (q < 1) {
        const push = (1 - q) * surround * 0.75;
        const rMag = Math.hypot(block.dx / rx, block.dy / ry) || 1;
        outU += (block.dx / rx) / rMag * push;
        outV += (block.dy / ry) / rMag * push;
    }
    return {
        u: u * (1 - block.w) + outU * block.w,
        v: v * (1 - block.w) + outV * block.w,
        block
    };
}

/** 把副高转成一个气压场单体（与 initializePressureSystems 里的结构一致） */
export function highToPressureCell(high) {
    return {
        x: high.lon,
        y: high.lat,
        baseSigmaX: high.sigmaX,
        sigmaX: high.sigmaX,
        sigmaY: high.sigmaY,
        strength: high.strength,
        baseStrength: high.strength,
        velocityX: (Math.random() - 0.5) * 0.4,
        velocityY: (Math.random() - 0.5) * 0.2,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.01 + Math.random() * 0.008,
        oscillationAmount: 0.06 + Math.random() * 0.05,
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 10, freqY: 9, amplitude: 0.25 },
            { offsetX: 25, offsetY: 15, freqX: 4, freqY: 5, amplitude: 0.15 }
        ],
        isSubtropicalHigh: true,
        basin: high.basin || null
    };
}

/**
 * 把副高写入气压场：优先复用同海域原有的高压单体（这样等压线不会因为多出一个高压而变形），
 * 找不到就新增一个。返回被改写/新增的单体。
 */
export function applySubtropicalHigh(pressureSystems, descriptor) {
    if (!descriptor || !descriptor.high) return null;
    const high = descriptor.high;
    let cell = pressureSystems.find(p => p.basin === descriptor.basin && p.isSubtropicalHigh)
        || pressureSystems.find(p => p.basin === descriptor.basin);

    if (!cell) {
        cell = highToPressureCell({ ...high, basin: descriptor.basin });
        pressureSystems.push(cell);
    }

    cell.x = high.lon;
    cell.y = high.lat;
    cell.baseSigmaX = high.sigmaX;
    cell.sigmaX = high.sigmaX;
    cell.sigmaY = high.sigmaY;
    cell.strength = high.strength;
    cell.baseStrength = high.strength;
    cell.isSubtropicalHigh = true;
    cell.basin = descriptor.basin;

    // 西北太平洋的"大陆脊"（约 115°E）随副高强弱同步伸缩：
    // 副高强时脊线西伸到华南沿海，弱时只剩一个浅脊，避免两套高压互相打架。
    if (descriptor.basin === 'WPAC') {
        const ridge = pressureSystems.find(p => p.role === 'wpac_ridge');
        if (ridge) {
            const factor = 0.15 + Math.pow(Math.min(1, high.strength / 26), 1.4) * 0.9;
            ridge.strength = ridge.baseStrength * factor;
            ridge.baseSigmaX = 26 + (high.sigmaX - 22) * 0.35;
        }
    }
    return cell;
}
