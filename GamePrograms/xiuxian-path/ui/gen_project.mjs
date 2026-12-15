#!/usr/bin/env node
/**
 * ui/gen_project.mjs —— 用代码生成 FairyGUI 工程（`.fairy` + package.xml + 组件 XML）
 *
 * 为什么用代码生成而不是手写 XML：
 *   1. 界面布局本来就是一串"名字 + 坐标 + 尺寸"，写在 JS 里能复用循环（12 个格子、5 张任务卡）；
 *   2. 改布局只改这张表，不用在几百行 XML 里找节点；
 *   3. 生成的工程是标准 FairyGUI XML，既能被 ofgui 发布，也能用官方编辑器打开继续可视化调整。
 *
 * 输出：ui/project/（MyProject.fairy + assets/XiuxianHud/package.xml + Hud.xml）
 * 之后由 `npm run publish` 调 ofgui 发布成 .fui。
 *
 * 约定：**全部界面放在一个组件里**（Hud），子节点按语义命名（top.cultBar、bag.c6.name……），
 *       运行时只按名字取节点改文本/宽度，不动态造对象——这样不需要嵌套组件资源，
 *       也绕开了当前 Web 运行时"GList 虚拟列表未实现"的缺口。
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.join(HERE, "project");
const PKG_DIR = path.join(PROJECT_DIR, "assets", "XiuxianHud");

/** 设计分辨率：界面按 1440×900 排版，运行时整体等比缩放适配窗口。 */
export const DESIGN = { width: 1440, height: 900 };

/** 配色（与游戏内 canvas 的深色调一致）。 */
const C = {
    panel: "#0e141e",
    panelLine: "#2a3446",
    ink: "#e8eefc",
    dim: "#93a0b8",
    faint: "#6b7789",
    gold: "#d8b45c",
    cult: "#7fc4ff",
    hp: "#59c08a",
    track: "#1b2331",
    btn: "#1b2434",
};

/** 节点累加器：id 必须唯一，这里自动编号。 */
let seq = 0;
const nodes = [];

/** 一个矩形（作为背景/填充条/按钮底）。 */
function rect(name, x, y, w, h, fill, line) {
    nodes.push(
        `<graph id="n${seq++}_${name.replace(/\./g, "_")}" name="${name}" xy="${x},${y}" size="${w},${h}"` +
            ` type="rect" lineSize="${line ? 1 : 0}" lineColor="${line ?? fill}" fillColor="${fill}"/>`
    );
}

/** 一段文本。align/颜色/字号都可选，缺省按正文处理。 */
function text(name, x, y, w, h, content, opts = {}) {
    const size = opts.size ?? 13;
    const color = opts.color ?? C.ink;
    const align = opts.align ?? "left";
    const vAlign = opts.vAlign ?? "middle";
    nodes.push(
        `<text id="n${seq++}_${name.replace(/\./g, "_")}" name="${name}" xy="${x},${y}" size="${w},${h}"` +
            ` fontSize="${size}" color="${color}" align="${align}" vAlign="${vAlign}"` +
            (opts.singleLine === false ? "" : ' singleLine="true"') +
            ` text="${escapeXml(content)}"/>`
    );
}

function escapeXml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------- 顶栏
function buildTopBar() {
    const x = 10;
    const y = 10;
    const w = DESIGN.width - 20;
    const h = 64;
    rect("top.bg", x, y, w, h, C.panel, C.panelLine);

    text("top.realmName", x + 18, y + 8, 90, 26, "炼气", { size: 20, color: C.gold });
    text("top.realmIndex", x + 18, y + 34, 90, 18, "第 1 境", { size: 11, color: C.faint });

    // 修为条
    text("top.cultText", x + 120, y + 8, 300, 18, "修为 0 / 120", { size: 12, color: C.dim });
    rect("top.cultTrack", x + 120, y + 28, w - 300, 8, C.track);
    rect("top.cultBar", x + 120, y + 28, 1, 8, C.cult);

    // 气血条
    text("top.hpText", x + 120, y + 40, 300, 16, "气血 0 / 0", { size: 12, color: C.dim });
    rect("top.hpTrack", x + 120, y + 56, w - 300, 6, C.track);
    rect("top.hpBar", x + 120, y + 56, 1, 6, C.hp);
}

// ---------------------------------------------------------------- 道体（属性三列）
function buildStats() {
    const x = 10;
    const y = 84;
    const w = 260;
    rect("stats.bg", x, y, w, 196, C.panel, C.panelLine);
    text("stats.title", x + 14, y + 8, 120, 22, "道体", { size: 12, color: C.dim });

    // 列头：基础 / 装备 / 最终
    text("stats.colBase", x + w - 156, y + 10, 46, 18, "基础", { size: 10, color: C.faint, align: "right" });
    text("stats.colBonus", x + w - 104, y + 10, 46, 18, "装备", { size: 10, color: C.faint, align: "right" });
    text("stats.colFinal", x + w - 52, y + 10, 42, 18, "最终", { size: 10, color: C.faint, align: "right" });

    const rows = [
        ["maxHp", "气血上限"],
        ["atk", "攻击"],
        ["def", "防御"],
        ["cultSpeed", "修炼速率"],
    ];
    rows.forEach(([key, label], index) => {
        const rowY = y + 36 + index * 34;
        text(`stat.${key}.label`, x + 14, rowY, 92, 20, label, { size: 12, color: C.dim });
        text(`stat.${key}.base`, x + w - 156, rowY, 46, 20, "0", { size: 12, color: C.faint, align: "right" });
        text(`stat.${key}.bonus`, x + w - 104, rowY, 46, 20, "—", { size: 12, color: C.hp, align: "right" });
        text(`stat.${key}.final`, x + w - 52, rowY, 42, 20, "0", { size: 12, color: C.ink, align: "right" });
    });
}

// ---------------------------------------------------------------- 任务
function buildQuests() {
    const x = 10;
    const y = 292;
    const w = 260;
    const cardH = 92;
    rect("quests.bg", x, y, w, 24 + cardH * 5 + 8, C.panel, C.panelLine);
    text("quests.title", x + 14, y + 8, 120, 22, "任务", { size: 12, color: C.dim });

    for (let i = 0; i < 5; i += 1) {
        const cardY = y + 32 + i * cardH;
        rect(`quest.${i}.bg`, x + 8, cardY, w - 16, cardH - 8, "#141b26", "#243044");
        // 左侧金色/青色状态条：由运行时改宽度表示进度，也顺手当"状态色"
        rect(`quest.${i}.status`, x + 8, cardY, 3, cardH - 8, C.cult);
        text(`quest.${i}.title`, x + 18, cardY + 6, w - 36, 20, "", { size: 13 });
        text(`quest.${i}.goal`, x + 18, cardY + 24, w - 36, 18, "", { size: 11, color: C.dim });
        rect(`quest.${i}.track`, x + 18, cardY + 44, w - 52, 4, C.track);
        rect(`quest.${i}.bar`, x + 18, cardY + 44, 1, 4, C.cult);
        text(`quest.${i}.reward`, x + 18, cardY + 50, w - 36, 16, "", { size: 10, color: C.faint });
        text(`quest.${i}.claim`, x + w - 78, cardY + 66, 56, 20, "领取", { size: 12, color: C.gold, align: "right" });
    }
}

// ---------------------------------------------------------------- 法宝
function buildEquip() {
    const x = 1172;
    const y = 84;
    const w = 258;
    rect("equip.bg", x, y, w, 128, C.panel, C.panelLine);
    text("equip.title", x + 14, y + 8, 120, 22, "法宝", { size: 12, color: C.dim });

    ["weapon", "armor", "talisman"].forEach((slot, index) => {
        const rowY = y + 34 + index * 30;
        text(`equip.${slot}.label`, x + 14, rowY, 46, 22, "", { size: 11, color: C.dim });
        text(`equip.${slot}.name`, x + 66, rowY, w - 84, 22, "", { size: 12, align: "right" });
    });
}

// ---------------------------------------------------------------- 须弥袋（12 格）
function buildBag() {
    const x = 1172;
    const y = 220;
    const w = 258;
    const cell = 58;
    const gap = 4;
    rect("bag.bg", x, y, w, 32 + cell * 3 + gap * 2 + 10, C.panel, C.panelLine);
    text("bag.title", x + 14, y + 8, 120, 22, "须弥袋", { size: 12, color: C.dim });

    for (let i = 0; i < 12; i += 1) {
        const col = i % 4;
        const row = Math.floor(i / 4);
        const cx = x + 10 + col * (cell + gap);
        const cy = y + 32 + row * (cell + gap);
        rect(`bag.${i}.bg`, cx, cy, cell, cell, "#141b26", "#243044");
        text(`bag.${i}.name`, cx + 3, cy + 14, cell - 6, 28, "", { size: 10, align: "center", singleLine: false });
        text(`bag.${i}.count`, cx + 3, cy + cell - 18, cell - 8, 14, "", { size: 10, color: C.dim, align: "right" });
    }
}

// ---------------------------------------------------------------- 见闻（日志）
function buildLog() {
    const x = 1172;
    const y = 458;
    const w = 258;
    rect("log.bg", x, y, w, 154, C.panel, C.panelLine);
    text("log.title", x + 14, y + 8, 120, 22, "见闻", { size: 12, color: C.dim });

    for (let i = 0; i < 6; i += 1) {
        text(`log.${i}`, x + 12, y + 34 + i * 19, w - 24, 18, "", { size: 11, color: i === 5 ? C.ink : C.faint });
    }
}

// ---------------------------------------------------------------- 底栏（提示 + 两个按钮）
function buildBottom() {
    const x = 10;
    const y = DESIGN.height - 74;
    const w = DESIGN.width - 20;
    rect("bottom.bg", x, y, w, 64, C.panel, C.panelLine);
    text("bottom.hint", x + 16, y + 8, w - 320, 48, "", { size: 12, color: C.faint, singleLine: false });

    rect("btn.meditate.bg", x + w - 268, y + 14, 120, 36, C.btn, "#3a4a63");
    text("btn.meditate.label", x + w - 268, y + 14, 120, 36, "打 坐", { size: 14, align: "center", color: C.ink });

    rect("btn.break.bg", x + w - 136, y + 14, 120, 36, "#20283a", "#3a4a63");
    text("btn.break.label", x + w - 136, y + 14, 120, 36, "突 破", { size: 14, align: "center", color: C.dim });
}

// ---------------------------------------------------------------- 调试抽屉
function buildDebug() {
    // 放在右侧面板下方，避免压住法宝/须弥袋（右栏到 612 结束）。
    const x = DESIGN.width - 150;
    const y = 630;
    const w = 140;
    rect("debug.bg", x, y, w, 24 + 4 * 30, "#0b111a", "#2a3446");
    text("debug.title", x + 10, y + 4, w - 20, 20, "调试", { size: 11, color: C.faint });

    [
        ["cultivation", "修为 +200"],
        ["herb", "灵草 ×5"],
        ["sword", "寒霜剑 ×1"],
        ["realm", "升一境"],
    ].forEach(([key, label], index) => {
        const by = y + 26 + index * 30;
        rect(`debug.${key}.bg`, x + 8, by, w - 16, 24, C.btn, "#2a3446");
        text(`debug.${key}.label`, x + 8, by, w - 16, 24, label, { size: 11, align: "center", color: C.dim });
    });
}

// ---------------------------------------------------------------- 主组件 + 工程文件
function buildComponent() {
    return `<?xml version="1.0" encoding="utf-8"?>
<component size="${DESIGN.width},${DESIGN.height}">
  <displayList>
    ${nodes.join("\n    ")}
  </displayList>
</component>
`;
}

async function main() {
    // 工程已存在时默认不覆盖：一旦在官方编辑器里调过布局，重跑生成器会把改动冲掉。
    // 需要重建时显式 `node gen_project.mjs --force`。
    const force = process.argv.includes("--force");
    if (!force && existsSync(path.join(PROJECT_DIR, "XiuxianHud.fairy"))) {
        console.log("工程已存在，跳过生成（要重建请加 --force）。当前工程的排版来源以文件为准。");
        return;
    }

    buildTopBar();
    buildStats();
    buildQuests();
    buildEquip();
    buildBag();
    buildLog();
    buildBottom();
    buildDebug();

    await mkdir(PKG_DIR, { recursive: true });

    // 工程文件：type 必须是目标运行时名（这里走 Pixi）
    await writeFile(
        path.join(PROJECT_DIR, "XiuxianHud.fairy"),
        `<?xml version="1.0" encoding="utf-8"?>
<projectDescription id="xphud0001" type="Pixi" version="5.0.0">
  <settings>
    <binaryFormat>true</binaryFormat>
    <textureSize>1024</textureSize>
    <compressPNG>true</compressPNG>
  </settings>
  <packages>
    <package id="pkgxphud" name="XiuxianHud" path="assets/XiuxianHud"/>
  </packages>
</projectDescription>
`,
        "utf8"
    );

    // 包描述：name 带 .xml 后缀，path 是所在目录（ofgui 的解析规则）
    await writeFile(
        path.join(PKG_DIR, "package.xml"),
        `<?xml version="1.0" encoding="utf-8"?>
<packageDescription id="pkgxphud">
  <resources>
    <component id="comphud" name="Hud.xml" path="/" exported="true"/>
  </resources>
  <publish name="XiuxianHud"/>
</packageDescription>
`,
        "utf8"
    );

    await writeFile(path.join(PKG_DIR, "Hud.xml"), buildComponent(), "utf8");
    console.log(`已生成工程：${path.relative(HERE, PROJECT_DIR)}（节点 ${nodes.length} 个）`);
}

await main();
