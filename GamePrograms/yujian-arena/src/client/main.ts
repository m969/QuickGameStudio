/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 / 接收服务端快照 → present 生成 ViewModel → render 画出来；
 *   本文件只负责时序、输入转发、视角本地预测、开始 / 加入房间 UI。
 *
 * 两种运行模式：
 *   本地演练（?net=local 或探测不到 /api/health）：本进程跑世界，1 真人 + 3 名机器人。
 *   在线房间（?net=server 或探测到同源服务端）：SSE 收快照 + POST 发意图，多真人房间（最多 8 人）。
 *
 * 视角约定：本人 yaw/pitch 由客户端本地预测并随意图发给服务端（服务端以其为权威写入世界），
 *           相机用预测值渲染，鼠标转向不被 15 Hz 快照拖慢；其余玩家与飞行物按快照插值。
 */
import {
    applyIntent,
    BOT_COUNT,
    BOT_NAMES,
    createWorld,
    addPlayer,
    drainEvents,
    DT,
    MAX_FRAME_DT,
    MAX_NAME_LENGTH,
    MODE_CONFIGS,
    PITCH_MAX,
    PITCH_MIN,
    ROOM_CODE_PATTERN,
    TEAM_BOT_COUNT,
    normalizeGameMode,
    snapshot,
    step,
    SWORD,
    SPIRIT_IDS,
    hasLineOfSight,
    type AimRay,
    type GameModeId,
} from "../kernel/index.ts";
import type { Intent, Snapshot } from "../kernel/index.ts";
import { cameraPose } from "../present/camera.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/scene.ts";
import { createAudio } from "../render/audio.ts";
import { createHud } from "../render/hud.ts";
import { createInput, type InputFrame } from "./input.ts";
import { connectRoom, rememberPlayerName, resolvePlayerId, resolvePlayerName } from "./net.ts";
import "../render/hud.css";

/** 本地演练用本地玩家 id。 */
const LOCAL_ID = "local";

const params = new URLSearchParams(location.search);

const canvas = document.querySelector<HTMLCanvasElement>("#game") as HTMLCanvasElement;
const startOverlay = document.querySelector<HTMLElement>("#start") as HTMLElement;
const startMode = document.querySelector<HTMLElement>("#start-mode") as HTMLElement;
const startBtn = document.querySelector<HTMLButtonElement>("#start-btn") as HTMLButtonElement;
const startTip = document.querySelector<HTMLElement>("#start-tip") as HTMLElement;
const joinFields = document.querySelector<HTMLElement>("#join-fields") as HTMLElement;
const inputRoom = document.querySelector<HTMLInputElement>("#input-room") as HTMLInputElement;
const inputName = document.querySelector<HTMLInputElement>("#input-name") as HTMLInputElement;
const joystickBase = document.querySelector<HTMLElement>("#joystick") as HTMLElement;
const joystickKnob = document.querySelector<HTMLElement>("#joystick-knob") as HTMLElement;
const fireBtn = document.querySelector<HTMLElement>("#btn-fire") as HTMLElement;
const spiritBtn = document.querySelector<HTMLElement>("#btn-spirit") as HTMLElement;
const thunderBtn = document.querySelector<HTMLElement>("#btn-thunder") as HTMLElement;
const dashBtn = document.querySelector<HTMLElement>("#btn-dash") as HTMLElement;
const soundToggle = document.querySelector<HTMLButtonElement>("#sound-toggle") as HTMLButtonElement;
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#mode-picker .mode-option"));
const selectedMode: { value: GameModeId } = { value: normalizeGameMode(params.get("mode")) };

const scene = createScene(canvas);
const presenter = new Presenter();
const audio = createAudio();

/** 当前模式与身份。 */
let netMode = false;
let selfId = "";
let viewYaw = 0;
let viewPitch = 0;
let aspect = 1;

/** 意图出口：本地模式直接 applyIntent，在线模式串行 POST 给服务端。 */
let sendIntent: (intent: Intent) => void = () => {};

const input = createInput(canvas, {
    joystickBase,
    joystickKnob,
    fireButton: fireBtn,
    spiritButton: spiritBtn,
    thunderButton: thunderBtn,
    dashButton: dashBtn,
});

const hud = createHud({
    restart: () => {
        if (selfId) sendIntent({ type: "restart", playerId: selfId });
    },
    onLoadout: (weaponId, artifactId, spiritId) => {
        if (selfId) sendIntent({ type: "loadout", playerId: selfId, weaponId, artifactId, spiritId });
    },
});

function resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    aspect = width / height;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

/** 角度归一化到 (-π, π]。 */
function wrapAngle(angle: number): number {
    let value = angle;
    while (value > Math.PI) value -= Math.PI * 2;
    while (value <= -Math.PI) value += Math.PI * 2;
    return value;
}

function clampPitch(pitch: number): number {
    if (pitch < PITCH_MIN) return PITCH_MIN;
    if (pitch > PITCH_MAX) return PITCH_MAX;
    return pitch;
}

/** 屏幕空间轴（右 / 前）按当前视角转成世界空间移动向量。 */
function screenToWorld(right: number, forward: number, yaw: number): { x: number; z: number } {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    // 屏幕右侧向量：(-cos yaw, sin yaw)，与相机 / 法宝出膛推导一致
    const rx = -Math.cos(yaw);
    const rz = Math.sin(yaw);
    const x = fx * forward + rx * right;
    const z = fz * forward + rz * right;
    const length = Math.hypot(x, z);
    if (length > 1) return { x: x / length, z: z / length };
    return { x, z };
}

/**
 * 由当前渲染相机姿态生成准星射线（屏幕中心 = 相机沿视线方向）。
 * 起点 / 方向与 present/camera.ts 的越肩相机公式严格一致，保证五行灵器 / 天雷落点就是准星所指点。
 */
function aimRayFrom(self: { x: number; z: number }): AimRay {
    const pose = cameraPose({ x: self.x, z: self.z, yaw: viewYaw, pitch: viewPitch }, { aspect });
    const dx = pose.target.x - pose.position.x;
    const dy = pose.target.y - pose.position.y;
    const dz = pose.target.z - pose.position.z;
    const length = Math.hypot(dx, dy, dz);
    return {
        x: pose.position.x,
        y: pose.position.y,
        z: pose.position.z,
        dx: dx / length,
        dy: dy / length,
        dz: dz / length,
    };
}

/** 从快照里取本人平面位置并生成准星射线。 */
function aimRayForSnapshot(snap: Snapshot): AimRay {
    const self = snap.players.find((player) => player.id === selfId);
    if (!self) throw new Error("aim: 快照中缺少本人");
    return aimRayFrom(self);
}

/** 视角同步：开局、重生、重开时把预测视角对齐到权威快照。 */
function syncViewFrom(cur: Snapshot, prev: Snapshot): void {
    const curSelf = cur.players.find((player) => player.id === selfId);
    const prevSelf = prev.players.find((player) => player.id === selfId);
    if (!curSelf || !prevSelf) return;
    const restarted = cur.time + 0.05 < prev.time || (prev.phase === "over" && cur.phase === "playing");
    const respawned = curSelf.alive && !prevSelf.alive;
    if (restarted || respawned) {
        viewYaw = curSelf.yaw;
        viewPitch = curSelf.pitch;
    }
}

/**
 * 触屏辅助瞄准：按住剑气 / 五行灵器 / 天雷时，把视角轻微往准星附近（约 ±17°）的最近敌人带一点。
 * 只作用于本地预测视角，最终仍以发送给服务端的 yaw/pitch 为准；桌面键鼠不启用。
 */
function maybeAimAssist(snap: Snapshot, frame: InputFrame, dt: number): void {
    if (!document.body.classList.contains("touch")) return;
    if (!frame.fire && !frame.spirit && !frame.thunder) return;
    const self = snap.players.find((player) => player.id === selfId);
    if (!self || !self.alive) return;

    let found = false;
    let bestScore = 0.28;
    let bestYaw = 0;
    let bestPitch = 0;

    for (const other of snap.players) {
        if (other.id === selfId || !other.alive) continue;
        // 4v4 不吸附队友
        if (snap.mode === "team4v4" && self.team !== null && other.team === self.team) continue;
        const dx = other.x - self.x;
        const dz = other.z - self.z;
        const distance = Math.hypot(dx, dz);
        if (distance > 42) continue;
        // 被当前模式掩体（含移动掩体）遮挡视线的目标不触发辅助瞄准
        if (!hasLineOfSight(self.x, self.z, other.x, other.z, snap.time, snap.mode)) continue;
        const targetYaw = Math.atan2(dx, dz);
        const dyaw = wrapAngle(targetYaw - viewYaw);
        const targetPitch = Math.atan2(1.15 - SWORD.muzzleHeight, Math.max(distance, 1.2));
        const dpitch = targetPitch - viewPitch;
        if (Math.abs(dyaw) > 0.3 || Math.abs(dpitch) > 0.2) continue;
        const score = Math.abs(dyaw) + Math.abs(dpitch) * 0.5;
        if (score < bestScore) {
            bestScore = score;
            bestYaw = dyaw;
            bestPitch = dpitch;
            found = true;
        }
    }
    if (!found) return;

    const k = Math.min(1, dt * 10) * 0.55;
    viewYaw = wrapAngle(viewYaw + bestYaw * k);
    viewPitch = clampPitch(viewPitch + bestPitch * k);
}

/** 每帧共用：推进表现层并把 ViewModel 交给渲染与 HUD。 */
function drawFrame(
    cur: Snapshot,
    prev: Snapshot,
    alpha: number,
    dt: number,
    room: string,
    online: boolean
): void {
    presenter.update(dt);
    const vm = presenter.frame(cur, prev, alpha, {
        selfId,
        aspect,
        viewYaw,
        viewPitch,
        room,
        online,
    });
    scene.render(vm, dt);
    hud.update(vm, scene.project);
    audio.update(vm);
}

/** 本地演练：单进程跑完整世界（自由混战 1 真人 + 3 机器人；4v4 为 4 真人位 + 7 机器人凑满 4v4）。 */
function startLocal(seed: number, mode: GameModeId): void {
    const world = createWorld({ seed, mode });
    const human = addPlayer(world, {
        id: LOCAL_ID,
        name: "你",
        isBot: false,
        team: mode === "team4v4" ? "A" : undefined,
    });
    if (!human) throw new Error("local: 创建本地玩家失败");
    const botCount = mode === "team4v4" ? TEAM_BOT_COUNT : BOT_COUNT;
    for (let i = 0; i < botCount; i += 1) {
        addPlayer(world, {
            id: `bot-${i + 1}`,
            name: BOT_NAMES[i % BOT_NAMES.length],
            isBot: true,
            // 本地演练机器人分散佩戴五行灵器，便于观察生克互动
            spiritId: SPIRIT_IDS[(i + 1) % SPIRIT_IDS.length],
        });
    }

    selfId = LOCAL_ID;
    sendIntent = (intent) => applyIntent(world, intent);
    viewYaw = human.yaw;
    viewPitch = human.pitch;

    // 开局 join 事件先喂给表现层（提示 X 加入战斗）
    presenter.consume(drainEvents(world), selfId);

    let cur = snapshot(world);
    let prev = cur;
    let acc = 0;
    let last = performance.now();
    let pendingFire = false;
    let pendingSpirit = false;
    let pendingThunder = false;

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        viewYaw = wrapAngle(viewYaw + frame.lookYaw);
        viewPitch = clampPitch(viewPitch + frame.lookPitch);
        maybeAimAssist(cur, frame, dt);

        if (frame.dash) sendIntent({ type: "dash", playerId: selfId });
        if (frame.restart) sendIntent({ type: "restart", playerId: selfId });

        const move = screenToWorld(frame.right, frame.forward, viewYaw);
        const aim = aimRayForSnapshot(cur);
        // 跨固定步锁存：即使击杀键下按发生在没有 step 的那一帧，也会在下一个 step 生效一次
        pendingFire = pendingFire || frame.fire;
        pendingSpirit = pendingSpirit || frame.spirit;
        pendingThunder = pendingThunder || frame.thunder;

        acc += dt;
        let steps = 0;
        while (acc >= DT && steps < 5) {
            const intent: Intent = {
                type: "input",
                playerId: selfId,
                moveX: move.x,
                moveZ: move.z,
                yaw: viewYaw,
                pitch: viewPitch,
                fire: pendingFire || frame.fire,
                spirit: pendingSpirit || frame.spirit,
                thunder: pendingThunder || frame.thunder,
                aim,
            };
            applyIntent(world, intent);
            pendingFire = false;
            pendingSpirit = false;
            pendingThunder = false;
            prev = cur;
            step(world, DT);
            cur = snapshot(world);
            presenter.consume(drainEvents(world), selfId);
            syncViewFrom(cur, prev);
            acc -= DT;
            steps += 1;
        }
        if (steps >= 5) acc = 0;

        drawFrame(cur, prev, Math.min(acc / DT, 1), dt, "LOCAL", false);
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 在线房间：只发意图、收快照插值；多真人 PvP（房间内最多 8 人，支持自由混战 / 4v4）。 */
function startNet(room: string, name: string): void {
    const net = connectRoom({ room, sid: resolvePlayerId(), name, mode: selectedMode.value });
    sendIntent = (intent) => net.send(intent);

    let cur: Snapshot | null = null;
    let prev: Snapshot | null = null;
    let alpha = 0;
    let lastSeen: Snapshot | null = null;
    let sendAcc = 0;
    let last = performance.now();
    // 跨 30 Hz 发送间隔锁存技能按键，避免快速点按在两次发送之间丢失
    let sendFire = false;
    let sendSpirit = false;
    let sendThunder = false;

    window.addEventListener("beforeunload", () => net.close());

    function loop(now: number): void {
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        const frame = input.read();
        viewYaw = wrapAngle(viewYaw + frame.lookYaw);
        viewPitch = clampPitch(viewPitch + frame.lookPitch);

        const sampled = net.sample(now);
        if (sampled) {
            selfId = sampled.selfId;
            // 事件每份快照只出现一次，取到就喂给表现层
            if (sampled.events.length > 0) presenter.consume(sampled.events, selfId);

            if (lastSeen === null) {
                const self = sampled.cur.players.find((player) => player.id === selfId);
                if (self) {
                    viewYaw = self.yaw;
                    viewPitch = self.pitch;
                }
                lastSeen = sampled.cur;
            } else if (sampled.cur !== lastSeen) {
                syncViewFrom(sampled.cur, lastSeen);
                lastSeen = sampled.cur;
            }

            prev = sampled.prev;
            cur = sampled.cur;
            alpha = sampled.alpha;
            maybeAimAssist(cur, frame, dt);
        }

        if (cur) {
            // 边沿意图立即发，不等 30 Hz 采样点
            if (frame.dash) net.send({ type: "dash", playerId: selfId });
            if (frame.restart) net.send({ type: "restart", playerId: selfId });

            sendFire = sendFire || frame.fire;
            sendSpirit = sendSpirit || frame.spirit;
            sendThunder = sendThunder || frame.thunder;

            sendAcc += dt;
            if (sendAcc >= DT) {
                sendAcc = sendAcc % DT;
                const move = screenToWorld(frame.right, frame.forward, viewYaw);
                net.send({
                    type: "input",
                    playerId: selfId,
                    moveX: move.x,
                    moveZ: move.z,
                    yaw: viewYaw,
                    pitch: viewPitch,
                    fire: sendFire,
                    spirit: sendSpirit,
                    thunder: sendThunder,
                    aim: aimRayForSnapshot(cur),
                });
                sendFire = false;
                sendSpirit = false;
                sendThunder = false;
            }
        }

        if (cur && prev) {
            drawFrame(cur, prev, alpha, dt, room, true);
        }
        requestAnimationFrame(loop);
    }

    requestAnimationFrame(loop);
}

/** 探测同源服务端是否在跑（在跑就默认进在线房间模式）。 */
async function probeServer(): Promise<boolean> {
    try {
        const response = await fetch("/api/health", { cache: "no-store" });
        if (!response.ok) return false;
        const data = (await response.json()) as { rooms?: unknown };
        return typeof data.rooms === "number";
    } catch {
        return false;
    }
}

/** 首局种子：没给 ?seed= 就每次不同（由 client 决定，内核不自取随机）。 */
function randomSeed(): number {
    return (Math.random() * 0xffffffff) >>> 0;
}

/** 更新开始面板的模式标签与操作提示（触屏 / 键鼠文案不同）。 */
function refreshStartTip(): void {
    const touch = document.body.classList.contains("touch");
    const mode = selectedMode.value;
    for (const button of modeButtons) button.classList.toggle("active", button.dataset.mode === mode);
    const title = MODE_CONFIGS[mode].title;
    if (netMode) {
        startMode.textContent = `在线房间 · ${title}（最多 8 人，已有房间以房主模式为准）`;
        startTip.textContent = touch
            ? "左摇杆移动 · 右侧滑屏转向 · 剑气 / 五行灵器 / 天雷 / 御风 · 阵亡后可重选武器、法器与灵器 · 把链接发给朋友同房间开打"
            : "WASD 移动 · 鼠标转向 · 左键剑气 · 1/右键 五行灵器 · 2/Q 天雷 · 3/Shift 御风 · 阵亡后可重选武器、法器与灵器";
    } else {
        const bots = mode === "team4v4" ? TEAM_BOT_COUNT : BOT_COUNT;
        startMode.textContent = `本地演练 · ${title} · ${bots} 名机器人`;
        startTip.textContent = touch
            ? "左摇杆移动 · 右侧滑屏转向 · 剑气 / 五行灵器 / 天雷 / 御风 · 阵亡后可重选武器、法器与灵器"
            : "WASD 移动 · 鼠标转向 · 左键剑气 · 1/右键 五行灵器 · 2/Q 天雷 · 3/Shift 御风 · 阵亡后可重选武器、法器与灵器";
    }
}

/** 初始化开始面板并等待玩家点击。 */
async function boot(): Promise<void> {
    if (window.matchMedia("(pointer: coarse)").matches) {
        document.body.classList.add("touch");
    }

    // 任意手势都尝试解锁 / 恢复 AudioContext（浏览器自动播放策略要求）
    window.addEventListener("pointerdown", () => audio.unlock(), { passive: true });
    window.addEventListener("keydown", () => audio.unlock());

    const refreshSoundButton = (): void => {
        const enabled = audio.isEnabled();
        soundToggle.textContent = enabled ? "🔊" : "🔇";
        soundToggle.classList.toggle("muted", !enabled);
        soundToggle.title = enabled ? "静音 (M)" : "开启音效 (M)";
    };
    refreshSoundButton();
    soundToggle.addEventListener("click", (event) => {
        event.stopPropagation();
        audio.unlock();
        audio.toggle();
        refreshSoundButton();
    });
    window.addEventListener("keydown", (event) => {
        if (event.key.toLowerCase() !== "m") return;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        audio.unlock();
        audio.toggle();
        refreshSoundButton();
    });

    window.addEventListener(
        "pointerdown",
        (event) => {
            if (event.pointerType === "touch" && !document.body.classList.contains("touch")) {
                document.body.classList.add("touch");
                refreshStartTip();
            }
        },
        { passive: true }
    );

    const netParam = params.get("net");
    if (netParam === "local") {
        netMode = false;
    } else if (netParam === "server") {
        netMode = true;
    } else {
        netMode = await probeServer();
    }

    if (netMode) {
        joinFields.hidden = false;
        startBtn.textContent = "加入房间";
        const rememberedRoom = localStorage.getItem("yujian-arena-room") ?? "ARENA";
        inputRoom.value = (params.get("room") || rememberedRoom).toUpperCase();
        inputName.value = params.get("name") || resolvePlayerName();
    } else {
        joinFields.hidden = true;
        startBtn.textContent = "开始战斗";
    }
    for (const button of modeButtons) {
        button.addEventListener("click", () => {
            selectedMode.value = normalizeGameMode(button.dataset.mode);
            refreshStartTip();
        });
    }
    refreshStartTip();

    startBtn.addEventListener("click", () => {
        if (netMode) {
            const roomRaw = inputRoom.value.trim().toUpperCase();
            if (!ROOM_CODE_PATTERN.test(roomRaw)) {
                startMode.textContent = "房间码需为 3~12 位大写字母或数字";
                return;
            }
            const nameRaw = (inputName.value.trim() || `修士${Math.floor(10 + Math.random() * 90)}`).slice(0, MAX_NAME_LENGTH);
            rememberPlayerName(nameRaw);
            localStorage.setItem("yujian-arena-room", roomRaw);
            const nextUrl = new URL(location.href);
            nextUrl.searchParams.set("net", "server");
            nextUrl.searchParams.set("room", roomRaw);
            nextUrl.searchParams.set("name", nameRaw);
            nextUrl.searchParams.set("mode", selectedMode.value);
            history.replaceState(null, "", nextUrl.toString());

            startOverlay.hidden = true;
            audio.unlock();
            input.requestLock();
            startNet(roomRaw, nameRaw);
            return;
        }

        const seed = Number(params.get("seed"));
        startOverlay.hidden = true;
        audio.unlock();
        input.requestLock();
        startLocal(Number.isFinite(seed) && seed > 0 ? seed >>> 0 : randomSeed(), selectedMode.value);
    });

    // 输入框里按回车等同点开始
    for (const field of [inputRoom, inputName]) {
        field.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                startBtn.click();
            }
        });
    }
}

void boot();
