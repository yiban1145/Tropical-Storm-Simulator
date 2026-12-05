import { getSST, normalizeLongitude } from './utils.js';
import { calculateSteering, updatePressureSystems } from './cyclone-model.js';
import { getRecurveBias, deflectAroundHigh, containOutsideHigh } from './subtropical-high.js';


/**
 * 生成路径预报。
 * @param {object} cyclone 当前气旋状态
 * @param {Array} pressureSystems 气压系统
 * @param {object} options { uncertainty: 0..1, subtropicalHigh }
 *   uncertainty 为内部固定的小扰动（设置里已不再暴露"路径可能性"）；
 *   subtropicalHigh 的引导偏差必须与实际模拟一致，否则预测会系统性偏离实况。
 */
export function generatePathForecasts(cyclone, pressureSystems, options = {}) {
    const uncertainty = Math.max(0, Math.min(1, Number(options.uncertainty) || 0));
    const highSteer = options.subtropicalHigh && options.subtropicalHigh.steer
        ? options.subtropicalHigh.steer
        : { u: 0, v: 0 };
    const forecasts = [];
    const models = [
        // [修改] bias 归零：预测应当复现"无扰动时的真实轨迹"，
        // 否则 0% 可能性下预测与实际仍会系统性错开上百公里。
        { name: "ENAI", bias: { u: 0, v: 0 } },
    ];

    models.forEach(model => {
        let tempCyclone = JSON.parse(JSON.stringify(cyclone));
        let tempPressureSystems = JSON.parse(JSON.stringify(pressureSystems));
        let track = [[tempCyclone.lon, tempCyclone.lat]];

        // [新增] 预报轨迹的低频摆动：用衰减随机游走，让锥形边界呈现"越远越散"的自然形态
        let wobble = (Math.random() - 0.5) * 30 * uncertainty;

        for(let t = 0; t < 24; t += 1) { // 提高预报步数以获得更长的路径 (48 steps * 3h = 144h)
            updatePressureSystems(tempPressureSystems);
            const recurve = getRecurveBias(options.subtropicalHigh, tempCyclone.lat);
            // [新增] 预测路径同样沿副高外围绕行（与实况一致），否则预报会画到副高里面去
            const biased = { u: model.bias.u + highSteer.u + recurve.u, v: model.bias.v + highSteer.v + recurve.v };
            const deflected = deflectAroundHigh(options.subtropicalHigh, tempCyclone.lon, tempCyclone.lat,
                biased.u, biased.v, 3);
            const { steerU, steerV } = calculateSteering(tempCyclone.lon, tempCyclone.lat, tempPressureSystems,
                { u: deflected.u, v: deflected.v });

            wobble = wobble * 0.9 + (Math.random() - 0.5) * 18 * uncertainty;

            let steeringDirection = (Math.atan2(steerU, steerV) * 180 / Math.PI + 360) % 360;
            let angleDiff = steeringDirection - tempCyclone.direction;
            while (angleDiff < -180) angleDiff += 360;
            while (angleDiff > 180) angleDiff -= 360;
            tempCyclone.direction = (tempCyclone.direction + angleDiff * 0.25 + wobble + 360) % 360;

            const steeringSpeedKnots = Math.hypot(steerU, steerV) * 1.94384;
            // [修改] 平滑系数与 updateCycloneState 保持一致，否则 0% 可能性下预测也追不上实际轨迹
            const speedBlend = 0.15 + Math.max(0, tempCyclone.lat / 100 - 0.15);
            tempCyclone.speed += (steeringSpeedKnots - tempCyclone.speed) * speedBlend;

            const currentSpeed = Math.max(3, tempCyclone.speed);
            const angleRad = (90 - tempCyclone.direction) * (Math.PI / 180);
            const distanceDeg = currentSpeed * 3 * 1.852 / 111;

            let newLat = tempCyclone.lat + distanceDeg * Math.sin(angleRad);
            let newLon = tempCyclone.lon + (distanceDeg * Math.cos(angleRad)) / Math.cos(tempCyclone.lat * Math.PI / 180);
            tempCyclone.lat = Math.max(-85, Math.min(85, newLat));
            tempCyclone.lon = normalizeLongitude(newLon);

            // [修复] 预报路径同样加硬约束：预测线也不能画进 588 线以内，
            // 否则"实况没穿、预报穿过"仍然是一眼可见的矛盾。
            if (options.subtropicalHigh && options.subtropicalHigh.high) {
                const [safeLon, safeLat] = containOutsideHigh(options.subtropicalHigh, tempCyclone.lon, tempCyclone.lat);
                tempCyclone.lon = safeLon;
                tempCyclone.lat = safeLat;
            }

            track.push([tempCyclone.lon, tempCyclone.lat, tempCyclone.intensity, tempCyclone.isTransitioning || false, tempCyclone.isExtratropical || false]);
        }
        forecasts.push({ name: model.name, track: track, spread: uncertainty });
    });
    return forecasts;

}
