/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成 ViewModel → render 画出来；本文件只负责时序、输入转发与 UI 状态。
 *
 * 两种运行模式：
 *   默认（单机开发）：世界跑在本进程里，内容从 public/data/ 加载，改代码立即生效。
 *   ?net=server（联机）：世界由 src/server 推进，本进程只发意图、收快照做插值；
 *                       内容表由服务端 hello 下发，玩家 id 存 localStorage 用于读档。
 */
import {
    DT,
    INTERACT_RANGE,
    MAX_FRAME_DT,
    MAX_NAME_LENGTH,
    addPlayer,
    applyIntent,
    createWorld,
    drainEvents,
    getMonsterDef,
    snapshotFor,
    step,
    type Content,
    type GameEvent,
    type Intent,
    type Snapshot,
    type Vec2,
} from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createHud } from "../render/hud.ts";
import { createInput, type ClickTarget, type InputHandle } from "./input.ts";
import { connectServer, type NetHandle } from "./net.ts";
import { loadContent } from "./loader.ts";
import "../render/hud.css";

const params = new URLSearchParams(location.search);
const netMode = params.get("net") === "server";
const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;

/** 客户端侧 UI 状态（不进入内核，只影响显示哪些面板）。 */
interface UiState {
    dialogueNpcId: string | null;
    inventoryOpen: boolean;
    /** 点击远处 NPC 后记下的目标，走到交谈距离内自动打开对话。 */
    pendingNpcId: string | null;
}

/** 一局游戏运行时的胶水：持有 scene/presenter/hud/input 与每帧渲染入口。 */
interface GameShell {
    ui: UiState;
    input: InputHandle;
    renderFrame(cur: Snapshot, prev: Snapshot, alpha: number, dt: number, events: GameEvent[]): void;
}

/** 两点水平距离。 */
function distance2D(ax: number, az: number, bx: number, bz: number): number {
    return Math.hypot(bx - ax, bz - az);
}

/**
 * 建立渲染/HUD/输入的自然外壳。
 * @param content     已校验的内容表
 * @param initialSnapshot 首份快照（用于初始化状态与最初一帧）
 * @param sendIntent  意图出口：单机直接 applyIntent，联机 POST 到服务端
 * @param netMode     是否联机模式（只影响 HUD 文案）
 * @param isConnected 联机连接状态查询
 */
function createGameShell(
    content: Content,
    initialSnapshot: Snapshot,
    sendIntent: (intent: Intent) => void,
    netMode: boolean,
    isConnected: () => boolean
): GameShell {
    const presenter = new Presenter(content);
    const scene = createScene(canvas, content);
    const ui: UiState = { dialogueNpcId: null, inventoryOpen: false, pendingNpcId: null };
    const state = { snapshot: initialSnapshot, aspect: 1 };

    /** 当前快照下离玩家最近且在交谈距离内的 NPC。 */
    function nearestNpcId(snapshot: Snapshot): string | null {
        const self = snapshot.self;
        let best: string | null = null;
        let bestDistance = INTERACT_RANGE;
        for (const npc of content.zone.npcs) {
            const distance = distance2D(self.x, self.z, npc.x, npc.z);
            if (distance <= bestDistance) {
                best = npc.id;
                bestDistance = distance;
            }
        }
        return best;
    }

    /** 打开某个 NPC 的对话面板；关掉背包避免叠层。 */
    function openDialogue(npcId: string): void {
        ui.dialogueNpcId = npcId;
        ui.pendingNpcId = null;
        ui.inventoryOpen = false;
    }

    /** 地面点击 → 命中妖物 / NPC / 空地（按世界坐标距离判定）。 */
    function resolveClick(point: Vec2): ClickTarget {
        const snapshot = state.snapshot;
        let bestMonster: { id: number; distance: number } | null = null;
        for (const monster of snapshot.monsters) {
            if (!monster.alive) continue;
            const def = getMonsterDef(content, monster.typeId);
            const threshold = def.radius + 1.2;
            const distance = distance2D(point.x, point.z, monster.x, monster.z);
            if (distance <= threshold && (bestMonster === null || distance < bestMonster.distance)) {
                bestMonster = { id: monster.id, distance };
            }
        }
        if (bestMonster !== null) return { kind: "monster", id: bestMonster.id };

        let bestNpc: { id: string; distance: number } | null = null;
        for (const npc of content.zone.npcs) {
            const distance = distance2D(point.x, point.z, npc.x, npc.z);
            if (distance <= 1.8 && (bestNpc === null || distance < bestNpc.distance)) {
                bestNpc = { id: npc.id, distance };
            }
        }
        if (bestNpc !== null) return { kind: "npc", id: bestNpc.id };

        return { kind: "ground" };
    }

    const input = createInput(canvas, scene.pickGround, resolveClick, {
        moveTo(point) {
            ui.dialogueNpcId = null;
            ui.pendingNpcId = null;
            sendIntent({ type: "moveTo", x: point.x, z: point.z });
        },
        selectMonster(id) {
            ui.dialogueNpcId = null;
            ui.pendingNpcId = null;
            sendIntent({ type: "target", entityId: id, chase: true });
        },
        interactNpc(npcId) {
            const npc = content.zone.npcs.find((entry) => entry.id === npcId);
            if (!npc) return;
            const self = state.snapshot.self;
            if (distance2D(self.x, self.z, npc.x, npc.z) <= INTERACT_RANGE) {
                openDialogue(npcId);
                return;
            }
            // 远处点 NPC：先走过去，进入交谈距离后自动打开对话。
            ui.dialogueNpcId = null;
            ui.pendingNpcId = npcId;
            sendIntent({ type: "moveTo", x: npc.x, z: npc.z });
        },
        useSkillKey(key) {
            const skill = content.skills.skills.find((entry) => entry.key === key);
            if (skill) sendIntent({ type: "useSkill", skillId: skill.id });
        },
        interact() {
            if (ui.dialogueNpcId !== null) {
                ui.dialogueNpcId = null;
                return;
            }
            const near = nearestNpcId(state.snapshot);
            if (near !== null) openDialogue(near);
        },
        toggleInventory() {
            ui.inventoryOpen = !ui.inventoryOpen;
            if (ui.inventoryOpen) ui.dialogueNpcId = null;
        },
        closePanels() {
            ui.dialogueNpcId = null;
            ui.inventoryOpen = false;
            ui.pendingNpcId = null;
        },
        cycleTarget() {
            const self = state.snapshot.self;
            const candidates = state.snapshot.monsters
                .filter((monster) => monster.alive && distance2D(self.x, self.z, monster.x, monster.z) <= 24)
                .map((monster) => ({
                    id: monster.id,
                    distance: distance2D(self.x, self.z, monster.x, monster.z),
                }))
                .sort((a, b) => a.distance - b.distance);
            if (candidates.length === 0) {
                sendIntent({ type: "clearTarget" });
                return;
            }
            const currentIndex = candidates.findIndex((entry) => entry.id === self.targetId);
            const next = candidates[(currentIndex + 1) % candidates.length];
            sendIntent({ type: "target", entityId: next.id, chase: false });
        },
    });

    const hud = createHud({
        useSkill: (skillId) => sendIntent({ type: "useSkill", skillId }),
        acceptQuest: (questId) => sendIntent({ type: "acceptQuest", questId }),
        turnInQuest: (questId) => sendIntent({ type: "turnInQuest", questId }),
        closeDialogue: () => {
            ui.dialogueNpcId = null;
        },
        toggleInventory: () => {
            ui.inventoryOpen = !ui.inventoryOpen;
            if (ui.inventoryOpen) ui.dialogueNpcId = null;
        },
        equipItem: (itemId) => sendIntent({ type: "equipItem", itemId }),
        unequipSlot: (slot) => sendIntent({ type: "unequipSlot", slot }),
        useItem: (itemId) => sendIntent({ type: "useItem", itemId }),
    });

    function resize(): void {
        const width = canvas.clientWidth || window.innerWidth;
        const height = canvas.clientHeight || window.innerHeight;
        state.aspect = width / height;
        scene.resize(width, height);
    }
    window.addEventListener("resize", resize);
    resize();

    function renderFrame(cur: Snapshot, prev: Snapshot, alpha: number, dt: number, events: GameEvent[]): void {
        state.snapshot = cur;

        if (ui.pendingNpcId !== null) {
            const pending = ui.pendingNpcId;
            if (nearestNpcId(cur) === pending) openDialogue(pending);
        }

        presenter.consume(events);
        presenter.update(dt);
        const vm = presenter.frame(cur, prev, alpha, {
            aspect: state.aspect,
            ui: {
                dialogueNpcId: ui.dialogueNpcId,
                inventoryOpen: ui.inventoryOpen,
                connected: isConnected(),
                netMode,
            },
        });
        scene.render(vm, dt);
        hud.update(vm, scene.project);
    }

    return { ui, input, renderFrame };
}

/** 单机开发模式：世界在浏览器进程里推进，内容表从 public/data/ 加载。 */
async function startLocal(): Promise<void> {
    const content = await loadContent();
    const seedParam = Number(params.get("seed"));
    const seed = Number.isFinite(seedParam) && seedParam > 0 ? seedParam >>> 0 : randomSeed();
    const world = createWorld({ seed, content });
    addPlayer(world, { id: "local", name: "无名修士" });

    let cur = snapshotFor(world, "local");
    let prev = cur;
    const shell = createGameShell(content, cur, (intent) => applyIntent(world, "local", intent), false, () => true);

    let acc = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = shell.input.read();
        applyIntent(world, "local", { type: "steer", x: frame.steer.x, z: frame.steer.z });
        if (Math.hypot(frame.steer.x, frame.steer.z) > 0.01) shell.ui.pendingNpcId = null;

        // 固定步长：渲染帧率与模拟频率解耦，剩下的零头作为插值 alpha。
        acc += dt;
        let events: GameEvent[] = [];
        while (acc >= DT) {
            prev = cur;
            step(world, DT);
            cur = snapshotFor(world, "local");
            const fresh = drainEvents(world);
            if (fresh.length > 0) events = events.concat(fresh);
            acc -= DT;
        }

        shell.renderFrame(cur, prev, acc / DT, dt, events);
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 联机模式：等待服务端 hello 后建立外壳，再按快照插值渲染。 */
function startNet(): void {
    const name = resolvePlayerName();
    let started = false;
    const net = connectServer({
        name,
        onHello(payload) {
            if (started) return;
            started = true;
            const shell = createGameShell(
                payload.content,
                payload.snapshot,
                (intent) => net.send(intent),
                true,
                () => net.isConnected()
            );
            startNetLoop(shell, net);
        },
    });
}

/** 联机主循环：按需发送方向键状态，收到快照后插值渲染。 */
function startNetLoop(shell: GameShell, net: NetHandle): void {
    let lastSteerSent = { x: 0, z: 0 };
    let lastSteerAt = 0;
    let last = performance.now();

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = shell.input.read();
        const steer = frame.steer;
        const moving = Math.hypot(steer.x, steer.z) > 0.001;
        const changed = Math.abs(steer.x - lastSteerSent.x) > 0.01 || Math.abs(steer.z - lastSteerSent.z) > 0.01;
        // 方向状态只在变化时发送，移动中每 250ms 补发一次防止丢包卡住。
        if (changed || (moving && now - lastSteerAt > 250)) {
            lastSteerSent = { x: steer.x, z: steer.z };
            lastSteerAt = now;
            net.send({ type: "steer", x: steer.x, z: steer.z });
        }
        if (moving) shell.ui.pendingNpcId = null;

        const sampled = net.sample(now);
        if (sampled) {
            shell.renderFrame(sampled.cur, sampled.prev, sampled.alpha, dt, sampled.events);
        }
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 联机玩家显示名：优先 ?name=，其次本地缓存，否则按随机后缀生成「散修xxxx」。 */
function resolvePlayerName(): string {
    const fromQuery = params.get("name");
    const stored = localStorage.getItem("xiuxian-world-name");
    const fallback = `散修${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`;
    const name = (fromQuery ?? stored ?? fallback).trim().slice(0, MAX_NAME_LENGTH) || "散修";
    localStorage.setItem("xiuxian-world-name", name);
    return name;
}

/** 首局种子：没给 ?seed= 就每次不同（由 client 决定，内核不自取随机）。 */
function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

/** 启动失败时把原因写到操作提示上，避免白屏无从查起。 */
function reportFatal(error: unknown): void {
    console.error(error);
    const hint = document.querySelector<HTMLElement>("#control-hint");
    if (hint) hint.textContent = `启动失败：${error instanceof Error ? error.message : String(error)}`;
}

if (netMode) {
    startNet();
} else {
    void startLocal().catch(reportFatal);
}
