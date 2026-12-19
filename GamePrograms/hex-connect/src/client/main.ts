/**
 * client · 入口
 *
 * 定位：把四层粘起来——维护大厅 / 本地 / 在线三种对局状态，把输入转成核心 Intent，驱动渲染循环。
 *   kernel 世界（或服务端快照） → present 像素级 ViewModel → render Canvas2D + HUD
 *
 * 三种模式：
 *   ai     本地世界 + 内核 AI（chooseAiAction），人机对战
 *   local  本地世界，同一设备轮流落子
 *   online 服务端权威房间（SSE 快照 + POST 意图），支持观战 / 断线重连
 *
 * PinPlay 第三方接入：
 *   当 URL 带 pinplay_ticket / pinplay_embed 等入口参数时，跳过普通大厅，
 *   先向本游戏服务端兑换票据（服务端再向 PinPlay 兑换）拿到第三方 sessionKey，
 *   再用 sessionKey 连 /api/pinplay/stream 与 /api/pinplay/input；
 *   刷新时凭 sessionStorage 里的 sessionKey 恢复会话，不重复兑换一次性票据。
 */
import {
    BLACK,
    MAX_FRAME_DT,
    WHITE,
    applyIntent,
    chooseAiAction,
    createWorld,
    drainEvents,
    oppositeColor,
    snapshot,
    step,
    type AiDifficulty,
    type PlayerColor,
    type Snapshot,
    type World,
} from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/canvas.ts";
import {
    createHud,
    type HudMeta,
    type LobbyPrefill,
    type LobbyStartAi,
    type LobbyStartLocal,
    type LobbyStartOnline,
} from "../render/hud.ts";
import { createInput } from "./input.ts";
import {
    connectRoom,
    rememberPlayerName,
    resolvePlayerId,
    resolvePlayerName,
    type NetHandle,
    type NetPlayer,
    type RoomInfo,
} from "./net.ts";
import "../render/hud.css";

type Mode = "ai" | "local" | "online";

const params = new URLSearchParams(location.search);
const roomParam = (params.get("room") ?? "").trim().toUpperCase();

/** PinPlay 入口判定：票据 / 嵌入观战 / 已清理过的入口 URL / 会话恢复参数。 */
const isPinPlayEntry =
    params.has("pinplay_ticket") ||
    params.has("pinplay_room_id") ||
    params.get("pinplay_embed") === "1" ||
    params.get("pinplay") === "1" ||
    params.has("sessionKey");
const isEmbeddedView = params.get("pinplay_embed") === "1";
const PINPLAY_RESUME_KEY = "hex-connect:pinplay-session";
if (isPinPlayEntry) document.body.classList.add("pinplay-mode");
if (isEmbeddedView) document.body.classList.add("embedded-view");

/** 本游戏服务端 /api/pinplay/bootstrap 返回的第三方会话信息。 */
interface PinPlayClientInfo {
    sessionKey: string;
    roomId: string;
    modeId: string;
    modeTitle: string;
    size: number;
    swapEnabled: boolean;
    userId: string;
    displayName: string;
    role: "host" | "player" | "spectator";
    /** 本会话在 Hex 房间内部的玩家 id（用于识别自己执子 / 观战）。 */
    playerId: string;
}

interface PinPlayResumeInfo {
    sessionKey: string;
    roomId: string;
}

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const scene = createScene(canvas);
const presenter = new Presenter();

/** 画布 CSS 尺寸：present 用它算六边形棋盘布局。 */
let width = 0;
let height = 0;

function resize(): void {
    width = canvas.clientWidth || window.innerWidth;
    height = canvas.clientHeight || window.innerHeight;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
}
resize();

// ---------- 对局状态 ----------
let mode: Mode = "ai";
let lobbyOpen = true;
/** 每次离开 / 新开一局递增，用来让旧的 AI 定时器失效。 */
let gameToken = 0;

let difficulty: AiDifficulty = "normal";
let localWorld: World | null = null;
let localHumanColor: PlayerColor = BLACK;
let localAiColor: PlayerColor = WHITE;
let aiThinking = false;
let aiTimer: number | null = null;

let hoverCell: number | null = null;

let net: NetHandle | null = null;
let onlineSid = "";
let onlineRoom: RoomInfo | null = null;
let onlinePlayers: NetPlayer[] = [];
let hasOnlineSnapshot = false;
let lastLobbyNetError = false;
let pinplayInfo: PinPlayClientInfo | null = null;

const idleWorld = createWorld({ seed: 1, size: 11, swapEnabled: true });
let currentSnapshot: Snapshot = snapshot(idleWorld);

const hud = createHud({
    onStartAi: (opts) => startAiGame(opts),
    onStartLocal: (opts) => startLocalGame(opts),
    onStartOnline: (opts) => startOnlineGame(opts),
    onSwap: () => handleSwap(),
    onRestart: () => handleRestart(),
    onOpenLobby: () => openLobbyFromGame(),
});
if (isPinPlayEntry) hud.closeLobby();

function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

/** 离开当前对局：停 AI 定时器、关闭在线连接、清空本地世界；token 递增使旧回调失效。 */
function leaveCurrentGame(): void {
    gameToken += 1;
    if (aiTimer !== null) {
        window.clearTimeout(aiTimer);
        aiTimer = null;
    }
    aiThinking = false;
    if (net) {
        net.close();
        net = null;
    }
    localWorld = null;
    onlineRoom = null;
    onlinePlayers = [];
    onlineSid = "";
    hasOnlineSnapshot = false;
    lastLobbyNetError = false;
    hoverCell = null;
}

// ---------- 开局 ----------
function startAiGame(opts: LobbyStartAi): void {
    leaveCurrentGame();
    mode = "ai";
    lobbyOpen = false;
    difficulty = opts.difficulty;
    localHumanColor = opts.humanColor;
    localAiColor = oppositeColor(opts.humanColor);
    localWorld = createWorld({ seed: randomSeed(), size: opts.size, swapEnabled: opts.swapEnabled });
    presenter.reset();
    currentSnapshot = snapshot(localWorld);
    hud.closeLobby();
    scheduleAiMove();
}

function startLocalGame(opts: LobbyStartLocal): void {
    leaveCurrentGame();
    mode = "local";
    lobbyOpen = false;
    localWorld = createWorld({ seed: randomSeed(), size: opts.size, swapEnabled: false });
    presenter.reset();
    currentSnapshot = snapshot(localWorld);
    hud.closeLobby();
}

function startOnlineGame(opts: LobbyStartOnline): void {
    leaveCurrentGame();
    mode = "online";
    lobbyOpen = true;
    presenter.reset();

    const placeholder = createWorld({ seed: 1, size: opts.size, swapEnabled: opts.swapEnabled });
    currentSnapshot = snapshot(placeholder);
    onlineRoom = { code: opts.room, size: opts.size, swapEnabled: opts.swapEnabled };
    onlinePlayers = [];
    onlineSid = resolvePlayerId();
    hasOnlineSnapshot = false;
    lastLobbyNetError = false;

    const storedName = opts.name || resolvePlayerName();
    if (opts.name) rememberPlayerName(opts.name);
    hud.setLobbyBusy(true, "连接中…");
    net = connectRoom({
        room: opts.room,
        sid: onlineSid,
        name: storedName,
        size: opts.size,
        swapEnabled: opts.swapEnabled,
    });
}

// ---------- PinPlay 第三方会话 ----------
function readPinPlayResume(): PinPlayResumeInfo | null {
    try {
        const stored = JSON.parse(sessionStorage.getItem(PINPLAY_RESUME_KEY) ?? "null") as Partial<PinPlayResumeInfo> | null;
        if (stored && typeof stored.sessionKey === "string" && typeof stored.roomId === "string") {
            return { sessionKey: stored.sessionKey, roomId: stored.roomId };
        }
    } catch {
        sessionStorage.removeItem(PINPLAY_RESUME_KEY);
    }
    return null;
}

function savePinPlayResume(info: PinPlayClientInfo): void {
    try {
        sessionStorage.setItem(
            PINPLAY_RESUME_KEY,
            JSON.stringify({ sessionKey: info.sessionKey, roomId: info.roomId })
        );
    } catch {
        // 隐私模式等无法写 sessionStorage 时仍可继续当前页面对局
    }
}

async function requestPinPlayBootstrap(query: URLSearchParams): Promise<PinPlayClientInfo> {
    const response = await fetch(`/api/pinplay/bootstrap?${query.toString()}`, { cache: "no-store" });
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    if (!response.ok) {
        throw new Error(typeof body.message === "string" ? body.message : "PinPlay 启动失败，请稍后重试");
    }
    return body as unknown as PinPlayClientInfo;
}

async function bootstrapPinPlaySession(): Promise<PinPlayClientInfo> {
    const ticket = params.get("pinplay_ticket");
    const expectedRoomId = params.get("pinplay_room_id");
    const resume = readPinPlayResume();
    let info: PinPlayClientInfo;

    if (ticket) {
        try {
            info = await requestPinPlayBootstrap(new URLSearchParams({ pinplay_ticket: ticket }));
        } catch (error) {
            // 刷新时旧的一次性票据已消费：同一房间（若有 room 提示）则尝试用 sessionKey 恢复
            const ticketInvalid = error instanceof Error && error.message.includes("启动票据");
            if (!resume || (expectedRoomId && resume.roomId !== expectedRoomId) || !ticketInvalid) throw error;
            info = await requestPinPlayBootstrap(new URLSearchParams({ sessionKey: resume.sessionKey }));
        }
    } else if (resume) {
        try {
            info = await requestPinPlayBootstrap(new URLSearchParams({ sessionKey: resume.sessionKey }));
        } catch (error) {
            sessionStorage.removeItem(PINPLAY_RESUME_KEY);
            throw error;
        }
    } else {
        throw new Error("缺少 PinPlay 启动票据，请返回 PinPlay 房间重新启动");
    }

    savePinPlayResume(info);

    // 清理入口参数：保留 pinplay_embed（用于 iframe 观战布局）与 pinplay 标记，刷新时用 sessionKey 恢复
    const clean = new URL(location.href);
    clean.search = "";
    if (isEmbeddedView) clean.searchParams.set("pinplay_embed", "1");
    clean.searchParams.set("pinplay", "1");
    history.replaceState({}, "", `${clean.pathname}${clean.search}`);
    return info;
}

/** 进入 PinPlay 房间：不经过普通大厅，直接用 sessionKey 连接服务端。 */
function enterPinPlaySession(info: PinPlayClientInfo): void {
    pinplayInfo = info;
    mode = "online";
    lobbyOpen = false;
    presenter.reset();

    const placeholder = createWorld({ seed: 1, size: info.size, swapEnabled: info.swapEnabled });
    currentSnapshot = snapshot(placeholder);
    onlineRoom = { code: info.roomId, size: info.size, swapEnabled: info.swapEnabled };
    onlinePlayers = [];
    onlineSid = info.playerId;
    hasOnlineSnapshot = false;
    lastLobbyNetError = false;

    hud.closeLobby();
    hud.setLobbyBusy(false);
    net = connectRoom({
        room: info.roomId,
        sid: info.playerId,
        name: info.displayName,
        size: info.size,
        swapEnabled: info.swapEnabled,
        pinplaySessionKey: info.sessionKey,
    });
}

function openLobbyFromGame(): void {
    leaveCurrentGame();
    mode = "ai";
    difficulty = "normal";
    localHumanColor = BLACK;
    localAiColor = WHITE;
    currentSnapshot = snapshot(idleWorld);
    presenter.reset();
    lobbyOpen = true;
    const prefill: LobbyPrefill = { name: resolvePlayerName() };
    if (roomParam) prefill.room = roomParam;
    hud.openLobby(prefill);
}

// ---------- AI 调度 ----------
function scheduleAiMove(): void {
    if (mode !== "ai" || !localWorld) return;
    const world = localWorld;
    if (world.phase !== "playing" || world.turn !== localAiColor || aiThinking) return;
    aiThinking = true;
    const token = gameToken;
    if (aiTimer !== null) window.clearTimeout(aiTimer);
    aiTimer = window.setTimeout(() => {
        aiTimer = null;
        if (token !== gameToken || mode !== "ai" || localWorld !== world) return;
        const action = chooseAiAction(world, difficulty);
        if (action) {
            applyIntent(world, action);
            if (action.type === "swap") {
                // AI 是白方且选择交换：AI 改执黑、玩家改执白；内核仍轮到白方（现在由玩家落子）。
                const previousHuman = localHumanColor;
                localHumanColor = localAiColor;
                localAiColor = previousHuman;
                hud.notify("AI 交换执子，你改执白棋");
            }
        }
        aiThinking = false;
        scheduleAiMove();
    }, 260);
}

// ---------- 在线状态辅助 ----------
function myOnlineColor(): 0 | PlayerColor {
    if (mode !== "online") return 0;
    const me = onlinePlayers.find((player) => player.id === onlineSid);
    return me ? me.color : 0;
}

function onlineBothConnected(): boolean {
    const seated = onlinePlayers.filter((player) => player.color === 1 || player.color === 2);
    return seated.length === 2 && seated.every((player) => player.connected);
}

// ---------- 可操作性判断 ----------
function canHumanActNow(): boolean {
    if (mode === "local") {
        return localWorld !== null && localWorld.phase === "playing";
    }
    if (mode === "ai") {
        return (
            localWorld !== null &&
            localWorld.phase === "playing" &&
            !aiThinking &&
            localWorld.turn === localHumanColor
        );
    }
    if (mode === "online") {
        if (!net || !onlineRoom || !hasOnlineSnapshot || net.status() !== "open") return false;
        if (currentSnapshot.phase !== "playing") return false;
        const myColor = myOnlineColor();
        if (myColor === 0 || currentSnapshot.turn !== myColor) return false;
        return onlineBothConnected();
    }
    return false;
}

function canSwapNow(): boolean {
    if (!canHumanActNow()) return false;
    if (mode === "ai") {
        return localWorld !== null && localHumanColor === 2 && localWorld.turn === WHITE && localWorld.swapAvailable;
    }
    if (mode === "online") {
        return currentSnapshot.swapAvailable && myOnlineColor() === WHITE;
    }
    return false;
}

// ---------- 玩家操作 ----------
function handleCanvasClick(clientX: number, clientY: number): void {
    const cell = scene.pickCell(clientX, clientY);
    if (cell === null) return;
    if (!canHumanActNow()) return;
    if (currentSnapshot.cells[cell] !== 0) return;

    if (mode === "online") {
        net?.send({ type: "place", index: cell });
        return;
    }
    if (!localWorld) return;
    applyIntent(localWorld, { type: "place", index: cell });
    if (mode === "ai") scheduleAiMove();
}

function handleSwap(): void {
    if (!canSwapNow()) return;
    if (mode === "ai" && localWorld) {
        applyIntent(localWorld, { type: "swap" });
        const previousHuman = localHumanColor;
        localHumanColor = localAiColor;
        localAiColor = previousHuman;
        hud.notify("已交换执子，你改执黑棋");
        scheduleAiMove();
        return;
    }
    if (mode === "online" && net) {
        net.send({ type: "swap" });
        hud.notify("已请求交换执子");
    }
}

function handleRestart(): void {
    if (pinplayInfo) return; // PinPlay 对局终局后房间由平台结束，不支持第三方页面重开
    if (currentSnapshot.phase !== "over") return;
    if (mode === "online" && net) {
        if (net.status() === "open") net.send({ type: "restart" });
        return;
    }
    if (!localWorld) return;
    if (mode === "ai" && aiTimer !== null) {
        window.clearTimeout(aiTimer);
        aiTimer = null;
    }
    applyIntent(localWorld, { type: "restart" });
    if (mode === "ai") {
        aiThinking = false;
        scheduleAiMove();
    }
}

// ---------- 输入 ----------
const input = createInput(canvas, {
    onMove(clientX, clientY) {
        hoverCell = scene.pickCell(clientX, clientY);
    },
    onLeave() {
        hoverCell = null;
    },
    onClick(clientX, clientY) {
        handleCanvasClick(clientX, clientY);
    },
    onKey(key) {
        if (key === "r" && currentSnapshot.phase === "over" && !pinplayInfo) handleRestart();
    },
});

// ---------- HUD 元信息 ----------
function buildMeta(): HudMeta {
    if (mode === "online") {
        const black = onlinePlayers.find((player) => player.color === 1);
        const white = onlinePlayers.find((player) => player.color === 2);
        return {
            mode: "online",
            size: onlineRoom?.size ?? currentSnapshot.size,
            blackName: black?.name ?? "等待加入…",
            whiteName: white?.name ?? "等待加入…",
            blackConnected: black?.connected ?? false,
            whiteConnected: white?.connected ?? false,
            online: onlineRoom
                ? {
                      code: onlineRoom.code,
                      size: onlineRoom.size,
                      swapEnabled: onlineRoom.swapEnabled,
                      players: onlinePlayers,
                      myColor: myOnlineColor(),
                      status: net?.status() ?? "closed",
                      pinplay: pinplayInfo
                          ? { role: pinplayInfo.role, modeTitle: pinplayInfo.modeTitle }
                          : undefined,
                  }
                : undefined,
        };
    }
    if (mode === "ai") {
        const humanIsBlack = localHumanColor === BLACK;
        return {
            mode: "ai",
            size: currentSnapshot.size,
            difficulty,
            humanColor: localHumanColor,
            aiColor: localAiColor,
            aiThinking,
            blackName: humanIsBlack ? "玩家" : "AI 棋手",
            whiteName: humanIsBlack ? "AI 棋手" : "玩家",
        };
    }
    return {
        mode: "local",
        size: currentSnapshot.size,
        blackName: "黑方玩家",
        whiteName: "白方玩家",
    };
}

// ---------- 主循环 ----------
let lastFrame = performance.now();

function loop(now: number): void {
    const dt = Math.min((now - lastFrame) / 1000, MAX_FRAME_DT);
    lastFrame = now;

    if (mode === "online" && net) {
        const update = net.take();
        if (update) {
            onlineRoom = update.room;
            onlinePlayers = update.players;
            hasOnlineSnapshot = true;
            currentSnapshot = update.snapshot;
            presenter.consume(update.events);
            if (lobbyOpen) {
                lobbyOpen = false;
                hud.setLobbyBusy(false);
                hud.closeLobby();
            }
            lastLobbyNetError = false;
        }

        // 还没收到首份快照时若连接报错，把错误显示在大厅并恢复按钮，允许用户重试。
        if (lobbyOpen && !hasOnlineSnapshot && net.status() === "error" && !lastLobbyNetError) {
            lastLobbyNetError = true;
            hud.setLobbyBusy(false);
            hud.showLobbyError("连接服务端失败：请确认已运行 npm run serve，或检查网络后重试");
        }
    } else if ((mode === "ai" || mode === "local") && localWorld) {
        step(localWorld, dt);
        currentSnapshot = snapshot(localWorld);
        presenter.consume(drainEvents(localWorld));
    }

    presenter.update(dt);

    let effectiveHover: number | null = null;
    if (hoverCell !== null && currentSnapshot.phase === "playing" && currentSnapshot.cells[hoverCell] === 0) {
        if (canHumanActNow()) effectiveHover = hoverCell;
    }
    const vm = presenter.frame(currentSnapshot, currentSnapshot, 0, {
        width,
        height,
        hoverCell: effectiveHover,
    });
    scene.render(vm);
    hud.update(vm, buildMeta());

    requestAnimationFrame(loop);
}

// 启动：PinPlay 入口自动兑换 / 恢复会话进入房间；普通入口打开大厅（?room= 预填在线对战）。
async function start(): Promise<void> {
    if (isPinPlayEntry) {
        try {
            const info = await bootstrapPinPlaySession();
            enterPinPlaySession(info);
        } catch (error) {
            document.body.classList.add("pinplay-mode");
            hud.closeLobby();
            hud.showPinPlayError(error instanceof Error ? error.message : "PinPlay 启动失败，请稍后重试");
        }
        requestAnimationFrame(loop);
        return;
    }
    hud.openLobby({ room: roomParam || undefined, name: resolvePlayerName() });
    requestAnimationFrame(loop);
}

void start();

window.addEventListener("beforeunload", () => {
    if (net) net.close();
    input.dispose();
});
