/**
 * render · HUD 与大厅
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。负责：
 *   - 大厅弹窗：模式选择、棋盘尺寸、人机执子/难度/交换规则、在线昵称/房间码
 *   - 顶栏：双方玩家与回合激活态、Swap 按钮、房间码复制、返回大厅
 *   - 舞台浮层：等待对手 / 胜负结算 / 轻提示
 *   - 底部状态条：回合提示、手数、双方目标边图例
 *
 * 不做规则判断：所有「当前轮到谁 / 是否可交换 / 胜负」都来自 present 的 ViewModel 与 main 提供的 HudMeta。
 */
import type { AiDifficulty, PlayerColor } from "../kernel/index.ts";
import type { ViewModel } from "../present/presenter.ts";

export interface OnlinePlayerView {
    id: string;
    name: string;
    color: 0 | PlayerColor;
    connected: boolean;
}

export interface OnlineView {
    code: string;
    size: number;
    swapEnabled: boolean;
    players: OnlinePlayerView[];
    myColor: 0 | PlayerColor;
    status: "connecting" | "open" | "error" | "closed";
    /** PinPlay 第三方会话标记：隐藏房间邀请 / 大厅 / 重开，按角色显示文案。 */
    pinplay?: { role: "host" | "player" | "spectator"; modeTitle: string };
}

export interface HudMeta {
    mode: "ai" | "local" | "online";
    size: number;
    difficulty?: AiDifficulty;
    humanColor?: PlayerColor;
    aiColor?: PlayerColor;
    aiThinking?: boolean;
    blackName: string;
    whiteName: string;
    blackConnected?: boolean;
    whiteConnected?: boolean;
    online?: OnlineView;
}

export interface LobbyStartAi {
    size: number;
    swapEnabled: boolean;
    difficulty: AiDifficulty;
    humanColor: PlayerColor;
}

export interface LobbyStartLocal {
    size: number;
}

export interface LobbyStartOnline {
    size: number;
    swapEnabled: boolean;
    room: string;
    name: string;
}

export interface LobbyPrefill {
    mode?: "ai" | "local" | "online";
    room?: string;
    name?: string;
}

export interface HudCallbacks {
    onStartAi(opts: LobbyStartAi): void;
    onStartLocal(opts: LobbyStartLocal): void;
    onStartOnline(opts: LobbyStartOnline): void;
    onSwap(): void;
    onRestart(): void;
    onOpenLobby(): void;
}

export interface HudHandle {
    update(vm: ViewModel, meta: HudMeta): void;
    openLobby(prefill?: LobbyPrefill): void;
    closeLobby(): void;
    setLobbyBusy(busy: boolean, text?: string): void;
    showLobbyError(message: string | null): void;
    /** PinPlay 入口启动失败时的错误遮罩（不回到普通大厅）。 */
    showPinPlayError(message: string | null): void;
    notify(message: string): void;
}

const ROOM_CODE_RE = /^[A-Z0-9]{3,12}$/;
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const must = <T extends HTMLElement = HTMLElement>(selector: string): T => {
        const element = doc.querySelector<T>(selector);
        if (!element) throw new Error(`HUD 缺少元素：${selector}`);
        return element;
    };

    // ---------- 大厅元素 ----------
    const lobby = must("#lobby");
    const modeTabs = Array.from(doc.querySelectorAll<HTMLButtonElement>(".mode-tab"));
    const sizeButtons = Array.from(doc.querySelectorAll<HTMLButtonElement>("#size-options .chip"));
    const sideButtons = Array.from(doc.querySelectorAll<HTMLButtonElement>("#side-options .chip"));
    const difficultyButtons = Array.from(doc.querySelectorAll<HTMLButtonElement>("#difficulty-options .chip"));
    const swapAi = must<HTMLInputElement>("#swap-ai");
    const swapOnline = must<HTMLInputElement>("#swap-online");
    const aiOptions = must("#ai-options");
    const onlineOptions = must("#online-options");
    const localOptions = must("#local-options");
    const onlineName = must<HTMLInputElement>("#online-name");
    const onlineRoom = must<HTMLInputElement>("#online-room");
    const roomRandom = must<HTMLButtonElement>("#room-random");
    const lobbyError = must("#lobby-error");
    const lobbyStart = must<HTMLButtonElement>("#lobby-start");

    // ---------- 顶栏 / 浮层元素 ----------
    const topMode = must("#top-mode");
    const playerBlack = must("#player-black");
    const playerWhite = must("#player-white");
    const blackName = must("#black-name");
    const whiteName = must("#white-name");
    const blackSub = must("#black-sub");
    const whiteSub = must("#white-sub");
    const swapButton = must<HTMLButtonElement>("#swap-btn");
    const roomChip = must<HTMLButtonElement>("#room-chip");
    const roomCode = must("#room-code");
    const menuButton = must<HTMLButtonElement>("#menu-btn");

    const waitingOverlay = must("#waiting-overlay");
    const waitingTitle = must("#waiting-title");
    const waitingSub = must("#waiting-sub");
    const waitingCode = must("#waiting-code");
    const waitingCopy = must<HTMLButtonElement>("#waiting-copy");

    const resultOverlay = must("#result-overlay");
    const resultEyebrow = must("#result-eyebrow");
    const resultTitle = must("#result-title");
    const resultSub = must("#result-sub");
    const resultRestart = must<HTMLButtonElement>("#result-restart");
    const resultLobby = must<HTMLButtonElement>("#result-lobby");

    const statusText = must("#status-text");
    const moveCount = must("#move-count");
    const toast = must("#toast");
    const pinplayError = must("#pinplay-error");
    const pinplayErrorText = must("#pinplay-error-text");

    // ---------- 大厅内部状态 ----------
    let lobbyMode: "ai" | "local" | "online" = "ai";
    let selectedSize = 11;
    let selectedSide: PlayerColor = 1;
    let selectedDifficulty: AiDifficulty = "normal";
    let lobbyBusy = false;

    function setText(el: HTMLElement, text: string): void {
        if (el.textContent !== text) el.textContent = text;
    }

    function setHidden(el: HTMLElement, hidden: boolean): void {
        if (el.hidden !== hidden) el.hidden = hidden;
    }

    function setClass(el: HTMLElement, name: string, on: boolean): void {
        if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
    }

    function startButtonLabel(): string {
        if (lobbyMode === "online") return "进入房间";
        if (lobbyMode === "local") return "开始双人";
        return "开始对弈";
    }

    function refreshLobby(): void {
        for (const tab of modeTabs) setClass(tab, "active", tab.dataset.mode === lobbyMode);
        for (const button of sizeButtons) setClass(button, "active", Number(button.dataset.size) === selectedSize);
        for (const button of sideButtons) setClass(button, "active", Number(button.dataset.side) === selectedSide);
        for (const button of difficultyButtons) {
            setClass(button, "active", button.dataset.difficulty === selectedDifficulty);
        }
        setHidden(aiOptions, lobbyMode !== "ai");
        setHidden(onlineOptions, lobbyMode !== "online");
        setHidden(localOptions, lobbyMode !== "local");
        if (!lobbyBusy) lobbyStart.textContent = startButtonLabel();
        lobbyStart.disabled = lobbyBusy;
    }

    function showLobbyError(message: string | null): void {
        if (!message) {
            setHidden(lobbyError, true);
            lobbyError.textContent = "";
            return;
        }
        lobbyError.textContent = message;
        setHidden(lobbyError, false);
    }

    // ---------- 大厅事件 ----------
    for (const tab of modeTabs) {
        tab.addEventListener("click", () => {
            lobbyMode = (tab.dataset.mode ?? "ai") as "ai" | "local" | "online";
            showLobbyError(null);
            refreshLobby();
        });
    }
    for (const button of sizeButtons) {
        button.addEventListener("click", () => {
            selectedSize = Number(button.dataset.size ?? 11);
            refreshLobby();
        });
    }
    for (const button of sideButtons) {
        button.addEventListener("click", () => {
            selectedSide = Number(button.dataset.side ?? 1) === 2 ? 2 : 1;
            refreshLobby();
        });
    }
    for (const button of difficultyButtons) {
        button.addEventListener("click", () => {
            const value = button.dataset.difficulty;
            selectedDifficulty = value === "easy" || value === "hard" ? value : "normal";
            refreshLobby();
        });
    }

    roomRandom.addEventListener("click", () => {
        let code = "";
        for (let i = 0; i < 4; i += 1) code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
        onlineRoom.value = code;
    });

    lobbyStart.addEventListener("click", () => {
        showLobbyError(null);
        if (lobbyMode === "ai") {
            callbacks.onStartAi({
                size: selectedSize,
                swapEnabled: swapAi.checked,
                difficulty: selectedDifficulty,
                humanColor: selectedSide,
            });
            return;
        }
        if (lobbyMode === "local") {
            callbacks.onStartLocal({ size: selectedSize });
            return;
        }
        const room = onlineRoom.value.trim().toUpperCase();
        if (!ROOM_CODE_RE.test(room)) {
            showLobbyError("房间码需为 3~12 位字母或数字（不含中文 / 符号）");
            onlineRoom.focus();
            return;
        }
        onlineRoom.value = room;
        const name = onlineName.value.trim().slice(0, 12);
        callbacks.onStartOnline({
            size: selectedSize,
            swapEnabled: swapOnline.checked,
            room,
            name,
        });
    });

    // ---------- 对局事件 ----------
    let activeRoomCode = "";
    let toastTimer: number | null = null;

    function copyText(text: string, okMessage: string): void {
        const clipboard = navigator.clipboard;
        if (!clipboard) {
            notify(`复制失败，请手动复制：${text}`);
            return;
        }
        void clipboard
            .writeText(text)
            .then(() => notify(okMessage))
            .catch(() => notify(`复制失败，请手动复制：${text}`));
    }

    function roomInviteLink(code: string): string {
        return `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
    }

    roomChip.addEventListener("click", () => {
        if (!activeRoomCode) return;
        copyText(roomInviteLink(activeRoomCode), `已复制房间邀请链接（${activeRoomCode}）`);
    });
    waitingCopy.addEventListener("click", () => {
        if (!activeRoomCode) return;
        copyText(roomInviteLink(activeRoomCode), `已复制房间邀请链接（${activeRoomCode}）`);
    });
    swapButton.addEventListener("click", () => callbacks.onSwap());
    resultRestart.addEventListener("click", () => callbacks.onRestart());
    resultLobby.addEventListener("click", () => callbacks.onOpenLobby());
    menuButton.addEventListener("click", () => callbacks.onOpenLobby());

    function notify(message: string): void {
        toast.textContent = message;
        toast.hidden = false;
        if (toastTimer !== null) window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => {
            toast.hidden = true;
            toastTimer = null;
        }, 1900);
    }

    const DIFFICULTY_LABEL: Record<AiDifficulty, string> = { easy: "简单", normal: "普通", hard: "困难" };

    /** 每帧同步：对局状态写 DOM（带简单缓存，避免无意义写入）。 */
    function update(vm: ViewModel, meta: HudMeta): void {
        const online = meta.online;
        const seatedPlayers = online ? online.players.filter((p) => p.color === 1 || p.color === 2) : [];
        const seatedCount = seatedPlayers.length;
        const bothConnected = seatedCount === 2 && seatedPlayers.every((p) => p.connected);
        const blackConnected = meta.mode === "online" ? seatedPlayers.find((p) => p.color === 1)?.connected === true : true;
        const whiteConnected = meta.mode === "online" ? seatedPlayers.find((p) => p.color === 2)?.connected === true : true;
        const winner = vm.board.winner;
        const over = vm.board.phase === "over";

        // 顶栏模式文字
        const pinplay = meta.mode === "online" ? online?.pinplay : undefined;
        const difficultyLabel = meta.difficulty ? DIFFICULTY_LABEL[meta.difficulty] : "";
        let modeLabel =
            meta.mode === "ai" ? `人机对战 · ${difficultyLabel}` : meta.mode === "local" ? "本地双人" : "在线对战";
        if (pinplay) {
            const roleLabel = pinplay.role === "host" ? "房主" : pinplay.role === "player" ? "玩家" : "观战";
            modeLabel = `PinPlay · ${pinplay.modeTitle} · ${roleLabel}`;
        } else if (meta.mode === "online" && online?.myColor === 0) {
            modeLabel += " · 观战";
        }
        setText(topMode, modeLabel);

        // 双方玩家信息
        setText(blackName, meta.blackName);
        setText(whiteName, meta.whiteName);
        const blackIsYou = meta.mode === "ai" ? meta.humanColor === 1 : meta.mode === "online" ? online?.myColor === 1 : false;
        const whiteIsYou = meta.mode === "ai" ? meta.humanColor === 2 : meta.mode === "online" ? online?.myColor === 2 : false;
        setText(
            blackSub,
            `上下相连${blackIsYou ? " · 你" : ""}${meta.mode === "online" && !blackConnected && meta.blackName ? " · 已断线" : ""}`
        );
        setText(
            whiteSub,
            `左右相连${whiteIsYou ? " · 你" : ""}${meta.mode === "online" && !whiteConnected && meta.whiteName && meta.whiteName !== "等待加入…" ? " · 已断线" : ""}`
        );
        setClass(playerBlack, "active", !over && vm.board.turn === 1);
        setClass(playerWhite, "active", !over && vm.board.turn === 2);
        setClass(playerBlack, "winner", over && winner === 1);
        setClass(playerWhite, "winner", over && winner === 2);

        // 底部状态提示
        let status = "";
        let canSwap = false;
        if (meta.mode === "online" && online) {
            const onlineWaiting = !over && !bothConnected;
            if (online.status !== "open") {
                status = onlineWaiting ? "联机连接中 / 重连中…" : "联机连接中 / 重连中…";
            } else if (onlineWaiting) {
                const waitingSeat = seatedCount < 2;
                if (pinplay) {
                    status = waitingSeat ? "等待玩家进入第三方游戏…" : "有玩家暂时离开，等待重连…";
                } else {
                    status = waitingSeat ? "等待对手加入房间…" : "对手已断线，等待重连…";
                }
            } else if (online.myColor === 0) {
                status = "观战中";
            } else if (over) {
                status = `对局结束 · ${winner === 1 ? "黑方胜" : "白方胜"}`;
            } else {
                status = vm.board.turn === online.myColor ? "轮到你落子" : "等待对手落子";
            }
            canSwap = !over && vm.board.swapAvailable && bothConnected && online.myColor === 2;
        } else if (meta.mode === "ai") {
            if (over) status = `对局结束 · ${winner === 1 ? "黑方胜" : "白方胜"}`;
            else if (meta.aiThinking) status = "AI 思考中…";
            else if (vm.board.turn === meta.humanColor) {
                status = vm.board.swapAvailable && meta.humanColor === 2 ? "轮到你落子（可交换执子）" : "轮到你落子";
            } else {
                status = "AI 回合";
            }
            canSwap = !over && vm.board.swapAvailable && !meta.aiThinking && meta.humanColor === 2;
        } else {
            if (over) status = `对局结束 · ${winner === 1 ? "黑方胜" : "白方胜"}`;
            else status = vm.board.turn === 1 ? "黑方落子" : "白方落子";
        }
        setText(statusText, status);
        setHidden(swapButton, !canSwap);
        setText(moveCount, `第 ${vm.board.moveCount} 手`);

        // 房间码（PinPlay 模式不展示邀请房间码 / 大厅入口）
        if (meta.mode === "online" && online && !pinplay) {
            activeRoomCode = online.code;
            setHidden(roomChip, false);
            setText(roomCode, online.code);
        } else {
            activeRoomCode = "";
            setHidden(roomChip, true);
        }
        setHidden(menuButton, Boolean(pinplay));

        // 等待对手 / 对手断线浮层
        const waitingVisible = meta.mode === "online" && online !== undefined && !over && !bothConnected;
        setHidden(waitingOverlay, !waitingVisible);
        if (waitingVisible) {
            setText(waitingCode, online.code);
            const opponentDisconnected = seatedCount >= 2;
            if (pinplay) {
                setText(waitingTitle, opponentDisconnected ? "玩家已断线" : "等待玩家进入…");
                setText(
                    waitingSub,
                    opponentDisconnected ? "座位会保留，等待重新连接…" : "等待 PinPlay 房间的玩家打开第三方游戏…"
                );
            } else {
                setText(waitingTitle, opponentDisconnected ? "对手已断线" : "等待对手加入…");
                setText(
                    waitingSub,
                    opponentDisconnected ? "对手暂时离开，座位会保留，等待重连…" : "把房间码或邀请链接发给对手："
                );
            }
        }

        // 结算浮层
        setHidden(resultOverlay, !over);
        if (over) {
            setText(resultTitle, winner === 1 ? "黑方胜利" : "白方胜利");
            setText(
                resultEyebrow,
                pinplay ? "PinPlay 对局 · 终局" : meta.mode === "online" ? "在线对战 · 终局" : "对局结束"
            );
            let sub = "";
            if (meta.mode === "online" && online) {
                if (online.myColor === 0) sub = `${winner === 1 ? "黑方" : "白方"}连通了两边 · 观战`;
                else sub = winner === online.myColor ? "你赢了！" : "你输了";
                if (pinplay) sub += " · 可关闭页面返回 PinPlay 房间";
            } else if (meta.mode === "ai") {
                sub = winner === meta.humanColor ? "你赢了！" : `AI 获胜（${difficultyLabel}）`;
            } else {
                sub = `${winner === 1 ? "黑方连通上下" : "白方连通左右"}，对局结束`;
            }
            setText(resultSub, sub);
            setText(resultRestart, meta.mode === "online" ? "再来一局 · 交换执子" : "再来一局");
            resultRestart.disabled = meta.mode === "online" && !bothConnected;
            setHidden(resultRestart, Boolean(pinplay));
            setHidden(resultLobby, Boolean(pinplay));
        }
    }

    function openLobby(prefill: LobbyPrefill = {}): void {
        if (prefill.room) {
            onlineRoom.value = prefill.room.toUpperCase();
            lobbyMode = prefill.mode ?? "online";
        } else if (prefill.mode) {
            lobbyMode = prefill.mode;
        }
        if (prefill.name !== undefined) onlineName.value = prefill.name;
        lobbyBusy = false;
        showLobbyError(null);
        refreshLobby();
        setHidden(lobby, false);
    }

    function closeLobby(): void {
        setHidden(lobby, true);
    }

    function setLobbyBusy(busy: boolean, text?: string): void {
        lobbyBusy = busy;
        lobbyStart.disabled = busy;
        lobbyStart.textContent = busy ? text ?? "连接中…" : startButtonLabel();
        if (busy) showLobbyError(null);
    }

    function showPinPlayError(message: string | null): void {
        if (!message) {
            setHidden(pinplayError, true);
            pinplayErrorText.textContent = "";
            return;
        }
        pinplayErrorText.textContent = message;
        setHidden(pinplayError, false);
    }

    refreshLobby();
    return { update, openLobby, closeLobby, setLobbyBusy, showLobbyError, showPinPlayError, notify };
}
