/**
 * cyclone-model.js
 * 负责模拟的核心物理逻辑和状态更新。
 */
import { getSST, getPressureAt, normalizeLongitude, calculateDistance, bearingTo } from './utils.js';
import { applySubtropicalHigh, getRecurveBias, getHighBarrier, deflectAroundHigh, containOutsideHigh, getHighRelQ } from './subtropical-high.js';

// --- 新增：定义主要的地形特征 ---
export const terrainFeatures = [
    { name: "taiwan_mountains", type: "Polygon", coordinates: [[ [120.8, 22.3], [121.0, 24.0], [121.4, 24.5], [121.5, 23.5], [120.8, 22.3] ]], properties: { elevation: 265 } },
    { name: "luzon_cordillera", type: "Polygon", coordinates: [[ [120.6, 15.9], [120.5, 16.5], [121.2, 18.2], [121.8, 18.0], [120.6, 15.9] ]], properties: { elevation: 185 } },
    { name: "tibet_alps", type: "Polygon", coordinates: [[ [75.0, 36.0], [97.4, 29.0], [86.5, 27.7], [79.0, 30.6], [75.0, 36.0] ]], properties: { elevation: 275 } },
    { name: "yungui_alps", type: "Polygon", coordinates: [[ [95.0, 31.6], [104.4, 29.0], [108.5, 21.7], [95.0, 24.6], [95.0, 31.6] ]], properties: { elevation: 205 } },
    { name: "hainan_island", type: "Polygon", coordinates: [[ [111.05, 20.14], [110.87, 19.98], [110.69, 19.40], [110.44, 18.77], [109.94, 18.43], [109.18, 18.35], [108.68, 18.93], [108.82, 19.49], [109.2, 19.99], [109.77, 20.08], [110.33, 20.01], [110.8, 20.07], [111.05, 20.14] ]], properties: { elevation: 0} },
    { name: "jp_h", type: "Polygon", coordinates: [[ [131.60, 34.20], [136.23, 34.91], [140.92, 37.14], [131.60, 34.20] ]], properties: { elevation: 0} },
    { name: "jp_k", type: "Polygon", coordinates: [[ [131.20, 31.55], [130.30, 33.48], [131.09, 33.42], [131.50, 33.52], [131.20, 33.48] ]], properties: { elevation: 0} }
];

function isNearLandSimple(lon, lat, worldFeatures) {
    const threshold = 0.1; // 单位：经纬度（约 11 km）。注意这是"距海岸线顶点很近"的近似判据

    // .some() 会在找到第一个满足条件的元素后立即停止，效率很高
    return worldFeatures.some(feature => {
        const polygons = feature.geometry.type === 'Polygon'
            ? [feature.geometry.coordinates]
            : feature.geometry.coordinates;

        return polygons.some(polygon => 
            polygon.some(ring => 
                ring.some(vertex => {
                    const [vertexLon, vertexLat] = vertex;
                    // 快速的绝对值比较
                    return Math.abs(vertexLon - lon) < threshold && Math.abs(vertexLat - lat) < threshold;
                })
            )
        );
    });
}

// 在文件顶部，地形特征定义之后，添加海域配置对象
const basinConfig = {
    // [修改] 生成区按实际台风源地收边：西北太平洋西界从 100°E 收到 105°E
    // （100°E 已在马来半岛/孟加拉湾，气旋从那里西行会一路漂到泰国湾），
    // 低纬下限从 5°N 抬到 6°N（5°N 以内几乎没有热带气旋生成）。
    'WPAC': { lon: { min: 105, max: 180 }, lat: { min: 6, max: 25 } },  // 西北太平洋
    'EPAC': { lon: { min: 190, max: 260 }, lat: { min: 6, max: 20 } },  // 东北太平洋 (170W to 100W)
    'NATL': { lon: { min: 265, max: 350 }, lat: { min: 8, max: 32 } },  // 北大西洋 (95W to 10W)
    'NIO':  { lon: { min: 62,  max: 100 }, lat: { min: 6, max: 25 } },   // 北印度洋
    'SHEM': { lon: { min: 145, max: 200 }, lat: { min: -20, max: -9 } },  // 南太平洋
    'SIO':  { lon: { min: 35,  max: 130 }, lat: { min: -20, max: -9 } },
    'SATL': { lon: { min: -45, max: -10 }, lat: { min: -25, max: -10 } }
};

export function initializeCyclone(world, month, basin = 'WPAC', globalTemp, globalShear, options = {}) { // 接收 basin 与自定义选项
    let lat, lon, isOverLand;

    // 1. 从配置中获取所选海域的经纬度范围
    const selectedBasin = basinConfig[basin] || basinConfig['WPAC']; // 默认为 WPAC
    const lonRange = selectedBasin.lon;
    const latBaseRange = selectedBasin.lat;

    // 2. 根据月份计算季节性纬度偏移
    // 余弦函数使纬度在8月达到最高，2月达到最低
    const seasonalFactor = (Math.cos((month - 8) * (Math.PI / 6)) + 1) / 2; // 范围 0 到 1

    // 3. 将季节性偏移应用于基础纬度范围
    // 例如，在冬季，整个生成区域会向南偏移
    const latRangeSpan = latBaseRange.max - latBaseRange.min;
    const hem = latBaseRange.max > 0 ? 1 : -1;
    const seasonalShift = latBaseRange.max > 0 ? (latRangeSpan / 4) * (seasonalFactor - 0.5) :
    (latRangeSpan / 4) * (seasonalFactor - 0.5); // 计算偏移量
    // [修改] 海温越高，生成纬度越向高纬扩展（以 28°C 为基准）
    // [修复] 温度量程扩到 200℃ 后，原式会算出上百度的纬度偏移，生成点直接冲出地图，这里夹在 0–18° 内
    const warmShift = Math.max(0, Math.min(18, (Number(globalTemp) - 28) * 0.6));
    const currentMinLat = latBaseRange.min + seasonalShift + hem * warmShift;
    const currentMaxLat = latBaseRange.max + 4 * seasonalShift + hem * warmShift;
    const latSpan = currentMaxLat - currentMinLat;

    // 4. 若已指定自定义路线起点，则直接在该点生成；否则在所选海域内随机取一个不在陆地上的点
    // [新增] 副高状态会整体平移生成区：偏东（厄尔尼诺）在远洋生成，偏西（拉尼娜）贴近海岸
    const high = options.subtropicalHigh || null;
    const lonShift = Number(high && high.genesis && high.genesis.lonShift) || 0;
    const latShift = Number(high && high.genesis && high.genesis.latShift) || 0;
    if (Number.isFinite(options.startLat) && Number.isFinite(options.startLon)) {
        lat = options.startLat;
        lon = options.startLon;
    } else {
        // [修复] 旧版只排除陆地：11 月 WPAC 会抽到 24°N、NATL 会抽到 32°N，
        // 这些点海温只有 22–23℃，一生成就满足"温带变性 + 强度 < 25 → 消散"，
        // 表现为"点开始后几秒就结束"。热带洋面足够暖时，要求出生点必须有暖水支撑。
        const wantWarmWater = Number(globalTemp) >= 26.5;
        // [修复] 偏东/偏西只应平移生成区，不能把西北太平洋的气旋挪到印度洋：
        // 把平移后的经度范围夹回本海域，宁可范围变窄，也不跨洋。
        const shiftedMin = Math.max(lonRange.min, Math.min(lonRange.max, lonRange.min + lonShift));
        const shiftedMax = Math.min(lonRange.max, Math.max(lonRange.min, lonRange.max + lonShift));
        const spawnMinLon = Math.min(shiftedMin, shiftedMax - 8);
        const spawnMaxLon = Math.max(shiftedMax, spawnMinLon + 8);
        let attempts = 0;
        do {
            lat = currentMinLat + Math.random() * latSpan;
            lon = spawnMinLon + Math.random() * (spawnMaxLon - spawnMinLon);
            lon = normalizeLongitude(lon);
            lat = Math.max(currentMinLat - 4, Math.min(currentMaxLat + 4, lat + latShift));
            // [修复] 南半球生成区的季节偏移可能把点推到赤道以北（南大西洋会出现 3°N 的"热带气旋"），
            // 这里给两个半球都留 3° 余量，气旋不会贴着赤道生成
            if (latBaseRange.max < 0) lat = Math.min(-3, lat);
            else lat = Math.max(3, lat);
            attempts++;

            // 检查生成的点是否在任何一个陆地特征内
            isOverLand = world.features.some(feature => d3.geoContains(feature, [lon, lat]));
        } while (attempts < 120 && (isOverLand || (wantWarmWater && getSST(lat, lon, month, globalTemp) < 26.3)));

        // [新增] 台风大多生成于副高南缘（中央气象台）：出生点若落在副高 588 线内部，
        // 沿经线向赤道方向退出副高，最多 20 次（每次 2°）。
        if (options.subtropicalHigh && options.subtropicalHigh.high) {
            let nudge = 0;
            while (nudge++ < 20
                && getHighBarrier(options.subtropicalHigh, lon, lat).inside >= 0.55) {
                lat += (lat >= 0 ? -2 : 2);
            }
            // 退出副高不能越过赤道：南半球海域仍留在 -3° 以南，北半球留在 3° 以北
            if (latBaseRange.max < 0) lat = Math.min(-3, lat);
            else lat = Math.max(3, lat);
        }

        // 120 次都抽不到暖水点（海域本身偏冷）：把纬度往赤道方向收，至少别贴着锋区出生
        if (wantWarmWater && !isOverLand && getSST(lat, lon, month, globalTemp) < 26.3) {
            const towardEquator = latBaseRange.max > 0 ? -1 : 1;
            for (let i = 0; i < 12; i++) {
                lat += towardEquator * 1.5;
                if (getSST(lat, lon, month, globalTemp) >= 26.3) break;
            }
        }
    }

    // [新增] 出生点同样受硬约束：自定义起点、或生成后副高被换到生成区上方时，
    // 第一帧就落在 588 线以内会看到"气旋凭空出现在橙区里"。这里先把它推到线外。
    if (options.subtropicalHigh && options.subtropicalHigh.high) {
        const [safeLon, safeLat] = containOutsideHigh(options.subtropicalHigh, lon, lat);
        lon = safeLon;
        lat = safeLat;
    }

    // --- 新增：副热带气旋生成逻辑 ---
    const initialSST = getSST(lat, lon, month, globalTemp);
    let isSubtropical = false;
    let subtropicalTransitionTime = 0;
    // [修改] 加入 8℃ 下限：温度量程扩到 -25℃ 后，冰点以下的海水不该再生成"副热带气旋"
    // [修复] 再加纬度 ≥ 18° 的限制：低纬 27℃ 暖水上的系统不该被标成"副热带低压"，否则更容易提前变性消散
    if (initialSST > 8 && initialSST < 27.0 && Math.abs(lat) >= 18 && Math.random() < 0.75 && (lon > 125 || lon < 20)) {
        isSubtropical = true;
        // 转化时间: 12-36 小时 (4-12个模拟步长)
        const durationSteps = 0 + Math.floor(Math.random() * 25);
        subtropicalTransitionTime = durationSteps * 3;
    }

    let isMonsoonDepression = false;
    let monsoonDepressionEndTime = 0;
    // [修改] 上限从 0.9 降到 0.45：原式在 200℃ 时几乎必然生成季风低压，
    // 而季风低压的增强速率被压到 6% 左右，导致"超高温反而全部消散"的反直觉结果。
    const monsoonChance = Math.max(0, Math.min(0.45, (globalTemp - 25) / 12));
    if (Math.random() < monsoonChance) {
        isMonsoonDepression = true;
        const durationSteps = 8 + Math.floor(Math.random() * 60);
        monsoonDepressionEndTime = durationSteps * 3;
    }

    // [新增] 副高状态对初生强度的影响：强副高年景的初生系统更结实，
    // 下沉抑制型副高（南大西洋、北印度洋夏季）则明显偏弱。
    let initIntensity = Number.isFinite(options.initIntensity) ? options.initIntensity : 23 + Math.random() * 2;
    const genesisFactor = Number(high && high.genesis && high.genesis.intensityFactor);
    if (Number.isFinite(genesisFactor) && genesisFactor > 0) initIntensity *= genesisFactor;
    const suppression = Math.max(0, Math.min(1, Number(high && high.suppression) || 0));
    initIntensity *= (1 - 0.35 * suppression);

    return {
        lat: lat,
        lon: lon,
        // 出生半球：热带气旋不会跨越赤道，后续移动按此夹紧（见 updateCycloneState）
        hemisphere: lat >= 0 ? 1 : -1,
        intensity: Math.max(12, initIntensity),
        direction: 280,
        speed: 10 + Math.random() * 5,
        age: 0,
        shearEventActive: false,
        shearEventEndTime: 0,
        shearEventMagnitude: 0,
        track: [],
        status: 'active',
        isTransitioning: false,
        isExtratropical: false,
        isSubtropical: isSubtropical,
        subtropicalTransitionTime: subtropicalTransitionTime,
        // [修复] 原先这里硬编码为 false / 0，导致上面算出来的季风低压整块逻辑被丢弃
        isMonsoonDepression: isMonsoonDepression,
        monsoonDepressionEndTime: monsoonDepressionEndTime,
        extratropicalStage: 'none',
        extratropicalDevelopmentEndTime: 0,
        extratropicalMaxIntensity: 0,
        upwellingCoolingEffect: 0,
        // [新增] 连续处于陆地/近岸的小时数（出海即清零）。登陆衰减按它分档，
        // 而不是"每步固定乘一个系数" —— 否则强台风登陆后 20 多小时就整条轨迹消失。
        landfallAge: 0,
        // [新增] 是否曾经登陆过 / 是否已进入"残余低压"阶段
        hasLanded: false,
        isRemnant: false,
        remnantEndTime: 0,
        isERCActive: false,
        ercState: 'none',
        ercEndTime: 0,
        ercMpiReduction: 0,
        ercSizeFactor: 1.0,
        circulationSize: 150 + Math.random() * 350,
        r34: 0, r50: 0, r64: 0,
        ace: 0,
        // [新增] 路径不确定性漂移分量（m/s），内部固定为轻微扰动，不再作为设置项
        driftU: 0,
        driftV: 0,
        // [新增] 本次采用的副高状态（生成后不再变化，便于回看时说明成因）
        subtropicalHighId: high ? high.id : null,
        subtropicalHighLabel: high ? high.label : null,
        genesisSuppression: suppression
    };

}

export function initializePressureSystems(cyclone, month, high = null) {
    if (typeof month !== 'number' || !Number.isFinite(month)) month = 8;
    const pressureSystems = [];
    const seasonalFactor = (Math.cos((month - 8) * (Math.PI / 6)) + 1) / 2;
    const baseLat = cyclone.lat; // 使用气旋的初始纬度作为参考
    const baseLon = cyclone.lon; // 使用气旋的初始经度作为参考

    // 1. 赤道低气压带 (Equatorial Low-Pressure Belt / ITCZ)
    // 这是一个横跨地图的、带状的弱低压区
    pressureSystems.push({
        x: 140, // 经度中心
        y: 2 + (Math.random() - 0.5) * 5, // 纬度中心，围绕5°N轻微摆动
        baseSigmaX: 300, // 经向（东西）范围，非常大，形成“带状”
        sigmaX: 300,
        sigmaY: 10 + Math.random() * 4, // 纬向（南北）范围，较窄
        strength: -(10 + Math.random() * 3), // 负值表示低压
        baseStrength: -(10 + Math.random() * 3),
        velocityX: (Math.random() - 0.5) * 0.1, // 缓慢移动
        velocityY: (Math.random() - 0.5) * 0.1,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.01 + Math.random() * 0.01,
        oscillationAmount: 0.1,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 20, freqY: 15, amplitude: 0.5 },
            { offsetX: 50, offsetY: 30, freqX: 5, freqY: 8, amplitude: 0.2 }
        ]
    });

    // 2. 副热带高压带 (Subtropical High-Pressure Belt)
    // 这是由几个强大的、块状的高压中心组成，是引导气旋路径的关键
    // (A) 西太平洋副热带高压主体 (块状)
    pressureSystems.push({
        x: 150 + (Math.random() - 0.5) * 40, // 位于更东边的海洋上
        y: 29 + (Math.random() - 0.5) * 8 + 12 * seasonalFactor, // 围绕30°N摆动
        baseSigmaX: 35 + Math.random() * 30, // 经向范围，形成“块状”
        sigmaX: 0, // 将由振荡更新
        sigmaY: 10 + Math.random() * 15, // 纬向范围
        strength: 12 + Math.random() * 6, // 正值表示高压，强度较大
        baseStrength: 12 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.9, // 缓慢向西移动
        velocityY: (Math.random() - 0.5) * 0.3,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.02 + Math.random() * 0.01,
        oscillationAmount: 0.2 + Math.random() * 0.5,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 8, freqY: 8, amplitude: 0.5 },
            { offsetX: 20, offsetY: 15, freqX: 2, freqY: 3, amplitude: 0.3 }
        ],
        // [新增] 供"副热带高压状态"复用/改写（同一份数据同时驱动地图与引导气流）
        basin: 'WPAC',
        isSubtropicalHigh: true
    });
    // (B) 大陆及近海的副高脊 (块状延伸)
    pressureSystems.push({
        x: 115 + (Math.random() - 0.5) * 35, // 位于更西边的大陆边缘
        y: 31 + (Math.random() - 0.5) * 10 + 12 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 30 + Math.random() * 25,
        sigmaX: 0,
        sigmaY: 15 + Math.random() * 15,
        strength: 2 + Math.random() * 16,
        baseStrength: 2 + Math.random() * 16,
        velocityX: (Math.random() - 0.5) * 1.5,
        velocityY: (Math.random() - 0.5) * 1.6,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.3,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.4 }
        ],
        role: 'wpac_ridge'
    });
    // (B2) 大陆副高脊 (块状延伸)
    pressureSystems.push({
        x: 50 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: 28 + (Math.random() - 0.5) * 10 + 10 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 30 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 10 + Math.random() * 8,
        strength: 10 + Math.random() * 8, // 强度略弱于海洋主体
        baseStrength: 10 + Math.random() * 8,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.4 }
        ]
    });

    // (C) 夏威夷高压 (带状延伸)
    pressureSystems.push({
        x: -140 + (Math.random() - 0.5) * 40, // 位于更西边的大陆边缘
        y: 20 + (Math.random() - 0.5) * 20 + 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 40 + Math.random() * 25,
        sigmaX: 0,
        sigmaY: 13 + Math.random() * 13,
        strength: 20 + Math.random() * 10, // 强度略弱于海洋主体
        baseStrength: 20 + Math.random() * 8,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.005 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: Math.random() * 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: Math.random() * 0.2 }
        ],
        basin: 'EPAC',
        isSubtropicalHigh: true
    });

    // (D) 亚速尔高压 (带状延伸)
    pressureSystems.push({
        x: -30 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: 30 + (Math.random() - 0.5) * 10 + 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 50 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 10 + Math.random() * 10,
        strength: 32 + Math.random() * 6, // 强度略弱于海洋主体
        baseStrength: 32 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.4 }
        ],
        basin: 'NATL',
        isSubtropicalHigh: true
    });

    // (E) 极地高压 (带状延伸)
    pressureSystems.push({
        x: -60 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: 72 + (Math.random() - 0.5) * 10, // 纬度略偏南
        baseSigmaX: 250,
        sigmaX: 250,
        sigmaY: 10 + Math.random() * 5,
        strength: 25 + Math.random() * 6, // 强度略弱于海洋主体
        baseStrength: 25 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.4 }
        ]
    });

// (F1) 随机低压 (高空冷涡)
    const numberOfSystems = 2 + Math.floor(Math.random() * 7); // 随机生成 1 到 5 个系统
    for (let i = 0; i < numberOfSystems; i++) {
        pressureSystems.push({
            x: (Math.random() - 0.5) * 60 + baseLon, // 位于气旋经度附近
            y: baseLat > 0 ? Math.max(10, (Math.random() - 0.2) * 20 + baseLat) :
            Math.min(-10, (Math.random() - 0.7) * 20 + baseLat), // 位于气旋纬度附近，但至少在10度以上
            sigmaX: 1 + Math.random() * 4,
            sigmaY: 1 + Math.random() * 5,
            strength: -6 + (Math.random()) * 4, // 强度弱
            velocityX: 0.5 - Math.random() * 1,
            velocityY: (Math.random() - 0.5) * 0.1,
            noiseLayers: [
                { offsetX: 0, offsetY: 0, freqX: 5, freqY: 5, amplitude: 0.1 },
                { offsetX: 0, offsetY: 0, freqX: 1, freqY: 1, amplitude: Math.random() * 0.1 }
            ]
        });
    }

// (F2) 随机系统 - 在10月至3月间有几率生成
    const isWinterSeason = (month >= 10 || month <= 3);

    if (isWinterSeason && Math.random() < 0.85) { // 2% chance per step during the winter season
        pressureSystems.push({
            x: 115  + (Math.random() - 0.5) * 15,
            y: 18  + (Math.random() - 0.5) * 5,
            sigmaX: 2 + Math.random() * 3,
            sigmaY: 10,
            strength: 5 + (Math.random()) * 5,
            velocityX: (Math.random()-0.5) * 0.2,
            velocityY: Math.random() * -1.0,
            // 【新增】噪声层
            noiseLayers: [
                { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.0 },
                { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.0 }
            ]
        });
    }

    // (G) 西南太平洋高压 (块状延伸)
    pressureSystems.push({
        x: 190 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: -28 + (Math.random() - 0.5) * 10 - 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 40 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 5 + Math.random() * 10,
        strength: 20 + Math.random() * 6,
        baseStrength: 20 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.3 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.2 }
        ],
        basin: 'SHEM',
        isSubtropicalHigh: true
    });

    // (H) 西南印度洋高压 (块状延伸)
    pressureSystems.push({
        x: 70 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: -25 + (Math.random() - 0.5) * 10 - 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 40 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 5 + Math.random() * 10,
        strength: 20 + Math.random() * 6,
        baseStrength: 20 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.3 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.2 }
        ],
        basin: 'SIO',
        isSubtropicalHigh: true
    });

    // (I) 极地高压 (块状延伸)
    pressureSystems.push({
        x: -60 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: -65 + (Math.random() - 0.5) * 10, // 纬度略偏南
        baseSigmaX: 250,
        sigmaX: 250,
        sigmaY: 10 + Math.random() * 5,
        strength: 25 + Math.random() * 6, // 强度略弱于海洋主体
        baseStrength: 25 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.6 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.4 }
        ]
    });

    // (J) 澳洲低压 (块状延伸)
    pressureSystems.push({
        x: 150 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: -12 + (Math.random() - 0.5) * 10 - 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 30 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 5 + Math.random() * 5,
        strength: -10 + Math.random() * 6,
        baseStrength: 20 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.3 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.2 }
        ]
    });

    // (K) 南大西洋高压 (块状延伸)
    pressureSystems.push({
        x: -30 + (Math.random() - 0.5) * 15, // 位于更西边的大陆边缘
        y: -25 + (Math.random() - 0.5) * 10 - 6 * seasonalFactor, // 纬度略偏南
        baseSigmaX: 30 + Math.random() * 10,
        sigmaX: 0,
        sigmaY: 5 + Math.random() * 10,
        strength: 20 + Math.random() * 6,
        baseStrength: 20 + Math.random() * 6,
        velocityX: (Math.random() - 0.5) * 0.5,
        velocityY: (Math.random() - 0.5) * 0.4,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.025 + Math.random() * 0.01,
        oscillationAmount: 0.25 + Math.random() * 0.2,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 12, freqY: 12, amplitude: 0.3 },
            { offsetX: 10, offsetY: 5, freqX: 3, freqY: 5, amplitude: 0.2 }
        ],
        basin: 'SATL',
        isSubtropicalHigh: true
    });

    // 3. 副极地低气压带 (Subpolar Low-Pressure Belt)
    // 位于高纬度的带状低压区，例如阿留申低压
    const subtropicalHighs = pressureSystems.filter(
        p => p.strength > 0 && p.y > 10 && p.y < 45
    );
    const meanSubtropicalLat = subtropicalHighs.length > 0
        ? subtropicalHighs.reduce((sum, p) => sum + p.y, 0) / subtropicalHighs.length
        : 45; // 默认30°N

    const subpolarLat = meanSubtropicalLat + 20 + (Math.random() - 0.5) * 4;

    pressureSystems.push({
        x: 150, // 经度中心
        y: subpolarLat, // 纬度中心，围绕60°N
        baseSigmaX: 250, // 经向范围大，形成“带状”
        sigmaX: 250,
        sigmaY: 8 + Math.random() * 5, // 纬向范围比赤道低压带宽
        strength: -(45 + Math.random() * 10), // 强度较大的低压
        baseStrength: -(45 + Math.random() * 10),
        velocityX: (Math.random() - 0.5) * 0.2,
        velocityY: (Math.random() - 0.5) * 0.1,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.015 + Math.random() * 0.01,
        oscillationAmount: 0.15,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 15, freqY: 20, amplitude: 0.8 },
            { offsetX: 30, offsetY: 10, freqX: 6, freqY: 9, amplitude: 0.4 }
        ]
    });

    // 4. 副极地低气压带 (Subpolar Low-Pressure Belt)
    const subtropicalHighsS = pressureSystems.filter(
        p => p.strength > 0 && p.y < -10 && p.y > -40
    );
    const meanSubtropicalLatS = subtropicalHighsS.length > 0
        ? subtropicalHighsS.reduce((sum, p) => sum + p.y, 0) / subtropicalHighsS.length
        : -40; // 默认45°S

    const subpolarLatS = meanSubtropicalLatS - 15 - (Math.random() - 0.5) * 4;

    pressureSystems.push({
        x: 150, // 经度中心
        y: -35 - Math.random() * 5, // 纬度中心，围绕60°N
        baseSigmaX: 250, // 经向范围大，形成“带状”
        sigmaX: 250,
        sigmaY: 5 + Math.random() * 5, // 纬向范围比赤道低压带宽
        strength: -(35 + Math.random() * 10), // 强度较大的低压
        baseStrength: -(35 + Math.random() * 10),
        velocityX: (Math.random() - 0.5) * 0.2,
        velocityY: (Math.random() - 0.5) * 0.1,
        oscillationPhase: Math.random() * Math.PI * 2,
        oscillationSpeed: 0.015 + Math.random() * 0.01,
        oscillationAmount: 0.15,
        // 【新增】噪声层
        noiseLayers: [
            { offsetX: 0, offsetY: 0, freqX: 15, freqY: 20, amplitude: 0.8 },
            { offsetX: 30, offsetY: 10, freqX: 6, freqY: 9, amplitude: 0.4 }
        ]
    });

    // [新增] 用设置里的副高状态改写对应单体（位置/范围/强度），
    // 这样地图上的橙色区域与实际引导气流是同一份数据。
    if (high) applySubtropicalHigh(pressureSystems, high);

    updatePressureSystems(pressureSystems); // 应用初始振荡和位置
    return pressureSystems;
}


export function updatePressureSystems(systems) {
     systems.forEach(cell => {
        cell.x += cell.velocityX * 0.3;
        cell.y += cell.velocityY * 0.1;
        cell.oscillationPhase += cell.oscillationSpeed;
        const stretch = Math.sin(cell.oscillationPhase) * cell.oscillationAmount;
       // 确保 baseSigmaX 存在
        if (cell.baseSigmaX) {
            cell.sigmaX = cell.baseSigmaX * (1 + stretch);
        }
    });
    return systems;
}

export function updateFrontalZone(pressureSystems, month, westerlyLat = null) {
    // [修复] 0 表示"不启用西风带设置"：锋区回到按气压场自动推算，
    // 否则 0 会把锋区设到赤道，任何海温<25.5℃ 的气旋都会被判成温带气旋。
    if (westerlyLat !== null && Number.isFinite(Number(westerlyLat)) && Number(westerlyLat) !== 0) {
        return { latitude: Number(westerlyLat) + (Math.random() - 0.5) * 4 };
    }
    const highPressureCenters = pressureSystems.filter(p => p.strength > 0 && p.y > 0);
    if (highPressureCenters.length === 0) return { latitude: 40 };
    const avgLat = highPressureCenters.reduce((sum, p) => sum + p.y, 0) / highPressureCenters.length;
    return { latitude: avgLat - 3 * Math.abs(month - 8) - 3 * Math.random() };
}

export function calculateSteering(lon, lat, pressureSystemsArray, bias = { u: 0, v: 0 }, westerlyLat = null) {
    const RE = 6371000.0, OMEGA = 7.292115e-5, RHO = 1.225, MIN_F = 1e-5;
    const dDeg = 0.5;
    // 引导流速度上限（m/s）：随纬度略放宽，避免极端气压梯度把气旋"吹飞"
    const maxSteerSpeed = 12 + Math.abs(lat) * 0.35;

    // --- 全局引导气流强度缩放因子 ---
    // 已按 20°N 标定：数值使典型移动速度落在 10-20 kt 区间。
    // [修复] 原实现南半球取 -0.65：地转风公式里的 f 已经带过一次符号（f<0），
    // 这里再翻一次，等于把南半球的引导气流整体反向 —— 南太/南印度洋/南大西洋的气旋
    // 于是"老是往东跑"。强度缩放只与量级有关，两个半球都应取 +0.65。
    const steeringStrengthFactor = 0.65;

    const latRad = lat * (Math.PI / 180);

    const MAX_BETA_V = 5; // 在较高纬度的最大向极(北)漂移分量
    const MAX_BETA_U = -0.5; // 在较高纬度的最大向西漂移分量
    const betaFactor = Math.sin(latRad < 0 ? latRad - (Math.PI / 12) : latRad + (Math.PI / 12)); // 使用纬度正弦值作为因子，在赤道为0，向两极增强

    const betaDriftV = MAX_BETA_V * betaFactor + 1 * (Math.random() - 0.5);
    const betaDriftU = MAX_BETA_U * betaFactor + 1 * (Math.random() - 0.5);

    const dx_m = dDeg * (Math.PI / 180) * RE * Math.cos(latRad);
    const dy_m = dDeg * (Math.PI / 180) * RE;

    const p_x_plus = getPressureAt(lon + dDeg, lat, pressureSystemsArray) * 100.0;
    const p_x_minus = getPressureAt(lon - dDeg, lat, pressureSystemsArray) * 100.0;
    const p_y_plus = getPressureAt(lon, lat + dDeg, pressureSystemsArray) * 100.0;
    const p_y_minus = getPressureAt(lon, lat - dDeg, pressureSystemsArray) * 100.0;

    const gradX = (p_x_plus - p_x_minus) / (2.0 * dx_m);
    const gradY = (p_y_plus - p_y_minus) / (2.0 * dy_m);

    // [修复] 科氏参数 f = 2Ω·sin(lat)。
    // 原实现写作 2Ω·0.55·cos(1.5·latRad·π/180)，把弧度又乘了一次 π/180，余弦恒≈1，
    // 于是 f 变成与纬度无关的常数 8.05e-5，纬度效应完全丢失。
    // 这里改用真实的 sin(lat)，并加入温和阻尼（引导流近似深层平均风，不是纯地转风），
    // 系数仍以 20°N 标定，保证引导流量级与旧版一致。
    const SIN_REF = Math.sin(20 * Math.PI / 180);
    const sinLatAbs = Math.max(Math.sin(8 * Math.PI / 180), Math.abs(Math.sin(latRad)));
    const latFactor = 0.55 + 0.45 * Math.min(1.6, sinLatAbs / SIN_REF);
    const fAbs = Math.max(MIN_F, 2 * OMEGA * latFactor);
    const f = latRad >= 0 ? fAbs : -fAbs;

    let u_geo = -gradY / (RHO * f);
    let v_geo = gradX / (RHO * f);

    // 应用缩放因子
    u_geo *= steeringStrengthFactor;
    v_geo *= steeringStrengthFactor;

    // [新增] 西风带引导：气旋越过西风带纬度后获得向东的额外引导分量
    let westerlyU = 0;
    if (westerlyLat !== null && Number.isFinite(Number(westerlyLat)) && Number(westerlyLat) !== 0) {
        const beltLat = Math.abs(Number(westerlyLat));
        const absLat = Math.abs(lat);
        if (absLat > beltLat) westerlyU = Math.min(12, (absLat - beltLat) * 0.35);
    }

    let steerU = u_geo + betaDriftU + bias.u + westerlyU;
    let steerV = v_geo + betaDriftV + bias.v;
    
    // 修正：使用正确的、未缩放的速度进行clamp
    const speed = Math.hypot(steerU, steerV);
    if (speed > maxSteerSpeed) {
        const clampRatio = maxSteerSpeed / speed;
        steerU *= clampRatio;
        steerV *= clampRatio;
    }
    return { steerU, steerV };
}

function updateWindRadii(tc) {
    const rmw = Math.max(1e-6, tc.intensity * (0.75 + Math.random()));
    const target_r34 = tc.intensity > 34 ? tc.circulationSize * ((tc.intensity - 24) / (rmw * 0.6)) : 0;
    const r50_ratio = ((tc.intensity - 50) / rmw);
    const target_r50 = target_r34 * r50_ratio;
    const r64_ratio = ((tc.intensity - 64) / rmw);
    const target_r64 = target_r34 * r64_ratio;

    const transitionRate = 0.1;
    tc.r34 += (target_r34 - tc.r34) * transitionRate;
    tc.r50 += ((target_r50 - tc.r50) * transitionRate);
    tc.r64 += ((target_r64 - tc.r64) * transitionRate);
    // [修复] 强度低于阈值时目标半径为负，会让半径被拖成负值，导致风圈绘制与统计异常
    tc.r34 = Math.max(0, tc.r34);
    tc.r50 = Math.max(0, tc.r50);
    tc.r64 = Math.max(0, tc.r64);
    return tc;
}

/** 沿方位角移动指定距离（大圆），返回 [lon, lat] */
function movePointKm(lat, lon, bearingDeg, km) {
    const R = 6371;
    const d = km / R;
    const brg = bearingDeg * Math.PI / 180;
    const phi1 = lat * Math.PI / 180;
    const lambda1 = lon * Math.PI / 180;
    const phi2 = Math.asin(Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(brg));
    const lambda2 = lambda1 + Math.atan2(
        Math.sin(brg) * Math.sin(d) * Math.cos(phi1),
        Math.cos(d) - Math.sin(phi1) * Math.sin(phi2)
    );
    return [lambda2 * 180 / Math.PI, phi2 * 180 / Math.PI];
}

/**
 * [新增] 这一步（沿给定方位角走 km 公里）会不会真的撞进副高 588 线以内。
 * 自定义路线只在"确实要撞上"时才绕行 —— 离副高还有几度就提前接管方向，
 * 会让台风脱离用户画的路线、沿着橙区边缘一直滑（"疯狂徘徊"的根因）。
 * 每 50 km 采一点，避免一步跨进橙区又被硬约束弹出来。
 */
function stepEntersHigh(descriptor, lat, lon, bearingDeg, km) {
    const high = descriptor && descriptor.high;
    if (!high || !(km > 0)) return false;
    const samples = Math.max(2, Math.ceil(km / 50));
    for (let i = 1; i <= samples; i++) {
        const point = movePointKm(lat, lon, bearingDeg, km * i / samples);
        if (getHighRelQ(descriptor, point[0], point[1]) < 1.13) return true;
    }
    return false;
}

export function updateCycloneState(cyclone, pressureSystems, frontalZone, world, month, globalTemp, globalShear, options = {}) {
    const { westerlyLat = null, route = null, subtropicalHigh = null } = options;
    // [新增] 副高状态对平均风切变的修正：副高偏强年切变小，夏季断裂/异常偏强时切变极大
    const highShearBias = Number(subtropicalHigh && subtropicalHigh.shearBias) || 0;
    const effectiveShear = Math.max(0, (Number(globalShear) || 0) + highShearBias);
    // 引导偏差：只作为气压场之外的小修正，方向和幅度都来自设置里的副高状态
    const highSteer = subtropicalHigh && subtropicalHigh.steer
        ? subtropicalHigh.steer
        : { u: 0, v: 0 };
    let updatedCyclone = { ...cyclone };
    updatedCyclone.age += 3;

    // ACE Calculation: Sum of squared wind speeds (in knots) for TS or higher systems, every 6 hours.
    // Our simulation step is 3 hours, so we calculate this every other step.
    if (updatedCyclone.age % 6 === 0 && updatedCyclone.intensity >= 34 && !updatedCyclone.isExtratropical) {
        // ACE is scaled by 10^-4
        const ace_contribution = (updatedCyclone.intensity ** 2) / 10000;
        updatedCyclone.ace += ace_contribution;
    }

    if (updatedCyclone.isMonsoonDepression && updatedCyclone.age >= updatedCyclone.monsoonDepressionEndTime) {
        updatedCyclone.isMonsoonDepression = false;
    }

    // 高纬转向：副高东退时气旋进入西风带，叠加向东分量
    const recurveBias = getRecurveBias(subtropicalHigh, updatedCyclone.lat);
    const baseSteer = calculateSteering(updatedCyclone.lon, updatedCyclone.lat, pressureSystems,
        { u: highSteer.u + recurveBias.u, v: highSteer.v + recurveBias.v }, westerlyLat);
    let steerU = baseSteer.steerU;
    let steerV = baseSteer.steerV;

    // [修复] 自定义路线引导：旧实现只把方向朝下一个航点"掰"50%，且移动时还叠加 ±15° 随机抖动，
    // 气旋经常始终进不了 90 km 判定圈 → 航点永远走不完；再叠加陆地衰减就被判消散。
    // 改为按本步可移动距离沿折线逐段推进（允许一步跨过多个航点），到达终点后才恢复自由引导。
    const routePoints = Array.isArray(route) && route.length > 1 ? route : null;
    const routePending = !!(routePoints && !updatedCyclone.routeDone);

    // [修复] 副高阻挡：台风沿副高外围移动，不能穿过副高主体。
    // 中央气象台/中国天气网（首席预报员张玲）：副高呈东西带状且强盛时
    // "如同筑起一道屏障，台风很难穿越"；只有副高减弱断裂时才可能被冲穿（如"狮子山"）。
    // 做法：深入副高 588 线后，把引导流逐步混合成"绕高压外围的顺时针环流"
    // （北半球南侧东风西行、西侧南风北上），台风自然沿边界绕行、在副高西缘转向北上。
    const highBlock = getHighBarrier(subtropicalHigh, updatedCyclone.lon, updatedCyclone.lat);
    if (!routePending && highBlock.w > 0) {
        const deflected = deflectAroundHigh(subtropicalHigh, updatedCyclone.lon, updatedCyclone.lat,
            steerU, steerV, 2.8);
        steerU = deflected.u;
        steerV = deflected.v;
    }
    // 下沉气流：副高控制区对流难以维持（中央气象台），台风进入后持续减弱。
    // 只在线内（inside ≥ 0.6 ≈ 588 线边界）才扣强度 —— 在副高南侧外围西行是台风的
    // 正常通道，不能因为"离得近"就衰减；自定义路线把台风硬开进副高，同样会迅速衰竭。
    if (highBlock.inside >= 0.7) {
        const highStrength = Number(subtropicalHigh && subtropicalHigh.high && subtropicalHigh.high.strength) || 0;
        // 1.5 kt/步（3 h）：深入高压中心约 -3.6 kt/天，贴边几乎不吃惩罚；
        // 北印度洋这类"副高就压在生成区上方"的海域不会一出生就被憋死。
        const decay = (highBlock.inside - 0.6) * 1.5 * Math.min(1, highStrength / 18);
        if (decay > 0) updatedCyclone.intensity = Math.max(15, updatedCyclone.intensity - decay);
    }

    // 路径扰动固定为轻微（原"路径可能性"设置已删除）：只保留一点平滑随机漂移，
    // 避免轨迹像用尺子画出来；决定路径形态的是副高状态。
    // 用 AR(1) 平滑随机游走而非纯白噪声，这样轨迹是"持续偏向"而不是原地抖动。
    const uncertainty = Math.max(0, Math.min(1, Number(options.uncertainty) || 0));
    if (!routePending && uncertainty > 0) {
        const stepNoise = 2.4 * uncertainty;   // 单步噪声强度（m/s）
        const decay = 0.9;
        const prevU = Number.isFinite(updatedCyclone.driftU) ? updatedCyclone.driftU : 0;
        const prevV = Number.isFinite(updatedCyclone.driftV) ? updatedCyclone.driftV : 0;
        updatedCyclone.driftU = prevU * decay + (Math.random() - 0.5) * stepNoise;
        updatedCyclone.driftV = prevV * decay + (Math.random() - 0.5) * stepNoise;
        // 漂移上限：防止极端取值把气旋整体吹出地图
        const driftMag = Math.hypot(updatedCyclone.driftU, updatedCyclone.driftV);
        const maxDrift = 1 + 7 * uncertainty;
        if (driftMag > maxDrift) {
            updatedCyclone.driftU *= maxDrift / driftMag;
            updatedCyclone.driftV *= maxDrift / driftMag;
        }
        steerU += updatedCyclone.driftU;
        steerV += updatedCyclone.driftV;
    } else {
        updatedCyclone.driftU = 0;
        updatedCyclone.driftV = 0;
    }

    let steeringDirection = (Math.atan2(steerU, steerV) * 180 / Math.PI + 360) % 360;
    let angleDiff = steeringDirection - updatedCyclone.direction;
    while (angleDiff < -180) angleDiff += 360;
    while (angleDiff > 180) angleDiff -= 360;
    updatedCyclone.direction = (updatedCyclone.direction + angleDiff * 0.25 + 360) % 360;

    const steeringSpeedKnots = Math.hypot(steerU, steerV) * 1.94384; // 恢复为正确的物理单位转换 (m/s -> knots)
    // [新增] 设置里的"移动速度"（m/s）作为目标移速；未提供时退回纯引导气流。
    // 方向仍由引导气流决定，所以调慢/调快不会让路径变形，只是走得慢/快。
    const configuredMs = Number(options.moveSpeedMs);
    const targetSpeedKnots = Number.isFinite(configuredMs) && configuredMs > 0
        ? configuredMs * 1.94384
        : steeringSpeedKnots;
    // [修复] 旧版每步都把移速拉回"移动速度"设定值，登陆后也一样 ——
    // 于是残余低压能以 11 kt 横穿大陆 2000 公里。登陆后地面摩擦增大、移速明显下降，
    // 残余低压几乎不再有组织的环流，只剩下引导流推着走。
    const speedTerrainFactor = updatedCyclone.isRemnant ? 0.55 : (updatedCyclone.landfallAge > 0 ? 0.78 : 1);
    updatedCyclone.speed += (targetSpeedKnots * speedTerrainFactor - updatedCyclone.speed) * 0.35;

    let routeMoved = false;
    if (routePending) {
        // 下限从 8 kt 放开到 0.5 kt：用户把移动速度调到 0.1 m/s 时，路线也要按这个速度慢慢走
        const speedKt = Math.max(0.5, updatedCyclone.speed || 0);
        updatedCyclone.speed = speedKt;
        let remainingKm = speedKt * 3 * 1.852;   // 3 小时步长
        let idx = Number.isFinite(updatedCyclone.routeIndex) ? Math.floor(updatedCyclone.routeIndex) : 1;
        idx = Math.max(1, Math.min(idx, routePoints.length - 1));

        let lat = updatedCyclone.lat;
        let lon = updatedCyclone.lon;
        let lastBearing = updatedCyclone.direction;
        let guard = 0;
        while (remainingKm > 1e-6 && idx < routePoints.length && guard++ < 512) {
            // [修复] 航点若因中途切换副高被橙区覆盖，台风永远走不到它（硬约束会把它挡在
            // 边界外，剩余距离永不归零 → 死循环）。这里直接跳过这种不可达航点。
            // 判定用"进入橙色 588 区域"（橙色轮廓最多外鼓到 q ≈ 1.134），而不是"靠近"：
            // 位于橙区外的航点硬约束允许到达，不该被跳过。
            if (subtropicalHigh && subtropicalHigh.high
                && getHighRelQ(subtropicalHigh, routePoints[idx][0], routePoints[idx][1]) < 1.13) {
                idx += 1;
                continue;
            }
            const target = routePoints[idx];
            const distKm = calculateDistance(lat, lon, target[1], target[0]);
            let brg = bearingTo(lat, lon, target[1], target[0]);
            // [修复] 自定义路线优先：只有当本步真的会撞进 588 线（中途副高西伸/东退、
            // 路段被橙区盖住）时，才把方向与绕行环流混合。旧实现只要靠近副高（q < 1.7，
            // 可远达橙区外十几度）就接管方向，导致"路线离副高很远，气旋却贴着边缘徘徊"。
            if (subtropicalHigh && subtropicalHigh.high
                && stepEntersHigh(subtropicalHigh, lat, lon, brg, Math.min(remainingKm, Math.max(distKm, 1)))) {
                const ms = speedKt * 0.514444;
                const u = Math.sin(brg * Math.PI / 180) * ms;
                const v = Math.cos(brg * Math.PI / 180) * ms;
                const defl = deflectAroundHigh(subtropicalHigh, lon, lat, u, v, Math.max(ms, 2));
                const mag = Math.hypot(defl.u, defl.v);
                if (mag > 1e-4) {
                    brg = (Math.atan2(defl.u, defl.v) * 180 / Math.PI + 360) % 360;
                }
            }
            lastBearing = brg;
            if (distKm <= remainingKm) {
                lat = target[1];
                lon = target[0];
                remainingKm -= distKm;
                idx += 1;
            } else {
                const next = movePointKm(lat, lon, lastBearing, remainingKm);
                lon = next[0];
                lat = next[1];
                remainingKm = 0;
            }
        }

        updatedCyclone.lat = Math.max(-85, Math.min(85, lat));
        updatedCyclone.lon = normalizeLongitude(lon);
        updatedCyclone.direction = lastBearing % 360;
        updatedCyclone.routeIndex = Math.min(idx, routePoints.length - 1);
        if (idx >= routePoints.length) updatedCyclone.routeDone = true;
        routeMoved = true;
    }

    // [修复] 热带气旋不可能跨越赤道（赤道上科氏力为零），按出生半球夹紧，
    // 避免南半球气旋漂到 1°N 这种明显不合理的画面。
    if (updatedCyclone.hemisphere === -1) {
        updatedCyclone.lat = Math.min(-2, updatedCyclone.lat);
    } else if (updatedCyclone.hemisphere === 1) {
        updatedCyclone.lat = Math.max(2, updatedCyclone.lat);
    }

    if (updatedCyclone.speed < 5) {
        // 移速慢，冷水上涌更明显；0.1 m/s 时每步约 +0.12℃，约 40 步（120 h）才到 5℃ 上限，
        // 不会让"设成很慢"立刻把气旋憋死
        const coolingRate = (5 - updatedCyclone.speed) / 5 * 0.12;
        updatedCyclone.upwellingCoolingEffect = Math.min(updatedCyclone.upwellingCoolingEffect + coolingRate, 5.0); // 冷却上限为5°C
    } else {
        // 移速快，冷却效应逐渐消散
        updatedCyclone.upwellingCoolingEffect = Math.max(updatedCyclone.upwellingCoolingEffect - 0.05, 0); // 缓慢恢复
    }

    let sst = getSST(updatedCyclone.lat, updatedCyclone.lon, month, globalTemp);
    sst -= updatedCyclone.upwellingCoolingEffect;
    // [修复] 原条件 sst < -8.0 永远不成立（getSST 下限为 0，上升流降温最多 5°C），
    // "正在温带转化"状态从未被触发过。改为：海温明显下降且已接近/越过锋区时进入转化阶段。
    const frontalLat = Math.abs(Number.isFinite(frontalZone.latitude) ? frontalZone.latitude : 35);
    if (!updatedCyclone.isTransitioning && !updatedCyclone.isExtratropical &&
        sst < 26.0 && Math.abs(updatedCyclone.lat) > frontalLat - 6) {
        updatedCyclone.isTransitioning = true;
    }
    
    const oldIntensity = updatedCyclone.intensity;
    const isOverLand = world.features.some(feature => d3.geoContains(feature, [updatedCyclone.lon, updatedCyclone.lat]));
    const isNearLand = isNearLandSimple(updatedCyclone.lon, updatedCyclone.lat, world.features);
    const isNearOrOverLand = isOverLand || isNearLand;

    // --- 修改：集成地形影响 ---
    let terrainElevation = 0;
    if (isOverLand) {
        for (const feature of terrainFeatures) {
            if (d3.geoContains(feature, [updatedCyclone.lon, updatedCyclone.lat])) {
                terrainElevation = feature.properties.elevation;
                break;
            }
        }
    }

    // [重要] 登陆衰减的分档依据（Kaplan & DeMaria 1995 指数衰减模型 + 中国近海登陆台风统计）：
    //   强系统登陆后 6 小时内几乎不减弱（眼墙结构、潜热释放仍在），
    //   6–24 小时维持热带风暴级，24–48 小时才跌到热带低压，48 小时后接近消散。
    //   旧实现是每步「×0.85 − 强度/1500」，强度越高扣得越狠 —— 140 kt 登陆 36 小时就没了；
    //   海温/初值调高后这一项更大，观感就是「参数一高，一登陆几秒就消失」。
    if (isOverLand) {
        // 只有真正上岸才累加"登陆时长"并标记登陆过；
        // 近岸（离岸十来公里）仍按 65% 部分衰减，但不能算登陆 ——
        // 否则南太平洋那些密集小岛会让气旋"隔着海就算登陆"，进而误触发残余低压。
        updatedCyclone.landfallAge = (updatedCyclone.landfallAge || 0) + 3;
        updatedCyclone.hasLanded = true;
    } else if (isNearLand) {
        updatedCyclone.landfallAge = Math.max(3, Math.min((updatedCyclone.landfallAge || 0), 12));
    } else {
        updatedCyclone.landfallAge = 0;
    }

    if (terrainElevation > 0 && updatedCyclone.intensity > 45) {
        // 山地：一次穿越削弱 12–22%（按海拔线性，但不再把「海拔/1000」直接当比例）。
        // 旧式 0.90 − 265/1000 = 0.635，穿越台湾山脉一步掉 36%，两次就废。
        const terrainLoss = Math.min(0.22, terrainElevation / 1400);
        updatedCyclone.intensity *= (1 - terrainLoss);

    } else if (isNearOrOverLand) {
        // 在陆地上，按「已登陆时长」分档衰减
        const landHours = updatedCyclone.landfallAge;
        let decayBase;
        if (landHours <= 6) decayBase = 0.945;
        else if (landHours <= 24) decayBase = 0.915;
        else if (landHours <= 48) decayBase = 0.885;
        else decayBase = 0.855;

        // 环流越大，陆面摩擦与干空气卷入的接触面越大 → 削弱略强
        const sizeAdj = -Math.min(0.05, Math.max(0, (updatedCyclone.circulationSize - 180) * 0.00009));
        // 仅「近岸未上岸」时按 65% 生效，避免离岸十来公里就整段按陆地算
        const partial = isOverLand ? 1 : 0.65;
        const target = 1 - (1 - (decayBase + sizeAdj)) * partial;

        // 日本附近受西风带/冷空气影响衰减更快；菲律宾群岛地形破碎、弱系统反而衰减更慢
        const JPAdjustment = (updatedCyclone.lat >= 30 && updatedCyclone.lat <= 40 && updatedCyclone.lon >= 130 && updatedCyclone.lon <= 140) ? -0.02 : 0;
        const PHAdjustment = (updatedCyclone.lat >= 5 && updatedCyclone.lat <= 18 && updatedCyclone.lon >= 120 && updatedCyclone.lon <= 127 && updatedCyclone.intensity < 35) ? 0.05 : 0;
        const landDecay = target + JPAdjustment + PHAdjustment + (Math.random() - 0.5) * 0.02;
        // 单步最多削弱 20%（下限 0.80），任何参数组合下都不出现「一步腰斩」
        updatedCyclone.intensity *= Math.max(0.80, Math.min(0.99, landDecay));
        updatedCyclone.speed *= 0.99;

    } else if (updatedCyclone.isExtratropical) {
        // --- Extratropical Cyclone Lifecycle Logic ---
        updatedCyclone.speed += 0.5; // Extratropical systems often accelerate

        if (updatedCyclone.extratropicalStage === 'developing') {
            // Check if development phase has ended
            if (updatedCyclone.age >= updatedCyclone.extratropicalDevelopmentEndTime) {
                updatedCyclone.extratropicalStage = 'decaying';
                 // Apply decay logic immediately in the same step
                const decayRate = -6 + Math.random() * 6; // -2 to 0
                updatedCyclone.intensity += decayRate;
            } else {
                // Still developing, apply intensification logic
                const divisor = 9 + Math.random() * 5; // 9 to 14
                const intensification = (updatedCyclone.extratropicalMaxIntensity - updatedCyclone.intensity) / divisor;
                updatedCyclone.intensity += intensification;
            }
        } else { // Stage is 'decaying'
            const decayRate = -2 + Math.random() * 2; // -2 to 0
            updatedCyclone.intensity += decayRate;
        }

    } else if (updatedCyclone.isRemnant) {
        // 残余低压：只能缓慢失血，不会重新组织成热带气旋
        updatedCyclone.intensity -= 0.8;

    } else {
        let mpi = sst > 25.0 ? 264.28 * (1 - Math.exp(-0.182 * (sst - 25.00))) : 0;
        switch (updatedCyclone.ercState) {
            case 'weakening':
                // 削弱阶段：外眼墙形成，内眼墙开始瓦解
                mpi -= updatedCyclone.ercMpiReduction; // 持续抑制其潜能
                updatedCyclone.circulationSize *= 1.01; // 环流尺寸在此阶段显著增大

                if (updatedCyclone.age >= updatedCyclone.ercEndTime) {
                    // 削弱阶段结束，进入恢复阶段
                    updatedCyclone.ercState = 'recovering';
                    // 恢复阶段持续18-42小时
                    const recoveryDuration = 2 + Math.floor(Math.random() * 8);
                    updatedCyclone.ercEndTime = updatedCyclone.age + recoveryDuration * 3;
                }
                break;

            case 'recovering':
                // 恢复阶段：外眼墙完全替代内眼墙并开始收缩
                // MPI抑制解除，为再次增强创造条件
                // 环流尺寸缓慢收缩或稳定
                updatedCyclone.circulationSize *= 0.995;

                if (updatedCyclone.age >= updatedCyclone.ercEndTime) {
                    // ERC完全结束，恢复正常发展
                    updatedCyclone.ercState = 'none';
                    updatedCyclone.ercMpiReduction = 0;
                }
                break;

            default:
                // 正常状态：检查是否触发新的ERC
                // 条件：强度足够高(>96kt)，且并未处于其他特殊状态（如登陆、变性）
                if (updatedCyclone.intensity > 96 && !isOverLand && !updatedCyclone.isTransitioning && Math.random() < 0.15) {
                    // 触发新的ERC，进入削弱阶段
                    updatedCyclone.ercState = 'weakening';
                    // 削弱阶段持续12-36小时
                    const weakeningDuration = 4 + Math.floor(Math.random() * 9);
                    updatedCyclone.ercEndTime = updatedCyclone.age + weakeningDuration * 3;
                    // 设置一个在整个削弱阶段持续起作用的MPI抑制量
                    updatedCyclone.ercMpiReduction = 15 + Math.random() * 35; // MPI下降15-40
                    // 立即应用一次影响，以启动该过程
                    mpi -= updatedCyclone.ercMpiReduction;
                }
                break;
        }

        let ri = Math.random() > 0.97 ? Math.random() * 0.5 - 0.05 : 0;
        // [修复] 原式的强度因子 ((I-13)/65) 对弱系统过于苛刻：33kt 时只有 0.31，
        // 增强速率 ~0.02/步，扣掉环境切变后几乎必然净衰减，气旋一出生就只能等死。
        // 改为给一个 0.45 的起步底数，让初生系统有机会靠暖水迅速增强（真实台风也是这样）。
        const strengthFactor = Math.min(1, 0.45 + (updatedCyclone.intensity - 13) / 65);
        let intensificationRate = Math.random() * (0.14 + ri) * strengthFactor;

        if (updatedCyclone.isMonsoonDepression) {
            intensificationRate *= (Math.random() + 0.05) * 0.25; // 速率降为正常的25%
        }
        const potentialChange = (mpi - updatedCyclone.intensity) * intensificationRate;
        // [说明] 北印度洋的气候态切变（约 10 m/s）已由 basin-standards.js 的默认值给出，
        // 这里的 +8.5 只代表季风期在气候态之上额外增加的那一档扰动，不再当作唯一来源。
        const nioShearBoost = (updatedCyclone.lat >= 5 && updatedCyclone.lat <= 30 && updatedCyclone.lon >= 30 && updatedCyclone.lon <= 100
) ? 8.5 : 0;
        const shemShearBoost = (updatedCyclone.lat <= -5 && updatedCyclone.lat >= -30 && updatedCyclone.lon >= 50
) ? (30.0 * Math.sin((month - 2) * (Math.PI / 6))) : 0;
        const isWinterHalf = (month >= 11 || month <= 4);
        const shearScale = Math.max(0, effectiveShear) / 20;
        const shearEventProb = Math.min(0.9, (isWinterHalf && updatedCyclone.lon > 100 && updatedCyclone.lon < 121 && updatedCyclone.lat > 16) ? 0.55 : (isWinterHalf ? 0.045 : 0.03) * shearScale ** 2);
        const latGradientFactor = updatedCyclone.lat > 0 ? (1.0 + 1.3 * Math.cos((month - 2) * (Math.PI / 6))) : (1.0 + 1.3 * Math.sin((month - 2) * (Math.PI / 6))); 
        let shear = updatedCyclone.lat > 0 ? Math.max(0, (Math.abs(updatedCyclone.lat) * latGradientFactor - (6 * Math.random()) - 30 + Math.cos((month - 2) * (Math.PI / 6)) * 40 + nioShearBoost)) / 15 : Math.max(0, (Math.abs(updatedCyclone.lat) * latGradientFactor - (6 * Math.random()) - 30 + Math.cos((month - 8) * (Math.PI / 6)) * 40 + nioShearBoost + shemShearBoost)) / 15;
        if (updatedCyclone.shearEventActive) {
            // 1. 如果事件正在发生，检查是否已到结束时间
            if (updatedCyclone.age >= updatedCyclone.shearEventEndTime) {
                // 事件结束，重置状态
                updatedCyclone.shearEventActive = false;
                updatedCyclone.shearEventMagnitude = 0;
            } else {
                // 事件仍在持续，应用其强度
                shear += updatedCyclone.shearEventMagnitude;
            }
        } else if (Math.random() < shearEventProb && !updatedCyclone.isTransitioning ) {
            // 2. 如果没有事件发生，则有 3% 的概率触发一个新事件
            updatedCyclone.shearEventActive = true;
            // 随机持续时间：3 到 48 小时 (以3小时为步进)
            const duration = (1 + Math.floor(Math.random() * 48)) * 3; 
            updatedCyclone.shearEventEndTime = updatedCyclone.age + duration;
            // 随机事件强度
            updatedCyclone.shearEventMagnitude = -3 + Math.random() * 7 + 1.9 * Math.abs(month - 8) ** 0.5 + Math.max(0, (effectiveShear - 20) * 0.35);
            // 立即应用本次事件的强度
            shear += updatedCyclone.shearEventMagnitude;
        }
        
        // [新增] 平均垂直风切变对强度的持续抑制（每步，单位 knot）
        // [修复] 原先 globalShear/15 在默认 10kt 下就是恒定 -0.67/步（≈ -5.3kt/天），
        // 不管气旋在不在暖水核心区都要扣，直接把初生系统压死。这里减半，只作为"平均背景抑制"。
        // [修改] 各海域气候态的切变跨度很大（西北太平洋 11 kt、南大西洋 26 kt），
        // 若继续线性相除，26 kt 就是恒定 -6.9 kt/天 —— 南大西洋的样本半天内全灭。
        // 改为分段：前 14 kt 保持原斜率（沿用旧手感），再往上斜率降到 1/3。
        // 依据是切变对气旋的作用是"越来越难组织对流"而不是"按比例持续扣强度"，
        // 超过 14 kt（约 7 m/s）之后，多余的部分已经体现在生成概率与切变事件里了。
        const shearKt = Math.max(0, effectiveShear);
        const ambientShear = Math.min(shearKt, 14) / 30 + Math.max(0, shearKt - 14) / 90;
        updatedCyclone.intensity += (potentialChange - shear - ambientShear);
        // [新增] 下沉气流抑制：副高异常控制的海域对流被压住，气旋持续走弱（南大西洋/北印度洋夏季）
        const suppression = Math.max(0, Math.min(1, Number(subtropicalHigh && subtropicalHigh.suppression) || 0));
        if (suppression > 0) updatedCyclone.intensity -= suppression * 1.2;
    }

    if ((!updatedCyclone.isExtratropical && sst < 25.5 && Math.abs(updatedCyclone.lat) > frontalZone.latitude) || (updatedCyclone.isSubtropical && sst < 25.5)) {
        updatedCyclone.isExtratropical = true;
        // --- New: Initialize Extratropical Lifecycle ---
        if (updatedCyclone.extratropicalStage === 'none') { // Ensure this only runs once
            if (Math.random() < 0.4 && Math.abs(updatedCyclone.lat) > 25) { // 50% chance to start in developing stage
                updatedCyclone.extratropicalStage = 'developing';
                // Duration: 24 to 96 hours (8 to 32 steps of 3 hours)
                const developmentDurationSteps = 4 + Math.floor(Math.random() * 25);
                updatedCyclone.extratropicalDevelopmentEndTime = updatedCyclone.age + (developmentDurationSteps * 3);
                // Max intensity for this stage: 45 to 90 knots
                updatedCyclone.extratropicalMaxIntensity = 45 + Math.random() * 45;
            } else {
                updatedCyclone.extratropicalStage = 'decaying';
            }
        }
    }

    if (updatedCyclone.isSubtropical &&
       (updatedCyclone.age >= updatedCyclone.subtropicalTransitionTime || updatedCyclone.isExtratropical)) {
        updatedCyclone.isSubtropical = false;
}

    const intensityChange = updatedCyclone.intensity - oldIntensity;
    if (updatedCyclone.isExtratropical || updatedCyclone.isTransitioning) {
        updatedCyclone.circulationSize *= 1.03;
    } else if (intensityChange > 0.5) {
        updatedCyclone.circulationSize *= 0.99;
    } else {
        updatedCyclone.circulationSize *= 1.002;
    }
    updatedCyclone.circulationSize = Math.max(100, Math.min(updatedCyclone.circulationSize, 800));

    // 路线未走完时给强度一个下限：允许掉到 12 kt 的残余低压（真实台风穿过半岛后就是这个量级），
    // 不再强制抬回 20 kt —— 否则会出现"衰减→抬回 20→再衰减"的锯齿，形成陆上爬行的僵尸气旋。
    if (routePending) updatedCyclone.intensity = Math.max(12, updatedCyclone.intensity);
    // 残余低压阶段允许降到 8 kt（真实残余环流约 5–8 m/s）
    updatedCyclone.intensity = Math.max(updatedCyclone.isRemnant ? 8 : 10, updatedCyclone.intensity);
    updatedCyclone = updateWindRadii(updatedCyclone);

    if (!routeMoved) {
        const currentSpeed = Math.max(2, updatedCyclone.speed);
        // 逐点方向抖动同样只保留很小的幅度，保证轨迹自然但不会偏离副高引导。
        const jitterAmp = 42 * uncertainty;
        const finalStepDirection = updatedCyclone.direction + (Math.random() - 0.5) * jitterAmp;
        const angleRad = (90 - finalStepDirection) * (Math.PI / 180);
        const distanceDeg = currentSpeed * 3 * 1.852 / 111;

        let newLat = updatedCyclone.lat + distanceDeg * Math.sin(angleRad);
        let newLon = updatedCyclone.lon + distanceDeg * Math.cos(angleRad) / Math.cos(updatedCyclone.lat * Math.PI / 180);
        updatedCyclone.lon = normalizeLongitude(newLon);
        updatedCyclone.lat = newLat;
    }

    // [修复] 硬约束兜底：自由引导与自定义路线都走这一步。
    // 只把引导流"混合成切向"改的是趋势，方向每步只转 25%（惯性），遇到强引导或
    // 瞬时噪声仍会先切进橙区几百公里；这里在位置层面直接兜住 —— 落进 588 线以内
    // 就沿径向推回边界外（角度不变，因此表现为贴着线滑行），保证永不穿进副高。
    if (subtropicalHigh && subtropicalHigh.high) {
        const [safeLon, safeLat] = containOutsideHigh(subtropicalHigh, updatedCyclone.lon, updatedCyclone.lat);
        updatedCyclone.lon = safeLon;
        updatedCyclone.lat = safeLat;
        if (updatedCyclone.hemisphere === -1) updatedCyclone.lat = Math.min(-2, updatedCyclone.lat);
        else if (updatedCyclone.hemisphere === 1) updatedCyclone.lat = Math.max(2, updatedCyclone.lat);
    }
    // [新增] 残余低压（remnant low）：曾经登陆过的系统跌破热带低压下限后不立即消失，
    // 而是以 9–15 kt 的残余环流再维持 24–48 小时。真实台风登陆后常见这个阶段
    // （云系散开、中心仍有一个闭合低压），轨迹在这里直接断掉会显得很突兀。
    if (!updatedCyclone.isRemnant && updatedCyclone.hasLanded && !routePending &&
        !updatedCyclone.isExtratropical && updatedCyclone.age >= 36 &&
        updatedCyclone.intensity < 17) {
        updatedCyclone.isRemnant = true;
        // 18–36 小时：真实残余低压多在 1–2 天内被填塞，太长会让轨迹尾段过度拖沓
        updatedCyclone.remnantEndTime = updatedCyclone.age + 18 + Math.random() * 18;
    }
    if (updatedCyclone.isRemnant) {
        updatedCyclone.intensity = Math.min(15, Math.max(9, updatedCyclone.intensity));
    }

    updatedCyclone.track.push([updatedCyclone.lon, updatedCyclone.lat, updatedCyclone.intensity, updatedCyclone.isTransitioning, updatedCyclone.isExtratropical, updatedCyclone.circulationSize, updatedCyclone.isSubtropical, updatedCyclone.isRemnant ? 1 : 0]);

    // [修复] 路线未走完时不允许消散（含越过 70° 的情况），保证用户画的路径能完整走完
    // [修复] 再补两条"别刚开场就结束"的护栏：
    //   1) 生成后 24 小时内不判消散（出生即遇切变/近陆衰减也不至于秒结束）；
    //   2) 温带气旋的消散阈值从 25kt 降到 20kt，且至少存活 48 小时，避免"刚变性就消失"。
    const infancy = updatedCyclone.age < 36;
    const extratropicalGone = updatedCyclone.isExtratropical
        && updatedCyclone.intensity < 20
        && updatedCyclone.age >= 48;
    // [新增] 陆地上的消散阈值下调到 13 kt：真实台风减弱为热带低压后，陆上残余环流仍会维持 1–2 天，
    // 轨迹不该在强度刚跌破 17 kt 的那一刻直接断掉（这也是「一登陆就没了」的一半原因）。
    const onLandNow = (updatedCyclone.landfallAge || 0) > 0;
    const dissipateThreshold = onLandNow ? 13 : 17;
    // [新增] 刚登陆的头 12 小时不判消散（除非已低于 10 kt），避免「上岸即结束」的观感
    const landGrace = onLandNow && updatedCyclone.landfallAge <= 12 && updatedCyclone.intensity > 10.5;
    // [新增] 残余低压阶段改用另一套终止条件：强度跌破 8.5 kt 或 24–48 小时寿命用尽
    const isGone = updatedCyclone.isRemnant
        ? (updatedCyclone.intensity < 8.5 || updatedCyclone.age >= updatedCyclone.remnantEndTime)
        : updatedCyclone.intensity < dissipateThreshold;
    if (!routePending && !infancy && !landGrace &&
        (isGone || extratropicalGone || updatedCyclone.lat > 70 || updatedCyclone.lat < -70)) {
        updatedCyclone.status = 'dissipated';
    }

    return updatedCyclone;
}
