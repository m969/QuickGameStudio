/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序与输入转发。
 *
 * 两种运行模式：
 *   默认（单进程）：世界跑在本进程里（1 名真人 + 4 名 AI 剑修），改代码立即生效。
 *   ?net=server（双进程）：世界由 src/server 推进，本进程只发意图、收快照做插值。
 */
import { applyIntent, createWorld, drainEvents, snapshot, step, DT, MAX_FRAME_DT } from "../kernel/index.ts";
import type { Intent, Snapshot } from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createHud } from "../render/hud.ts";
import { createInput } from "./input.ts";
import { connectServer } from "./net.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const netMode = params.get("net") === "server";
const seedParam = Number(params.get("seed"));

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const attackButton = document.querySelector<HTMLElement>("#attack-btn") as HTMLElement;
const joystickBase = document.querySelector<HTMLElement>("#joystick") as HTMLElement;
const joystickKnob = document.querySelector<HTMLElement>("#joystick-knob") as HTMLElement;

const scene = createScene(canvas);
const presenter = new Presenter();

/** 意图出口：本地模式直接 applyIntent，联机模式 POST 给服务端。 */
let sendIntent: (intent: Intent) => void = () => {};

const hud = createHud({
    restart: () => sendIntent({ type: "restart" }),
});

const input = createInput(
    canvas,
    scene.pickGround,
    { attackButton, joystickBase, joystickKnob },
    {
        chargeStart(aim) {
            // 画布蓄势先写瞄准点再开始蓄势；按钮蓄势清掉旧瞄准点，方向跟随移动朝向
            if (aim !== null) sendIntent({ type: "aim", x: aim.x, z: aim.z });
            else sendIntent({ type: "aimClear" });
            sendIntent({ type: "chargeStart" });
        },
        aimMove(point) {
            sendIntent({ type: "aim", x: point.x, z: point.z });
        },
        chargeEnd() {
            sendIntent({ type: "chargeEnd" });
            sendIntent({ type: "aimClear" });
        },
    }
);

/** 画布宽高比，相机高度按它算（竖屏会抬高相机）。 */
let aspect = 1;

function resize(): void {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    aspect = width / height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/** 把一帧视图数据交给渲染层。 */
function draw(cur: Snapshot, prev: Snapshot, alpha: number, dt: number): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect });
    scene.render(vm, dt);
    hud.update(vm, scene.project);
}

/** 本地世界模式：单进程，开发期默认走这条。 */
function startLocal(seed: number): void {
    const world = createWorld({ seed });
    sendIntent = (intent) => applyIntent(world, intent);

    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        sendIntent({ type: "steer", x: frame.steer.x, z: frame.steer.z });
        if (frame.restart) sendIntent({ type: "restart" });

        acc += dt;
        while (acc >= DT) {
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            acc -= DT;
        }

        presenter.consume(drainEvents(world));
        presenter.update(dt);
        draw(cur, prev, acc / DT, dt);

        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 服务端权威模式：只发意图，按收到快照的时间插值。 */
function startNet(): void {
    const net = connectServer();
    sendIntent = (intent) => net.send(intent);

    // 首份快照到达前没有东西可画；这里等的是网络数据，不是"防御空值"。
    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let last = performance.now();
    let lastSteer = { x: 0, z: 0 };
    let lastSteerAt = 0;

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        // 方向输入只在变化或松开时发送，移动中每 250ms 补发一次，避免每帧 POST 刷爆
        const moving = Math.hypot(frame.steer.x, frame.steer.z) > 0.001;
        const changed = Math.abs(frame.steer.x - lastSteer.x) > 0.01 || Math.abs(frame.steer.z - lastSteer.z) > 0.01;
        if (changed || (moving && now - lastSteerAt > 250)) {
            lastSteer = { x: frame.steer.x, z: frame.steer.z };
            lastSteerAt = now;
            net.send({ type: "steer", x: frame.steer.x, z: frame.steer.z });
        }
        if (frame.restart) net.send({ type: "restart" });

        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            presenter.consume(sampled.events);
        }

        presenter.update(dt);
        if (cur && prev) draw(cur, prev, alpha, dt);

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
