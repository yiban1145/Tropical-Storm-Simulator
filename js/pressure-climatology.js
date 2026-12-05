/**
 * pressure-climatology.js
 * 海平面气压场（MSLP）气候态重建 —— 供地图等压线显示。
 *
 * ── 为什么重做 ───────────────────────────────────────────────
 * 旧版气压场是"1012 hPa 平铺 + 十几个高斯单体 + 高频三角噪声"：
 *   · 全球背景一律 1012，等压线在大片洋面上是毫无意义的同心圆；
 *   · 噪声用 sin(lon/12)·cos(lat/12) 这类短波，叠十几层后在等压线上留下
 *     规则的锯齿/棋盘纹，一眼就是"程序画的"；
 *   · 单体强度与实际大气差一个量级（副高只有 +2~18 hPa），
 *     而真实天气图上西伯利亚高压能到 1040~1055、阿留申低压能到 970。
 *
 * 本模块改为两层结构，与真实天气图一致：
 *   1) 纬向平均廓线 zonalMSLP(lat, month)：赤道低压槽 ≈1010、
 *      副热带高压带 ≈1015~1018、副极地低压带 ≈1003~1008、极地 ≈1015~1022；
 *   2) 活动中心距平（相对纬向平均）：西伯利亚高压、阿留申低压、冰岛低压、
 *      亚速尔/夏威夷/南半球三大副高、南亚热低压 …… 强度按真实中心气压标定。
 *
 * ── 数据来源与标定 ───────────────────────────────────────────
 * 中央气象台（NMC/CMA）地面天气图，海平面气压（hPa），等压线间隔 5 hPa：
 *   · 2026-11-17 03UTC 中国区域（ACWP）：西伯利亚高压中心 1055 hPa
 *     （约 88°E/47°N），蒙古一带 1025、东北 1030；东海—日本海低压 1015；
 *     南海—菲律宾一带 1010。产品页：https://www.nmc.cn/publish/observations/china/dm/cloud-h000.htm
 *   · 同一时次北半球（ANHE）：阿留申低压 970（175°E/52°N）与 975；
 *     冰岛低压 995；北大西洋 990；亚速尔高压 1030；北太平洋副高 1025；
 *     东太平洋赤道低压 1010。产品页：https://www.nmc.cn/publish/observations/china/dm/weatherchart-h000.htm
 * 上述个例是"强冷空气爆发"的极端值，本文件取常态值（西伯利亚高压 1042、
 * 阿留申低压 988），避免每次打开都是极端形势；7 月中心值取气候态
 * （亚洲热低压 996、夏威夷高压 1026、印度低压 996）。
 *
 * ── 与"引导气流"的关系 ───────────────────────────────────────
 * 本场只用于**显示**。气旋移动仍由 cyclone-model.js 里的距平场
 * （getPressureAt + calculateSteering）决定 —— 若把纬向廓线也塞进引导场，
 * 廓线自身的南北梯度会额外生出一股地转风，把之前调好的路径行为全部推翻。
 * 两者在物理上也不矛盾：台风引导靠 500 hPa 引导气流，不是海平面气压梯度。
 */

import { normalizeLongitude, windToPressure } from './utils.js';

/** 纬向平均海平面气压的纬度格点（-90 … 90，每 10°） */
const ZONAL_LATS = [-90, -80, -70, -60, -50, -40, -30, -20, -10, 0,
    10, 20, 30, 40, 50, 60, 70, 80, 90];

/**
 * 1 月 / 7 月纬向平均 MSLP（hPa）。
 * 极区取"海平面折算值"：南极内陆冰盖海拔高，折算后 990 上下；
 * 北极海冰面冬季 1018~1022、夏季 1013 上下。
 */
const ZONAL_JAN = [1000, 994, 991, 992, 999, 1008, 1013, 1013, 1011, 1010,
    1011, 1014, 1018, 1016, 1009, 1003, 1010, 1017, 1021];
const ZONAL_JUL = [1002, 995, 991, 990, 998, 1011, 1017, 1015, 1012, 1011,
    1010, 1012, 1014, 1012, 1007, 1005, 1008, 1013, 1015];

/**
 * 气压活动中心。jan / jul 是**相对纬向平均**的距平（hPa），
 * 两者之间按月份余弦插值（1 月与 7 月为极值，4/10 月各占一半）。
 *
 * lon 用 0~360 表示（东经为正、西经换算成 360-|lon|），
 * 采样时按最短经度差计算，跨日界线不会断。
 */
const CENTERS = [
    // 亚洲：冬季西伯利亚冷高压 / 夏季蒙古—南亚热低压，同一片区域两种角色
    { id: 'asia', lon: 100, lat: 48, jan: 32, jul: -13, sigLon: 30, sigLat: 12, label: '亚洲' },
    // 北太平洋：阿留申低压（冬季深、夏季填塞）
    { id: 'aleutian', lon: 190, lat: 52, jan: -22, jul: -2, sigLon: 26, sigLat: 11, label: '阿留申' },
    // 北大西洋：冰岛低压
    { id: 'iceland', lon: 335, lat: 62, jan: -9, jul: -2, sigLon: 21, sigLat: 10, label: '冰岛' },
    // 北美大陆高压（冬季）
    { id: 'namerica', lon: 255, lat: 44, jan: 6, jul: 1, sigLon: 22, sigLat: 10, label: '北美' },
    // 亚速尔高压（北大西洋副高）
    { id: 'azores', lon: 332, lat: 32, jan: 8, jul: 10, sigLon: 25, sigLat: 8.5, label: '亚速尔' },
    // 夏威夷高压（北太平洋副高，东北太平洋的引导系统）
    { id: 'hawaiian', lon: 215, lat: 32, jan: 6, jul: 14, sigLon: 29, sigLat: 9, label: '夏威夷' },
    // 西北太平洋副高：与夏威夷高压同属一个环流带，但中心更偏西
    { id: 'wpacHigh', lon: 142, lat: 27, jan: 4, jul: 14, sigLon: 26, sigLat: 8.5, label: '西太副高', basin: 'WPAC' },
    // 北印度洋：夏季为印度热低压
    { id: 'nindian', lon: 78, lat: 22, jan: 1, jul: -16, sigLon: 20, sigLat: 9, label: '南亚', basin: 'NIO' },
    // 南半球：澳大利亚高压（冬季最强）
    { id: 'australia', lon: 130, lat: -30, jan: 3, jul: 9, sigLon: 23, sigLat: 9, label: '澳洲' },
    // 南太平洋副高（南半球夏季最强）
    { id: 'spac', lon: 245, lat: -30, jan: 9, jul: 1, sigLon: 27, sigLat: 9, label: '南太副高', basin: 'SHEM' },
    // 南大西洋副高
    { id: 'satl', lon: 348, lat: -28, jan: 9, jul: 3, sigLon: 21, sigLat: 8.5, label: '南大西洋副高', basin: 'SATL' },
    // 马斯克林高压（南印度洋副高）
    { id: 'mascarene', lon: 58, lat: -30, jan: 5, jul: 9, sigLon: 23, sigLat: 8.5, label: '马斯克林', basin: 'SIO' }
];

/** 气候态场里，海域 → 需要被用户副高设置改写的中心 */
const BASIN_HIGH_CENTER = {
    WPAC: 'wpacHigh', EPAC: 'hawaiian', NATL: 'azores',
    NIO: 'nindian', SHEM: 'spac', SIO: 'mascarene', SATL: 'satl'
};

/** 1 月 ↔ 7 月的余弦权重（month = 1 → wJan = 1；month = 7 → wJan = 0） */
function seasonalWeights(month) {
    const m = Number.isFinite(month) ? month : 8;
    const wJan = (1 + Math.cos((m - 1) * Math.PI / 6)) / 2;
    return { wJan, wJul: 1 - wJan };
}

/** 纬度格点线性插值 */
function interpolateZonal(lat) {
    const clamped = Math.max(-90, Math.min(90, lat));
    const pos = (clamped + 90) / 10;
    const i = Math.min(ZONAL_LATS.length - 2, Math.floor(pos));
    const f = pos - i;
    return i + f;   // 返回浮点索引，交由调用方在两张表里插值
}

/**
 * 纬向平均海平面气压（hPa）。
 * @param {number} lat 纬度（-90~90）
 * @param {number} month 月份（1~12，可为小数）
 */
export function zonalMSLP(lat, month = 8) {
    const { wJan, wJul } = seasonalWeights(month);
    const table = ZONAL_JAN.map((v, i) => v * wJan + ZONAL_JUL[i] * wJul);
    const idx = interpolateZonal(lat);
    const i = Math.floor(idx);
    const f = idx - i;
    return table[i] * (1 - f) + table[i + 1] * f;
}

/**
 * 大尺度扰动（槽脊）。
 * 关键约束：波长 ≥45°、振幅 ≤±2 hPa、用 [−π, π] 的归一化经度保证日界线连续。
 * 旧版那种 12°/8° 的短波叠加是等压线出现锯齿纹的直接原因。
 */
function synopticNoise(lon, lat) {
    const L = (lon / 180) * Math.PI;              // -π … π
    const latFactor = 0.45 + 0.55 * Math.min(1, Math.abs(lat) / 45);
    return latFactor * (
        0.55 * Math.sin(3 * L + 0.8) * Math.cos(lat / 16) +
        0.35 * Math.sin(5 * L - 1.2) * Math.cos(lat / 10 + 0.5) +
        0.20 * Math.sin(8 * L + 2.1) * Math.cos(lat / 6)
    );
}

/** 最短经度差（度，-180~180） */
function dLon(a, b) {
    let d = a - b;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
}

/**
 * 构建一份可采样的海平面气压场。
 *
 * @param {object} opts
 *   month    月份（1~12）
 *   high     当前副高状态（state.subtropicalHigh），用于让显示的高压区与设置一致
 *   cyclone  当前气旋（可为 null）：有则并一个 Rankine 型低压单体
 * @returns {{
 *   month:number, sample:(lon:number, lat:number)=>number,
 *   centers:Array<{lon:number,lat:number,value:number,type:'H'|'L',label:string}>,
 *   bounds:{min:number,max:number}
 * }}
 */
export function buildPressureField({ month = 8, high = null, cyclone = null } = {}) {
    const { wJan, wJul } = seasonalWeights(month);

    // 1) 活动中心：算好本月的距平与位置
    const centers = CENTERS.map(c => ({
        ...c,
        amp: c.jan * wJan + c.jul * wJul,
        lonN: normalizeLongitude(c.lon)
    }));

    // 2) 用户设定的副高覆写对应单体：位置跟设置走、强度按 dagpm 距平折算
    if (high && high.high && Number.isFinite(high.high.lon)) {
        const targetId = BASIN_HIGH_CENTER[high.basin] || 'wpacHigh';
        const target = centers.find(c => c.id === targetId);
        if (target) {
            target.lonN = normalizeLongitude(high.high.lon);
            target.lat = high.high.lat;
            // 588 线包络 ≈ 0.66σ，MSLP 高压的范围比 588 线略大，取 0.9σ
            target.sigLon = Math.max(16, (Number(high.high.sigmaX) || 30) * 0.9);
            target.sigLat = Math.max(8, (Number(high.high.sigmaY) || 12) * 0.9);
            // strength 是 500 hPa 位势高度距平（dagpm）：26 dagpm ≈ +10 hPa
            const ampHpa = 2.5 + Math.max(0, Number(high.high.strength) || 0) * 0.29;
            target.amp = ampHpa;
        }
    }

    // 3) 台风低压：中心气压由风压关系给出，深度 = 环境气压 − 中心气压
    let vortex = null;
    if (cyclone && Number.isFinite(cyclone.intensity) && cyclone.intensity >= 20
        && Number.isFinite(cyclone.lon) && Number.isFinite(cyclone.lat)) {
        const envAtCenter = sampleEnvironment(cyclone.lon, cyclone.lat, centers, month);
        const central = windToPressure(cyclone.intensity, cyclone.circulationSize || 300);
        const depth = envAtCenter - central;
        if (depth > 3) {
            vortex = {
                lon: normalizeLongitude(cyclone.lon),
                lat: cyclone.lat,
                depth,
                // 眼壁半径：成熟台风 1000 hPa 等压线距中心 250~450 km（2.2~4°），
                // 1008 线常到 8~10°。指数取 1.2（介于高斯与线性之间），
                // 近中心梯度接近 Rankine 涡旋，外围又能铺得开。
                radius: Math.max(2.2, Math.min(4.6, (cyclone.circulationSize || 300) / 85)),
                // 移动方向：真实台风的气压场沿移动方向略拉长（前方梯度缓、后方收紧），
                // 完全正圆反而假
                dir: Number.isFinite(cyclone.direction) ? cyclone.direction : 280
            };
        }
    }

    const field = {
        month,
        /** 采样：某经纬度的海平面气压（hPa） */
        sample(lon, lat) {
            return sampleEnvironment(lon, lat, centers, month) - vortexDeficit(lon, lat, vortex);
        },
        /** H/L 标注用的中心列表（值取同一采样函数，保证与等压线自洽） */
        centers: [],
        bounds: { min: Infinity, max: -Infinity }
    };

    centers.forEach(c => {
        if (Math.abs(c.amp) < 3) return;          // 太弱的中心不标 H/L
        const value = field.sample(c.lonN, c.lat);
        field.centers.push({
            lon: c.lonN, lat: c.lat, value,
            type: c.amp > 0 ? 'H' : 'L',
            label: c.label
        });
    });

    if (vortex) {
        field.centers.push({
            lon: vortex.lon, lat: vortex.lat,
            value: field.sample(vortex.lon, vortex.lat),
            type: 'L',
            label: '台风'
        });
    }

    field.centers.sort((a, b) => Math.abs(b.value - 1013) - Math.abs(a.value - 1013));
    return field;
}

/**
 * 环境场采样（纬度廓线 + 活动中心距平 + 大尺度扰动）。
 * 抽成独立函数，是因为台风单体的深度要先用"没有台风时"的环境气压来定。
 */
function sampleEnvironment(lon, lat, centers, month) {
    let p = zonalMSLP(lat, month);
    for (let i = 0; i < centers.length; i++) {
        const c = centers[i];
        const dx = dLon(lon, c.lonN);
        const dy = lat - c.lat;
        // 高斯距平；经向范围按 cos(lat) 适当压缩，避免高纬出现超长条带
        const sx = c.sigLon * Math.max(0.45, Math.cos(Math.max(-70, Math.min(70, lat)) * Math.PI / 180));
        const expo = -((dx * dx) / (2 * sx * sx) + (dy * dy) / (2 * c.sigLat * c.sigLat));
        p += c.amp * Math.exp(expo);
    }
    p += synopticNoise(lon, lat);
    return p;
}

/** 台风低压距平（负值）：广义高斯，指数 1.35 让眼壁附近梯度更陡 */
function vortexDeficit(lon, lat, vortex) {
    if (!vortex) return 0;
    const dx = dLon(lon, vortex.lon) * Math.cos(lat * Math.PI / 180);
    const dy = lat - vortex.lat;
    const th = vortex.dir * Math.PI / 180;
    const along = dx * Math.sin(th) + dy * Math.cos(th);
    const cross = dx * Math.cos(th) - dy * Math.sin(th);
    const r = Math.hypot(along / 1.14, cross / 0.94) / vortex.radius;
    if (r > 9) return 0;
    return vortex.depth * Math.exp(-Math.pow(r, 1.2));
}

/**
 * 等压线阈值。
 * 真实天气图统一 4 hPa 间隔；台风中心附近气压梯度太大，4 hPa 会挤成黑饼，
 * 按 8 hPa 递进（业务上对热带气旋也常做这种加密/稀疏处理）。
 */
export function isobarThresholds(field, cyclone = null) {
    let low = 960;
    if (cyclone && Number.isFinite(cyclone.intensity) && cyclone.intensity >= 20) {
        const central = windToPressure(cyclone.intensity, cyclone.circulationSize || 300);
        low = Math.min(low, Math.floor((central - 8) / 8) * 8);
    }
    low = Math.max(860, low);
    const list = [];
    for (let v = low; v < 940; v += 8) list.push(v);
    for (let v = 940; v <= 1044; v += 4) list.push(v);
    return list;
}
