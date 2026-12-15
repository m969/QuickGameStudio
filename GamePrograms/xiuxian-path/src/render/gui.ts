/**
 * render · FairyGUI 界面
 *
 * 定位：HUD 由 FairyGUI 包（`public/ui/XiuxianHud.fui`）渲染，本文件只做三件事：
 *   1. 起一个透明的 Pixi 画布叠在游戏画布上；
 *   2. 把 ViewModel 的数据写进 FGUI 节点（文本/宽度/颜色/可见性）；
 *   3. 用设计坐标做命中测试，把点击翻成语义 id 交给 client。
 *
 * 为什么命中自己做：当前 Web 运行时（@loongbones-engine/ui-fairygui）没有派发 CLICK，
 * GList / 九宫格也还没移植。界面的布局是我们的生成器定的，所以按设计坐标判断命中
 * 比等运行时补齐更可靠，也让"点击区域"这件事显式可见。
 *
 * 界面排版在 `ui/gen_project.mjs` 里定义（1440×900 设计分辨率），
 * 这里整体等比缩放并居中，不参与任何规则判断。
 */
import { Application } from "pixi.js";
import { GRoot, UIPackage, type GComponent, type GGraph, type GObject, type GTextField } from "@loongbones-engine/ui-fairygui";
import type { ViewModel } from "../present/presenter.ts";

/** 与 ui/gen_project.mjs 的 DESIGN 保持一致。 */
const DESIGN = { width: 1440, height: 900 };

/** 设计坐标里的可点击区域。命中顺序按数组顺序，先匹配先赢。 */
interface HitRegion {
    /** 语义 id：`meditate` / `bag.3` / `claim.3` / `debug.realm` … */
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface GuiHandle {
    update(vm: ViewModel): void;
    /** 窗口尺寸变化时重新适配。 */
    resize(width: number, height: number): void;
    /** 释放 pixi 与 FGUI 资源（本作单页运行，提供出来是为了完整性）。 */
    dispose(): void;
}

export interface GuiOptions {
    /** 点击回调：id 已经是语义化的，quest/背包会带上序号。 */
    onClick(id: string): void;
    /** 是否显示调试抽屉（dev 构建）。 */
    showDebug: boolean;
}

export async function createGui(options: GuiOptions): Promise<GuiHandle> {
    const app = new Application();
    await app.init({
        // 透明底：游戏画面由下面的 Canvas2D 负责，这里只画 UI。
        backgroundAlpha: 0,
        resizeTo: window,
        antialias: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        autoDensity: true,
    });

    const host = document.querySelector<HTMLElement>("#gui");
    if (!host) throw new Error("缺少 GUI 容器 #gui");
    const canvas = app.canvas;
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    host.append(canvas);

    // hitTest 用 pixi 自己的命中边界：FGUI 的悬停/按下要靠它找到顶层对象。
    GRoot.inst.attach({
        stage: app.stage,
        screen: app.screen,
        hitTest: (x: number, y: number) => app.renderer.events.rootBoundary.hitTest(x, y),
        view: canvas as unknown as HTMLCanvasElement,
    });
    GRoot.inst.syncScreenSize(window.innerWidth, window.innerHeight);

    await UIPackage.load("/ui/XiuxianHud.fui");
    const root = UIPackage.createObject("XiuxianHud", "Hud") as GComponent | null;
    if (!root) throw new Error("FairyGUI 包里找不到 Hud 组件");
    GRoot.inst.addChild(root);

    /** 当前缩放：设计坐标 → 屏幕像素。 */
    let scale = 1;
    let originX = 0;
    let originY = 0;

    function resize(width: number, height: number): void {
        GRoot.inst.syncScreenSize(width, height);
        // 等比缩放（contain）：界面不被拉伸变形，多出来的空间留黑边。
        scale = Math.min(width / DESIGN.width, height / DESIGN.height);
        originX = (width - DESIGN.width * scale) / 2;
        originY = (height - DESIGN.height * scale) / 2;
        root!.setScale(scale, scale);
        root!.setXY(originX, originY);
    }

    resize(window.innerWidth, window.innerHeight);

    // ---- 节点查找：名字写错立即报错，而不是静默不显示 ----
    function node(name: string): GObject {
        const found = root!.getChild(name);
        if (!found) throw new Error(`FairyGUI 界面缺少节点：${name}`);
        return found;
    }
    function label(name: string): GTextField {
        return node(name) as unknown as GTextField;
    }
    function bar(name: string): GGraph {
        return node(name) as unknown as GGraph;
    }

    /** 进度条：轨道宽度按设计坐标算好，这里只改填充宽度。 */
    function setBar(name: string, trackName: string, ratio: number): void {
        const track = bar(trackName);
        const fill = bar(name);
        fill.setSize(Math.max(1, track.width * clamp01(ratio)), fill.height);
    }

    // ---- 命中区域：与 gen_project.mjs 的坐标一一对应 ----
    const regions: HitRegion[] = [
        { id: "meditate", x: 1440 - 278, y: 900 - 60, w: 120, h: 36 },
        { id: "break", x: 1440 - 146, y: 900 - 60, w: 120, h: 36 },
    ];
    for (let i = 0; i < 12; i += 1) {
        const col = i % 4;
        const row = Math.floor(i / 4);
        regions.push({ id: `bag.${i}`, x: 1172 + 10 + col * 62, y: 220 + 32 + row * 62, w: 58, h: 58 });
    }
    // 任务卡上的「领取」：区域与 gen_project.mjs 的卡片布局一致（左栏 x=10、宽 260，按钮在 y+66）。
    const claimReady = new Set<number>();
    const CLAIM = { x: 192, w: 56, h: 20 };

    const debugRegions: HitRegion[] = options.showDebug
        ? ["cultivation", "herb", "sword", "realm"].map((key, index) => ({
              id: `debug.${key}`,
              x: DESIGN.width - 142,
              y: 84 + 26 + index * 30,
              w: 124,
              h: 24,
          }))
        : [];

    if (!options.showDebug) {
        node("debug.bg").visible = false;
        node("debug.title").visible = false;
        for (const key of ["cultivation", "herb", "sword", "realm"]) {
            node(`debug.${key}.bg`).visible = false;
            node(`debug.${key}.label`).visible = false;
        }
    }

    // ---- 点击：把客户端坐标换算回设计坐标再判区域 ----
    function onPointerDown(event: PointerEvent): void {
        const rect = canvas.getBoundingClientRect();
        const sx = event.clientX - rect.left;
        const sy = event.clientY - rect.top;
        const x = (sx - originX) / scale;
        const y = (sy - originY) / scale;

        for (const region of [...regions, ...debugRegions]) {
            if (x < region.x || x > region.x + region.w) continue;
            if (y < region.y || y > region.y + region.h) continue;
            options.onClick(region.id);
            return;
        }

        // 任务领取：只有 ready 的卡片响应。
        for (const index of claimReady) {
            const cy = 292 + 32 + index * 92 + 66;
            if (x >= CLAIM.x && x <= CLAIM.x + CLAIM.w && y >= cy && y <= cy + CLAIM.h) {
                options.onClick(`claim.${index}`);
                return;
            }
        }
    }

    canvas.addEventListener("pointerdown", onPointerDown);

    /** 上一次写进 FGUI 的值，避免每帧改文本。 */
    const shown = new Map<string, string>();

    function setLabel(name: string, value: string): void {
        if (shown.get(name) === value) return;
        shown.set(name, value);
        label(name).text = value;
    }

    function setVisible(name: string, visible: boolean): void {
        const target = node(name);
        if (target.visible !== visible) target.visible = visible;
    }

    function update(vm: ViewModel): void {
        const hud = vm.hud;

        // 顶栏
        setLabel("top.realmName", hud.realmName);
        setLabel("top.realmIndex", `第 ${hud.realmIndex + 1} 境`);
        setLabel("top.cultText", hud.need === null ? `修为 ${hud.cultivation}（圆满）` : `修为 ${hud.cultivation} / ${hud.need}`);
        setLabel("top.hpText", `气血 ${hud.hp} / ${hud.maxHp}`);
        setBar("top.cultBar", "top.cultTrack", hud.cultivationRatio);
        setBar("top.hpBar", "top.hpTrack", hud.hpRatio);
        paintBar("top.hpBar", hud.hpRatio <= 0.3 ? 0xe06a72 : 0x59c08a);

        // 道体（三列）
        for (const row of hud.stats) {
            setLabel(`stat.${row.key}.base`, row.base);
            setLabel(`stat.${row.key}.bonus`, row.bonus);
            setLabel(`stat.${row.key}.final`, row.final);
        }

        // 任务：5 张卡，按状态上色、进度、领取可见性
        claimReady.clear();
        hud.quests.slice(0, 5).forEach((quest, index) => {
            setLabel(`quest.${index}.title`, quest.title);
            setLabel(`quest.${index}.goal`, `${quest.goal}（${quest.progress}/${quest.count}）`);
            setLabel(`quest.${index}.reward`, `奖励：${quest.reward}`);
            setBar(`quest.${index}.bar`, `quest.${index}.track`, quest.progress / Math.max(1, quest.count));

            const color = quest.status === "ready" ? 0xd8b45c : quest.status === "done" ? 0x59c08a : quest.status === "locked" ? 0x3a4457 : 0x7fc4ff;
            paintFill(`quest.${index}.bar`, color);
            paintFill(`quest.${index}.status`, color);
            (node(`quest.${index}.title`) as unknown as GTextField).alpha = quest.status === "locked" ? 0.45 : 1;

            setVisible(`quest.${index}.claim`, quest.canClaim);
            if (quest.canClaim) claimReady.add(index);
        });

        // 法宝
        for (const slot of hud.equip) {
            setLabel(`equip.${slot.slot}.label`, slot.label);
            setLabel(`equip.${slot.slot}.name`, slot.empty ? "空" : slot.name);
        }

        // 须弥袋
        for (const cell of hud.bag) {
            setLabel(`bag.${cell.index}.name`, cell.empty ? "" : cell.name);
            setLabel(`bag.${cell.index}.count`, cell.empty || cell.count <= 1 ? "" : String(cell.count));
            paintBorder(`bag.${cell.index}.bg`, cell.empty ? 0x243044 : cell.kind === "equip" ? 0x6b5a2a : cell.kind === "consume" ? 0x3f6b46 : 0x3a4a63);
        }

        // 见闻：最后 6 条，越新越亮
        const lines = hud.log.slice(-6);
        for (let i = 0; i < 6; i += 1) {
            const text = lines[i] ?? "";
            setLabel(`log.${i}`, text);
            setVisible(`log.${i}`, text !== "");
            const field = label(`log.${i}`);
            field.color = i === lines.length - 1 ? 0xe8eefc : 0x6b7789;
        }

        // 底栏
        setLabel("bottom.hint", hud.meditating
            ? "打坐中：修为满速增长、缓慢回血，但挨打会被打断。点「起身」或按空格恢复。"
            : "W A S D / 方向键走动 · 靠近邪祟自动出手 · 空格打坐 · 1~9 用格内物品");
        setLabel("btn.meditate.label", hud.meditating ? "起 身" : "打 坐");
        paintFill("btn.meditate.bg", hud.meditating ? 0x7ce0c0 : 0x1b2434);
        setLabel("btn.break.label", "突 破");
        paintFill("btn.break.bg", hud.canBreakthrough ? 0xd8b45c : 0x20283a);
        (label("btn.break.label") as GTextField).color = hud.canBreakthrough ? 0x20180a : 0x6b7789;
    }

    /** 改填充色（graph）。 */
    function paintFill(name: string, color: number): void {
        const target = bar(name);
        if (target.color !== color) target.color = color;
    }

    /** 单元格描边：GGraph 没有公开的 lineColor，只能按颜色重画一次。 */
    const borderPaint = new Map<string, number>();
    function paintBorder(name: string, color: number): void {
        if (borderPaint.get(name) === color) return;
        borderPaint.set(name, color);
        bar(name).drawRect(1, color, 1, 0x141b26, 1);
    }

    /** 进度条颜色（同 paintFill，单独命名表达意图）。 */
    function paintBar(name: string, color: number): void {
        paintFill(name, color);
    }

    const onResize = (): void => resize(window.innerWidth, window.innerHeight);
    window.addEventListener("resize", onResize);

    return {
        update,
        resize,
        dispose() {
            window.removeEventListener("resize", onResize);
            canvas.removeEventListener("pointerdown", onPointerDown);
            root?.dispose();
            GRoot.inst.release();
            app.destroy();
        },
    };
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}
