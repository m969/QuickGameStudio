/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序、交互转发与视野平移。
 *
 * 两种运行模式：
 *   默认（单进程）：世界跑在本进程里，修改立即生效，适合开发。
 *   ?net=server（双进程）：世界由 src/server 推进，本进程只发意图、收快照做插值。
 */
import {
    applyIntent,
    createWorld,
    drainEvents,
    snapshot,
    step,
    DT,
    GRID_SIZE,
    MAX_FRAME_DT,
    type BuildingId,
    type Intent,
    type Snapshot,
} from "../kernel/index.ts";
import { DEFAULT_CAMERA_CENTER, Presenter, worldToCell } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createHud } from "../render/hud.ts";
import { createInput, type InputFrame } from "./input.ts";
import { connectServer } from "./net.ts";
import { createAutosave, downloadSave, loadSave, readSaveFile, saveNow } from "./save.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const netMode = params.get("net") === "server";
const seedParam = Number(params.get("seed"));

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput(canvas);

/** 交互状态（纯表现，不进内核）。 */
let placing: BuildingId | null = null;
let selectedId: number | null = null;
let cameraCenter = { ...DEFAULT_CAMERA_CENTER };
let hover: { x: number; z: number } | null = null;

/** HUD 触发的意图先入队，由主循环统一应用/发送——这样 hud 不必知道当前是本地还是网络模式。 */
const pending: Intent[] = [];

/**
 * 存档入口。
 * 本地模式的循环启动时会注入真正的实现（它们需要操作那个闭包里的 world）；
 * 服务端权威模式下保持 undefined，点了只给一句提示。
 */
let exportWorld: (() => void) | null = null;
let importWorld: ((file: File) => Promise<void>) | null = null;

const hud = createHud({
    onPick: (type) => {
        // 再点同一张卡片 = 取消选择。
        placing = placing === type ? null : type;
        selectedId = null;
    },
    onDemolish: (id) => {
        pending.push({ type: "demolish", id });
        selectedId = null;
    },
    onRestart: () => {
        pending.push({ type: "restart" });
    },
    // 导出/导入的实现在 startLocal 里注入：它们需要拿到当前的 world 引用。
    onExport: () => {
        if (exportWorld) exportWorld();
        else hud.showToast("服务端模式不支持导出存档");
    },
    onImport: (file) => {
        if (importWorld) void importWorld(file);
        else hud.showToast("服务端模式不支持导入存档");
    },
});

/** 画布 CSS 尺寸与宽高比。 */
let width = 0;
let height = 0;
let aspect = 1;

function resize(): void {
    width = canvas.clientWidth || window.innerWidth;
    height = canvas.clientHeight || window.innerHeight;
    aspect = width / height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/** 键盘 1..4 → 建造栏第 n 张卡片（与 hud 卡片顺序一致）。 */
const KEY_PICKS: BuildingId[] = ["habitat", "depot", "refinery", "greenhouse"];

/**
 * 屏幕拖动 → 相机中心位移。
 *
 * 等距投影下屏幕右方向 = 世界 (+x, -z)/√2，屏幕下方向 = 世界 (+x, +z)/√2。
 * 拖动地图时相机要反向移动，所以取负号。比例按"短边约等于地块对角"估算，
 * 只需跟手，不需要精确（精确的拾取由 render.pickGround 做）。
 */
const WORLD_PER_PIXEL_FACTOR = GRID_SIZE * 1.25;

function panCamera(dx: number, dy: number): void {
    const perPixel = WORLD_PER_PIXEL_FACTOR / Math.min(width, height);
    const worldX = (dx + dy) * Math.SQRT1_2 * perPixel;
    const worldZ = (-dx + dy) * Math.SQRT1_2 * perPixel;

    cameraCenter = { x: cameraCenter.x - worldX, z: cameraCenter.z - worldZ };
}

/** 点/拖/键 → 意图与选择状态。emit 由调用方决定是本地应用还是发给服务端。 */
function applyInput(frame: InputFrame, cur: Snapshot, emit: (intent: Intent) => void): void {
    if (frame.drag) panCamera(frame.drag.dx, frame.drag.dy);

    if (frame.pick !== null) {
        const type = KEY_PICKS[frame.pick];
        if (type) {
            placing = placing === type ? null : type;
            selectedId = null;
        }
    }

    if (frame.cancel) {
        placing = null;
        selectedId = null;
    }

    if (frame.restart) {
        placing = null;
        selectedId = null;
        emit({ type: "restart" });
        return;
    }

    // 放置预览：只有选了建筑类型且手指按在画布上时才需要。
    if (placing && frame.pointer) {
        const point = scene.pickGround(frame.pointer.x, frame.pointer.y);
        hover = point ? worldToCell(point.x, point.z) : null;
    } else {
        hover = null;
    }

    if (!frame.tap) return;

    const point = scene.pickGround(frame.tap.x, frame.tap.y);
    if (!point) return;

    const cell = worldToCell(point.x, point.z);

    // 有选中建筑类型 → 尝试放置（校验在内核，失败会产出 rejected 事件）。
    if (placing) {
        emit({ type: "place", building: placing, x: cell.x, z: cell.z });
        return;
    }

    // 没在放置 → 点建筑 = 选中（底部出现拆除按钮），点空地 = 取消选中。
    const hit = cur.buildings.find(
        (b) => cell.x >= b.x && cell.x < b.x + b.w && cell.z >= b.z && cell.z < b.z + b.h
    );
    selectedId = hit ? hit.id : null;
}

/** 把一帧视图数据交给渲染层。 */
function draw(cur: Snapshot, prev: Snapshot, alpha: number): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect, cameraCenter, placing, hover, selectedId });
    scene.render(vm);
    hud.update(vm);
}

/** 清空 HUD 排队的意图（点和拖画布产生的意图走各自循环里的 emit）。 */
function flushPending(emit: (intent: Intent) => void): void {
    for (const intent of pending.splice(0)) emit(intent);
}

/** 本地世界模式：单进程，开发期默认走这条。 */
function startLocal(seed: number): void {
    // 有存档就接着玩，没有就开一座新岛。
    let world = loadSave() ?? createWorld({ seed });
    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();

    // 自动存档：每 5 秒写一次，页面切走时再补一次。
    const autosave = createAutosave(() => world);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") autosave.flush();
    });

    // 导出 / 导入需要拿到这个闭包里的 world，所以实现注入在循环这边。
    exportWorld = () => downloadSave(world);
    importWorld = async (file: File): Promise<void> => {
        const next = await readSaveFile(file);
        if (!next) {
            hud.showToast("存档文件读不出来");
            return;
        }
        world = next;
        cur = snapshot(world);
        prev = cur;
        acc = 0;
        saveNow(world);
        hud.showToast("存档已载入");
    };

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        const emit = (intent: Intent): void => applyIntent(world, intent);

        flushPending(emit);
        applyInput(frame, cur, emit);

        // 固定步长：渲染帧率与模拟频率解耦，剩下的零头作为插值 alpha。
        acc += dt;
        while (acc >= DT) {
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            acc -= DT;
        }

        presenter.consume(drainEvents(world));
        presenter.update(dt);
        autosave.tick(dt);
        draw(cur, prev, acc / DT);

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 服务端权威模式：只发意图，按收到快照的时间插值。 */
function startNet(): void {
    const net = connectServer();
    // 首份快照到达前没有东西可画；这里等的是网络数据，不是"防御空值"。
    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            presenter.consume(sampled.events);
        }

        const frame = input.read();
        const emit = (intent: Intent): void => net.send(intent);

        // 点击命中需要建筑列表，因此要等首份快照。
        flushPending(emit);
        if (cur) applyInput(frame, cur, emit);

        presenter.update(dt);
        if (cur && prev) draw(cur, prev, alpha);

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 首局种子：没给 ?seed= 就每次不同（由 client 决定，内核不自取随机）。 */
function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

if (netMode) startNet();
else startLocal(seedParam || randomSeed());
