/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成像素级 ViewModel → render 画出来。
 *
 * 两种运行模式：
 *   默认（单进程）：世界跑在本进程里，1 名真人 + 3 名本地机器人，修改立即生效，适合开发。
 *   ?net=server（双进程）：世界由 src/server 推进，本进程只发意图、收快照做插值。
 *
 * 开始界面由 render/hud.ts 生成：玩家点击灵根卡片后才进入本地或在线对局。
 */
import {
    DT,
    MAX_FRAME_DT,
    ROOT_IDS,
    addPlayer,
    applyIntent,
    createWorld,
    drainEvents,
    snapshot,
    step,
    type Intent,
    type RootId,
    type Snapshot,
} from "../kernel/index.ts";
import { Presenter, pixelVirtualSize } from "../present/presenter.ts";
import { pixelAssetUrl } from "../render/assets.ts";
import { createScene } from "../render/canvas.ts";
import { createHud } from "../render/hud.ts";
import { createInput, type InputFrame } from "./input.ts";
import { connectServer } from "./net.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const netMode = params.get("net") === "server";
const seedParam = Number(params.get("seed"));

/** 本地演练里真人玩家的固定 id。 */
const LOCAL_ID = "player-you";

/** 本地演练的 3 名机器人名称（按各自灵根展示在排行榜里）。 */
const BOT_NAMES: Record<RootId, string> = {
    fire: "炎修",
    ice: "霜修",
    wood: "藤修",
    thunder: "雷修",
};

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const crosshair = document.querySelector<HTMLElement>("#crosshair") as HTMLElement;
const crosshairIcon = document.querySelector<HTMLImageElement>("#crosshair-icon") as HTMLImageElement;
const fireBtn = document.querySelector<HTMLElement>("#btn-fire") as HTMLElement;
const skillBtn = document.querySelector<HTMLElement>("#btn-skill") as HTMLElement;
const dashBtn = document.querySelector<HTMLElement>("#btn-dash") as HTMLElement;
const ultimateBtn = document.querySelector<HTMLElement>("#btn-ultimate") as HTMLElement;

crosshairIcon.src = pixelAssetUrl("crosshair");

// 粗指针设备默认显示触屏按钮；混合设备（带触屏的笔记本）在第一次触屏操作时由 input 补上 class。
if (window.matchMedia("(pointer: coarse)").matches) document.body.classList.add("touch");

const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput(
    canvas,
    scene.pickGround,
    {
        fire: fireBtn,
        skill: skillBtn,
        dash: dashBtn,
        ultimate: ultimateBtn,
    },
    crosshair
);

/** 结算层点击重开的一次性请求：由主循环在下一帧消费。 */
let restartRequested = false;

const hud = createHud({
    onStart: (rootId: RootId) => {
        if (netMode) startNet(rootId);
        else startLocal(seedParam || randomSeed(), rootId);
    },
    onRestart: () => {
        restartRequested = true;
    },
});

/** 是否按触屏模式处理（使用自动瞄准最近敌人）。 */
function isTouchMode(): boolean {
    return document.body.classList.contains("touch");
}

/** 画布 CSS 尺寸与虚拟像素尺寸：present 用虚拟像素尺寸做正交俯投影。 */
let virtualWidth = 320;
let virtualHeight = 180;

function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const virtual = pixelVirtualSize(width, height);
    virtualWidth = virtual.width;
    virtualHeight = virtual.height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/**
 * 为当前帧求瞄准世界点：
 *   - 桌面端：鼠标在画布上的地面落点；鼠标从未移入时回退到自身朝向前方 4 单位；
 *   - 触屏端：自动锁定快照里最近的存活敌人（没有敌人时同样回退到朝向前方）。
 * 落点技能与普攻都复用这个点，保证键鼠 / 触屏行为一致。
 */
function aimPointFor(snapshot: Snapshot, selfId: string, frame: InputFrame, autoAim: boolean): { x: number; z: number } {
    if (frame.aim) return frame.aim;
    const self = snapshot.players.find((player) => player.id === selfId);
    if (!self) throw new Error("aim: 快照中缺少本人");

    if (autoAim) {
        let best: { x: number; z: number } | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const other of snapshot.players) {
            if (other.id === self.id || !other.alive) continue;
            const distance = Math.hypot(other.x - self.x, other.z - self.z);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = { x: other.x, z: other.z };
            }
        }
        if (best) return best;
    }

    return {
        x: self.x + Math.sin(self.heading) * 4,
        z: self.z + Math.cos(self.heading) * 4,
    };
}

/** 首局种子：没给 ?seed= 就每次不同（由 client 决定，内核不自取随机）。 */
function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

/**
 * 把一帧 ViewModel 交给渲染层与 HUD（表现时钟由调用方在每帧开头推进）。
 * aimTarget 仅在桌面指针正在画布上瞄准时非空：用于绘制玩家 → 准星的距离辅助线。
 */
function drawFrame(
    cur: Snapshot,
    prev: Snapshot,
    alpha: number,
    selfId: string,
    aimTarget: { x: number; z: number } | null
): void {
    const vm = presenter.frame(cur, prev, alpha, {
        width: virtualWidth,
        height: virtualHeight,
        selfId,
        aim: aimTarget,
    });
    scene.render(vm);
    hud.update(vm);
}

/** 本地演练：单进程跑完整世界（1 真人 + 另外 3 种灵根的机器人凑成 4 人乱斗）。 */
function startLocal(seed: number, rootId: RootId): void {
    const world = createWorld({ seed });
    const human = addPlayer(world, { id: LOCAL_ID, name: "你", isBot: false, rootId });
    if (!human) throw new Error("local: 创建本地玩家失败");

    const startIndex = ROOT_IDS.indexOf(rootId);
    for (let i = 0; i < 3; i += 1) {
        const botRoot = ROOT_IDS[(startIndex + i + 1) % ROOT_IDS.length];
        const bot = addPlayer(world, { id: `bot-${i + 1}`, name: BOT_NAMES[botRoot], isBot: true, rootId: botRoot });
        if (!bot) throw new Error("local: 创建本地机器人失败");
    }

    const selfId = LOCAL_ID;
    // 清掉开局 join 事件，避免表现层队列里残留无关事件。
    drainEvents(world);
    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        if (world.phase === "over" && (frame.restart || restartRequested)) {
            applyIntent(world, { type: "restart", playerId: selfId });
            cur = snapshot(world);
            prev = cur;
            acc = 0;
        }
        restartRequested = false;

        const aim = aimPointFor(cur, selfId, frame, isTouchMode());
        const lineTarget = frame.aimActive ? aim : null;
        const inputIntent: Intent = {
            type: "input",
            playerId: selfId,
            steerX: frame.steer.x,
            steerZ: frame.steer.z,
            aimX: aim.x,
            aimZ: aim.z,
            fire: frame.fire,
        };
        applyIntent(world, inputIntent);
        if (frame.skill) applyIntent(world, { type: "cast", playerId: selfId });
        if (frame.dash) applyIntent(world, { type: "dash", playerId: selfId });
        if (frame.ultimate) applyIntent(world, { type: "ultimate", playerId: selfId });

        // 固定步长：渲染帧率与模拟频率解耦，剩下的零头作为插值 alpha。
        acc += dt;
        let steps = 0;
        while (acc >= DT && steps < 5) {
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            acc -= DT;
            steps += 1;
        }
        if (steps >= 5) acc = 0;

        presenter.consume(drainEvents(world));
        presenter.update(dt);
        drawFrame(cur, prev, Math.min(acc / DT, 1), selfId, lineTarget);
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 服务端权威模式：只发意图，按收到快照的时间插值。 */
function startNet(rootId: RootId): void {
    const net = connectServer({ rootId });
    const selfId = net.selfId;
    // 首份快照到达前没有东西可画；这里等的是网络数据，不是"防御空值"。
    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let last = performance.now();

    window.addEventListener("beforeunload", () => net.close());

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            if (sampled.events.length > 0) presenter.consume(sampled.events);
        }

        let lineTarget: { x: number; z: number } | null = null;
        if (cur) {
            const aim = aimPointFor(cur, selfId, frame, isTouchMode());
            lineTarget = frame.aimActive ? aim : null;
            net.send({
                type: "input",
                playerId: selfId,
                steerX: frame.steer.x,
                steerZ: frame.steer.z,
                aimX: aim.x,
                aimZ: aim.z,
                fire: frame.fire,
            });
            if (frame.skill) net.send({ type: "cast", playerId: selfId });
            if (frame.dash) net.send({ type: "dash", playerId: selfId });
            if (frame.ultimate) net.send({ type: "ultimate", playerId: selfId });
            if ((frame.restart || restartRequested) && cur.phase === "over") {
                net.send({ type: "restart", playerId: selfId });
            }
        }
        restartRequested = false;

        presenter.update(dt);
        if (cur && prev) drawFrame(cur, prev, alpha, selfId, lineTarget);
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}
