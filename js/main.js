/**
 * main.js
 * 应用程序入口：状态管理、事件处理、相机（缩放/平移）与渲染调度。
 */

import { getCategory, BASIN_PROFILE, climateFor, scaleLabel } from './basin-standards.js';
import { windToPressure, directionToCompass, beaufortToKnots, formatLat, formatLon, normalizeLongitude, formatWind } from './utils.js';
import { initializeCyclone, initializePressureSystems, updatePressureSystems, updateFrontalZone, updateCycloneState } from './cyclone-model.js';
import { generatePathForecasts } from './forecast-models.js';
import { drawMap, drawFinalPath, drawHistoricalIntensityChart } from './visualization.js';
import { getHighStates, resolveSubtropicalHigh, applySubtropicalHigh, getHighBarrier } from './subtropical-high.js';
import { buildPressureField } from './pressure-climatology.js';
// [离线修复] 地图数据改为静态导入：d3.json() 走 fetch，在 file:// 协议下会被
// 浏览器 CORS 策略拦截。打包时直接把 JSON 内联进 bundle，双击即可运行。
import worldTopology from '../data/countries-50m.json';

document.addEventListener('DOMContentLoaded', () => {

    // --- DOM 元素 ---
    const generateButton = document.getElementById('generateButton');
    const stopButton = document.getElementById('stopButton');
    const pauseButton = document.getElementById('pauseButton');
    const timelineBar = document.getElementById('timeline-bar');
    const timelineSlider = document.getElementById('timelineSlider');
    const timelineStart = document.getElementById('timeline-start');
    const timelineEnd = document.getElementById('timeline-end');
    const timelineBadge = document.getElementById('timeline-badge');
    const timelineLiveButton = document.getElementById('timelineLiveButton');
    const basinSelector = document.getElementById('basinSelector');
    const basinSelectorInMenu = document.getElementById('basinSelectorInMenu');
    const monthSelector = document.getElementById('monthSelector');
    const togglePressureButton = document.getElementById('togglePressureButton');
    const toggleWindRadiiButton = document.getElementById('toggleWindRadiiButton');
    const togglePathButton = document.getElementById('togglePathButton');
    const toggleRouteButton = document.getElementById('toggleRouteButton');
    const clearRouteButton = document.getElementById('clearRouteButton');
    const routeHint = document.getElementById('route-hint');
    const copyTrackButton = document.getElementById('copy-track-button');
    const downloadTrackButton = document.getElementById('download-track-button');
    const exportTrackImageButton = document.getElementById('export-track-image');
    const deleteTrackButton = document.getElementById('delete-track-button');
    const bestTrackContainer = document.getElementById('best-track-container');
    const bestTrackData = document.getElementById('best-track-data');
    const mapContainer = d3.select('#map-container');
    const chartContainer = d3.select('#intensity-chart-container');
    const forecastContainer = document.getElementById('intensity-chart-section');
    const tooltip = d3.select('body').append('div').attr('class', 'tooltip');

    const settingsButton = document.getElementById('settingsButton');
    const settingsMenu = document.getElementById('settingsMenu');
    const windUnitSelect = document.getElementById('windUnitSelect');
    const subtropicalHighSelect = document.getElementById('subtropicalHighSelect');
    const subtropicalHighHint = document.getElementById('subtropicalHighHint');
    const forceUAToggle = document.getElementById('forceUAToggle');
    const zoomInButton = document.getElementById('zoomInButton');
    const zoomOutButton = document.getElementById('zoomOutButton');
    const zoomResetButton = document.getElementById('zoomResetButton');
    const zoomLevelLabel = document.getElementById('zoomLevel');

    // 设置项定义：滑杆 id、数值显示 id、状态字段、默认值、显示格式
    // 初始风力的显示跟随风速单位：默认 kt/bft 时只显示级数，选 m/s 等才附换算值
    const formatInitWind = v => {
        const showConversion = state.windUnit !== 'bft' && state.windUnit !== 'kt';
        return showConversion ? `${v} bft · ${formatWind(beaufortToKnots(v), state.windUnit)}` : `${v} bft`;
    };

    const SLIDER_SETTINGS = [
        { id: 'westerlyLatSlider', valueId: 'westerlyLatValue', key: 'westerlyLat', defaultValue: 0, format: v => (v === 0 ? '0°（关闭）' : `${v}°`), physics: true },
        { id: 'sstSlider', valueId: 'sstValue', key: 'sstC', defaultValue: 28, format: v => `${v.toFixed(1)}°C`, physics: true },
        { id: 'shearSlider', valueId: 'shearValue', key: 'shearKt', defaultValue: 10, format: v => `${v} kt`, physics: true },
        { id: 'initWindMinSlider', valueId: 'initWindMinValue', key: 'initWindMinBft', defaultValue: 7, format: formatInitWind, physics: true },
        { id: 'initWindMaxSlider', valueId: 'initWindMaxValue', key: 'initWindMaxBft', defaultValue: 8, format: formatInitWind, physics: true },
        { id: 'iconSizeSlider', valueId: 'iconSizeValue', key: 'iconSize', defaultValue: 50, format: v => `${v}`, physics: false },
        { id: 'stepSpeedSlider', valueId: 'stepSpeedValue', key: 'playbackRate', defaultValue: 1, format: v => `${v.toFixed(1)}×`, physics: false },
        // 移动速度（m/s）：气旋在大地上的实际移速，换算成节后驱动每一步的位移
        { id: 'moveSpeedSlider', valueId: 'moveSpeedValue', key: 'moveSpeedMs', defaultValue: 6.2, format: v => `${v.toFixed(1)} m/s · ${(v * 1.94384).toFixed(0)} kt`, physics: false }
    ];

    const state = {
        simulationInterval: null,
        lastStepAt: 0,
        isPaused: false,
        cyclone: {},
        pressureSystems: [],
        frontalZone: {},
        pathForecasts: [],
        currentMonth: 7,
        world: null,
        showPressureField: false,
        showPathForecast: false,
        showWindRadii: false,
        westerlyLat: 0,       // 西风带纬度（0 = 不施加额外西风引导）
        sstC: 28,             // 热带洋面平均温度（°C，-25 ~ 200）
        shearKt: 10,          // 平均垂直风切变（kt）
        initWindMinBft: 7,    // 初始风力最小值（蒲福风级）
        initWindMaxBft: 8,    // 初始风力最大值（蒲福风级）
        iconSize: 50,         // 气旋图标大小
        playbackRate: 1,      // 播放倍速：1× 时每 600 ms 推进一个 3 小时步长
        moveSpeedMs: 6.2,     // 气旋移动速度（m/s，0.1 ~ 25），约 12 kt
        stepAccum: 0,         // 播放倍速的累积时钟（ms）
        timelineIndex: null,  // 时间线回看位置（null = 实时跟随）
        windUnit: 'kt',       // 风速显示单位：kt | ms | kmh | mph | bft
        forceDesktopUA: false, // 是否强制以桌面浏览器身份运行（见 applyForceDesktopUA）
        subtropicalHighChoice: 'random', // 副高状态选择：'random' 或某个状态 id
        subtropicalHigh: null,           // 当前解析出的副高描述（同时用于绘制与物理）
        subtropicalHighLastId: null,     // 上一次抽到的状态，避免随机时连续重复
        customRoute: [],      // 自定义路线 [[lon, lat], ...]
        routeMode: false,
        camera: { k: 1, x: 0, y: 0 },  // 相机：screen = k * p + (x, y)
        followAnchor: null,   // 用户手动平移/缩放后冻结的跟随锚点（null = 继续自动跟随气旋）
        finalAnchor: null     // 模拟结束后的取景中心
    };

    let mapSvg = null;
    let mapProjection = null;
    let zoomBehavior = null;

    // 各洋区在地图上的默认中心（无活跃气旋时作为取景中心）
    const BASIN_CENTERS = {
        WPAC: [135, 18], EPAC: [230, 15], NATL: [310, 20], NIO: [80, 15],
        SHEM: [170, -15], SIO: [85, -15], SATL: [-20, -15]
    };

    /**
     * [新增] 各海域地图的可视范围（经度）。
     * 底图只在这个窗口内显示，窗口外渐隐到背景色 —— 否则选了西北太平洋，
     * 日界线以东还画着东北太平洋与美洲，看起来像"半个地球都是这片海域"。
     * 东界就是与相邻海域的分界线（WPAC/EPAC 在 180°，EPAC/NATL 在 75°W…），
     * 地图上会画一条虚线并标注。
     */
    const BASIN_MAP_WINDOWS = {
        WPAC: { lonMin: 85, lonMax: 180 },      // 东界 180°：与东北太平洋分界
        EPAC: { lonMin: 180, lonMax: 285 },     // 东界 75°W：与北大西洋分界
        NATL: { lonMin: 285, lonMax: 380 },     // 东界 20°E
        NIO: { lonMin: 30, lonMax: 100 },       // 东界 100°E：与西北太平洋分界
        SHEM: { lonMin: 135, lonMax: 290 },     // 东界 70°W：南美西岸
        SIO: { lonMin: 20, lonMax: 135 },       // 东界 135°E：澳大利亚
        SATL: { lonMin: -60, lonMax: 20 }       // 东界 20°E：非洲西岸
    };

    function currentBasinWindow() {
        return BASIN_MAP_WINDOWS[basinSelector.value] || null;
    }

    // --- 画布 / 相机 ---

    function setupCanvases() {
        mapContainer.select('svg').remove();
        mapSvg = mapContainer.insert('svg', ':first-child')
            .attr('width', '100%')
            .attr('height', '100%')
            .attr('class', 'map-svg');

        const { width, height } = mapContainer.node().getBoundingClientRect();
        // 投影固定：不做 center/fitExtent，跟随与缩放全部交给分组变换，底图因此可以缓存
        mapProjection = d3.geoEquirectangular()
            .scale(Math.max(1, height / (20 * Math.PI / 180)))
            .center([0, 0])
            .translate([0, 0]);

        mapSvg.call(zoomBehavior);
        // 双击已被用于删除路线点，这里关掉 d3 默认的双击放大
        mapSvg.on('dblclick.zoom', null);
        syncZoomTransform();
    }

    function syncZoomTransform() {
        if (!mapSvg || !zoomBehavior) return;
        const t = d3.zoomIdentity.translate(state.camera.x, state.camera.y).scale(state.camera.k);
        mapSvg.call(zoomBehavior.transform, t);
    }

    function resetCamera(keepFinalAnchor = false) {
        state.camera = { k: 1, x: 0, y: 0 };
        state.followAnchor = null;
        if (!keepFinalAnchor) state.finalAnchor = null;
        syncZoomTransform();
        updateZoomLabel();
    }

    function updateZoomLabel() {
        if (!zoomLevelLabel) return;
        const k = state.camera.k;
        // 缩到 1× 以下时用两位小数，否则 0.15× 会显示成 0.1×，看不出变化
        zoomLevelLabel.textContent = `${k >= 1 ? k.toFixed(1) : k.toFixed(2)}×`;
    }

    function zoomBy(factor) {
        if (!mapSvg || !zoomBehavior) return;
        mapSvg.transition().duration(180).call(zoomBehavior.scaleBy, factor);
    }

    function anchorPoint() {
        const c = displayCyclone();
        if (c && c.status === 'active' && Number.isFinite(c.lon)) {
            return [c.lon, c.lat];
        }
        if (state.finalAnchor) return state.finalAnchor;
        const center = BASIN_CENTERS[basinSelector.value] || BASIN_CENTERS.WPAC;
        return [((center[0] + 540) % 360) - 180, center[1]];
    }

    function centerOnBasin(resetZoom = true) {
        if (!mapProjection) return;
        const center = BASIN_CENTERS[basinSelector.value] || BASIN_CENTERS.WPAC;
        // [新增] 洋区总览时把取景中心稍微推向副高：橙色区域是这一屏的重要信息，
        // 不能因为高压主体在生成区以北/以东就完全落在画面外。
        let anchorLon = center[0];
        let anchorLat = center[1];
        if (state.subtropicalHigh && state.subtropicalHigh.high) {
            const high = state.subtropicalHigh.high;
            let dLon = high.lon - center[0];
            while (dLon > 180) dLon -= 360;
            while (dLon < -180) dLon += 360;
            anchorLon = center[0] + dLon * 0.65;
            anchorLat = center[1] + (high.lat - center[1]) * 0.45;
        }
        state.finalAnchor = [((anchorLon + 540) % 360) - 180, anchorLat];
        if (resetZoom) {
            // [修改] 洋区总览按"装得下 588 线"取景：视野约 115°，副高（约 60° 宽）占一半屏幅，
            // 既不会有半块橙色被裁在地图外，也能看出它和生成海域的相对位置关系
            const { width, height } = mapContainer.node().getBoundingClientRect();
            const k = 0.29;
            state.camera = { k, x: width / 2 * (1 - k), y: height / 2 * (1 - k) };
            state.followAnchor = null;
            syncZoomTransform();
            updateZoomLabel();
        }
        scheduleRender();
    }

    /** 模拟结束后把整条路径框进视口（替代原先直接改投影的 fitExtent） */
    function fitTrackCamera() {
        if (!mapProjection || !state.cyclone.track || state.cyclone.track.length < 2) return;
        const { width, height } = mapContainer.node().getBoundingClientRect();
        const xs = [];
        const ys = [];
        const lons = [];
        // 逐点增量展开经度：只比较相邻两点的原始经度，避免跨日界时累计出错
        let offset = 0;
        let prevRaw = state.cyclone.track[0][0];
        state.cyclone.track.forEach(point => {
            const raw = point[0];
            const delta = raw - prevRaw;
            if (delta > 180) offset -= 360;
            else if (delta < -180) offset += 360;
            prevRaw = raw;

            const lon = raw + offset;
            lons.push(lon);
            const projected = mapProjection([lon, point[1]]);
            if (projected && Number.isFinite(projected[0])) {
                xs.push(projected[0]);
                ys.push(projected[1]);
            }
        });
        if (!xs.length) return;

        const boxW = Math.max(1, Math.max(...xs) - Math.min(...xs));
        const boxH = Math.max(1, Math.max(...ys) - Math.min(...ys));
        // 上限 4：路径很短时留出足够地理背景，避免"只见海不见陆"；下限与缩放范围一致
        // 留白 110 px（原 90）避免路径恰好贴边被裁掉一两个像素
        const k = Math.max(0.1, Math.min(4, Math.min((width - 110) / boxW, (height - 110) / boxH)));

        // [修复] 只设 k 会把画面按投影原点(0,0)放大，路径被推出视口；
        // 这里补上与 k 配套的平移，使缩放围绕视口中心进行：screen = k·p + t
        state.camera = { k, x: width / 2 * (1 - k), y: height / 2 * (1 - k) };
        state.followAnchor = null;
        state.finalAnchor = [
            normalizeLongitude(lons.reduce((a, b) => a + b, 0) / lons.length),
            state.cyclone.track.reduce((a, p) => a + p[1], 0) / state.cyclone.track.length
        ];
        syncZoomTransform();
        updateZoomLabel();
    }

    // --- 渲染调度（requestAnimationFrame 合帧，避免连续操作时重复重绘）---

    let renderScheduled = false;

    function scheduleRender() {
        if (renderScheduled) return;
        renderScheduled = true;
        requestAnimationFrame(() => {
            renderScheduled = false;
            renderNow();
        });
    }

    /**
     * 当前应显示的气压场（海平面气压，气候态 + 台风单体）。
     *
     * 关键点：**空态也返回一份场**。旧版只有在模拟进行中才有等压线，
     * 点"显示气压场"没反应；现在还没生成气旋时也能看当月的大尺度形势。
     *
     * 缓存键包含月份 / 海域 / 副高设定 / 台风位置与强度，
     * 台风每走一步就换一份（13 个高斯单体，开销可以忽略），
     * 而静止时（拖动缩放、开合面板）不会重复计算。
     */
    let pressureFieldCache = { key: '', field: null };

    function currentPressureField() {
        const month = state.currentMonth || parseInt(monthSelector.value, 10) || 7;
        const basin = basinSelector.value || 'WPAC';
        const high = state.subtropicalHigh;
        const highKey = high && high.high
            ? `${high.id}|${Number(high.high.lon).toFixed(1)}|${Number(high.high.lat).toFixed(1)}|${Number(high.high.sigmaX).toFixed(0)}|${Number(high.high.strength).toFixed(0)}`
            : 'none';
        const shown = state.cyclone && state.cyclone.status !== 'cleared' ? displayCyclone() : null;
        const hasVortex = shown && Number.isFinite(shown.lon) && Number.isFinite(shown.lat)
            && Number.isFinite(shown.intensity) && shown.intensity >= 20;
        const vortexKey = hasVortex
            ? `${shown.lon.toFixed(2)},${shown.lat.toFixed(2)},${Math.round(shown.intensity)},${Math.round(shown.circulationSize || 300)}`
            : 'idle';
        const key = `${month}|${basin}|${highKey}|${vortexKey}`;
        if (pressureFieldCache.key !== key) {
            pressureFieldCache = {
                key,
                field: buildPressureField({ month, high, cyclone: hasVortex ? shown : null })
            };
        }
        return pressureFieldCache.field;
    }

    // 传给 drawMap 的选项（含自定义路线与其编辑回调）
    function mapOptions() {
        return {
            iconSize: state.iconSize,
            camera: state.camera,
            windUnit: state.windUnit,
            subtropicalHigh: state.subtropicalHigh,
            basinWindow: currentBasinWindow(),
            showPressureField: state.showPressureField,
            // [新增] 气压场对象：空态也构建，所以"不模拟时显示气压场"才成立
            pressureField: state.showPressureField ? currentPressureField() : null,
            // 悬停提示里的等级名要按海域标准给（台风 / 飓风 / 气旋风暴 …）
            basin: basinSelector.value || 'WPAC',
            // 用户一旦手动平移/缩放，就锁定当时的锚点，避免"跟随气旋"把用户拖走的视野又拉回来
            anchor: state.followAnchor || anchorPoint(),
            route: state.customRoute,
            routeEditable: state.routeMode,
            onRouteClick: (coord) => {
                // [修复] 副高阻挡打点：台风沿副高外围走，副高 588 线内部盛行下沉气流、
                // 对流无法维持（中央气象台），航点不允许设进副高里。
                const inside = isInsideSubtropicalHigh(coord[0], coord[1]);
                if (inside) {
                    flashRouteHint('该点位于副热带高压内部 —— 那里盛行下沉气流，台风进不去，不能在此打点');
                    return;
                }
                // [修复] 两端打点、连线横穿副高：台风沿直线走照样从中间穿过。
                // 新航点必须与上一航点的连线都绕开副高，否则拒绝。
                const prev = state.customRoute[state.customRoute.length - 1];
                if (prev && routeSegmentCrossesHigh(prev, coord)) {
                    flashRouteHint('这一段路线会横穿副热带高压 —— 台风过不去，请在副高外围（南侧或西侧）绕行打点');
                    return;
                }
                state.customRoute.push(coord);
                updateRouteUI();
                scheduleRender();
            },
            // 拖动过程中视图层已就地更新几何，这里只同步数据，不触发整图重绘
            onRouteDrag: (index, coord) => {
                if (index >= 0 && index < state.customRoute.length) {
                    // 拖进副高、或拖动后相邻线段会横穿副高，同样拒绝：
                    // 保持原坐标，松手后整图重绘会把圆点弹回原位
                    const neighbors = [state.customRoute[index - 1], state.customRoute[index + 1]]
                        .filter(Boolean);
                    const blocked = isInsideSubtropicalHigh(coord[0], coord[1])
                        || neighbors.some(nb => routeSegmentCrossesHigh(nb, coord));
                    if (!blocked) {
                        state.customRoute[index] = coord;
                    }
                }
            },
            onRouteDragEnd: () => {
                updateRouteUI();
                // 拖动被拒绝（拖进副高）时状态仍留在原位，这里强制重绘把圆点弹回
                scheduleRender();
            },
            onRouteRemove: (index) => {
                if (index >= 0 && index < state.customRoute.length) {
                    state.customRoute.splice(index, 1);
                    updateRouteUI();
                    scheduleRender();
                }
            }
        };
    }

    function renderNow() {
        if (!state.world || !mapSvg) return;
        const options = mapOptions();
        const previewing = state.timelineIndex !== null;
        const cyclone = displayCyclone();
        const finished = !previewing && state.cyclone.status && state.cyclone.status !== 'active'
            && state.cyclone.track && state.cyclone.track.length > 1;
        if (finished) {
            drawFinalPath(mapSvg, mapProjection, state.cyclone, state.world, tooltip, options);
        } else {
            drawMap(mapSvg, mapProjection, state.world, cyclone, previewing ? [] : state.pathForecasts, state.pressureSystems,
                state.showPressureField, previewing ? false : state.showPathForecast, state.showWindRadii, options);
        }
    }

    // --- 时间线（回看历史时刻）---
    let timelineDragging = false;

    function updateTimelineUI() {
        const track = state.cyclone.track || [];
        const maxIndex = Math.max(0, track.length - 1);
        const isLive = state.timelineIndex === null;
        const index = isLive ? maxIndex : Math.max(0, Math.min(maxIndex, state.timelineIndex));

        timelineStart.textContent = 'T+0h';
        timelineEnd.textContent = `T+${maxIndex * 3}h`;
        timelineSlider.max = String(maxIndex);
        if (!timelineDragging) timelineSlider.value = String(index);
        const ratio = maxIndex > 0 ? index / maxIndex : 0;
        timelineSlider.style.setProperty('--p', `${(ratio * 100).toFixed(2)}%`);

        timelineBadge.textContent = isLive
            ? (state.cyclone.status === 'active' ? '实时跟随' : '模拟结束 · 可拖动回看')
            : `回看 T+${index * 3}h`;
        timelineBadge.className = isLive ? 'text-xs text-gray-400 font-mono' : 'text-xs text-cyan-400 font-mono';
        timelineLiveButton.disabled = isLive;
        timelineLiveButton.style.opacity = isLive ? '0.35' : '1';
        timelineBar.classList.toggle('hidden', track.length < 2);
    }

    // 回看时先暂停（否则时间轴一边增长一边被拖动，读数会打架）
    function pauseForTimeline() {
        if (state.cyclone.status !== 'active' || state.isPaused) return;
        clearInterval(state.simulationInterval);
        state.simulationInterval = null;
        state.isPaused = true;
        pauseButton.textContent = '继续';
    }

    function seekTimeline(index) {
        const track = state.cyclone.track || [];
        const maxIndex = Math.max(0, track.length - 1);
        const i = Math.max(0, Math.min(maxIndex, Math.round(index)));
        if (i >= maxIndex) {
            state.timelineIndex = null;   // 拖到最右端 = 回到实时
        } else {
            pauseForTimeline();
            state.timelineIndex = i;
        }
        // 结束后信息框本来是隐藏的，回看历史时刻要把它显示出来（否则看不到 T+xxh）
        const infoBox = document.getElementById('map-info-box');
        if (state.timelineIndex !== null) infoBox.classList.remove('hidden');
        else if (state.cyclone.status !== 'active') infoBox.classList.add('hidden');

        renderNow();
        updateInfoPanel();
        updateMapInfoBox();
        updateTimelineUI();
    }

    function goLive() {
        state.timelineIndex = null;
        const infoBox = document.getElementById('map-info-box');
        if (state.cyclone.status !== 'active') infoBox.classList.add('hidden');
        renderNow();
        updateInfoPanel();
        updateMapInfoBox();
        updateTimelineUI();
    }

    /**
     * [新增] 判断坐标是否落在当前副高 588 线内部。
     * inside = exp(-q/2)：橙色轮廓（含外鼓）最多到 q≈1.134，硬约束把气旋挡在 q≈1.156 以外；
     * 这里用 0.56（≈ q 1.159）作阈值，保证"能打点的地方一定到得了"，
     * 不会出现打得上、气旋却被硬约束推开的矛盾。
     */
    function isInsideSubtropicalHigh(lon, lat) {
        if (!state.subtropicalHigh || !state.subtropicalHigh.high) return false;
        return getHighBarrier(state.subtropicalHigh, lon, lat).inside >= 0.56;
    }

    /**
     * [新增] 判断两点之间的线段是否穿过副高内部。
     * 只拦单点不够：两端点都在副高外、连线却横穿副高时（"从两端打点"），
     * 台风沿直线走照样从中间穿过。沿折线采样（经度差归一化到 ±180），
     * 任何采样点落入 588 线内即判定穿过；步长取 1°，保证不出细缝。
     */
    function routeSegmentCrossesHigh(a, b) {
        if (!state.subtropicalHigh || !state.subtropicalHigh.high) return false;
        if (!a || !b) return false;
        let dLon = b[0] - a[0];
        while (dLon > 180) dLon -= 360;
        while (dLon < -180) dLon += 360;
        const distDeg = Math.hypot(dLon, b[1] - a[1]);
        const steps = Math.max(2, Math.ceil(distDeg / 1));
        for (let i = 1; i < steps; i++) {
            const t = i / steps;
            if (isInsideSubtropicalHigh(a[0] + dLon * t, a[1] + (b[1] - a[1]) * t)) return true;
        }
        return false;
    }

    const ROUTE_HINT_DEFAULT = routeHint ? routeHint.textContent : '';
    let routeHintTimer = null;
    /** 临时改写路线提示条：拒绝打点时给出原因，3 秒后恢复 */
    function flashRouteHint(msg) {
        if (!routeHint) return;
        routeHint.textContent = msg;
        routeHint.classList.remove('hidden');
        routeHint.classList.add('route-hint-alert');
        clearTimeout(routeHintTimer);
        routeHintTimer = setTimeout(() => {
            routeHint.textContent = ROUTE_HINT_DEFAULT;
            routeHint.classList.remove('route-hint-alert');
            updateRouteUI();
        }, 3000);
    }

    function updateRouteUI() {
        const hasRoute = state.customRoute.length > 0;
        clearRouteButton.classList.toggle('hidden', !hasRoute);
        routeHint.classList.toggle('hidden', !state.routeMode);
        toggleRouteButton.classList.toggle('active', state.routeMode);
        toggleRouteButton.textContent = state.routeMode ? '结束绘制路线' : '自定义路线';
        if (mapContainer.node()) {
            mapContainer.node().classList.toggle('route-editing', state.routeMode);
        }
    }

    // --- 缩放交互 ---
    // [修改] 缩放范围改为 0.1×～4×：0.1× 约为"一屏装下整个世界"的全球视图，4× 足够看清单个风圈。
    zoomBehavior = d3.zoom()
        .scaleExtent([0.1, 4])
        .on('zoom', (event) => {
            // 只有真实鼠标/触摸手势才接管视野；按钮与程序化 transform 保持自动跟随
            if (event.sourceEvent && !state.followAnchor) {
                const a = anchorPoint();
                state.followAnchor = [a[0], a[1]];
            }
            state.camera = { k: event.transform.k, x: event.transform.x, y: event.transform.y };
            updateZoomLabel();
            scheduleRender();
        });

    Promise.resolve(worldTopology).then(data => {
        state.world = topojson.feature(data, data.objects.countries);
        setupCanvases();
        // populate → refresh（解析副高）→ centerOnBasin 会用到副高位置，顺序不能反
        populateSubtropicalHighOptions();
        syncBasinSelectors(basinSelector);
        updateRouteUI();
        scheduleRender();
    });

    // --- 辅助函数 ---

    // ATCF 的状态码本身也是分海域的：北大西洋/东北太平洋达到 64 kt 记 HU（飓风），
    // 西北太平洋记 TY，只有西北太平洋才有 ST（超强台风）。南半球统一记 TC。
    function getAtcfTypeCode(windKts, isExtratropical, isSubtropical, basin = 'WPAC', isRemnant = false) {
        // 残余低压在 ATCF 里记 LO（low），不再当作热带低压
        if (isRemnant) return 'LO';
        if (isSubtropical) return windKts < 34 ? 'SD' : 'SS';
        if (isExtratropical) return 'EX';
        const southern = ['SHEM', 'SIO', 'SATL'].includes(basin);
        const hurricane = ['NATL', 'EPAC', 'SATL'].includes(basin);
        if (southern) {
            if (windKts >= 64) return 'TC';
            if (windKts >= 34) return 'TS';
            if (windKts >= 24) return 'TD';
            if (windKts > 0) return 'DB';
            return 'LO';
        }
        if (hurricane) {
            if (windKts >= 64) return 'HU';
            if (windKts >= 34) return 'TS';
            if (windKts >= 24) return 'TD';
            if (windKts > 0) return 'DB';
            return 'LO';
        }
        if (windKts >= 130) return 'ST';
        if (windKts >= 64) return 'TY';
        if (windKts >= 34) return 'TS';
        if (windKts >= 24) return 'TD';
        if (windKts > 0) return 'DB';
        return 'LO';
    }

    function formatBestTrack(track, cycloneInfo) {
        const basinMap = { WPAC: 'WP', EPAC: 'EP', NATL: 'AL', NIO: 'IO', SHEM: 'SH', SIO: 'SH', SATL: 'SL' };
        const basin = basinMap[cycloneInfo.basin] || 'WP';
        const cycloneNum = '01';
        const startDate = new Date(Date.UTC(cycloneInfo.year, cycloneInfo.month - 1, 1));

        return track.map((point, index) => {
            const currentDate = new Date(startDate);
            currentDate.setUTCHours(currentDate.getUTCHours() + index * 3);

            const dateString = `${currentDate.getUTCFullYear()}${String(currentDate.getUTCMonth() + 1).padStart(2, '0')}${String(currentDate.getUTCDate()).padStart(2, '0')}${String(currentDate.getUTCHours()).padStart(2, '0')}`;
            // [修复] 原实现纬度固定拼 N、经度只处理 >180，南半球/西经会输出 "-20N""-50E"
            const lat = `${Math.round(Math.abs(point[1]) * 10)}${point[1] >= 0 ? 'N' : 'S'}`;
            const lon = `${Math.round(Math.abs(point[0]) * 10)}${point[0] >= 0 ? 'E' : 'W'}`;
            const vmax = Math.round(point[2]);
            const circulationSize = point[5];
            const isSubtropical = point[6];
            const isRemnant = point.length > 7 ? !!point[7] : false;
            const mslp = Math.round(windToPressure(vmax, circulationSize));
            const type = getAtcfTypeCode(vmax, point[4], isSubtropical, cycloneInfo.basin, isRemnant);

            return [
                basin.padEnd(2, ' '), cycloneNum.padStart(3, ' '), ` ${dateString}`, ' 00', ' BEST', '   0',
                lat.padStart(6, ' '), lon.padStart(7, ' '), String(vmax).padStart(4, ' '),
                String(mslp).padStart(5, ' '), ` ${type}`,
            ].join(',');
        }).join('\n');
    }

    // --- UI 更新 ---

    // --- 时间线回看 ---
    // 拖动时间线时用历史轨迹里的点构造"快照气旋"交给渲染与信息面板，
    // 真实状态（state.cyclone）完全不动，松手后滑到最右端即可回到实时。
    function timelineSnapshot(index) {
        const c = state.cyclone;
        const track = c.track || [];
        if (track.length < 2) return c;
        const i = Math.max(0, Math.min(track.length - 1, Math.round(index)));
        const [lon, lat, intensity, isT, isE, circulation, isS] = track[i];
        const isRem = !!track[i][7];
        let direction = c.direction || 0;
        let speed = 0;
        if (i > 0) {
            const prev = track[i - 1];
            const dLat = lat - prev[1];
            const dLon = normalizeLongitude(lon - prev[0]);
            const cosLat = Math.cos(lat * Math.PI / 180);
            const distKm = Math.hypot(dLat * 111, dLon * 111 * cosLat);
            speed = distKm / 3 / 1.852;    // 3 小时一步，km → kt
            direction = (Math.atan2(dLon * cosLat, dLat) * 180 / Math.PI + 360) % 360;
        }
        return {
            ...c,
            lon, lat, intensity,
            isTransitioning: !!isT,
            isExtratropical: !!isE,
            isSubtropical: !!isS,
            isRemnant: isRem,
            circulationSize: circulation || c.circulationSize,
            age: i * 3,
            direction,
            speed,
            status: 'active',                // 让渲染层按"活跃气旋"画圆点与风圈
            track: track.slice(0, i + 1)     // 历史路径只画到回看时刻
        };
    }

    /** 当前用于显示的气旋：回看时是历史快照，否则是实时状态 */
    function displayCyclone() {
        if (state.timelineIndex === null) return state.cyclone;
        if (!state.cyclone.track || state.cyclone.track.length < 2) return state.cyclone;
        return timelineSnapshot(state.timelineIndex);
    }

    function syncStatusText() {
        const el = document.getElementById('status');
        const c = state.cyclone;
        if (!c || !c.status) return;
        // 轨迹被清空（删除途经线 / 切换海域）后不该继续显示"模拟结束"
        if (c.status === 'cleared') { el.textContent = ''; return; }

        if (state.timelineIndex !== null && c.track && c.track.length > 1) {
            el.textContent = `回看 T+${state.timelineIndex * 3}h${c.status === 'active' ? '' : ' · 已结束'}`;
            return;
        }
        if (c.status !== 'active') {
            el.textContent = '模拟结束';
            return;
        }
        if (state.isPaused) {
            el.textContent = '模拟已暂停';
            return;
        }
        let text = '模拟进行中...';
        if (state.customRoute.length > 1) {
            if (c.routeDone) {
                text += ' · 路线完成';
            } else {
                const total = state.customRoute.length - 1;
                const next = Number.isFinite(c.routeIndex) ? c.routeIndex : 1;
                const done = Math.max(0, Math.min(total, next - 1));
                text += ` · 路线 ${done}/${total}`;
            }
        }
        el.textContent = text;
    }

    function updateInfoPanel() {
        const c = displayCyclone();
        const basin = basinSelector.value || 'WPAC';
        const cat = getCategory(c.intensity, basin, {
            isTransitioning: c.isTransitioning,
            isExtratropical: c.isExtratropical,
            isSubtropical: c.isSubtropical,
            // 回看时用快照里记录的状态，避免整条历史都被标成"残余低压"
            isRemnant: !!c.isRemnant
        });
        syncStatusText();
        document.getElementById('simulationTime').textContent = `模拟时间: T+${c.age} 小时`;
        document.getElementById('latitude').textContent = formatLat(c.lat);
        document.getElementById('longitude').textContent = formatLon(c.lon);
        document.getElementById('intensity').textContent = formatWind(c.intensity, state.windUnit);
        document.getElementById('pressure').textContent = `${windToPressure(c.intensity, c.circulationSize).toFixed(0)} hPa`;
        document.getElementById('category').textContent = cat.name;
        // 等级名在不同海域含义不同，把判定依据直接写在下面一行（拆两行，窄栏也不断字）
        // 残余低压已不属于任何强度档，这里改写成"停止编号 / 残余环流"，比硬套海域标准更清楚
        const label = c.isRemnant
            ? { head: '残余低压 · 停止编号', body: '中心仍是闭合低压，按引导流继续漂移' }
            : scaleLabel(basin);
        const headEl = document.getElementById('category-standard-head');
        const bodyEl = document.getElementById('category-standard-body');
        if (headEl) {
            headEl.textContent = label.head;
            headEl.style.color = cat.color;
        }
        if (bodyEl) bodyEl.textContent = label.body;
        document.getElementById('ace').textContent = (state.cyclone.ace || 0).toFixed(2);
        document.getElementById('direction').textContent = `${directionToCompass(c.direction)}`;
        document.getElementById('speed').textContent = formatWind(c.speed, state.windUnit);
    }

    function updateMapInfoBox() {
        const c = displayCyclone();
        const basin = basinSelector.value || 'WPAC';
        const cat = getCategory(c.intensity, basin, {
            isTransitioning: c.isTransitioning,
            isExtratropical: c.isExtratropical,
            isSubtropical: c.isSubtropical,
            isRemnant: !!c.isRemnant
        });
        document.getElementById('map-info-time').textContent = `T+${c.age}h`;
        document.getElementById('map-info-intensity').textContent = `${cat.shortName} - ${formatWind(c.intensity, state.windUnit)}`;
        document.getElementById('map-info-movement').textContent = `${windToPressure(c.intensity, c.circulationSize).toFixed(0)}hPa ${directionToCompass(c.direction)} ${formatWind(c.speed, state.windUnit)}`;
    }

    /**
     * 只刷新与风速单位相关的数值，不碰状态文字。
     * （updateInfoPanel 会把 #status 重置成"模拟进行中"，单位随时可切，不能让它覆盖"模拟结束/已暂停"）
     */
    function refreshWindDisplays() {
        const c = displayCyclone();
        if (!Number.isFinite(c.intensity)) return;
        document.getElementById('intensity').textContent = formatWind(c.intensity, state.windUnit);
        document.getElementById('speed').textContent = formatWind(c.speed, state.windUnit);
        updateMapInfoBox();
    }

    // --- 设置项 ---

    // 定时器固定 50ms 一跳，用"累积时钟 × 播放倍速"决定这一跳该推进几步：
    // 1× = 每 600 ms 一个 3 小时步长，5× = 120 ms，0.1× = 6 s。
    // 拖动倍速滑杆立刻生效，不需要重建定时器；卡顿时最多一次补 8 步，避免"跳一大段"。
    const TICK_MS = 50;
    const BASE_STEP_MS = 600;

    function simulationTick() {
        const now = performance.now();
        const dt = state.lastStepAt ? Math.min(1200, now - state.lastStepAt) : BASE_STEP_MS;
        state.lastStepAt = now;
        const rate = Math.max(0.05, Math.min(8, Number(state.playbackRate) || 1));
        state.stepAccum += dt * rate;

        let guard = 0;
        while (state.stepAccum >= BASE_STEP_MS && guard++ < 8) {
            state.stepAccum -= BASE_STEP_MS;
            updateSimulation();
            if (!state.simulationInterval || state.cyclone.status !== 'active') {
                state.stepAccum = 0;
                break;
            }
        }
    }

    // 高回报率鼠标一帧会连发多次 input，这里合并到下一帧统一刷新，
    // 避免同一个动画帧里反复改文本/自定义属性造成重复布局与重绘。
    let sliderUiFrame = 0;
    const pendingSliderDisplay = new Set();

    function commitSliderDisplay(setting) {
        const slider = document.getElementById(setting.id);
        const value = parseFloat(slider.value);
        const min = parseFloat(slider.min);
        const max = parseFloat(slider.max);
        const ratio = (Number.isFinite(min) && Number.isFinite(max) && max > min)
            ? (value - min) / (max - min)
            : 0;
        // 供 CSS 绘制"已选进度"，让拖动时有连续的视觉反馈
        slider.style.setProperty('--p', `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(2)}%`);
        document.getElementById(setting.valueId).textContent = setting.format(value);
    }

    function setSliderDisplay(setting) {
        pendingSliderDisplay.add(setting);
        if (sliderUiFrame) return;
        sliderUiFrame = requestAnimationFrame(() => {
            sliderUiFrame = 0;
            pendingSliderDisplay.forEach(commitSliderDisplay);
            pendingSliderDisplay.clear();
        });
    }

    function applySliderSetting(setting) {
        const slider = document.getElementById(setting.id);
        let value = parseFloat(slider.value);
        if (!Number.isFinite(value)) return;
        if (setting.key === 'playbackRate' || setting.key === 'moveSpeedMs') value = Math.round(value * 10) / 10;
        state[setting.key] = value;

        // 初始风力上下限保持先后顺序
        if (setting.key === 'initWindMinBft' && value > state.initWindMaxBft) {
            state.initWindMaxBft = value;
            document.getElementById('initWindMaxSlider').value = value;
            setSliderDisplay(SLIDER_SETTINGS.find(s => s.key === 'initWindMaxBft'));
        }
        if (setting.key === 'initWindMaxBft' && value < state.initWindMinBft) {
            state.initWindMinBft = value;
            document.getElementById('initWindMinSlider').value = value;
            setSliderDisplay(SLIDER_SETTINGS.find(s => s.key === 'initWindMinBft'));
        }

        setSliderDisplay(setting);

        if (setting.key === 'iconSize') {
            // 图标大小只影响气旋圆点半径：直接改 r，避免为了一个半径重绘等压线等重图层
            const stormDot = document.querySelector('.layer-storm circle');
            if (stormDot) stormDot.setAttribute('r', Math.max(3, state.iconSize * 0.14));
            else scheduleRender();
        }
    }

    function resetSliderSetting(setting) {
        document.getElementById(setting.id).value = setting.defaultValue;
        applySliderSetting(setting);
    }

    // --- 各海域气候态（海温 / 垂直风切变）---

    /**
     * 设置面板里两行小字：把当前海域的气候态写出来，用户一眼能看出
     * "西北太平洋 28.9℃" 与 "南大西洋 25.2℃" 的差别从哪来。
     */
    function updateClimateHint() {
        const basin = basinSelector.value || 'WPAC';
        const climate = climateFor(basin);
        const sstEl = document.getElementById('sstClimateHint');
        const shearEl = document.getElementById('shearClimateHint');
        if (sstEl) {
            sstEl.textContent = `本海域气候态 ${climate.sstC.toFixed(1)}°C（${climate.season}）`;
            sstEl.title = climate.note;
        }
        if (shearEl) {
            // 前面是喂给模型的取值，括号里是文献实测值（两者在南大西洋刻意不同，说明见 title）
            const real = Number.isFinite(climate.realShearMs) ? `，实测约 ${climate.realShearMs} m/s` : '';
            shearEl.textContent = `本海域气候态 ${climate.shearKt} kt${real}`;
            shearEl.title = climate.note;
        }
        const resetBtn = document.getElementById('resetClimateBtn');
        if (resetBtn) resetBtn.title = climate.note;
    }

    /**
     * 把海温 / 切变滑杆切到当前海域的气候态。
     * 换海域时必须重设：南大西洋（25.2℃ / 26 kt）与西北太平洋（28.9℃ / 11 kt）
     * 沿用同一个数值，模拟会明显偏强或偏弱。手动调过的值不会跨海域保留。
     */
    function applyBasinClimate() {
        const climate = climateFor(basinSelector.value || 'WPAC');
        [['sstC', climate.sstC], ['shearKt', climate.shearKt]].forEach(([key, value]) => {
            const setting = SLIDER_SETTINGS.find(s => s.key === key);
            if (!setting) return;
            document.getElementById(setting.id).value = value;
            applySliderSetting(setting);
        });
        updateClimateHint();
    }

    // [修改] "路径可能性"设置已删除：内部固定为轻微扰动（8%）。
    // 保留一点点 AR(1) 漂移 + 方向抖动，只为避免轨迹像用尺子画出来一样笔直；
    // 副高状态才是决定路径形态的主因。
    const PATH_UNCERTAINTY = 0.08;

    // 物理参数已改为"模拟中随时可调"，不再有锁定逻辑（保留空实现以防旧调用点残留）
    function setPhysicsSlidersDisabled() { /* 参数永不锁定 */ }

    // --- 副热带高压 ---

    /** 按当前海域重建下拉选项；当前选择在新海域不存在时回到"随机" */
    function populateSubtropicalHighOptions() {
        if (!subtropicalHighSelect) return;
        const basin = basinSelector.value || 'WPAC';
        const list = getHighStates(basin);
        const keep = list.some(item => item.id === state.subtropicalHighChoice)
            ? state.subtropicalHighChoice
            : 'random';
        state.subtropicalHighChoice = keep;
        subtropicalHighSelect.innerHTML = '<option value="random">随机（按当前海域）</option>'
            + list.map(item => `<option value="${item.id}">${item.label}</option>`).join('');
        subtropicalHighSelect.value = keep;
    }

    function updateSubtropicalHighHint() {
        if (!subtropicalHighHint) return;
        const h = state.subtropicalHigh;
        if (!h) {
            subtropicalHighHint.textContent = '每次生成时按当前海域随机抽取一种副高形态。';
            return;
        }
        const prefix = h.isRandom ? '随机：' : '';
        // 用经纬度把 588 线的实际包络写出来：位置是不是"真实"的，用户能自己核对
        const fmtLon = v => {
            let x = ((v + 540) % 360) - 180;
            if (x === -180) x = 180;
            return `${Math.abs(x).toFixed(0)}°${x >= 0 ? 'E' : 'W'}`;
        };
        const fmtLat = v => `${Math.abs(v).toFixed(0)}°${v >= 0 ? 'N' : 'S'}`;
        let text = `${prefix}${h.label} — ${h.effect}`;
        if (h.envelope) {
            text += `\n588 线：${fmtLon(h.envelope.west)}–${fmtLon(h.envelope.east)}、`
                + `${fmtLat(h.envelope.south)}–${fmtLat(h.envelope.north)}`;
        }
        if (h.suppression >= 0.35) text += '\n该状态下气旋很难维持，模拟通常很短。';
        subtropicalHighHint.textContent = text;
        subtropicalHighHint.style.whiteSpace = 'pre-line';
        subtropicalHighHint.className = h.suppression >= 0.35
            ? 'text-xs text-amber-400/90 mt-2'
            : 'text-xs text-gray-500 mt-2';
        subtropicalHighHint.style.fontSize = '11px';
        subtropicalHighHint.style.lineHeight = '1.35';
    }

    /**
     * 解析当前副高并同步到气压场。
     * reroll=true 时强制重新抽取（"生成新气旋"用），否则按当前选择解析；
     * 模拟进行中切换状态会直接改写高压单体，轨迹随之改变。
     */
    function refreshSubtropicalHigh({ reroll = false } = {}) {
        const basin = basinSelector.value || 'WPAC';
        const month = parseInt(monthSelector.value, 10) || state.currentMonth;
        // [新增] 空态下切月份也要让气压场跟着换季：之前的 currentMonth 只在开始模拟时更新
        if (state.cyclone.status !== 'active') state.currentMonth = month;
        const lastId = state.subtropicalHigh ? state.subtropicalHigh.id : state.subtropicalHighLastId;
        state.subtropicalHigh = resolveSubtropicalHigh(basin, state.subtropicalHighChoice, month, reroll ? lastId : null);
        if (state.pressureSystems && state.pressureSystems.length) {
            applySubtropicalHigh(state.pressureSystems, state.subtropicalHigh);
        }
        updateSubtropicalHighHint();
        scheduleRender();
    }

    // --- 核心模拟循环 ---

    function updateSimulation() {
        // 轨迹已被清空（删线/切海域）：不要再走"结束流程"，否则会把状态写回"模拟结束"
        if (state.cyclone.status === 'cleared') return;
        if (state.cyclone.status !== 'active') {
            finishSimulation();
            return;
        }

        state.pressureSystems = updatePressureSystems(state.pressureSystems);
        state.frontalZone = updateFrontalZone(state.pressureSystems, state.currentMonth, state.westerlyLat);
        state.cyclone = updateCycloneState(state.cyclone, state.pressureSystems, state.frontalZone, state.world,
            state.currentMonth, state.sstC, state.shearKt,
            {
                westerlyLat: state.westerlyLat,
                route: state.customRoute,
                uncertainty: PATH_UNCERTAINTY,
                moveSpeedMs: state.moveSpeedMs,
                subtropicalHigh: state.subtropicalHigh
            });

        scheduleRender();
        updateInfoPanel();
        updateMapInfoBox();
        updateTimelineUI();

        if (state.cyclone.age % 3 === 0 && state.cyclone.age > 0) {
            state.pathForecasts = generatePathForecasts(state.cyclone, state.pressureSystems,
                { uncertainty: PATH_UNCERTAINTY, subtropicalHigh: state.subtropicalHigh });
        }
    }

    // 统一的收尾：自然消散、用户点「结束模拟」都走这里，保证图表/Best Track/时间线一致
    function finishSimulation() {
        clearInterval(state.simulationInterval);
        state.simulationInterval = null;
        state.isPaused = false;
        state.stepAccum = 0;
        state.timelineIndex = null;

        // [修复] Best Track 是这条轨迹唯一能带走的数据，先落盘再渲染：
        // 后面任何一步渲染出问题，都不该让用户拿不到数据（历史上就出现过
        // 结束后面板始终隐藏、数据为空，但地图上轨迹明明还在的情况）。
        const cycloneInfo = {
            basin: basinSelector.value,
            month: state.currentMonth,
            year: new Date().getFullYear()
        };
        bestTrackData.value = formatBestTrack(state.cyclone.track, cycloneInfo);
        bestTrackContainer.classList.remove('hidden');
        copyTrackButton.textContent = '复制数据';

        document.getElementById('map-info-box').classList.add('hidden');
        pauseButton.disabled = true;
        pauseButton.textContent = '暂停';
        stopButton.disabled = true;
        monthSelector.disabled = false;
        basinSelector.disabled = false;
        basinSelectorInMenu.disabled = false;

        try {
            fitTrackCamera();
            renderNow();
            syncStatusText();
            updateTimelineUI();

            forecastContainer.classList.remove('hidden');
            setTimeout(() => {
                try {
                    drawHistoricalIntensityChart(chartContainer, state.cyclone.track, tooltip, state.windUnit, basinSelector.value || 'WPAC');
                } catch (err) {
                    console.error('强度回顾图绘制失败', err);
                }
            }, 0);
        } catch (err) {
            // 渲染链路出问题时，至少把状态文字与 Best Track 保住
            console.error('结束渲染失败', err);
            syncStatusText();
        }

        // [新增] 演示结束后自动清理自定义路线：轨迹、航点和"清除路线"按钮一并收掉，
        // 地图上只留下这条台风的完整生命史；想复用路线可以在结束前自行取消模拟。
        if (state.customRoute.length > 0) {
            state.customRoute = [];
            state.routeMode = false;
            updateRouteUI();
        }
    }

    function startSimulation() {
        if (state.simulationInterval) clearInterval(state.simulationInterval);
        state.isPaused = false;
        if (!state.world) return;

        document.getElementById('initial-message').classList.add('hidden');
        document.getElementById('simulation-output').classList.remove('hidden');
        forecastContainer.classList.add('hidden');
        document.getElementById('map-info-box').classList.remove('hidden');
        bestTrackContainer.classList.add('hidden');
        generateButton.textContent = '生成一个新气旋';
        pauseButton.disabled = false;
        pauseButton.textContent = '暂停';
        stopButton.disabled = false;

        const selectedBasin = basinSelector.value;
        state.currentMonth = parseInt(monthSelector.value, 10);
        // [新增] 本次模拟的副高：随机模式下重新抽取，让每个气旋面对不同的环流背景
        state.subtropicalHighLastId = state.subtropicalHigh ? state.subtropicalHigh.id : null;
        state.subtropicalHigh = resolveSubtropicalHigh(selectedBasin, state.subtropicalHighChoice,
            state.currentMonth, state.subtropicalHighLastId);
        updateSubtropicalHighHint();
        monthSelector.disabled = true;
        basinSelector.disabled = true;
        basinSelectorInMenu.disabled = true;
        // [修改] 不再锁定物理参数：模拟期间随时可调海温、切变、西风带、副高等
        settingsMenu.classList.add('hidden');

        // 新模拟：清空回看位置与倍速累积时钟
        state.timelineIndex = null;
        state.stepAccum = 0;
        timelineSlider.value = '0';

        resetCamera();

        // 有自定义路线时从路线起点生成，并按设定风力区间随机取初始强度
        const route = state.customRoute.map(point => [point[0], point[1]]);
        const startPoint = route.length > 0 ? route[0] : null;
        const minKt = beaufortToKnots(state.initWindMinBft);
        const maxKt = beaufortToKnots(state.initWindMaxBft);
        const lowKt = Math.min(minKt, maxKt);
        const highKt = Math.max(minKt, maxKt);
        const initIntensity = lowKt + Math.random() * (highKt - lowKt);

        state.cyclone = initializeCyclone(state.world, state.currentMonth, selectedBasin, state.sstC, state.shearKt, {
            startLat: startPoint ? startPoint[1] : null,
            startLon: startPoint ? startPoint[0] : null,
            initIntensity: initIntensity,
            subtropicalHigh: state.subtropicalHigh
        });
        state.cyclone.routeIndex = route.length > 1 ? 1 : 0;
        // 初始移速直接取设置值（m/s → kt），避免第一步先"缓慢加速"到目标
        state.cyclone.speed = Math.max(0.1, Number(state.moveSpeedMs) || 6.2) * 1.94384;

        state.cyclone.track.push([state.cyclone.lon, state.cyclone.lat, state.cyclone.intensity, false, false, state.cyclone.circulationSize, state.cyclone.isSubtropical]);
        state.pressureSystems = initializePressureSystems(state.cyclone, state.currentMonth, state.subtropicalHigh);
        state.frontalZone = updateFrontalZone(state.pressureSystems, state.currentMonth, state.westerlyLat);

        state.pathForecasts = generatePathForecasts(state.cyclone, state.pressureSystems,
            { uncertainty: PATH_UNCERTAINTY, subtropicalHigh: state.subtropicalHigh });

        renderNow();
        updateInfoPanel();
        updateMapInfoBox();
        updateTimelineUI();

        state.lastStepAt = 0;
        state.simulationInterval = setInterval(simulationTick, TICK_MS);
    }

    // [新增] 立即结束当前模拟：保留已有轨迹，直接进入结束态（图表 + Best Track + 可回看）
    function stopSimulation() {
        if (!state.cyclone || state.cyclone.status !== 'active') return;
        state.cyclone.status = 'stopped';
        finishSimulation();
    }

    function togglePause() {
        if (!state.cyclone.status || state.cyclone.status !== 'active') return;
        state.isPaused = !state.isPaused;
        if (state.isPaused) {
            clearInterval(state.simulationInterval);
            state.simulationInterval = null;
            pauseButton.textContent = '继续';
            syncStatusText();
        } else {
            // 从回看状态点"继续"= 回到实时，否则时间线会一直停在旧位置
            state.timelineIndex = null;
            state.lastStepAt = 0;
            state.stepAccum = 0;
            state.simulationInterval = setInterval(simulationTick, TICK_MS);
            pauseButton.textContent = '暂停';
            updateTimelineUI();
            syncStatusText();
        }
    }

    function downloadBestTrack() {
        const text = bestTrackData.value;
        if (!text) return;

        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        const basinMap = { WPAC: 'WP', EPAC: 'EP', NATL: 'AL', NIO: 'IO', SHEM: 'SH', SIO: 'SH', SATL: 'SL' };
        const basin = basinMap[basinSelector.value] || 'WP';
        const year = new Date().getFullYear();
        const month = String(state.currentMonth).padStart(2, '0');
        const firstLine = text.split('\n')[0];
        const cycloneNum = firstLine ? firstLine.split(',')[1].trim() : '01';
        const filename = `best_track_${basin}${cycloneNum}_${year}${month}.txt`;

        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    // --- 途经线：导出图片 / 删除 ---

    /** 导出时要内联的样式属性（地图的配色全写在 style.css 的类里，序列化后不会带过去） */
    const SVG_STYLE_PROPS = [
        'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
        'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity',
        'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing',
        'text-anchor', 'paint-order', 'vector-effect', 'filter'
    ];

    /**
     * 把实时 DOM 的计算样式逐条写进克隆节点，保证脱离页面 CSS 后仍是同样的画面。
     * scale > 1 时（按倍图栅格化）要把 non-scaling-stroke 的线宽/虚线一并放大，
     * 否则导出图里的线会比屏幕上细一半。
     */
    function inlineSvgStyles(source, target, scale = 1) {
        const srcNodes = [source, ...source.querySelectorAll('*')];
        const dstNodes = [target, ...target.querySelectorAll('*')];
        const count = Math.min(srcNodes.length, dstNodes.length);
        for (let i = 0; i < count; i++) {
            const computed = window.getComputedStyle(srcNodes[i]);
            const dst = dstNodes[i];
            const nonScaling = computed.getPropertyValue('vector-effect') === 'non-scaling-stroke';
            let style = '';
            SVG_STYLE_PROPS.forEach(prop => {
                let value = computed.getPropertyValue(prop);
                if (!value) return;
                // [重要] 不能跳过 'none'：SVG 里 fill:none 的闭合路径（副高轮廓、风圈）
                // 一旦丢掉这条声明，就会继承根节点的默认黑色填充，导出的图上直接糊成一块黑。
                if (nonScaling && scale !== 1) {
                    if (prop === 'stroke-width') {
                        const num = parseFloat(value);
                        if (Number.isFinite(num)) value = `${num * scale}px`;
                    } else if (prop === 'stroke-dasharray' && /\d/.test(value)) {
                        value = value.split(/[\s,]+/).filter(Boolean).map(part => {
                            const num = parseFloat(part);
                            return Number.isFinite(num) ? String(num * scale) : part;
                        }).join(' ');
                    }
                }
                style += `${prop}:${value};`;
            });
            if (style) dst.setAttribute('style', style);
        }
    }

    function svgNodeToImage(svgNode) {
        return new Promise((resolve, reject) => {
            const xml = new XMLSerializer().serializeToString(svgNode);
            const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('图片渲染失败'));
            img.src = url;
        });
    }

    let toastTimer = null;
    function showToast(message) {
        let toast = document.querySelector('.export-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.className = 'export-toast';
            document.body.appendChild(toast);
        }
        toast.textContent = message;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
    }

    function currentBasinName() {
        const option = basinSelector.options[basinSelector.selectedIndex];
        // 下拉项写作"西北太平洋"（设置面板里没有括号），去掉可能存在的括注
        return (option ? option.textContent : '西北太平洋').split('（')[0].trim();
    }

    /**
     * 把当前地图（含副高与整条轨迹）导出成一张 PNG。
     * SVG 里的配色来自外部样式表，直接序列化会变成一片黑，所以先把计算样式内联进克隆节点，
     * 再画到 canvas 上补上标题栏与图例 —— 导出的是可独立传播的图，而不是裸地图。
     */
    async function exportTrackImage() {
        if (!mapSvg || !state.cyclone || !state.cyclone.track || state.cyclone.track.length < 2) {
            showToast('还没有可导出的途经线');
            return;
        }
        const svgNode = mapSvg.node();
        const rect = mapContainer.node().getBoundingClientRect();
        const mapW = Math.round(rect.width);
        const mapH = Math.round(rect.height);
        if (mapW < 40 || mapH < 40) return;

        const clone = svgNode.cloneNode(true);
        // 固定 2 倍像素密度：不跟随屏幕（1× 屏也要导出清晰的图），贴进文档放大看仍锐利
        const dpr = 2;
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('viewBox', `0 0 ${mapW} ${mapH}`);
        clone.setAttribute('width', Math.round(mapW * dpr));
        clone.setAttribute('height', Math.round(mapH * dpr));
        inlineSvgStyles(svgNode, clone, dpr);

        let image = null;
        try {
            image = await svgNodeToImage(clone);
        } catch (error) {
            showToast('导出失败：' + (error && error.message ? error.message : '浏览器不支持'));
            return;
        }

        // 窄图（手机竖屏导出）改上下两行排布，否则标题会压住副标题、图例会撞上统计数字
        const narrow = mapW < 620;
        const HEADER = narrow ? 64 : 52;
        const FOOTER = narrow ? 58 : 36;
        const width = mapW;
        const height = mapH + HEADER + FOOTER;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);

        const fontFamily = '"Noto Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
        ctx.fillStyle = '#0b1220';
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#111827';           // 海洋底色（与 #map-container 一致）
        ctx.fillRect(0, HEADER, width, mapH);
        ctx.drawImage(image, 0, HEADER, mapW, mapH);

        // 与地图上正在显示的内容保持一致：回看某时刻时，标题里的时长/图例也跟着截断
        const shown = displayCyclone();
        const track = (shown && shown.track && shown.track.length ? shown.track : state.cyclone.track);
        const maxHour = (track.length - 1) * 3;
        const meta = `${currentBasinName()} · ${state.currentMonth} 月 · T+0h – T+${maxHour}h`;

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#e5e7eb';
        ctx.font = `600 ${narrow ? 16 : 17}px ${fontFamily}`;
        ctx.fillText('热带气旋路径图', 16, narrow ? 22 : HEADER / 2);

        ctx.fillStyle = '#94a3b8';
        ctx.font = `${narrow ? 11.5 : 13}px ${fontFamily}`;
        if (narrow) {
            ctx.fillText(meta, 16, 46);
        } else {
            ctx.textAlign = 'right';
            ctx.fillText(meta, width - 16, HEADER / 2);
        }

        // 底栏：出现过的等级图例 + 峰值风速/最低气压
        // 等级名按导出时所在海域的标准取，西北太平洋会写"超强台风"，北大西洋写"五级飓风"
        const exportBasin = basinSelector.value || 'WPAC';
        const legend = [];
        track.forEach(point => {
            const cat = getCategory(point[2], exportBasin, {
                isTransitioning: point[3], isExtratropical: point[4], isSubtropical: point[6],
                isRemnant: !!point[7]
            });
            if (!legend.some(item => item.name === cat.name)) legend.push(cat);
        });
        const legendY = HEADER + mapH + (narrow ? 18 : FOOTER / 2);
        ctx.textAlign = 'left';
        ctx.font = `${narrow ? 11 : 12}px ${fontFamily}`;
        let cursorX = 16;
        legend.slice(0, 5).forEach(cat => {
            const textWidth = ctx.measureText(cat.name).width;
            if (cursorX + 13 + textWidth > width - 12) return;   // 放不下就不再画，避免压边
            ctx.fillStyle = cat.color;
            ctx.beginPath();
            ctx.arc(cursorX + 4, legendY, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#cbd5e1';
            ctx.fillText(cat.name, cursorX + 13, legendY);
            cursorX += 13 + textWidth + 14;
        });

        const peak = Math.max(...track.map(point => point[2]));
        const minPressure = Math.min(...track.map(point => windToPressure(point[2], point[5])));
        const stats = `峰值 ${formatWind(peak, state.windUnit)} · 最低气压 ${minPressure} hPa`;
        ctx.fillStyle = '#94a3b8';
        ctx.font = `${narrow ? 11 : 12}px ${fontFamily}`;
        if (narrow) {
            ctx.fillText(stats, 16, legendY + 22);
        } else {
            ctx.textAlign = 'right';
            ctx.fillText(stats, width - 16, legendY);
        }

        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const filename = `气旋路径_${currentBasinName()}_${stamp}.png`;
        const done = blob => {
            if (!blob) {
                showToast('导出失败：浏览器不支持画布导出');
                return;
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            showToast('已导出路径图片');
        };
        if (canvas.toBlob) canvas.toBlob(done, 'image/png');
        else done(null);
    }

    /**
     * 删除地图上留下的途经线，回到"还没生成气旋"的样子（图例、Best Track、强度曲线一起收起）。
     * 只清空轨迹、保留气旋对象结构，避免其它读数函数读到 undefined。
     */
    function clearTrack({ force = false, silent = false } = {}) {
        // [新增] force：切换海域时即便模拟正在跑也要停下来清空
        if (state.simulationInterval) {
            if (!force) return;
            clearInterval(state.simulationInterval);
            state.simulationInterval = null;
        }
        const track = state.cyclone && state.cyclone.track;
        if (!track || track.length < 2) return;

        state.cyclone = {
            ...state.cyclone,
            track: [], status: 'cleared', age: 0, ace: 0,
            landfallAge: 0, hasLanded: false, isRemnant: false, remnantEndTime: 0
        };
        state.isPaused = false;
        state.pathForecasts = [];
        state.timelineIndex = null;
        state.stepAccum = 0;
        state.lastStepAt = 0;

        chartContainer.selectAll('*').remove();
        forecastContainer.classList.add('hidden');
        bestTrackContainer.classList.add('hidden');
        bestTrackData.value = '';
        document.getElementById('simulation-output').classList.add('hidden');
        document.getElementById('initial-message').classList.remove('hidden');
        document.getElementById('map-info-box').classList.add('hidden');
        // 重置读数，避免隐藏区里残留"模拟结束 / T+380 小时"
        const simTimeEl = document.getElementById('simulationTime');
        if (simTimeEl) simTimeEl.textContent = '模拟时间: T+0 小时';
        const statusEl = document.getElementById('status');
        if (statusEl) statusEl.textContent = '';
        timelineBar.classList.add('hidden');
        pauseButton.disabled = true;
        stopButton.disabled = true;
        generateButton.textContent = '生成一个新气旋';
        monthSelector.disabled = false;
        basinSelector.disabled = false;
        basinSelectorInMenu.disabled = false;

        renderNow();
        updateTimelineUI();
        if (!silent) showToast('途经线已删除');
    }

    // --- 事件监听 ---

    generateButton.addEventListener('click', startSimulation);
    stopButton.addEventListener('click', stopSimulation);
    pauseButton.addEventListener('click', togglePause);
    downloadTrackButton.addEventListener('click', downloadBestTrack);
    if (exportTrackImageButton) exportTrackImageButton.addEventListener('click', exportTrackImage);
    if (deleteTrackButton) deleteTrackButton.addEventListener('click', clearTrack);

    // 时间线：按下时冻结滑块位置（避免动画推进把滑块拽走），松手后回到自动同步
    timelineSlider.addEventListener('pointerdown', () => { timelineDragging = true; });
    ['pointerup', 'pointercancel', 'blur'].forEach(evt => {
        timelineSlider.addEventListener(evt, () => {
            timelineDragging = false;
            updateTimelineUI();
        });
    });
    timelineSlider.addEventListener('input', () => seekTimeline(parseFloat(timelineSlider.value)));
    timelineSlider.addEventListener('change', () => {
        timelineDragging = false;
        updateTimelineUI();
    });
    timelineLiveButton.addEventListener('click', goLive);

    settingsButton.addEventListener('click', (event) => {
        // [修复] 齿轮只负责开关；同时阻止冒泡，避免同一次点击又被下面的"点外部关闭"捕获
        event.stopPropagation();
        settingsMenu.classList.toggle('hidden');
    });

    // [修复] 设置面板此前只能再点一次齿轮才能收起（且点在面板里也不会关），
    // 现在点面板以外的任何地方、按 Esc 都会收起 —— 与常见下拉面板的行为一致。
    // 用捕获阶段监听：地图上的 pointerdown 会被 d3.zoom 与路线编辑吃掉，冒泡阶段收不到。
    document.addEventListener('pointerdown', (event) => {
        if (settingsMenu.classList.contains('hidden')) return;
        const target = event.target;
        if (settingsMenu.contains(target) || settingsButton.contains(target)) return;
        settingsMenu.classList.add('hidden');
    }, true);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !settingsMenu.classList.contains('hidden')) {
            settingsMenu.classList.add('hidden');
        }
    });

    SLIDER_SETTINGS.forEach(setting => {
        const slider = document.getElementById(setting.id);
        slider.addEventListener('input', () => applySliderSetting(setting));
        const resetButton = document.querySelector(`.reset-btn[data-reset="${setting.id}"]`);
        if (resetButton) resetButton.addEventListener('click', () => resetSliderSetting(setting));
        setSliderDisplay(setting);   // 初始进度
    });

    // [新增] 风力单位切换：只重算显示层，物理模型始终使用节
    if (windUnitSelect) {
        windUnitSelect.addEventListener('change', () => {
            state.windUnit = windUnitSelect.value || 'kt';

            // 初始风力滑杆的文案带换算值，切换单位后要同步
            ['initWindMinBft', 'initWindMaxBft'].forEach(key => {
                const setting = SLIDER_SETTINGS.find(s => s.key === key);
                if (setting) setSliderDisplay(setting);
            });

            if (Number.isFinite(state.cyclone.intensity)) {
                refreshWindDisplays();
                scheduleRender();
            }
            if (state.cyclone.status && state.cyclone.status !== 'active' && state.cyclone.track && state.cyclone.track.length > 1) {
                drawHistoricalIntensityChart(chartContainer, state.cyclone.track, tooltip, state.windUnit, basinSelector.value || 'WPAC');
            }
        });
    }

    // [新增] 强制电脑 UA：把页面伪装成桌面浏览器（navigator 三件套 + 1280 px 视口）。
    // 只影响本页脚本看到的环境与排版，不会改写网络请求头（那需要浏览器扩展或服务端）。
    const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const UA_STORAGE_KEY = 'tc-force-desktop-ua';

    function applyForceDesktopUA(enabled, persist = true) {
        state.forceDesktopUA = !!enabled;
        // 原始值由 index.html 头部内联脚本在改写之前保存；没有记录就用当前值兜底
        const native = window.__nativeUA || {
            ua: navigator.userAgent,
            platform: navigator.platform,
            touch: navigator.maxTouchPoints
        };
        const viewport = document.querySelector('meta[name="viewport"]');
        try {
            if (state.forceDesktopUA) {
                Object.defineProperty(navigator, 'userAgent', { get: () => DESKTOP_UA, configurable: true });
                Object.defineProperty(navigator, 'platform', { get: () => 'Win32', configurable: true });
                Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 0, configurable: true });
                if (viewport) viewport.setAttribute('content', 'width=1280');
            } else {
                Object.defineProperty(navigator, 'userAgent', { get: () => native.ua, configurable: true });
                Object.defineProperty(navigator, 'platform', { get: () => native.platform, configurable: true });
                Object.defineProperty(navigator, 'maxTouchPoints', { get: () => native.touch, configurable: true });
                if (viewport) viewport.setAttribute('content', 'width=device-width, initial-scale=1.0');
            }
        } catch (e) { /* 少数浏览器禁止改写 navigator，忽略即可 */ }

        if (forceUAToggle) forceUAToggle.setAttribute('aria-checked', String(state.forceDesktopUA));
        if (persist) {
            try { localStorage.setItem(UA_STORAGE_KEY, state.forceDesktopUA ? '1' : '0'); } catch (e) { /* 隐私模式可能禁用存储 */ }
        }
    }

    if (forceUAToggle) {
        // 头部内联脚本已经把存储的设置应用到 navigator/视口，这里只同步开关外观
        let stored = '0';
        try { stored = localStorage.getItem(UA_STORAGE_KEY) || '0'; } catch (e) { /* ignore */ }
        applyForceDesktopUA(stored === '1', false);
        forceUAToggle.addEventListener('click', () => applyForceDesktopUA(!state.forceDesktopUA));
    }

    if (zoomInButton) zoomInButton.addEventListener('click', () => zoomBy(1.5));
    if (zoomOutButton) zoomOutButton.addEventListener('click', () => zoomBy(1 / 1.5));
    if (zoomResetButton) zoomResetButton.addEventListener('click', () => {
        const finished = state.cyclone && state.cyclone.status && state.cyclone.status !== 'active';
        if (finished && state.cyclone.track && state.cyclone.track.length > 1) {
            fitTrackCamera();      // 结束后复位 = 重新框住整条路径
        } else {
            resetCamera();         // 其他情况回到 1× 并跟随所在洋区/气旋
        }
        scheduleRender();
    });

    toggleRouteButton.addEventListener('click', () => {
        state.routeMode = !state.routeMode;
        // 进入绘制模式且当前没有活跃气旋时，先把地图移到所选洋区，方便就近选点
        if (state.routeMode && state.cyclone.status !== 'active') {
            centerOnBasin(true);
        }
        updateRouteUI();
        scheduleRender();
    });

    function syncBasinSelectors(source) {
        if (!source) return;
        // [新增] 切换海域 = 同时换掉海温、切变、副高、分级标准四样东西，
        // 不能让它们对一条已经跑到一半的轨迹中途生效（否则同一段路径会从
        // 「二级飓风」瞬间变成「强热带风暴」，副高也会重掷把气旋推走）。
        // 按"切换即结束"处理：停掉模拟、清空轨迹，回到新海域的空镜头。
        const hadTrack = state.cyclone && state.cyclone.track && state.cyclone.track.length >= 2;
        const wasRunning = !!state.simulationInterval || (state.cyclone && state.cyclone.status === 'active');
        clearTrack({ force: true, silent: true });

        basinSelector.value = source.value;
        basinSelectorInMenu.value = source.value;
        populateSubtropicalHighOptions();
        refreshSubtropicalHigh({ reroll: true });
        // 海温/切变跟着海域走：这是各海域之间最直观的物理差别
        applyBasinClimate();
        if (state.cyclone.status !== 'active') {
            centerOnBasin(true);
        }
        if (hadTrack || wasRunning) {
            const label = (BASIN_PROFILE[source.value] && BASIN_PROFILE[source.value].label) || '新海域';
            showToast(`已切换到${label}，点「生成一个新气旋」重新开始`);
        }
        scheduleRender();
    }

    basinSelector.addEventListener('change', () => syncBasinSelectors(basinSelector));
    basinSelectorInMenu.addEventListener('change', () => syncBasinSelectors(basinSelectorInMenu));

    // "恢复本海域气候态"：手动调过滑杆后一键回到该海域的真实平均值
    const resetClimateBtn = document.getElementById('resetClimateBtn');
    if (resetClimateBtn) {
        resetClimateBtn.addEventListener('click', () => {
            applyBasinClimate();
            scheduleRender();
        });
    }

    // [新增] 副高状态：选项随海域变化，地图橙色区域与引导场同步切换
    if (subtropicalHighSelect) {
        subtropicalHighSelect.addEventListener('change', () => {
            state.subtropicalHighChoice = subtropicalHighSelect.value || 'random';
            refreshSubtropicalHigh({ reroll: state.subtropicalHighChoice === 'random' });
        });
    }
    // 月份改变会改变副高的季节位置（南半球冬季北抬、夏季南压）
    monthSelector.addEventListener('change', () => refreshSubtropicalHigh({ reroll: false }));

    clearRouteButton.addEventListener('click', () => {
        state.customRoute = [];
        updateRouteUI();
        scheduleRender();
    });

    copyTrackButton.addEventListener('click', () => {
        bestTrackData.select();
        document.execCommand('copy');
        copyTrackButton.textContent = '已复制!';
    });

    togglePressureButton.addEventListener('click', () => {
        state.showPressureField = !state.showPressureField;
        togglePressureButton.classList.toggle('active');
        scheduleRender();
    });

    toggleWindRadiiButton.addEventListener('click', () => {
        state.showWindRadii = !state.showWindRadii;
        toggleWindRadiiButton.classList.toggle('active');
        scheduleRender();
    });

    togglePathButton.addEventListener('click', () => {
        state.showPathForecast = !state.showPathForecast;
        togglePathButton.classList.toggle('active');
        scheduleRender();
    });

    window.addEventListener('resize', () => {
        if (!state.world) return;
        const previous = { ...state.camera };
        setupCanvases();
        state.camera = previous;
        syncZoomTransform();
        updateZoomLabel();
        scheduleRender();
        if (state.cyclone.status && state.cyclone.status !== 'active') {
            setTimeout(() => drawHistoricalIntensityChart(chartContainer, state.cyclone.track, tooltip, state.windUnit, basinSelector.value || 'WPAC'), 0);
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.target && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
        if (event.code === 'Space') {
            event.preventDefault();
            togglePause();
        }
        if (event.key === '+' || event.key === '=') zoomBy(1.5);
        if (event.key === '-' || event.key === '_') zoomBy(1 / 1.5);
    });

});
