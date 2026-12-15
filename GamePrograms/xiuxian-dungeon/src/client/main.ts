/**
 * client · 入口（单机 / 联机双模式）
 *
 * 定位：把四层粘起来。kernel 推进战斗 → present 生成 ViewModel → render 画出来。
 *
 * 两种模式：
 *   默认（单机）：世界跑在浏览器里，适合调手感与数值。
 *   ?net=server：世界在服务端（30 Hz 权威），本进程只发意图、收快照做插值。
 *     带 &room=ABCD 加入已有房间，否则新建一个并把房号显示在 HUD 上。
 *
 * 技能立即 applyIntent / send：动作游戏不等下一帧。
 */
import {
    applyIntent,
    applyTuning,
    createWorld,
    drainEvents,
    snapshot,
    step,
    DT,
    MAX_FRAME_DT,
    type Snapshot,
    type Tuning,
} from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createHud } from "../render/hud.ts";
import { createInput } from "./input.ts";
import { connect, type NetHandle } from "./net.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const seedParam = Number(params.get("seed"));
const realmParam = Number(params.get("realm") ?? 0);
const netMode = params.get("net") === "server";
const roomParam = params.get("room") ?? "";

const stage = document.querySelector("#stage") as HTMLElement;
const canvas = document.querySelector("#game") as HTMLCanvasElement;

const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput(canvas, stage);

/** HUD 按钮触发的即时动作（技能要立刻发，不能等下一帧）。 */
let pendingSkill: number | null = null;
let pendingRestart = false;

const hud = createHud({
    onSkill: (slot) => {
        pendingSkill = slot;
    },
    onRestart: () => {
        pendingRestart = true;
    },
});

/** 画布尺寸与宽高比。 */
let aspect = 1;

function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    aspect = width / height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/** 本地朝向：松手后保持上一次（不转身）。 */
let facing = Math.PI;

/** 把一帧视图数据交给渲染层。 */
function draw(cur: Snapshot, prev: Snapshot, alpha: number, selfId: string): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect, facing, selfId });
    scene.render(vm);
    hud.update(vm);
}

/**
 * 单机：世界跑在本进程，固定步长推进 + 插值。
 */
function startLocal(): void {
    const world = createWorld({
        seed: seedParam || randomSeed(),
        realmIndex: realmParam,
        playerName: "清和",
    });

    let cur: Snapshot = snapshot(world);
    let prev: Snapshot = cur;
    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        applyIntent(world, frame.move ? { type: "move", x: frame.move.x, z: frame.move.z } : { type: "move", x: 0, z: 0 });
        if (frame.move) facing = frame.facing;

        if (pendingSkill !== null) {
            applyIntent(world, { type: "skill", slot: pendingSkill });
            pendingSkill = null;
        }
        if (frame.skill !== null) applyIntent(world, { type: "skill", slot: frame.skill });

        if (frame.restart || pendingRestart) {
            applyIntent(world, { type: "restart" });
            pendingRestart = false;
        }

        acc += dt;
        while (acc >= DT) {
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            acc -= DT;
        }

        presenter.consume(drainEvents(world));
        presenter.update(dt);
        draw(cur, prev, acc / DT, world.players[0]?.id ?? "p1");

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/**
 * 联机：世界在服务端，本进程只发意图、收快照插值。
 * 快照 15 Hz，渲染帧率更高，所以 alpha 在两次快照之间插值。
 */
async function startNet(): Promise<void> {
    let net: NetHandle;
    try {
        net = await connect({ room: roomParam });
    } catch (error) {
        hud.showToast(`连接失败：${(error as Error).message}`);
        return;
    }

    hud.showRoom(net.code);
    if (!roomParam) hud.showToast(`房号 ${net.code}，把它发给队友`);

    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        // ---- 输入 → 上行意图 ----
        const frame = input.read();
        net.send(frame.move ? { type: "move", x: frame.move.x, z: frame.move.z } : { type: "move", x: 0, z: 0 });
        if (frame.move) facing = frame.facing;

        if (pendingSkill !== null) {
            net.send({ type: "skill", slot: pendingSkill });
            pendingSkill = null;
        }
        if (frame.skill !== null) net.send({ type: "skill", slot: frame.skill });

        if (frame.restart || pendingRestart) {
            net.send({ type: "restart" });
            pendingRestart = false;
        }

        // ---- 快照插值 ----
        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            presenter.consume(sampled.events);
        }

        presenter.update(dt);
        if (cur && prev) draw(cur, prev, alpha, net.playerId);

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 首局种子：没给 ?seed= 就每次不同（由 client 决定，内核不自取随机）。 */
function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

/**
 * 读调参文件（由 Tools/Apps/TuningEditor 生成）。
 * 放在启动前：数值必须在 createWorld 之前生效，否则第一局用的是旧值。
 * 文件不存在 / 读失败就当没调过，用默认值。
 */
async function loadTuning(): Promise<void> {
    try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/tuning.json`, { cache: "no-store" });
        if (!response.ok) return;
        applyTuning((await response.json()) as Tuning);
    } catch {
        // 没调参文件是正常情况，静默忽略。
    }
}

void loadTuning().then(() => {
    if (netMode) void startNet();
    else startLocal();
});
