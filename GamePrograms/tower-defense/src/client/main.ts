/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序与转发。
 *
 * 两种运行模式：
 *   默认（单进程）：世界跑在本进程里，修改立即生效，适合开发。
 *   ?net=server（双进程）：世界由 src/server 推进，本进程只发意图、收快照做插值。
 *
 * 客户端状态（选了哪种塔、选中哪座塔）放在本文件：
 *   它是"界面焦点"不是规则数据，不进 world，也不影响对局复现。
 */
import { applyIntent, createWorld, drainEvents, snapshot, step, towerAt, DT, MAX_FRAME_DT } from "../kernel/index.ts";
import type { Snapshot, TowerId } from "../kernel/index.ts";
import { Presenter, worldToCell } from "../present/presenter.ts";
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
function draw(
    cur: Snapshot,
    prev: Snapshot,
    alpha: number,
    dt: number,
    opts: { placing: TowerId | null; hover: { x: number; z: number } | null; selectedId: number | null }
): void {
    const vm = presenter.frame(cur, prev, alpha, { aspect, ...opts });
    scene.render(vm, dt);
    hud.update(vm);
}

/** 指针落点 → 建造预览格；没选塔类型时不需要预览。 */
function hoverFor(frame: { aim: { x: number; z: number } | null }, placing: TowerId | null): { x: number; z: number } | null {
    if (placing === null || frame.aim === null) return null;
    return worldToCell(frame.aim.x, frame.aim.z);
}

/** 本地世界模式：单进程，开发期默认走这条。 */
function startLocal(seed: number): void {
    const world = createWorld({ seed });
    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();

    // 客户端选中状态：不进 world。
    let placing: TowerId | null = null;
    let selectedId: number | null = null;

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();

        // 建造栏 / 数字键：点同卡 = 取消选中；选塔类型时清掉塔选中态。
        if (frame.placingToggle !== null) {
            placing = placing === frame.placingToggle ? null : frame.placingToggle;
            selectedId = null;
        }

        // 塔操作条：对选中的塔动手。
        if (frame.action !== null && selectedId !== null) {
            if (frame.action === "upgrade") {
                applyIntent(world, { type: "upgrade", id: selectedId });
            } else {
                applyIntent(world, { type: "sell", id: selectedId });
                selectedId = null;
            }
        }

        // 画布点击：选了塔类型 = 建塔；否则 = 选中已有塔（点空地取消）。
        // 建塔成败由 kernel 判定，失败会产 rejected 事件，HUD 给原因。
        if (frame.tap !== null && world.phase !== "won" && world.phase !== "lost") {
            const cell = worldToCell(frame.tap.x, frame.tap.z);
            if (placing !== null) {
                applyIntent(world, { type: "build", tower: placing, x: cell.x, z: cell.z });
            } else {
                const tower = towerAt(world, cell.x, cell.z);
                selectedId = tower === undefined ? null : tower.id;
            }
        }

        // 重开只在结算画面生效：对局中的点击是建塔/选中，不是重开。
        if (frame.restart && (world.phase === "won" || world.phase === "lost")) {
            applyIntent(world, { type: "restart" });
            placing = null;
            selectedId = null;
        }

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
        draw(cur, prev, acc / DT, dt, { placing, hover: hoverFor(frame, placing), selectedId });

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

    let placing: TowerId | null = null;
    let selectedId: number | null = null;

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();

        if (frame.placingToggle !== null) {
            placing = placing === frame.placingToggle ? null : frame.placingToggle;
            selectedId = null;
        }
        if (frame.action !== null && selectedId !== null) {
            if (frame.action === "upgrade") net.send({ type: "upgrade", id: selectedId });
            else {
                net.send({ type: "sell", id: selectedId });
                selectedId = null;
            }
        }
        if (frame.tap !== null && cur !== null && cur.phase !== "won" && cur.phase !== "lost") {
            const cell = worldToCell(frame.tap.x, frame.tap.z);
            if (placing !== null) {
                net.send({ type: "build", tower: placing, x: cell.x, z: cell.z });
            } else {
                const tower = cur.towers.find((t) => t.x === cell.x && t.z === cell.z);
                selectedId = tower === undefined ? null : tower.id;
            }
        }
        if (frame.restart && cur !== null && (cur.phase === "won" || cur.phase === "lost")) {
            net.send({ type: "restart" });
            placing = null;
            selectedId = null;
        }

        const sampled = net.sample(now);
        if (sampled) {
            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            presenter.consume(sampled.events);
        }

        presenter.update(dt);
        if (cur !== null && prev !== null) {
            draw(cur, prev, alpha, dt, { placing, hover: hoverFor(frame, placing), selectedId });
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
