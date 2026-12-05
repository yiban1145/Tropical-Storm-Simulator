/**
 * utils.js
 * 包含所有通用的、无状态的辅助函数。
 */

// --- 经度连续性处理函数 (新增) ---

/**
 * 将经度标准化到 [-180, 180] 范围内。
 * @param {number} lon - 原始经度。
 * @returns {number} 标准化后的经度。
 */
export const normalizeLongitude = (lon) => {
    // 健壮的标准化方法：确保结果在 [-180, 180] 之间
    let result = (lon + 180) % 360;
    if (result < 0) result += 360;
    return result - 180;
};

/**
 * 计算两个经度之间的最短距离（考虑到日界线环绕）。
 * @param {number} lon1 - 第一个经度。
 * @param {number} lon2 - 第二个经度（如高/低压中心经度）。
 * @returns {number} 两个经度之间的最短距离（度数）。
 */
export const shortestLongitudeDistance = (lon1, lon2) => {
    let diff = lon1 - lon2;
    // 检查是否跨越日界线（差值大于 180 或小于 -180）
    if (diff > 180) {
        diff -= 360;
    } else if (diff < -180) {
        diff += 360;
    }
    return diff;
};

export function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // Radius of the Earth in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distance = R * c;
    return distance;
}

// --- 现有函数 ---

// 强度分级已按海域拆到 basin-standards.js（六个海域五套标准），
// 这里保留一次再导出，避免旧的引用点拿到 undefined。
export { getCategory } from './basin-standards.js';

export const knotsToKph = kts => Math.round(kts * 1.852);
export const knotsToMph = kts => Math.round(kts * 1.15078);

// --- [新增] 风速单位体系 ---
// 内部一律用节（kt）计算，仅在显示层换算，避免改动物理模型。
export const WIND_UNITS = {
    kt: { label: 'kt', digits: 0, factor: 1 },
    ms: { label: 'm/s', digits: 1, factor: 0.514444 },
    kmh: { label: 'km/h', digits: 0, factor: 1.852 },
    mph: { label: 'mph', digits: 0, factor: 1.15078 },
    bft: { label: 'bft', digits: 0 }
};

// 蒲福风级各级的上界（kt，不含）与区间中值：两张表严格互逆，
// 用中值换算出的风速反查一定回到原来的级数。
const BEAUFORT_UPPER_KNOTS = [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64, 72, 81, 90, 100, 109, 118];
const BEAUFORT_MID_KNOTS = [0.5, 2, 5, 8.5, 13.5, 19, 25, 30.5, 37, 44, 51.5, 59.5, 67.5, 76, 85, 94.5, 104, 113.5];

export const knotsToBeaufort = (kts) => {
    const value = Math.max(0, Number(kts) || 0);
    for (let i = 0; i < BEAUFORT_UPPER_KNOTS.length; i++) {
        if (value < BEAUFORT_UPPER_KNOTS[i]) return i;
    }
    return 17;
};

/**
 * 把风速（kt）格式化成目标单位。
 * @param {number} kts 风速（节）
 * @param {string} unit kt | ms | kmh | mph | bft
 * @param {boolean} withUnit 是否附带单位后缀
 */
export const formatWind = (kts, unit = 'kt', withUnit = true) => {
    const key = WIND_UNITS[unit] ? unit : 'kt';
    // 风速不应出现负值（计算中间量偶尔会有极小负数），统一钳到 0
    const safe = Math.max(0, Number(kts) || 0);
    if (key === 'bft') {
        const level = knotsToBeaufort(safe);
        return withUnit ? `${level} bft` : `${level}`;
    }
    const spec = WIND_UNITS[key];
    const value = safe * spec.factor;
    // 小数值（如移动速度 0.1 m/s ≈ 0.36 kt）保留一位小数，否则会显示成 "0 kt"
    const digits = spec.digits === 0 && Math.abs(value) < 1 && value > 0 ? 1 : spec.digits;
    const text = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(digits);
    return withUnit ? `${text} ${spec.label}` : text;
};

export const windUnitLabel = unit => (WIND_UNITS[unit] || WIND_UNITS.kt).label;
export const windToPressure = (windKts, circulationSize = 300) => {
    // 1. 根据风速计算基础气压
    const basePressureCalc = 1013.25 - 11.5 * (windKts ** 1.6) / (48.0) ** 1.6;
    
    // 2. 应用环流大小进行微调
    //    现在 circulationSize 是一个有效的、已定义的参数
    const pressure = basePressureCalc + (basePressureCalc - 1013.25) * (0.002 * circulationSize); 
    
    // 3. 返回最终结果，并设置下限。
    //    [修复] 旧下限 640 hPa 荒诞：有观测记录以来的最低中心气压是 1979 年台风"泰培"
    //    的 870 hPa，任何台风都不可能到 700 hPa。按世界纪录设下限 870 hPa。
    return Math.max(870, Math.round(pressure));
};

export const pressureToWind = pressureHpa => {
    // 简化的逆向公式 (不完全准确，仅用于可视化)
    const basePressureCalc = 1013.25 - pressureHpa;
    const windKts = (basePressureCalc * 12.5 * (48.0) ** 1.6 / 1.25) ** (1/1.6);
    return Math.max(0, windKts);
};

export function getPressureAt(lon, lat, pressureSystemsArray) {
    let pressureValue = 1012; // 基础气压
    
    const safeLon = lon; 

    pressureSystemsArray.forEach(cell => {
        // 【核心修改】：使用最短距离函数计算 dx，解决高斯单元的环绕问题
        const dx = shortestLongitudeDistance(safeLon, cell.x); 
        const dy = lat - cell.y;
        
        // 高斯单元距离计算
        const exponent = -( ((dx**2) / (2 * cell.sigmaX**2)) + ((dy**2) / (2 * cell.sigmaY**2)) );
        let pressureOffset = Math.exp(exponent) * cell.strength;
        
        // 三角噪声计算 - 由于 sin/cos 周期性，直接使用 lon 即可
        let noise = 0;
        cell.noiseLayers.forEach(layer => {
            noise += Math.sin((safeLon + layer.offsetX) / layer.freqX) * Math.cos((lat + layer.offsetY) / layer.freqY) * layer.amplitude;
        });

        pressureValue += pressureOffset + noise;
    });
    return pressureValue;
}

/**
 * 格式化纬度：向北为 N，向南为 S（修复原先南半球显示 "-15.2°N" 的问题）。
 */
export const formatLat = lat => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`;

/**
 * 格式化经度：向东为 E，向西为 W。
 */
export const formatLon = lon => `${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;

export const directionToCompass = deg => {
    const val = Math.floor((deg / 22.5) + 0.5);
    const arr = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return arr[(val % 16)];
};

export function getSST(lat, lon, month, tropicalSST = 28) { // [修改] 参数改为“热带洋面平均温度”(°C)
    // [新增] 设置范围已扩展到 -25 ~ 200 ℃，这里先做数值兜底，避免非有限值污染整条链路
    const tropical = Number.isFinite(Number(tropicalSST)) ? Number(tropicalSST) : 28;

    // 1. 低纬洋面温度直接取设置值，作为该区域平均海温基准
    // 2. 季节性SST调整 (保持不变)
    const seasonalModifier = lat > 0 ? 2.7 + Math.cos((month - 8) * (Math.PI / 6)) * 1.9
    : 2.0 - Math.cos((month - 8) * (Math.PI / 6)) * 1.3;
    // [修改] 高纬海温下限随热带基准浮动：基准 28℃ 时仍是 10℃，低温设定下才会跟着降下去，
    // 否则把热带洋面调到 -25℃ 时高纬反而被钉死在 10℃，完全不讲道理。
    const sstFloor = Math.min(10, tropical - 5);
    let baseSST = Math.abs(lat) < 12 ? tropical : Math.max(sstFloor, tropical - (Math.abs(lat) - 12) / seasonalModifier + Math.abs(lat / 60) ** 1.6);

    // 3. 洋流调整 (使用高斯衰减函数实现平滑渐变)
    let currentAdjustment = 0;
    
    // --- A. 加利福尼亚寒流 (冷却效应) ---
    const CALI_CENTER_LAT = 30;
    const CALI_CENTER_LON = -125;
    const CALI_MAX_EFFECT = -3.0;
    const CALI_SIGMA_LAT = 15;
    const CALI_SIGMA_LON = 50;
    const dLon_Cali = shortestLongitudeDistance(lon, CALI_CENTER_LON);
    const dLat_Cali = lat - CALI_CENTER_LAT;
    const caliInfluence = Math.exp(
        -( (dLon_Cali**2) / (2 * CALI_SIGMA_LON**2) + (dLat_Cali**2) / (2 * CALI_SIGMA_LAT**2) )
    );
    currentAdjustment += CALI_MAX_EFFECT * caliInfluence;


    // --- B. 北大西洋暖流 (温暖效应) ---
    const GULF_CENTER_LAT = 35;
    const GULF_CENTER_LON = -60;
    const GULF_MAX_EFFECT = 4.0;
    const GULF_SIGMA_LAT = 20;
    const GULF_SIGMA_LON = 25;
    const dLon_Gulf = shortestLongitudeDistance(lon, GULF_CENTER_LON);
    const dLat_Gulf = lat - GULF_CENTER_LAT;
    const gulfInfluence = Math.exp(
        -( (dLon_Gulf**2) / (2 * GULF_SIGMA_LON**2) + (dLat_Gulf**2) / (2 * GULF_SIGMA_LAT**2) )
    );
    currentAdjustment += GULF_MAX_EFFECT * gulfInfluence;

    // --- C. 南海寒流 (弱冷却效应) ---
    const SCS_CENTER_LAT = 20;
    const SCS_CENTER_LON = 115;
    const SCS_MAX_EFFECT = -1.0 - 0.5 * Math.abs(month - 8);
    const SCS_SIGMA_LAT = 12;
    const SCS_SIGMA_LON = 8 + Math.abs(month - 8);
    const dLon_SCS = shortestLongitudeDistance(lon, SCS_CENTER_LON);
    const dLat_SCS = lat - SCS_CENTER_LAT;
    const scsInfluence = Math.exp(
        -( (dLon_SCS**2) / (2 * SCS_SIGMA_LON**2) + (dLat_SCS**2) / (2 * SCS_SIGMA_LAT**2) )
    );
    currentAdjustment += SCS_MAX_EFFECT * scsInfluence;

    // --- D. 加那利寒流 (中等冷却效应) --- (*** 新增代码块开始 ***)
    const CANARY_CENTER_LAT = 30;   // 纬度中心
    const CANARY_CENTER_LON = -20;  // 经度中心 (非洲西北外海)
    const CANARY_MAX_EFFECT = -4.0; // 最大冷却效果 (-3.5°C)
    const CANARY_SIGMA_LAT = 15;    // 纬度影响范围 (南北向较广)
    const CANARY_SIGMA_LON = 40;    // 经度影响范围 (东西向较窄)
    
    const dLon_Canary = shortestLongitudeDistance(lon, CANARY_CENTER_LON);
    const dLat_Canary = lat - CANARY_CENTER_LAT;

    // 高斯函数衰减
    const canaryInfluence = Math.exp(
        -( (dLon_Canary**2) / (2 * CANARY_SIGMA_LON**2) + (dLat_Canary**2) / (2 * CANARY_SIGMA_LAT**2) )
    );
    currentAdjustment += CANARY_MAX_EFFECT * canaryInfluence;

    // --- E. 日本暖流 (中等温暖效应)
    const JAPAN_CENTER_LAT = 27;
    const JAPAN_CENTER_LON = 140;
    const JAPAN_MAX_EFFECT = 1.0; // 最大效果 (+1°C)
    const JAPAN_SIGMA_LAT = 5;    // 纬度影响范围 (南北向较广)
    const JAPAN_SIGMA_LON = 20;    // 经度影响范围 (东西向较窄)
    
    const dLon_JAPAN = shortestLongitudeDistance(lon, JAPAN_CENTER_LON);
    const dLat_JAPAN = lat - JAPAN_CENTER_LAT;

    // 高斯函数衰减
    const JAPANInfluence = Math.exp(
        -( (dLon_JAPAN**2) / (2 * JAPAN_SIGMA_LON**2) + (dLat_JAPAN**2) / (2 * JAPAN_SIGMA_LAT**2) )
    );
    currentAdjustment += JAPAN_MAX_EFFECT * JAPANInfluence;

    // --- F. 墨西哥湾暖区 (强烈温暖效应) ---
    const GOM_CENTER_LAT = 25.0;  // 纬度中心 (墨西哥湾中心)
    const GOM_CENTER_LON = -90.0; // 经度中心 (西经90度)
    const GOM_MAX_EFFECT = 3.0;   // 最大效果 (+3.0°C)，墨西哥湾水温非常高
    const GOM_SIGMA_LAT = 7;      // 纬度影响范围 (南北向)
    const GOM_SIGMA_LON = 10;     // 经度影响范围 (东西向，覆盖大部分海湾)
    
    const dLon_GOM = shortestLongitudeDistance(lon, GOM_CENTER_LON);
    const dLat_GOM = lat - GOM_CENTER_LAT;

    // 高斯函数衰减
    const GOMInfluence = Math.exp(
        -( (dLon_GOM**2) / (2 * GOM_SIGMA_LON**2) + (dLat_GOM**2) / (2 * GOM_SIGMA_LAT**2) )
    );
    currentAdjustment += GOM_MAX_EFFECT * GOMInfluence;

    // --- G. 索马里寒流 (中等冷却效应) ---
    const SOMALIA_CURRENT_CENTER_LAT = 10;  // 纬度中心，接近索马里海岸线
    const SOMALIA_CURRENT_CENTER_LON = 50;  // 经度中心，索马里外海
    const SOMALIA_CURRENT_MAX_EFFECT = -4.5; // 最大冷却效果 (-4.5°C)，索马里寒流比加那利强
    const SOMALIA_CURRENT_SIGMA_LAT = 10;   // 纬度影响范围 (南北向，在赤道附近较窄)
    const SOMALIA_CURRENT_SIGMA_LON = 15;   // 经度影响范围 (东西向)

    const dLon_Somalia = shortestLongitudeDistance(lon, SOMALIA_CURRENT_CENTER_LON);
    const dLat_Somalia = lat - SOMALIA_CURRENT_CENTER_LAT;

    // 高斯函数衰减
    const somaliaInfluence = Math.exp(
        -( (dLon_Somalia**2) / (2 * SOMALIA_CURRENT_SIGMA_LON**2) + (dLat_Somalia**2) / (2 * SOMALIA_CURRENT_SIGMA_LAT**2) )
    );
    currentAdjustment += SOMALIA_CURRENT_MAX_EFFECT * somaliaInfluence;

    // --- H. 本格拉寒流 (Benguela Current) (強烈冷却效應) ---
    const BENGUELA_CURRENT_CENTER_LAT = -25; // 纬度中心，靠近本格拉寒流核心区域（纳米比亚/安哥拉外海）
    const BENGUELA_CURRENT_CENTER_LON = 5;  // 经度中心，靠近非洲西南海岸
    const BENGUELA_CURRENT_MAX_EFFECT = -6.0; // 最大冷却效果 (-6.0°C)，本格拉寒流是重要的上升流寒流
    const BENGUELA_CURRENT_SIGMA_LAT = 15;   // 纬度影响范围 (南北向，影响范围较大)
    const BENGUELA_CURRENT_SIGMA_LON = 25;   // 经度影响范围 (东西向，主要集中在近海)

    const dLon_Benguela = shortestLongitudeDistance(lon, BENGUELA_CURRENT_CENTER_LON);
    const dLat_Benguela = lat - BENGUELA_CURRENT_CENTER_LAT;

    // 高斯函数衰减
    const benguelaInfluence = Math.exp(
        -( (dLon_Benguela**2) / (2 * BENGUELA_CURRENT_SIGMA_LON**2) + (dLat_Benguela**2) / (2 * BENGUELA_CURRENT_SIGMA_LAT**2) )
    );
    currentAdjustment += BENGUELA_CURRENT_MAX_EFFECT * benguelaInfluence;

    // 4. 应用洋流调整
    baseSST += currentAdjustment;

    // 5. 限制返回结果
    // [修改] 与设置面板量程一致：-25 ~ 200 ℃（原先硬钳到 0~60，把高温实验场景全砍掉了）
    return Math.max(-25, Math.min(200, baseSST));
}
// --- [新增] 蒲福风级（bft）到节（kt）的换算，取各级风速区间的中值 ---
const BEAUFORT_KNOTS = BEAUFORT_MID_KNOTS;

export const beaufortToKnots = (bft) => {
    const level = Math.max(0, Math.min(17, Math.round(Number(bft))));
    return BEAUFORT_KNOTS[level];
};

/**
 * 计算从点1指向点2的方位角（0°=北，顺时针增加）。
 */
export const bearingTo = (lat1, lon1, lat2, lon2) => {
    const phi1 = lat1 * Math.PI / 180;
    const phi2 = lat2 * Math.PI / 180;
    const dLambda = (lon2 - lon1) * Math.PI / 180;
    const y = Math.sin(dLambda) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
};
