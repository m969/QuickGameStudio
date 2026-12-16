/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序与转发。
 *
 * 两种运行模式：
 *   默认（单进程）：世界跑在本进程里，修改立即生效，适合开发。
 *   ?net=server（双进程）：世界由 src/server 推进，本进程只发意图、收快照做插值。
 */
import { applyIntent, createWorld, drainEvents, snapshot, step, DT, MAX_FRAME_DT } from "../kernel/index.ts";
import type { Snapshot } from "../kernel/index.ts";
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
const hud = createHud();
const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput(canvas, scene.pickGround);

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

/** 把一帧视图数据交给渲染层。dt 只给渲染层做瞬态动画用。 */
function draw(cur: Snapshot, prev: Snapshot, alpha: number, dt: number): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect });
    scene.render(vm, dt);
    hud.update(vm);
}

/** 本地世界模式：单进程，开发期默认走这条。 */
function startLocal(seed: number): void {
    const world = createWorld({ seed });
    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();

        // 输入逐帧覆盖写入世界；不累积成队列（连续方向输入没有"排队"的语义）。
        applyIntent(world, { type: "steer", x: frame.steer.x, z: frame.steer.z });
        if (frame.aim) applyIntent(world, { type: "aim", x: frame.aim.x, z: frame.aim.z });
        else applyIntent(world, { type: "aimClear" });

        // 重开只在结算画面生效：对局中点击是"开始跟随"，不是重开。
        if (frame.restart && world.phase === "over") applyIntent(world, { type: "restart" });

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
        draw(cur, prev, acc / DT, dt);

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

        const frame = input.read();
        net.send({ type: "steer", x: frame.steer.x, z: frame.steer.z });
        if (frame.aim) net.send({ type: "aim", x: frame.aim.x, z: frame.aim.z });
        else net.send({ type: "aimClear" });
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
