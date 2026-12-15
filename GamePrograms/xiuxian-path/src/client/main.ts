/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成视图数据 → canvas 画世界、FairyGUI 画界面。
 *
 * 存档：启动时向 server 取一份；之后每隔 AUTOSAVE_SECONDS（游戏内时间）
 *       在"有改动"时写回。单机也走 server，清浏览器缓存不会丢进度。
 */
import {
    AUTOSAVE_SECONDS,
    DT,
    MAX_FRAME_DT,
    applyIntent,
    captureSave,
    createWorld,
    drainEvents,
    snapshot,
    step,
    type SaveData,
    type World,
} from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/canvas.ts";
import { createGui, type GuiHandle } from "../render/gui.ts";
import { createInput } from "./input.ts";
import "../render/base.css";
import { loadSave, resetSave, writeSave } from "./save.ts";

/** dev 构建才显示调试抽屉（界面里对应 4 个按钮）。 */
const isDev = import.meta.env.DEV;

const canvas = document.querySelector<HTMLCanvasElement>("#game");
if (!canvas) throw new Error("缺少画布元素 #game");

const scene = createScene(canvas);
const presenter = new Presenter();
const input = createInput();

/** 画布尺寸：present 用短边决定"能看多远"。 */
let width = 0;
let height = 0;

function resize(): void {
    width = window.innerWidth;
    height = window.innerHeight;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

// ---- 世界：优先读存档，没有就开新局 ----
const seed = (Math.random() * 0xffffffff) >>> 0;
let world: World = createWorld({ seed });

/** 界面的点击语义在这里翻成意图（界面只报"点了什么"，不判断能不能做）。 */
function onGuiClick(id: string): void {
    if (id === "meditate") {
        applyIntent(world, { type: "meditate", on: !world.player.meditating });
        return;
    }
    if (id === "break") {
        applyIntent(world, { type: "breakthrough" });
        return;
    }
    if (id.startsWith("bag.")) {
        applyIntent(world, { type: "useSlot", index: Number(id.slice(4)) });
        return;
    }
    if (id.startsWith("claim.")) {
        const index = Number(id.slice(6));
        // 界面上只有可领取的卡片才会响应点击，但 id → questId 的映射仍以最近一帧为准。
        const quest = lastQuests[index];
        if (quest) applyIntent(world, { type: "claimQuest", id: quest.id });
        return;
    }
    if (id.startsWith("debug.")) {
        const action = id.slice(6);
        if (action === "cultivation") applyIntent(world, { type: "debugCultivation", amount: 200 });
        if (action === "herb") applyIntent(world, { type: "debugItem", itemId: "herb.spirit", count: 5 });
        if (action === "sword") applyIntent(world, { type: "debugItem", itemId: "sword.frost", count: 1 });
        if (action === "realm") applyIntent(world, { type: "debugRealm", realmIndex: world.player.realmIndex + 1 });
    }
}

/** 最近一帧的任务列表：点击「领取」时用它把下标翻成任务 id。 */
let lastQuests: Array<{ id: string }> = [];

/** GUI 异步加载（要取 .fui），加载完之前先只画世界。 */
let gui: GuiHandle | null = null;
void createGui({ onClick: onGuiClick, showDebug: isDev })
    .then((handle) => {
        gui = handle;
        handle.resize(width, height);
    })
    .catch((error: unknown) => {
        console.error("[gui] FairyGUI 界面加载失败", error);
    });

/** 存档时间戳与节流。内核不读时钟，时间戳在这里算好传进去。 */
let lastSaveAt = 0;
let saving = false;
let saveHinted = false;

async function boot(): Promise<void> {
    try {
        const restored = await loadSave();
        if (restored && restored.ok) {
            world = restored.world;
        } else if (restored && !restored.ok) {
            // 读失败不拦着玩：开新局并写清原因，旧存档文件仍在服务器上。
            console.warn("[存档]", restored.reason);
        }
    } catch (error) {
        console.warn("[存档] 读取失败，本次以新局开始", error);
    }

    requestAnimationFrame(loop);
}

/** 自动存档：游戏时间过了间隔且世界有改动才写，避免每帧发请求。 */
function maybeSave(): void {
    if (saving) return;
    if (!world.saveDirty) return;
    if (world.time - lastSaveAt < AUTOSAVE_SECONDS) return;

    lastSaveAt = world.time;
    saving = true;
    const data: SaveData = captureSave(world, Date.now());
    world.saveDirty = false;

    void writeSave(data)
        .catch((error: unknown) => {
            // 写失败把脏标记放回去，下个周期重试；只提示一次。
            world.saveDirty = true;
            if (!saveHinted) {
                saveHinted = true;
                console.warn("[存档] 保存失败", error);
            }
        })
        .finally(() => {
            saving = false;
        });
}

/** 清档：删服务器文件后重开一局（调试用）。 */
export async function resetAndReload(): Promise<void> {
    try {
        await resetSave();
    } catch (error) {
        console.warn("[存档] 清档失败", error);
    }
    world = createWorld({ seed: (Math.random() * 0xffffffff) >>> 0 });
    lastSaveAt = 0;
}

/** 主循环：固定步长推进，渲染帧率与 30Hz 模拟解耦。 */
let accumulator = 0;
let previous = performance.now();

function loop(now: number): void {
    const dt = Math.min((now - previous) / 1000, MAX_FRAME_DT);
    previous = now;

    const frame = input.read();

    // 离散操作先处理，再写连续方向：起身的同一帧就能走。
    if (frame.toggleMeditate) applyIntent(world, { type: "meditate", on: !world.player.meditating });
    if (frame.breakthrough) applyIntent(world, { type: "breakthrough" });
    if (frame.useSlot !== null) applyIntent(world, { type: "useSlot", index: frame.useSlot });
    applyIntent(world, { type: "steer", x: frame.steer.x, z: frame.steer.z });

    accumulator += dt;
    while (accumulator >= DT) {
        step(world, DT);
        accumulator -= DT;
    }

    presenter.consume(drainEvents(world));
    presenter.update(dt);

    const vm = presenter.frame(snapshot(world), { width, height });
    scene.render(vm);
    lastQuests = vm.hud.quests;
    gui?.update(vm);

    maybeSave();

    requestAnimationFrame(loop);
}

void boot();
