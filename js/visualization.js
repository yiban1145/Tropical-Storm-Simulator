/**
 * visualization.js
 * D3 绘图：分层渲染 + 相机（缩放/平移）。
 *
 * 与旧版的三个关键差别：
 * 1. 底图（陆地、经纬网）只在尺寸变化时重绘一次，模拟过程中不再每帧重建 241 个国家的 path；
 * 2. 地图不再每帧改 projection.center，而是用 SVG 分组变换实现"跟随气旋"，因此底图缓存永远有效，
 *    缩放/平移也叠加在同一套变换上，互不冲突；
 * 3. 自定义路线拖动时只更新被拖的圆点与折线，不再整图重绘。
 */
import { getCategory, chartBands } from './basin-standards.js';
import { windToPressure, normalizeLongitude, formatWind, windUnitLabel } from './utils.js';
import { isobarThresholds } from './pressure-climatology.js';

// 图层引用（持久存在，避免每帧重建 DOM）
const L = {
    camera: null, follow: null, base: null, basin: null, high: null, pressure: null, radii: null,
    forecast: null, track: null, route: null, storm: null, overlay: null,
    baseKey: ''
};

function ensureLayers(mapSvg) {
    const svgNode = mapSvg.node();
    const alive = L.camera && L.camera.node() && L.camera.node().parentNode === svgNode;
    if (!alive) {
        mapSvg.selectAll('*').remove();
        L.camera = mapSvg.append('g').attr('class', 'camera');
        L.follow = L.camera.append('g').attr('class', 'follow');
        L.base = L.follow.append('g').attr('class', 'layer-base');
        L.basin = L.follow.append('g').attr('class', 'layer-basin');
        L.high = L.follow.append('g').attr('class', 'layer-high');
        L.pressure = L.follow.append('g').attr('class', 'layer-pressure');
        L.radii = L.follow.append('g').attr('class', 'layer-radii');
        L.forecast = L.follow.append('g').attr('class', 'layer-forecast');
        L.track = L.follow.append('g').attr('class', 'layer-track');
        L.route = L.follow.append('g').attr('class', 'layer-route');
        L.storm = L.follow.append('g').attr('class', 'layer-storm');
        L.overlay = L.follow.append('g').attr('class', 'layer-overlay');
        mapSvg.append('defs');
        L.baseKey = '';
    }
    return L;
}

/** 经度标签：180 → “180°”，285 → “75°W” */
function formatLonLabel(lon) {
    const abs = Math.abs(lon);
    if (Math.abs(abs - 180) < 0.01 || Math.abs(abs - 540) < 0.01) return '180°';
    let value = ((lon + 180) % 360 + 360) % 360 - 180;
    if (Math.abs(value) < 0.01) return '0°';
    return `${Math.abs(value).toFixed(0)}°${value > 0 ? 'E' : 'W'}`;
}

/**
 * 把任意经度区间拆成落在 [-180, 180] 内的连续段（跨日界时拆成两段）。
 * 例：WPAC 85~180 → [85,180]；SHEM 135~290 → [135,180] + [-180,-70]。
 */
function splitLonWindow(lonMin, lonMax) {
    const span = Math.max(1, Math.min(360, lonMax - lonMin));
    const lo = ((lonMin + 180) % 360 + 360) % 360 - 180;
    const hi = lo + span;
    if (hi <= 180) return [[lo, hi]];
    return [[lo, 180], [-180, hi - 360]];
}

/** 求"海域窗口"在 [-180, 180] 内的补集（即需要遮掉的经度带） */
function complementIntervals(parts) {
    const sorted = parts.slice().sort((a, b) => a[0] - b[0]);
    const gaps = [];
    if (sorted.length === 1) {
        const [[a, b]] = sorted;
        if (a > -180) gaps.push([-180, a]);
        if (b < 180) gaps.push([b, 180]);
    } else {
        // 跨日界：窗口是 [-180,b1] ∪ [a2,180]，补集只有中间一段 [b1, a2]
        gaps.push([sorted[0][1], sorted[1][0]]);
    }
    return gaps.filter(([a, b]) => b - a > 0.01);
}

/**
 * [新增] 海域范围：底图只显示当前海域，边界外渐隐到背景色。
 *
 * 之前底图是全球的，选了西北太平洋，日界线以东仍画着东北太平洋与美洲 ——
 * 看起来像"半个世界都算进这片海域"。现在把"海域窗口以外"的经度带盖掉：
 * 窗口边缘 12° 内用渐变从透明过渡到背景色 #111827，之外保持背景色，
 * 于是边界外的陆地与经纬网平滑消失，只剩当前海域。
 *
 * 关键点：底图按 ±360° 复制了三份，遮罩也必须按 ±360° 复制，
 * 否则视野落在另一份副本上时（如东北太平洋以 -130° 显示）整片海会被误遮。
 * 渐变用 objectBoundingBox，复制后自动贴合每一段，不必按副本重算坐标。
 */
function drawBasinEdge(mapProjection, basinWindow, cameraK, view) {
    if (!L.basin) return;
    L.basin.selectAll('*').remove();
    if (!basinWindow || !Number.isFinite(basinWindow.lonMin) || !Number.isFinite(basinWindow.lonMax)) return;

    const scale = Math.abs(mapProjection.scale());
    const pxPerDeg = scale * Math.PI / 180;
    const invK = 1 / Math.max(0.05, cameraK || 1);
    const fadeDeg = 12;
    const OCEAN = '#111827';

    const defs = d3.select(L.basin.node().ownerSVGElement).select('defs');
    defs.select('#basin-fade-in').remove();
    defs.select('#basin-fade-out').remove();
    defs.append('linearGradient')
        .attr('id', 'basin-fade-in')
        .attr('x1', '0').attr('y1', '0').attr('x2', '1').attr('y2', '0')
        .call(g => {
            g.append('stop').attr('offset', '0').attr('stop-color', OCEAN).attr('stop-opacity', 0);
            g.append('stop').attr('offset', '1').attr('stop-color', OCEAN).attr('stop-opacity', 1);
        });
    defs.append('linearGradient')
        .attr('id', 'basin-fade-out')
        .attr('x1', '0').attr('y1', '0').attr('x2', '1').attr('y2', '0')
        .call(g => {
            g.append('stop').attr('offset', '0').attr('stop-color', OCEAN).attr('stop-opacity', 1);
            g.append('stop').attr('offset', '1').attr('stop-color', OCEAN).attr('stop-opacity', 0);
        });

    const gaps = complementIntervals(splitLonWindow(basinWindow.lonMin, basinWindow.lonMax));
    [-360, 0, 360].forEach(offset => {
        const dx = offset * pxPerDeg;
        gaps.forEach(([a, b]) => {
            const x1 = a * pxPerDeg + dx;
            const x2 = b * pxPerDeg + dx;
            const widthDeg = b - a;
            const fade = Math.min(fadeDeg, widthDeg / 2);
            // 中间实心段 + 两端渐隐段：窗口边缘处与底图无缝衔接
            const solidStart = x1 + fade * pxPerDeg;
            const solidWidth = (widthDeg - 2 * fade) * pxPerDeg;
            if (solidWidth > 0) {
                L.basin.append('rect')
                    .attr('class', 'basin-fade')
                    .attr('x', solidStart).attr('y', -1e5)
                    .attr('width', solidWidth).attr('height', 2e5)
                    .attr('fill', OCEAN);
            }
            L.basin.append('rect')
                .attr('class', 'basin-fade')
                .attr('x', x1).attr('y', -1e5)
                .attr('width', fade * pxPerDeg).attr('height', 2e5)
                .attr('fill', 'url(#basin-fade-in)');
            L.basin.append('rect')
                .attr('class', 'basin-fade')
                .attr('x', x2 - fade * pxPerDeg).attr('y', -1e5)
                .attr('width', fade * pxPerDeg).attr('height', 2e5)
                .attr('fill', 'url(#basin-fade-out)');
        });
    });

    // 东界虚线 + 标注：底图会重复，线也画三份；标注放在离视口中心最近的那一份
    const top = view ? view.oy - 40 * invK : -1e5;
    const bottom = view ? view.oy + view.height + 40 * invK : 1e5;
    const centers = [-360, 0, 360].map(offset => basinWindow.lonMax * pxPerDeg + offset * pxPerDeg);
    centers.forEach(x => {
        L.basin.append('line')
            .attr('class', 'basin-divider')
            .attr('x1', x).attr('x2', x)
            .attr('y1', top).attr('y2', bottom);
    });
    const viewX = view ? view.cx : centers[1];
    const labelX = centers.reduce((best, x) => Math.abs(x - viewX) < Math.abs(best - viewX) ? x : best, centers[0]);
    // 分界线不在视口内（或贴着右边缘、放不下标注）就不画，避免露出一截被裁掉的字。
    // 标注竖排贴在分界线外侧：不压轨迹、不压副高，占的是一条窄边。
    const k = Math.max(0.05, cameraK || 1);
    const leftEdge = view ? view.ox : -1e9;
    const rightEdge = view ? view.ox + view.width / k : 1e9;
    if (labelX < leftEdge || labelX + 26 * invK > rightEdge) return;

    const labelY = view ? view.oy + (view.height / k) * 0.5 : 0;
    L.basin.append('text')
        .attr('class', 'basin-divider-label')
        .attr('x', labelX + 13 * invK)
        .attr('y', labelY)
        .attr('text-anchor', 'middle')
        .attr('transform', `rotate(-90 ${(labelX + 13 * invK).toFixed(1)} ${labelY.toFixed(1)})`)
        .style('font-size', `${11 * invK}px`)
        .style('stroke-width', `${3 * invK}px`)
        .text(`海域分界 · ${formatLonLabel(basinWindow.lonMax)}`);
}

function drawBase(mapProjection, world) {
    L.base.selectAll('*').remove();
    const pathGen = d3.geoPath().projection(mapProjection);

    // [新增] 缩放放宽到 0.1× 后，一屏能装下大半个地球，单份世界地图会在日界线一侧留出整片空白。
    // 这里把底图复制到 ±360°，让全球视图在任意经度都是连续的（底图只画一次，不影响逐帧性能）。
    const pxPerDeg = Math.abs(mapProjection.scale()) * Math.PI / 180;
    const offsets = [-360 * pxPerDeg, 0, 360 * pxPerDeg];

    offsets.forEach(dx => {
        const g = L.base.append('g').attr('transform', `translate(${dx.toFixed(2)},0)`);
        g.append('path')
            .datum(d3.geoGraticule().step([10, 10]))
            .attr('class', 'graticule')
            .attr('d', pathGen);
        g.append('g').selectAll('path')
            .data(world.features)
            .enter().append('path')
            .attr('class', 'land')
            .style('stroke', 'none')
            .attr('d', pathGen);
    });
}

/**
 * 应用相机变换。
 * cameraTransform: {k, x, y}，约定 screen = k * p + (x, y)
 * follow 分组把"锚点"搬到视口中心，用户平移/缩放叠在 camera 分组上，
 * 因此"跟随气旋"和"缩放/平移"可以同时成立，不必每帧改投影。
 */
function applyCamera(cameraTransform, width, height, anchor, mapProjection) {
    L.camera.attr('transform', `translate(${cameraTransform.x.toFixed(2)},${cameraTransform.y.toFixed(2)}) scale(${cameraTransform.k})`);

    const p = anchor ? mapProjection(anchor) : null;
    const ok = p && Number.isFinite(p[0]) && Number.isFinite(p[1]);
    const cx = ok ? p[0] : 0;
    const cy = ok ? p[1] : 0;

    // 让锚点落在视口中心（仅在相机为 1× 且未平移时）：screen = k*(p + f) + (x,y)
    // [修复] 原式用 (w/2 - x)/k 计算，恰好把平移量抵消掉，导致鼠标拖动后画面纹丝不动、只有缩放生效。
    // 平移/缩放应当由 camera 分组独占，follow 只负责"把锚点搬到视口中心"这一件事。
    const fx = width / 2 - cx;
    const fy = height / 2 - cy;
    L.follow.attr('transform', `translate(${fx.toFixed(2)},${fy.toFixed(2)})`);

    // 投影空间下的可见范围（屏幕左上角对应的投影坐标），供等压线等依赖视口的图层使用
    return {
        width,
        height,
        cx,
        cy,
        scale: cameraTransform.k,
        ox: cx - width / 2 - cameraTransform.x / cameraTransform.k,
        oy: cy - height / 2 - cameraTransform.y / cameraTransform.k
    };
}

function drawWindRadii(layer, pathGen, cyclone) {
    if (!cyclone || cyclone.intensity < 34) return;
    const windData = [
        { radius: cyclone.intensity > 60 ? cyclone.r64 : 0, color: '#c0392b' },
        { radius: cyclone.intensity > 45 ? cyclone.r50 : 0, color: '#e67e22' },
        { radius: cyclone.r34, color: '#f1c40f' }
    ];
    const stormDirRad = (90 - cyclone.direction) * (Math.PI / 180);
    const motionEffectKm = cyclone.speed * 1.5;

    windData.forEach(wind => {
        if (!(wind.radius > 0)) return;
        const baseRadiusKm = wind.radius;
        const allPoints = [];
        const numSegmentsPerQuadrant = 20;
        const quadrants = [
            { start: -Math.PI / 2, end: 0 },
            { start: 0, end: Math.PI / 2 },
            { start: Math.PI / 2, end: Math.PI },
            { start: Math.PI, end: 3 * Math.PI / 2 }
        ];

        quadrants.forEach(quad => {
            const quadCenterAngle = quad.start + (quad.end - quad.start) / 2;
            const angleToMotion = quadCenterAngle - stormDirRad;
            const quadMotionEffect = motionEffectKm * Math.cos(angleToMotion);
            const quadrantRadiusKm = Math.max(5, baseRadiusKm + quadMotionEffect);

            for (let i = 0; i <= numSegmentsPerQuadrant; i++) {
                const angle = quad.start + (i / numSegmentsPerQuadrant) * (quad.end - quad.start);
                const radiusDeg = quadrantRadiusKm / 111.32;
                const lonRadiusDeg = radiusDeg / Math.max(0.1, Math.cos(cyclone.lat * Math.PI / 180));
                allPoints.push([
                    cyclone.lon + lonRadiusDeg * Math.cos(angle),
                    cyclone.lat + radiusDeg * Math.sin(angle)
                ]);
            }
        });

        if (allPoints.length > 0) {
            allPoints.push(allPoints[0]);
            if (d3.polygonArea(allPoints) < 0) allPoints.reverse();

            layer.append('path')
                .datum({ type: 'Polygon', coordinates: [allPoints] })
                .attr('class', 'wind-radii')
                .style('fill', wind.color)
                .style('fill-rule', 'evenodd')
                .style('stroke', d3.color(wind.color).darker(0.5))
                .attr('d', pathGen);
        }
    });
}

function drawForecastCone(layer, mapProjection, pathForecasts, invK = 1) {
    if (!pathForecasts || pathForecasts.length === 0 || !pathForecasts[0].track || pathForecasts[0].track.length < 2) return;

    const forecastSteps = pathForecasts[0].track.length;
    const medianPath = [];
    const startPoint = pathForecasts[0].track[0];
    let lastLon = startPoint[0];

    for (let i = 1; i < forecastSteps; i++) {
        const pointsAtStep = pathForecasts.map(f => f.track[i]);
        const unrolledPoints = pointsAtStep.map(p => {
            let lon = p[0];
            if (Math.abs(lon - lastLon) > 180) lon += (lon < lastLon) ? 360 : -360;
            return [lon, p[1], p[2]];
        });

        const avgLon = d3.mean(unrolledPoints, p => p[0]);
        const avgLat = d3.mean(unrolledPoints, p => p[1]);
        const avgIntensity = d3.mean(unrolledPoints, p => p[2]);
        medianPath.push([avgLon, avgLat, avgIntensity]);
        lastLon = avgLon;
    }

    const fullMedianPath = [startPoint, ...medianPath];
    if (fullMedianPath.length < 2) return;

    // 误差半径随内部扰动强度缩放：扰动很小时锥体收成一条线（干脆不画），
    // 扰动越大张得越开。
    const spread = Number.isFinite(pathForecasts[0].spread) ? pathForecasts[0].spread : 0;

    if (spread > 0.02) {
        // [修复] 原先用经纬度多边形 + d3.geoPath 绘制凸包，一旦路径跨过 180°，
        // geoPath 会把它当成"绕地球一圈"的环，画出横贯整幅地图的怪形（实测宽达 9000px）。
        // 改为：先把经度展开成连续序列，再在投影坐标（等距圆柱＝线性）里求凸包、用屏幕坐标画。
        const unwrapped = [];
        let prevLon = null;
        fullMedianPath.forEach(p => {
            let lon = p[0];
            if (prevLon !== null) {
                while (lon - prevLon > 180) lon -= 360;
                while (lon - prevLon < -180) lon += 360;
            }
            unwrapped.push([lon, p[1]]);
            prevLon = lon;
        });

        const pxPerDeg = Math.abs(mapProjection.scale()) * Math.PI / 180;
        const errorScale = 2.4 * spread;
        const hullPoints = [];
        unwrapped.forEach((point, i) => {
            const projected = mapProjection(point);
            if (!projected || !Number.isFinite(projected[0])) return;
            const radiusPx = Math.max(1, (0.2 + i * 0.1125) * errorScale * pxPerDeg);
            const [px, py] = projected;
            const numSegments = 20;
            for (let j = 0; j < numSegments; j++) {
                const angle = (j / numSegments) * 2 * Math.PI;
                hullPoints.push([px + radiusPx * Math.cos(angle), py + radiusPx * Math.sin(angle)]);
            }
        });

        const hull = d3.polygonHull(hullPoints);
        if (hull && hull.length >= 3) {
            layer.append('path')
                .attr('class', 'forecast-cone')
                .attr('stroke-dasharray', `${6 * invK} ${4 * invK}`)
                .attr('d', `M${hull.map(pt => `${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join('L')}Z`);
        }
    }

    [8, 16, 24].forEach(stepIndex => {
        if (stepIndex >= fullMedianPath.length) return;
        const [lon, lat, intensity] = fullMedianPath[stepIndex];
        if (!(intensity > 15)) return;
        const projected = mapProjection([normalizeLongitude(lon), lat]);
        if (!projected || !Number.isFinite(projected[0])) return;
        const [px, py] = projected;
        layer.append('circle').attr('cx', px).attr('cy', py).attr('r', 3 * invK).attr('fill', 'white');
        layer.append('text')
            .attr('x', px)
            .attr('y', py - 7 * invK)
            .attr('class', 'forecast-point-label')
            .style('font-size', `${10 * invK}px`)
            .style('stroke-width', '2px')
            .text(`+${stepIndex * 3}h`);
    });
}

/**
 * 等压线（海平面气压场）。
 *
 * 数据来自 pressure-climatology.js 的气候态场（中央气象台天气图标定），
 * 不再是"1012 平铺 + 十几个弱高斯 + 短波噪声"——那种画法在开阔洋面上
 * 会得到一整片同心的假低压，等压线上还带着规则锯齿。
 *
 * 这里只负责把场画出来：网格采样 → 4 hPa 等值线（台风核心 8 hPa）→
 * 每 20 hPa 一条加粗主线 → 标出 H/L 中心值，与真实地面天气图一致。
 */
function drawPressureField(layer, mapProjection, field, view, cyclone = null) {
    if (!field || typeof field.sample !== 'function') return;

    // 120×75 左右：80 网格下 4 hPa 等压线在鞍形场里会折出明显棱角，
    // 加密后轮廓接近手绘天气图的平滑度
    const nx = 128;
    // 网格比视口外扩 10%：d3.contours 会在网格边界把等压线截断并沿边缘闭合，
    // 贴着视口取样时屏幕上就会出现一条莫名其妙的竖直线。
    const padRatio = 0.10;
    const gridW = view.width * (1 + 2 * padRatio);
    const gridH = view.height * (1 + 2 * padRatio);
    const ny = Math.max(12, Math.round(nx * gridH / gridW));
    const stepX = gridW / (nx * view.scale);
    const stepY = gridH / (ny * view.scale);
    const originX = view.ox - view.width * padRatio / view.scale;
    const originY = view.oy - view.height * padRatio / view.scale;

    const grid = [];
    for (let j = 0; j < ny; ++j) {
        for (let i = 0; i < nx; ++i) {
            const coords = mapProjection.invert([originX + (i + 0.5) * stepX, originY + (j + 0.5) * stepY]);
            if (!coords || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) {
                grid.push(1013);
                continue;
            }
            grid.push(field.sample(coords[0], coords[1]));
        }
    }

    const thresholds = isobarThresholds(field, cyclone);
    const contours = d3.contours().size([nx, ny]).thresholds(thresholds);
    const transform = d3.geoTransform({
        point: function (x, y) { this.stream.point(originX + x * stepX, originY + y * stepY); }
    });
    const pathGen = d3.geoPath().projection(transform);

    layer.append('g').selectAll('path')
        .data(contours(grid))
        .enter().append('path')
        .attr('class', d => {
            const base = d.value >= 1013 ? 'isobar' : 'isobar-low';
            // 每 20 hPa 一条主线：真实天气图会把 1000/1020/1040 加粗，读起来有层次
            return d.value % 20 === 0 ? `${base} isobar-major` : base;
        })
        .attr('d', pathGen);

    drawPressureCenters(layer, mapProjection, field, view,
        { grid, nx, ny, stepX, stepY, originX, originY }, !!cyclone);
}

/**
 * H / L 中心标注：取场的极值中心，标出类型与中心气压（如「H 1038」）。
 * 位置、数值都与等压线同源，所以标出来的数一定落在最内圈闭合线之内。
 */
function drawPressureCenters(layer, mapProjection, field, view, gridInfo = null, hasCyclone = false) {
    const centers = Array.isArray(field.centers) ? field.centers : [];
    const invK = 1 / (view.scale || 1);
    const xMin = view.ox;
    const xMax = view.ox + view.width / (view.scale || 1);
    const yMin = view.oy;
    const yMax = view.oy + view.height / (view.scale || 1);

    const accepted = [];
    centers.forEach(c => {
        // 台风中心不标：风暴图标本身已经在那个位置，再叠一个 L 会糊在一起
        if (c.label === '台风') return;
        if (accepted.length >= 8) return;
        const p = mapProjection([c.lon, c.lat]);
        if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
        // 留出半个文字宽度的内边距：中心贴边时文字会被视口裁成半截（"H 1022" 只剩 "1022"）
        const padX = 26 * invK;
        const padY = 12 * invK;
        if (p[0] < xMin + padX || p[0] > xMax - padX || p[1] < yMin + padY || p[1] > yMax - padY) return;
        // 两个中心靠得太近时只留气压更强的一个，避免文字叠字
        const tooClose = accepted.some(a => Math.hypot(a.x - p[0], a.y - p[1]) < 46 * invK);
        if (tooClose) return;
        accepted.push({ x: p[0], y: p[1], ...c });
    });

    // 兜底：视野里一个活动中心都没有时（常见于跟随台风的小窗口），
    // 从网格里找最显著的极值标一个 —— 真实天气图同样会标出视野内的弱闭合中心，
    // 总比打开气压场却看不到任何 H/L 好。
    // 有气旋时不兜底：网格极值就是台风中心，会跟风暴图标叠在一起
    if (!accepted.length && !hasCyclone && gridInfo && gridInfo.grid) {
        const { grid, nx, ny, stepX, stepY, originX, originY } = gridInfo;
        let best = null;
        for (let j = 1; j < ny - 1; j++) {
            for (let i = 1; i < nx - 1; i++) {
                const v = grid[j * nx + i];
                let isExtreme = true;
                for (let dj = -1; dj <= 1 && isExtreme; dj++) {
                    for (let di = -1; di <= 1; di++) {
                        if (!di && !dj) continue;
                        const n = grid[(j + dj) * nx + (i + di)];
                        if (v > 1013 ? n > v : n < v) { isExtreme = false; break; }
                    }
                }
                if (!isExtreme) continue;
                const mag = Math.abs(v - 1013);
                if (mag >= 6 && (!best || mag > best.mag)) best = { i, j, v, mag };
            }
        }
        if (best) {
            accepted.push({
                x: originX + (best.i + 0.5) * stepX,
                y: originY + (best.j + 0.5) * stepY,
                value: best.v,
                type: best.v > 1013 ? 'H' : 'L'
            });
        }
    }

    const g = layer.append('g').attr('class', 'pressure-centers');
    accepted.forEach(c => {
        const color = c.type === 'H' ? '#fbbf24' : '#67e8f9';
        g.append('text')
            .attr('x', c.x)
            .attr('y', c.y)
            .attr('text-anchor', 'middle')
            .attr('dominant-baseline', 'middle')
            .attr('class', 'pressure-center-label')
            .style('font-size', `${12 * invK}px`)
            .style('fill', color)
            .text(`${c.type} ${Math.round(c.value)}`);
    });
}

/**
 * 副热带高压：按 500 hPa 588 dagpm 等值线的形态绘制。
 *
 * 业务上副高就是 588 线包围的那块区域（QX/T 304—2015），所以这里不再用"径向渐变糊一片"，
 * 而是画一条**有明确边界**的闭合等值线：淡橙填充 + 橙色实线描边 + 内部 592 线，
 * 形状按真实 588 线的长宽比（东西向远大于南北向）生成，边界带低频起伏，避免像几何椭圆。
 *
 * 尺寸直接取 high.sigmaX / sigmaY 的 588 线包络（见 subtropical-high.js 的 HIGH_RX_FACTOR），
 * 因此地图上量出来的宽度与"西伸脊点—东界"是一致的，而不是为了好看随便放大。
 */
function buildHighOutline(cx, cy, rx, ry, seed) {
    const pts = [];
    const steps = 160;
    for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        // 三个整数倍频叠加，保证首尾闭合；东侧（a≈0）振幅略大，形成常见的"脊突"
        // 只向外鼓包、不向内凹陷（wobble ∈ [1, 1.065]）：
        // 若轮廓会缩到阻挡边界以内，就会出现"点看着在副高外却被拒绝"的矛盾；
        // 上限同时要和 subtropical-high.js 的 HIGH_CONTAIN_RADIUS（1.075）对齐，
        // 保证气旋硬约束后的位置一定落在橙色边界之外。
        const wobble = 1
            + 0.035 * (0.5 + 0.5 * Math.sin(3 * a + seed * 1.7))
            + 0.020 * (0.5 + 0.5 * Math.sin(5 * a + seed * 2.3))
            + 0.010 * (0.5 + 0.5 * Math.sin(7 * a + seed * 3.1));
        const x = cx + rx * wobble * Math.cos(a);
        const y = cy + ry * wobble * Math.sin(a);
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return `M${pts.join('L')}Z`;
}

function drawSubtropicalHigh(layer, mapProjection, high, invK = 1, view = null, opts = {}) {
    if (!high || !Number.isFinite(high.lon) || !Number.isFinite(high.lat)) return;
    const center = mapProjection([normalizeLongitude(high.lon), high.lat]);
    if (!center || !Number.isFinite(center[0])) return;

    const pxPerDeg = Math.abs(mapProjection.scale()) * Math.PI / 180;
    const strength = Math.max(0, Math.min(30, Number(high.strength) || 12));
    // 588 线包络。×1.06 与 subtropical-high.js 的阻挡边界完全同源：
    // 轮廓是阻挡边界的"鼓包版"（只向外起伏），因此只要点在橙色区域外，
    // 就一定在阻挡边界外 —— 打点判定与视觉边界不再打架。
    const rxDeg = Math.max(4, (Number(high.sigmaX) || 12) * 0.66 * 1.06);
    const ryDeg = Math.max(2, (Number(high.sigmaY) || 8) * 0.56 * 1.06);
    const rx = rxDeg * pxPerDeg;
    const ry = ryDeg * pxPerDeg;
    const offsets = [-360 * pxPerDeg, 0, 360 * pxPerDeg];
    const seed = (Math.abs(high.lon) + Math.abs(high.lat)) * 0.07;

    offsets.forEach(dx => {
        const cx = center[0] + dx;
        const outline = buildHighOutline(cx, center[1], rx, ry, seed);

        // 缩得越近，填充越淡：1× 视野下副高本来就占满屏，太浓会糊住底图和路径；
        // 拉远看整个洋区时再恢复浓度，当作背景色块用。
        const zoomOut = Math.min(1, 0.28 / Math.max(0.15, 1 / invK));
        // 叠加气压场时再压淡一层：等压线本身已经表达了高压区，
        // 大片橙色填充会把线条糊住（放大到 2× 以上时尤其明显）
        const dim = opts.dim ? 0.25 : 1;
        layer.append('path')
            .attr('class', 'subtropical-high')
            // 用 style 而不是 attr：style.css 里有 .subtropical-high { fill-opacity: .16 }，
            // CSS 声明会盖掉同名呈现属性，导致 dim 完全不起作用
            .style('fill-opacity', ((0.05 + 0.15 * zoomOut) * dim).toFixed(3))
            .attr('d', outline);

        // 边界内侧的橙色光晕：两层无填充的宽描边叠出来（不用 SVG filter，逐帧重绘也不掉帧），
        // 远看是"橙色勾边 + 淡底"，比整块平涂更接近天气图上的副高
        // 叠加气压场时，橙色的勾边也要让位：588 线与黄色等压线颜色接近，
        // 两者同样鲜艳会分不清哪条是位势高度、哪条是海平面气压
        const edgeDim = opts.dim ? 0.45 : 1;
        [[9, 0.055], [4.5, 0.11]].forEach(([w, o]) => {
            layer.append('path')
                .attr('class', 'subtropical-high-glow')
                .attr('fill', 'none')
                .attr('stroke', '#fb923c')
                .attr('stroke-width', w * invK)
                .attr('stroke-opacity', o * edgeDim)
                .attr('d', outline);
        });

        layer.append('path')
            .attr('class', 'subtropical-high-edge')
            .attr('vector-effect', 'non-scaling-stroke')
            .style('stroke-opacity', (0.9 * edgeDim).toFixed(2))
            .attr('d', outline);

        // 内部 592 dagpm 线：只在副高够强、区域够大时才画，否则会挤成一团
        if (rx * 2 > 90 && strength >= 14) {
            layer.append('path')
                .attr('class', 'subtropical-high-inner')
                .attr('vector-effect', 'non-scaling-stroke')
                .style('stroke-opacity', (0.5 * (opts.dim ? 0.4 : 1)).toFixed(2))
                .attr('d', buildHighOutline(cx, center[1], rx * 0.58, ry * 0.55, seed + 0.9));
        }

        if (rx > 28) {
            // 文字只在高压中心确实落在视口内时才画：中心在画面外时，标签会被边缘切掉
            // （导出图片里尤其明显，只剩"副热带高"半截），不如不画。
            const halfW = view ? view.width / (view.scale || 1) / 2 : Infinity;
            const halfH = view ? view.height / (view.scale || 1) / 2 : Infinity;
            const centerOnScreen = view
                ? Math.abs(cx - (view.ox + halfW)) < halfW - 30 && Math.abs(center[1] - (view.oy + halfH)) < halfH - 18
                : true;
            // 气压场开启时不再写"副热带高压"四个字：H/L 标注就压在同一位置，
            // 两者叠在一起会糊成"副热H 1022高压"。左上角图例已经说明了橙色圈的含义。
            if (centerOnScreen && !opts.dim) {
                layer.append('text')
                    .attr('class', 'subtropical-high-label')
                    .attr('x', cx)
                    .attr('y', center[1] + 4 * invK)
                    .style('font-size', `${11 * invK}px`)
                    .style('stroke-width', `${2.5 * invK}px`)
                    .text('副热带高压');
            }
        }
    });
}

/** 把折线在跨日界处切开，避免出现横贯全图的连线 */
function splitByDateline(points) {
    if (!points || points.length < 2) return [];
    const parts = [];
    let current = [points[0]];
    for (let i = 1; i < points.length; i++) {
        if (Math.abs(points[i][0] - points[i - 1][0]) > 180) {
            if (current.length > 1) parts.push(current);
            current = [points[i]];
        } else {
            current.push(points[i]);
        }
    }
    if (current.length > 1) parts.push(current);
    return parts;
}

/**
 * 自定义路线：绘制 + 编辑（点击空白加点、拖动改点、双击/右键删点）。
 * 拖动过程中只更新被拖圆的坐标与折线本身，不触发整图重绘 —— "标点不卡顿"的关键。
 */
function drawCustomRoute(mapProjection, route, options) {
    if (!Array.isArray(route) || route.length === 0) return;
    const pathGen = d3.geoPath().projection(mapProjection);
    const live = route.map(p => [p[0], p[1]]);
    // 圆点/编号按 1/k 反缩放：缩到 0.1× 时仍能点得到，放到 4× 时也不会糊住整片海
    const invK = 1 / ((options.camera && options.camera.k) || 1);

    // 折线与圆点分属两个子组：折线永远在下方，重建时不会盖住圆点（否则会拦掉点击）
    const lineLayer = L.route.append('g').attr('class', 'route-lines');
    const markerLayer = L.route.append('g').attr('class', 'route-markers');

    let linePaths = [];
    const rebuildLine = () => {
        linePaths.forEach(el => el.remove());
        linePaths = [];
        if (live.length < 2) return;
        splitByDateline(live).forEach(part => {
            linePaths.push(
                lineLayer.append('path')
                    .datum({ type: 'LineString', coordinates: part })
                    .attr('class', 'custom-route')
                    .attr('stroke-dasharray', `${6 * invK} ${4 * invK}`)
                    .attr('d', pathGen)
            );
        });
    };

    if (live.length > 1) rebuildLine();

    live.forEach((point, index) => {
        const projected = mapProjection([point[0], point[1]]);
        if (!projected || !Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return;
        const [px, py] = projected;

        const marker = markerLayer.append('circle')
            .attr('class', 'waypoint')
            .attr('data-index', index)
            .attr('cx', px)
            .attr('cy', py)
            .attr('r', 6 * invK)
            .attr('fill', '#22d3ee')
            .attr('stroke', '#0e7490')
            .attr('stroke-width', 2);

        const label = markerLayer.append('text')
            .attr('class', 'waypoint-label')
            .attr('x', px + 9 * invK)
            .attr('y', py - 8 * invK)
            .style('font-size', `${10 * invK}px`)
            .style('stroke-width', '2px')
            .text(index + 1);

        if (!options.routeEditable) return;

        const toGeo = (x, y) => {
            const inv = mapProjection.invert([x, y]);
            if (!inv || !Number.isFinite(inv[0]) || !Number.isFinite(inv[1])) return null;
            return [normalizeLongitude(inv[0]), Math.max(-85, Math.min(85, inv[1]))];
        };

        marker
            .style('cursor', 'grab')
            .on('dblclick', event => {
                event.preventDefault();
                event.stopPropagation();
                if (options.onRouteRemove) options.onRouteRemove(index);
            })
            .on('contextmenu', event => {
                event.preventDefault();
                event.stopPropagation();
                if (options.onRouteRemove) options.onRouteRemove(index);
            })
            .call(d3.drag()
                // 以 follow 分组为坐标容器：缩放/平移后仍然取到正确的投影坐标
                .container(() => L.follow.node())
                .on('start', function () {
                    d3.select(this).attr('fill', '#facc15').style('cursor', 'grabbing');
                })
                .on('drag', function (event) {
                    const x = event.x;
                    const y = event.y;
                    d3.select(this).attr('cx', x).attr('cy', y);
                    label.attr('x', x + 9 * invK).attr('y', y - 8 * invK);
                    const geo = toGeo(x, y);
                    if (!geo) return;
                    live[index] = geo;
                    rebuildLine();
                    if (options.onRouteDrag) options.onRouteDrag(index, geo);
                })
                .on('end', function () {
                    d3.select(this).attr('fill', '#22d3ee').style('cursor', 'grab');
                    if (options.onRouteDragEnd) options.onRouteDragEnd(index);
                }));
    });
}

/**
 * 主绘制入口。
 * options: { camera:{k,x,y}, anchor:[lon,lat], iconSize, route, routeEditable,
 *            onRouteClick, onRouteDrag, onRouteDragEnd, onRouteRemove,
 *            pressureField }   // 海平面气压场对象（null = 不画等压线）
 *
 * 注：pressureSystems 参数已不参与等压线绘制（改由 pressureField 提供），
 * 保留形参只为兼容既有调用点。
 */
export function drawMap(mapSvg, mapProjection, world, cyclone, pathForecasts, pressureSystems,
    showPressureField, showPathForecast, showWindRadii, options = {}) {
    if (!world || !mapSvg || !mapProjection) return;

    const L2 = ensureLayers(mapSvg);
    const { width, height } = mapSvg.node().getBoundingClientRect();
    const camera = options.camera || { k: 1, x: 0, y: 0 };

    let anchor = options.anchor;
    if (!anchor && cyclone && cyclone.status === 'active' && Number.isFinite(cyclone.lon)) {
        anchor = [cyclone.lon, cyclone.lat];
    }
    if (!anchor) anchor = [0, 0];

    const view = applyCamera(camera, width, height, anchor, mapProjection);

    // 底图只在尺寸/海域变化时重绘（投影固定，平移缩放全部由分组变换完成）
    const basinKey = options.basinWindow
        ? `${options.basinWindow.lonMin}~${options.basinWindow.lonMax}`
        : 'global';
    const baseKey = `${Math.round(width)}x${Math.round(height)}|${basinKey}`;
    if (L2.baseKey !== baseKey) {
        drawBase(mapProjection, world);
        L2.baseKey = baseKey;
    }
    // 分界线随视口走（位置固定，但只画可见高度、字号按 1/k 保持屏幕大小）
    drawBasinEdge(mapProjection, options.basinWindow || null, camera.k, view);

    const pathGen = d3.geoPath().projection(mapProjection);
    const active = cyclone && cyclone.status === 'active';

    // ---- 副热带高压（淡橙色区域，始终显示，与实际引导场同源）----
    L2.high.selectAll('*').remove();
    if (options.subtropicalHigh) {
        drawSubtropicalHigh(L2.high, mapProjection, options.subtropicalHigh.high, 1 / (view.scale || 1), view,
            { dim: !!options.pressureField });
    }

    // ---- 等压线 ----
    // [修改] 气压场与"是否正在模拟"解耦：空态显示气候态气压场，
    // 模拟中在同一份气候态场上叠一个台风低压单体。场对象由 main.js 构建并传入。
    L2.pressure.selectAll('*').remove();
    if (showPressureField && options.pressureField) {
        drawPressureField(L2.pressure, mapProjection, options.pressureField, view, active ? cyclone : null);
    }

    // ---- 风圈 ----
    L2.radii.selectAll('*').remove();
    if (showWindRadii && active) drawWindRadii(L2.radii, pathGen, cyclone);

    // ---- 路径集合预报 ----
    L2.forecast.selectAll('*').remove();
    if (showPathForecast && pathForecasts && pathForecasts.length > 0) {
        const invK = 1 / (view.scale || 1);
        drawForecastCone(L2.forecast, mapProjection, pathForecasts, invK);
        const colors = d3.scaleOrdinal(d3.schemeCategory10);
        pathForecasts.forEach((forecast, i) => {
            splitByDateline(forecast.track).forEach(part => {
                L2.forecast.append('path')
                    .datum({ type: 'LineString', coordinates: part })
                    .attr('class', 'forecast-track')
                    .attr('stroke-dasharray', `${4 * invK} ${4 * invK}`)
                    .style('stroke', colors(i))
                    .attr('d', pathGen);
            });
        });
    }

    // ---- 历史路径（按等级分段着色；跨日界不连线）----
    L2.track.selectAll('*').remove();
    if (cyclone && cyclone.track && cyclone.track.length > 1) {
        for (let i = 0; i < cyclone.track.length - 1; i++) {
            const a = cyclone.track[i];
            const b = cyclone.track[i + 1];
            if (Math.abs(b[0] - a[0]) > 180) continue;
            const [, , intensity, isT, isE, , isS] = b;
            const isRem = !!b[7];
            L2.track.append('path')
                .datum({ type: 'LineString', coordinates: [[a[0], a[1]], [b[0], b[1]]] })
                .attr('class', 'storm-track')
                .style('stroke', getCategory(intensity, options.basin, { isTransitioning: isT, isExtratropical: isE, isSubtropical: isS, isRemnant: isRem }).color)
                .attr('d', pathGen);
        }
    }

    // ---- 自定义路线 ----
    L2.route.selectAll('*').remove();
    if (options.route && options.route.length > 0) {
        drawCustomRoute(mapProjection, options.route, options);
    }

    // ---- 气旋当前位置 ----
    L2.storm.selectAll('*').remove();
    if (active) {
        const projected = mapProjection([cyclone.lon, cyclone.lat]);
        if (projected && Number.isFinite(projected[0])) {
            const iconColor = getCategory(cyclone.intensity, options.basin, {
                isTransitioning: cyclone.isTransitioning,
                isExtratropical: cyclone.isExtratropical,
                isSubtropical: cyclone.isSubtropical,
                isRemnant: !!cyclone.isRemnant
            }).color;
            const iconSize = Number.isFinite(options.iconSize) ? options.iconSize : 50;
            // [新增] 图标保持"屏幕尺寸恒定"：0.1× 缩到全球视图时气旋仍是一个可见的点，
            // 4× 放大时也不会变成一个盖住整座岛的大圆。
            const invK = 1 / (view.scale || 1);
            L2.storm.append('circle')
                .attr('class', 'storm-marker')
                .attr('cx', projected[0])
                .attr('cy', projected[1])
                .attr('r', Math.max(3, iconSize * 0.14) * invK)
                .attr('fill', iconColor)
                .attr('stroke', 'white')
                .attr('stroke-width', 1.5);
        }
    }

    // ---- 路线编辑：空白处点击加点 ----
    // [修复] 原先只监听 click：模拟进行中每帧重绘，mousedown 与 mouseup 可能落在不同元素上，
    // 浏览器就不派发 click（表现为"点半天一个点也打不上"）；触屏端 touch-action:none 也可能吞掉 click。
    // 改为 pointerdown/pointerup 配对 + 5px 位移阈值：鼠标、触摸、手写笔都能加点，拖动地图又不会误加点。
    mapSvg.on('.route', null);
    if (options.routeEditable) {
        let downPoint = null;
        mapSvg.on('pointerdown.route', (event) => {
            downPoint = null;
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            const t = event.target;
            if (t && t.classList && t.classList.contains('waypoint')) return;   // 点在已有圆点上：交给拖动/删除
            downPoint = { x: event.clientX, y: event.clientY };
        });
        mapSvg.on('pointerup.route', (event) => {
            const start = downPoint;
            downPoint = null;
            if (!start) return;
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;  // 是平移不是点击
            const pt = d3.pointer(event, L2.follow.node());
            const inv = mapProjection.invert(pt);
            if (!inv || !Number.isFinite(inv[0]) || !Number.isFinite(inv[1])) return;
            if (options.onRouteClick) {
                options.onRouteClick([normalizeLongitude(inv[0]), Math.max(-85, Math.min(85, inv[1]))]);
            }
        });
        mapSvg.on('pointercancel.route', () => { downPoint = null; });
    }
}

/** 最终路径的交互查看（悬停显示逐点信息） */
export function drawFinalPath(mapSvg, mapProjection, cyclone, world, tooltip, options = {}) {
    if (!cyclone || !cyclone.track || cyclone.track.length < 2) return;

    // [修改] 结束态也能看气压场：之前这里硬编码 false，一停模拟等压线就整片消失
    drawMap(mapSvg, mapProjection, world, cyclone, [], [], !!options.showPressureField, false, false, options);

    L.overlay.selectAll('*').remove();
    // 命中半径与高亮圈同样按 1/k 反缩放，压缩到全球视图时也能悬停到路径点上
    const invK = 1 / ((options.camera && options.camera.k) || 1);
    const highlight = L.overlay.append('circle')
        .attr('r', 9 * invK)
        .attr('vector-effect', 'non-scaling-stroke')
        .style('fill', 'none')
        .style('stroke', 'white')
        .style('stroke-width', '2px')
        .style('pointer-events', 'none')
        .style('opacity', 0);

    mapSvg.on('mousemove.final', function (event) {
        const [mx, my] = d3.pointer(event, L.follow.node());
        let closest = null;
        let minDistance = Infinity;

        cyclone.track.forEach(pointData => {
            const projected = mapProjection(pointData.slice(0, 2));
            if (!projected) return;
            const distance = Math.hypot(mx - projected[0], my - projected[1]);
            if (distance < minDistance) {
                minDistance = distance;
                closest = pointData;
            }
        });

        if (closest && minDistance < 30 * invK) {
            const index = cyclone.track.indexOf(closest);
            const [lon, lat, intensity, isT, isE, circulation, isS] = closest;
            // 等级按当前海域的标准判定（西北太平洋是“强台风”，北大西洋是“三级飓风”）
            const category = getCategory(intensity, options.basin, {
                isTransitioning: isT, isExtratropical: isE, isSubtropical: isS, isRemnant: !!closest[7]
            });
            // [修复] 旧版把 { circulationSize: 300 } 当作数字传入 → 0.002 * 对象 = NaN，MSLP 显示 NaN
            const pressure = windToPressure(intensity, circulation || 300);
            tooltip.transition().duration(50).style('opacity', 0.9);
            tooltip.html(
                `<div style="text-align: center;">
                    <strong>T+${index * 3}h</strong><br/>
                    Vmax: ${formatWind(intensity, options.windUnit)}<br/>
                    MSLP: ${pressure.toFixed(0)}hPa<br/>
                    Stat: ${category.shortName}<br/>
                    Lat: ${Math.abs(lat).toFixed(1)}${lat >= 0 ? 'N' : 'S'}<br/>
                    Lon: ${Math.abs(lon).toFixed(1)}${lon >= 0 ? 'E' : 'W'}
                </div>`
            )
                .style('left', (event.pageX + 15) + 'px')
                .style('top', (event.pageY - 28) + 'px');

            const [cx, cy] = mapProjection(closest.slice(0, 2));
            highlight.attr('cx', cx).attr('cy', cy)
                .style('fill', category.color)
                .style('opacity', 1);
        } else {
            tooltip.style('opacity', 0);
            highlight.style('opacity', 0);
        }
    });

    mapSvg.on('mouseleave.final', function () {
        tooltip.style('opacity', 0);
        highlight.style('opacity', 0);
    });
}

export function drawHistoricalIntensityChart(chartContainer, cycloneTrack, tooltip, windUnit = 'kt', basin = 'WPAC') {
    chartContainer.selectAll('*').remove();
    if (!cycloneTrack || cycloneTrack.length < 2) return;

    const { width, height } = chartContainer.node().getBoundingClientRect();
    const margin = { top: 20, right: 20, bottom: 30, left: 52 };
    const innerWidth = Math.max(10, width - margin.left - margin.right);
    const innerHeight = Math.max(10, height - margin.top - margin.bottom);
    const chartSvg = chartContainer.append('svg').attr('width', width).attr('height', height)
        .append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const intensityData = cycloneTrack.map((point, index) => ({
        hour: index * 3,
        intensity: point[2],
        isT: point[3],
        isE: point[4],
        isS: point[6]
    }));

    const maxIntensity = d3.max(intensityData, d => d.intensity);
    const maxHour = intensityData[intensityData.length - 1].hour;

    const x = d3.scaleLinear().domain([0, maxHour]).range([0, innerWidth]);
    const y = d3.scaleLinear().domain([0, maxIntensity ? maxIntensity * 1.1 : 100]).range([innerHeight, 0]).nice();

    chartSvg.append('g').attr('class', 'axis')
        .attr('transform', `translate(0,${innerHeight})`)
        .call(d3.axisBottom(x).ticks(Math.min(10, Math.max(2, Math.round(maxHour / 12)))).tickFormat(d => `T+${d}h`));
    // Y 轴内部仍以 kt 计算，仅刻度文本按所选单位换算
    chartSvg.append('g').attr('class', 'axis')
        .call(d3.axisLeft(y).ticks(5).tickFormat(d => formatWind(d, windUnit)));
    chartSvg.append('text')
        .attr('class', 'axis-title')
        .attr('transform', 'rotate(-90)')
        .attr('x', -innerHeight / 2)
        .attr('y', -margin.left + 12)
        .attr('text-anchor', 'middle')
        .text(`风速 (${windUnitLabel(windUnit)})`);

    // [修改] 分级色带跟随当前海域标准：西北太平洋 6 档、北大西洋 7 档、北印度洋 7 档……
    // 色带与 getCategory 同源，悬停提示里的等级名与底色永远一致。
    chartBands(basin).forEach((band, index) => {
        const upper = Number.isFinite(band.to) ? band.to : y.domain()[1];
        const yTop = y(Math.min(upper, y.domain()[1]));
        const yBottom = y(Math.min(band.from, y.domain()[1]));
        if (yBottom <= yTop) return;
        chartSvg.append('rect')
            .attr('x', 0).attr('y', yTop)
            .attr('width', innerWidth).attr('height', yBottom - yTop)
            .attr('fill', band.color).attr('opacity', index === 0 ? 0.10 : 0.18);
    });

    const lineGenerator = d3.line()
        .x(d => x(d.hour))
        .y(d => y(d.intensity));

    chartSvg.append('path')
        .datum(intensityData)
        .attr('class', 'history-line')
        .attr('d', lineGenerator)
        .attr('fill', 'none')
        .attr('stroke', 'white')
        .attr('stroke-width', 2);

    const focus = chartSvg.append('g').attr('class', 'focus').style('display', 'none');
    focus.append('line').attr('class', 'focus-line').attr('y1', 0).attr('y2', innerHeight);
    focus.append('circle').attr('r', 5).attr('class', 'focus-circle');

    chartSvg.append('rect')
        .attr('class', 'overlay')
        .attr('width', innerWidth)
        .attr('height', innerHeight)
        .attr('fill', 'none')
        .style('pointer-events', 'all')
        .on('mouseover', () => { focus.style('display', null); tooltip.style('opacity', 0.9); })
        .on('mouseout', () => { focus.style('display', 'none'); tooltip.style('opacity', 0); })
        .on('mousemove', mousemove);

    const bisect = d3.bisector(d => d.hour).left;

    function mousemove(event) {
        const x0 = x.invert(d3.pointer(event)[0]);
        const i = bisect(intensityData, x0, 1);
        const d0 = intensityData[i - 1];
        const d1 = intensityData[i];
        if (!d0 || !d1) return;
        const d = x0 - d0.hour > d1.hour - x0 ? d1 : d0;

        focus.attr('transform', `translate(${x(d.hour)},${y(d.intensity)})`);
        focus.select('.focus-line').attr('y2', innerHeight - y(d.intensity));

        const category = getCategory(d.intensity, basin, {
            isTransitioning: d.isT, isExtratropical: d.isE, isSubtropical: d.isS
        });
        tooltip.html(
            `<div style="text-align: center;">
                <strong>T+${d.hour}h</strong><br/>
                Vmax: ${formatWind(d.intensity, windUnit)}<br/>
                Stat: ${category.shortName}
            </div>`
        )
            .style('left', (event.pageX + 15) + 'px')
            .style('top', (event.pageY - 28) + 'px');
    }
}
