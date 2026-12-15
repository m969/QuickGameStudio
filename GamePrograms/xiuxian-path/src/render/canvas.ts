/**
 * render · 2D 俯视画面
 *
 * 定位：五层里唯一"画像素"的地方之一（另一半是 hud 写 DOM）。
 *       只按 ViewModel 画：投影、半径、比例都在 present 算好了，这里不做规则判断。
 *
 * 输入：createScene(canvas) → { resize, render }
 * 副作用：持有 CanvasRenderingContext2D 并每帧重绘整屏。
 */
import type { BallView, ViewModel } from "../present/presenter.ts";
import { PALETTE } from "./palette.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
}

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境不支持 Canvas 2D");

    /** devicePixelRatio 缩放后的实际像素尺寸。 */
    let width = 0;
    let height = 0;

    function resize(nextWidth: number, nextHeight: number): void {
        width = nextWidth;
        height = nextHeight;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(vm: ViewModel): void {
        const g = ctx!;

        drawBackdrop(g, width, height, vm);

        // 世界边界：玩家能看到"山野到哪儿为止"。
        const half = vm.mapHalf * vm.projection.scale;
        g.strokeStyle = PALETTE.boundary;
        g.lineWidth = 2;
        g.strokeRect(vm.projection.centerX - half, vm.projection.centerY - half, half * 2, half * 2);

        for (const drop of vm.drops) drawDrop(g, drop);
        for (const enemy of vm.enemies) drawEnemy(g, enemy);
        drawPlayer(g, vm);
        for (const floater of vm.floaters) drawFloater(g, floater);
    }

    return { resize, render };
}

/** 底色 + 网格：网格随相机平移，视觉上不会"粘住"。 */
function drawBackdrop(g: CanvasRenderingContext2D, width: number, height: number, vm: ViewModel): void {
    const gradient = g.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, PALETTE.sky0);
    gradient.addColorStop(1, PALETTE.sky1);
    g.fillStyle = gradient;
    g.fillRect(0, 0, width, height);

    // 网格间距固定 2 个世界单位；offset 来自玩家位置，所以走动时地面会动。
    const spacing = 2 * vm.projection.scale;
    const offsetX = mod(vm.projection.centerX, spacing);
    const offsetY = mod(vm.projection.centerY, spacing);

    g.strokeStyle = PALETTE.grid;
    g.lineWidth = 1;
    g.beginPath();
    for (let x = offsetX; x < width; x += spacing) {
        g.moveTo(x, 0);
        g.lineTo(x, height);
    }
    for (let y = offsetY; y < height; y += spacing) {
        g.moveTo(0, y);
        g.lineTo(width, y);
    }
    g.stroke();

    // 中心十字：给出"出生点/山门"的定位感。
    g.strokeStyle = PALETTE.gridStrong;
    g.beginPath();
    g.moveTo(vm.projection.centerX - 18, vm.projection.centerY);
    g.lineTo(vm.projection.centerX + 18, vm.projection.centerY);
    g.moveTo(vm.projection.centerX, vm.projection.centerY - 18);
    g.lineTo(vm.projection.centerX, vm.projection.centerY + 18);
    g.stroke();
}

/** 玩家：圆 + 朝向指针 + 打坐时的吐纳圈。 */
function drawPlayer(g: CanvasRenderingContext2D, vm: ViewModel): void {
    const player = vm.player;

    if (player.meditating) {
        g.strokeStyle = "rgba(124, 224, 192, 0.45)";
        g.lineWidth = 2;
        g.beginPath();
        g.arc(player.x, player.y, player.radius * 2.1, 0, Math.PI * 2);
        g.stroke();
    }

    g.fillStyle = player.meditating ? PALETTE.playerMeditate : PALETTE.playerFill;
    g.beginPath();
    g.arc(player.x, player.y, player.radius, 0, Math.PI * 2);
    g.fill();

    // 朝向：一根短线，比箭头省事且不会在转身时抖动。
    g.strokeStyle = PALETTE.playerRim;
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(player.x, player.y);
    g.lineTo(
        player.x + Math.cos(player.heading) * player.radius * 1.9,
        player.y + Math.sin(player.heading) * player.radius * 1.9
    );
    g.stroke();

    // 血条：满血时不画，避免视野里全是条。
    if (player.hpRatio < 0.999) drawBar(g, player.x, player.y - player.radius - 10, player.radius * 2.4, 4, player.hpRatio, PALETTE.hpPlayer);
}

/** 敌人：按种类配色，受击闪白，带血条。 */
function drawEnemy(g: CanvasRenderingContext2D, enemy: BallView): void {
    const isDemon = enemy.variant === "demon";
    g.fillStyle = enemy.hurt > 0 ? "#ffffff" : isDemon ? PALETTE.demonFill : PALETTE.ghostFill;
    g.beginPath();
    g.arc(enemy.x, enemy.y, enemy.radius, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = isDemon ? PALETTE.demonRim : PALETTE.ghostRim;
    g.lineWidth = 2;
    g.stroke();

    drawBar(g, enemy.x, enemy.y - enemy.radius - 8, enemy.radius * 2.2, 3, enemy.hpRatio, PALETTE.hpEnemy);
}

/** 掉落物：菱形 + 描边。 */
function drawDrop(g: CanvasRenderingContext2D, drop: BallView): void {
    const size = Math.max(4, drop.radius * 1.1);
    g.save();
    g.translate(drop.x, drop.y);
    g.rotate(Math.PI / 4);
    g.fillStyle = PALETTE.dropFill;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.strokeStyle = PALETTE.dropRim;
    g.lineWidth = 1.5;
    g.strokeRect(-size / 2, -size / 2, size, size);
    g.restore();
}

/** 飘字：伤害/暴击/受伤/拾取四种颜色，随寿命淡出并向上飘。 */
function drawFloater(g: CanvasRenderingContext2D, floater: ViewModel["floaters"][number]): void {
    const color =
        floater.kind === "crit"
            ? PALETTE.crit
            : floater.kind === "hurt"
              ? PALETTE.hurt
              : floater.kind === "item"
                ? PALETTE.item
                : floater.kind === "note"
                  ? PALETTE.note
                  : PALETTE.damage;

    g.save();
    g.globalAlpha = Math.max(0, Math.min(1, floater.life));
    g.fillStyle = color;
    g.font = `${floater.kind === "crit" ? 700 : 600} ${floater.kind === "crit" ? 20 : 15}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.fillText(floater.text, floater.x, floater.y);
    g.restore();
}

/** 一根小血条（底 + 填充）。 */
function drawBar(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    ratio: number,
    color: string
): void {
    const left = x - width / 2;
    g.fillStyle = PALETTE.hpBack;
    g.fillRect(left, y, width, height);
    g.fillStyle = color;
    g.fillRect(left, y, width * Math.max(0, Math.min(1, ratio)), height);
}

/** 正数取模（负坐标时也要落在 [0, mod) 内）。 */
function mod(value: number, m: number): number {
    if (m <= 0) return 0;
    return ((value % m) + m) % m;
}
