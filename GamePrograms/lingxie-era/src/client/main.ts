/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序、输入转发与模式装配。
 *
 * 两种运行模式：
 *   默认（单机开发）：世界跑在本进程里，改代码立即生效，适合开发与手感调试。
 *   ?net=server（联机）：世界由 src/server 推进，本进程只发意图、收全服共享快照做插值；
 *                       玩家 id 存 localStorage，刷新 / 重连后服务端按 id 读档。
 */
import {
    DT,
    MAX_FRAME_DT,
    addPlayer,
    applyIntent,
    createWorld,
    drainEvents,
    getMonsterDef,
    snapshot,
    step,
    type Intent,
    type Snapshot,
    type Vec2,
} from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createHud } from "../render/hud.ts";
import { createInput, type InputFrame } from "./input.ts";
import {
    connectServer,
    rememberPlayerName,
    resolvePlayerId,
    resolvePlayerName,
    type NetHandle,
} from "./net.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const netMode = params.get("net") === "server";
const seedParam = Number(params.get("seed"));
const nameParam = (params.get("name") ?? "").trim();
if (nameParam) rememberPlayerName(nameParam);

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput(canvas, scene.pickGround);
const playerId = netMode ? resolvePlayerId() : "solo";

/** 最近一份快照：只用于"点击地面 → 命中哪只怪物"的客户端拾取，不参与规则。 */
let latestSnapshot: Snapshot | null = null;
/** 意图出口：单机直接 applyIntent，联机 POST 到服务端。由 startLocal / startNet 装配。 */
let sendIntent: (intent: Intent) => void = () => undefined;
/** 联机句柄：供 HUD 显示连接状态。 */
let activeNet: NetHandle | null = null;

const hud = createHud(
    {
        onCast: (index) => sendIntent({ type: "cast", index }),
        onToggleModule: (moduleId) => sendIntent({ type: "toggleModule", moduleId }),
        onUnlockModule: (moduleId) => sendIntent({ type: "unlockModule", moduleId }),
    },
    {
        netMode,
        isConnected: () => activeNet?.isConnected() ?? false,
    }
);

/** 画布宽高比，相机高度按它算。 */
let aspect = 1;

function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    aspect = width / height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/** 把一帧视图数据交给渲染层。dt 只给渲染层做瞬态动画用。 */
function draw(cur: Snapshot, prev: Snapshot, alpha: number, dt: number): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect, selfId: playerId });
    scene.render(vm, dt);
    hud.update(vm, (x, y, z) => scene.project(x, y, z));
}

/** 点击地面的落点 → 最近的存活怪物 id；都不在拾取半径内返回 null（视作点空地）。 */
function resolveClickTarget(point: Vec2): number | null {
    const snap = latestSnapshot;
    if (!snap) return null;
    let bestId: number | null = null;
    let bestDistance = Infinity;
    for (const monster of snap.monsters) {
        if (!monster.alive) continue;
        const def = getMonsterDef(monster.typeId);
        const distance = Math.hypot(point.x - monster.x, point.z - monster.z);
        const threshold = def.radius + 1.1;
        if (distance <= threshold && distance < bestDistance) {
            bestId = monster.id;
            bestDistance = distance;
        }
    }
    return bestId;
}

/** 把输入帧里的一次性动作转成意图。clickPoint 点中怪物则锁定，否则清空目标。 */
function dispatchActions(frame: InputFrame, dispatch: (intent: Intent) => void): void {
    if (frame.clickPoint) {
        const targetId = resolveClickTarget(frame.clickPoint);
        dispatch(targetId === null ? { type: "clearTarget" } : { type: "target", entityId: targetId });
    }
    if (frame.cast !== null) dispatch({ type: "cast", index: frame.cast });
    if (frame.interact) dispatch({ type: "gather" });
    if (frame.cycleTarget) dispatch({ type: "cycleTarget" });
}

/** 本地世界模式：单进程，开发期默认走这条。 */
function startLocal(seed: number): void {
    const world = createWorld({ seed });
    const localName = nameParam || resolvePlayerName() || "无名修士";
    addPlayer(world, { id: playerId, name: localName });
    sendIntent = (intent) => applyIntent(world, playerId, intent);

    let cur = snapshot(world);
    let prev = cur;
    latestSnapshot = cur;
    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        // 方向输入逐帧覆盖写入世界；不累积成队列（连续方向输入没有"排队"的语义）。
        applyIntent(world, playerId, { type: "steer", x: frame.steer.x, z: frame.steer.z });
        dispatchActions(frame, sendIntent);

        // 固定步长：渲染帧率与模拟频率解耦，剩下的零头作为插值 alpha。
        acc += dt;
        while (acc >= DT) {
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            acc -= DT;
        }
        latestSnapshot = cur;

        presenter.consume(drainEvents(world), playerId);
        presenter.update(dt);
        draw(cur, prev, acc / DT, dt);

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 服务端权威模式：只发意图，按收到快照的时间插值。 */
function startNet(): void {
    const net = connectServer({ name: nameParam || resolvePlayerName(), playerId });
    activeNet = net;
    sendIntent = (intent) => net.send(intent);
    const banner = document.querySelector<HTMLElement>("#net-banner");
    let shownBanner = "";

    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let last = performance.now();
    let steerAcc = 0;
    let lastSteerX = 0;
    let lastSteerZ = 0;

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();

        // 方向输入：变化时立即发，静止时每 1/30 秒心跳一次；动作按键立即发。
        steerAcc += dt;
        const steerChanged =
            Math.abs(frame.steer.x - lastSteerX) > 0.001 || Math.abs(frame.steer.z - lastSteerZ) > 0.001;
        if (steerChanged || steerAcc >= 1 / 30) {
            steerAcc = 0;
            lastSteerX = frame.steer.x;
            lastSteerZ = frame.steer.z;
            net.send({ type: "steer", x: frame.steer.x, z: frame.steer.z });
        }
        dispatchActions(frame, net.send);

        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            latestSnapshot = sampled.cur;
            presenter.consume(sampled.events, playerId);
        }

        presenter.update(dt);
        if (cur && prev) draw(cur, prev, alpha, dt);

        if (banner) {
            const connected = net.isConnected();
            const text = connected ? "" : "联机连接中 / 重连中…";
            if (shownBanner !== text) {
                shownBanner = text;
                if (text) banner.textContent = text;
            }
            // 连接正常时隐藏横幅，断开时显示重连提示。
            if (banner.hidden !== connected) banner.hidden = connected;
        }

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

window.addEventListener("beforeunload", () => {
    activeNet?.close();
    input.dispose();
});
