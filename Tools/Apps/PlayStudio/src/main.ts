/**
 * PlayStudio · 试玩台
 *
 * 定位：把游戏放进一个**固定逻辑分辨率**的设备框里，等比缩放到当前窗口，
 *       让"这个界面在手机上到底什么样"可以在一台电脑上直接看。
 *
 * 存在的理由：游戏侧已经用固定设计分辨率（390×844）+ letterbox 自律，
 * 但浏览器窗口拉成任意比例时仍会看到"舞台被缩小"的假象；
 * 这里用设备框把比例钉死，看到的构图就是真机上的构图。
 *
 * 输入：顶栏选工程 / 填游戏地址（默认 http://localhost:4350）、选设备或填自定义宽高
 * 输出：设备框内的 iframe（同源代理加载的游戏）+ 底部信息条（分辨率 / 宽高比 / 缩放比）
 *       + 录制：抓 iframe 内游戏 canvas 的 `captureStream()`，`MediaRecorder` 录成 WebM 并触发浏览器下载
 * 副作用：写 localStorage（记住地址、设备、自定义宽高、安全区开关）；
 *         向 `/__playstudio/api/active` POST 目标 origin，让服务端把根路径代理到游戏
 *
 * 同源代理：页面运行在 `/__playstudio/` 下，服务端把根路径及游戏资源转发到目标游戏端口，
 * 所以 iframe 与页面同源，可直接拿 canvas 录屏；静态部署没有服务端代理时自动降级为跨源直连（此时不能录屏）。
 */
import { DEVICES, findDevice, type Device } from "./devices.ts";
import "./style.css";

/** localStorage 的键：值是一个 JSON，读不出来就当作没存过。 */
const STORAGE_KEY = "playstudio.prefs.v1";

interface Prefs {
    url: string;
    /** 上次选中的工程目录名（空 = 手填地址）。 */
    projectName: string;
    deviceId: string;
    customWidth: number;
    customHeight: number;
    safeArea: boolean;
}

const DEFAULTS: Prefs = {
    url: "http://localhost:4350",
    projectName: "island-tycoon",
    deviceId: "iphone14",
    customWidth: 390,
    customHeight: 844,
    safeArea: false,
};

function loadPrefs(): Prefs {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...DEFAULTS };
        const parsed = JSON.parse(raw) as Partial<Prefs>;
        return { ...DEFAULTS, ...parsed };
    } catch {
        return { ...DEFAULTS };
    }
}

function savePrefs(prefs: Prefs): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}

// ---- DOM ----
const projectSelect = document.querySelector("#project") as HTMLSelectElement;
const urlInput = document.querySelector("#url") as HTMLInputElement;
const openButton = document.querySelector("#open") as HTMLButtonElement;
const reloadButton = document.querySelector("#reload") as HTMLButtonElement;
const devicesBar = document.querySelector("#devices") as HTMLElement;
const customWidth = document.querySelector("#custom-w") as HTMLInputElement;
const customHeight = document.querySelector("#custom-h") as HTMLInputElement;
const safeAreaToggle = document.querySelector("#safe-area") as HTMLInputElement;
const area = document.querySelector("#area") as HTMLElement;
const frame = document.querySelector("#frame") as HTMLElement;
const iframe = document.querySelector("#game") as HTMLIFrameElement;
const safeTop = document.querySelector("#safe-top") as HTMLElement;
const safeBottom = document.querySelector("#safe-bottom") as HTMLElement;
const info = document.querySelector("#info") as HTMLElement;
const recordButton = document.querySelector("#record") as HTMLButtonElement;
const recordState = document.querySelector("#record-state") as HTMLElement;

/** 同源代理是否可用：dev / preview 由 Vite 插件提供；纯静态部署会降级为跨源直连（不能录屏）。 */
let proxyEnabled = false;
/** 当前打开的游戏名（用于录制文件名）：匹配到工程清单就用工程名，否则用目标 host。 */
let currentGameLabel = "game";

let prefs = loadPrefs();
/** 当前设备框的逻辑尺寸；自定义模式下不来自预设（id 记为 custom）。 */
let current: Device = { ...findDevice(prefs.deviceId) };

/**
 * 工程清单：由 dev 中间件 `/api/projects` 扫描 GamePrograms 得到。
 * 拿不到（比如 build 后的静态版）就只保留手填地址这条路。
 */
interface ProjectEntry {
    name: string;
    title: string;
    port: number | null;
    url: string | null;
}

let projects: ProjectEntry[] = [];

/** PlayStudio 自身 API 的地址（页面在 `/__playstudio/` 下，API 同前缀）。 */
function apiUrl(name: string): string {
    return new URL(`api/${name}`, document.baseURI).toString();
}

async function loadProjects(): Promise<void> {
    try {
        const response = await fetch(apiUrl("projects"));
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { projects?: ProjectEntry[] };
        projects = data.projects ?? [];
    } catch {
        projects = [];
    }

    projectSelect.innerHTML = "";

    if (projects.length === 0) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "（未发现工程，请手填地址）";
        projectSelect.append(option);
        projectSelect.disabled = true;
        return;
    }

    // 第一项永远是"手填地址"，方便试远程/临时地址。
    const manual = document.createElement("option");
    manual.value = "";
    manual.textContent = "（手填地址）";
    projectSelect.append(manual);

    for (const project of projects) {
        const option = document.createElement("option");
        option.value = project.name;
        option.textContent = project.port ? `${project.title} · ${project.port}` : `${project.title} · 未配置端口`;
        option.disabled = project.port === null;
        projectSelect.append(option);
    }

    // 还原上次的选择：工程存在且端口可读才选它，否则落到手填。
    const remembered = projects.find((p) => p.name === prefs.projectName && p.port !== null);
    projectSelect.value = remembered ? remembered.name : "";
}

/** 选中工程：填地址并直接打开。 */
function selectProject(name: string): void {
    const project = projects.find((p) => p.name === name);

    if (!project || !project.url) {
        prefs.projectName = "";
        savePrefs(prefs);
        return;
    }

    prefs.projectName = project.name;
    urlInput.value = project.url;
    prefs.url = project.url;
    savePrefs(prefs);
    void openGame();
}

// ---- 顶栏：设备按钮 ----
const buttons = new Map<string, HTMLButtonElement>();
for (const device of DEVICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.textContent = device.name + (device.baseline ? " ★" : "");
    button.title = `${device.width}×${device.height} @${device.dpr}x`;
    button.addEventListener("click", () => selectDevice(device));
    devicesBar.append(button);
    buttons.set(device.id, button);
}

/** 选中预设：更新尺寸、按钮高亮、输入框与记忆。 */
function selectDevice(device: Device): void {
    current = { ...device };
    prefs.deviceId = device.id;
    prefs.customWidth = device.width;
    prefs.customHeight = device.height;
    customWidth.value = String(device.width);
    customHeight.value = String(device.height);
    applyLayout();
    savePrefs(prefs);
}

/** 自定义宽高：清掉预设选中态，改用自己的尺寸。 */
function applyCustomSize(): void {
    const width = Number(customWidth.value);
    const height = Number(customHeight.value);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 200 || height < 200) return;

    current = { id: "custom", width, height, name: "自定义", dpr: window.devicePixelRatio, baseline: false };
    prefs.deviceId = "";
    prefs.customWidth = width;
    prefs.customHeight = height;
    applyLayout();
    savePrefs(prefs);
}

/**
 * 应用布局：设备框设为逻辑尺寸，再整体等比缩放到可用区域。
 * 缩放系数封顶 1（不放大），否则小预设在大屏上会糊。
 */
function applyLayout(): void {
    const { width, height } = current;

    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    iframe.style.width = `${width}px`;
    iframe.style.height = `${height}px`;

    const available = area.getBoundingClientRect();
    const padding = 32;
    const scale = Math.min((available.width - padding) / width, (available.height - padding) / height, 1);
    frame.style.transform = `scale(${Math.max(scale, 0.1)})`;

    for (const [id, button] of buttons) {
        button.classList.toggle("active", id === prefs.deviceId);
    }

    safeTop.hidden = !prefs.safeArea;
    safeBottom.hidden = !prefs.safeArea;

    const aspect = (width / height).toFixed(4);
    info.textContent = `${current.name} · ${width}×${height} 逻辑像素 · 宽高比 ${aspect} · 设备 DPR ${current.dpr} · 缩放 ${Math.round(scale * 100)}%`;
}

/** 让 iframe 重新加载当前游戏（同源代理时加载根路径 `/`，降级直连时加载目标地址）。 */
function reloadFrame(): void {
    stopRecording();
    // 重置 src 才能强制重新加载（只设相同值浏览器不会重载）。
    iframe.src = "about:blank";
    requestAnimationFrame(() => {
        iframe.src = proxyEnabled ? "/" : prefs.url;
    });
}

/**
 * 打开（或重新加载）游戏地址。
 * 先 POST `/__playstudio/api/active` 把目标 origin 告诉服务端同源代理，再让 iframe 加载 `/`；
 * 若服务端没有代理（静态部署），降级为直接 iframe.src = 地址（跨源直连，不能录屏）。
 */
async function openGame(): Promise<void> {
    const value = urlInput.value.trim();
    if (!value) return;

    let targetOrigin: string;
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("仅支持 http / https 地址");
        }
        targetOrigin = parsed.origin;
    } catch (error) {
        setRecordState(`地址无效：${error instanceof Error ? error.message : String(error)}`);
        return;
    }

    prefs.url = value;
    savePrefs(prefs);
    stopRecording();

    const matched = projects.find((project) => project.url && new URL(project.url).origin === targetOrigin);
    currentGameLabel = matched?.name ?? targetOrigin.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9.-]+/g, "_");

    try {
        const response = await fetch(apiUrl("active"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url: targetOrigin }),
        });
        const data = (await response.json()) as { ok?: boolean };
        if (!response.ok || !data.ok) throw new Error(`HTTP ${response.status}`);
        proxyEnabled = true;
    } catch (error) {
        proxyEnabled = false;
        setRecordState(`同源代理不可用（静态部署不支持录屏）：${error instanceof Error ? error.message : String(error)}`);
    }

    reloadFrame();
}

/** 更新录制状态文案（hidden 由内容控制；recording 时用红色高亮）。 */
function setRecordState(text: string, recording = false): void {
    recordState.textContent = text;
    recordState.dataset.recording = recording ? "true" : "false";
    recordState.hidden = text === "";
}

/** 选一个浏览器支持的录制容器：优先 WebM（VP9 / VP8），Safari 回退 MP4。 */
function pickRecorderMime(): { mimeType: string; ext: string } {
    const candidates: Array<[string, string]> = [
        ["video/webm;codecs=vp9", "webm"],
        ["video/webm;codecs=vp8", "webm"],
        ["video/webm", "webm"],
        ["video/mp4", "mp4"],
    ];
    for (const [mimeType, ext] of candidates) {
        if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType, ext };
    }
    return { mimeType: "", ext: "webm" };
}

/** 生成下载文件名的时戳：YYYYMMDD-HHmmss。 */
function fileTimestamp(): string {
    const now = new Date();
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// ---- 录制（同源 iframe 内 canvas.captureStream + MediaRecorder → 触发浏览器下载） ----
let recorder: MediaRecorder | null = null;
let recordTimer: number | undefined;

/** 开始录制：找 iframe 里第一个 `<canvas>`，输出其当前分辨率，停止时自动下载。 */
function startRecording(): void {
    if (recorder) return;
    if (!proxyEnabled) {
        setRecordState("当前为跨源直连模式，无法录屏（需通过 PlayStudio 服务访问）");
        return;
    }
    if (typeof MediaRecorder === "undefined") {
        setRecordState("当前浏览器不支持 MediaRecorder，无法录屏");
        return;
    }

    let doc: Document | null = null;
    try {
        doc = iframe.contentDocument;
    } catch {
        doc = null;
    }
    if (!doc) {
        setRecordState("无法访问游戏页面（iframe 尚未加载或被浏览器拦截）");
        return;
    }
    const canvas = doc.querySelector("canvas") as HTMLCanvasElement | null;
    if (!canvas || typeof canvas.captureStream !== "function") {
        setRecordState("未找到游戏 canvas（游戏可能还没加载完，或未用 canvas 渲染）");
        return;
    }

    let stream: MediaStream;
    try {
        stream = canvas.captureStream(30);
    } catch (error) {
        setRecordState(`启动画面捕获失败：${error instanceof Error ? error.message : String(error)}`);
        return;
    }

    const { mimeType, ext } = pickRecorderMime();
    const options: MediaRecorderOptions = { videoBitsPerSecond: 8_000_000 };
    if (mimeType) options.mimeType = mimeType;

    let activeRecorder: MediaRecorder;
    try {
        activeRecorder = new MediaRecorder(stream, options);
    } catch (error) {
        stream.getTracks().forEach((track) => track.stop());
        setRecordState(`启动录制失败：${error instanceof Error ? error.message : String(error)}`);
        return;
    }

    const chunks: Blob[] = [];
    const startedAt = Date.now();
    recorder = activeRecorder;

    activeRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    activeRecorder.onstop = () => {
        window.clearInterval(recordTimer);
        recordTimer = undefined;
        const blob = new Blob(chunks, { type: activeRecorder.mimeType || "video/webm" });
        const fileName = `playstudio-${currentGameLabel}-${fileTimestamp()}.${ext}`;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);

        stream.getTracks().forEach((track) => track.stop());
        recorder = null;
        recordButton.textContent = "● 录制";
        recordButton.classList.remove("recording");
        setRecordState(`已下载 ${fileName}（${(blob.size / 1024 / 1024).toFixed(2)} MB）`);
    };

    activeRecorder.start(1000);
    recordButton.textContent = "■ 停止录制";
    recordButton.classList.add("recording");
    setRecordState("录制中 0:00", true);
    recordTimer = window.setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000);
        const label = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
        recordButton.textContent = `■ 停止录制 ${label}`;
        setRecordState(`录制中 ${label}（canvas ${canvas.width}×${canvas.height}）`, true);
    }, 500);
}

/** 停止录制；已录片段会在 onstop 里触发下载。 */
function stopRecording(): void {
    if (recorder && recorder.state !== "inactive") recorder.stop();
}

// ---- 事件绑定 ----
openButton.addEventListener("click", () => {
    void openGame();
});
reloadButton.addEventListener("click", reloadFrame);
urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void openGame();
});
recordButton.addEventListener("click", () => {
    if (recorder) stopRecording();
    else startRecording();
});
projectSelect.addEventListener("change", () => selectProject(projectSelect.value));
customWidth.addEventListener("change", applyCustomSize);
customHeight.addEventListener("change", applyCustomSize);
safeAreaToggle.addEventListener("change", () => {
    prefs.safeArea = safeAreaToggle.checked;
    applyLayout();
    savePrefs(prefs);
});

// 窗口变化时重新算缩放（旋转屏幕、拖动窗口都走这里）。
window.addEventListener("resize", applyLayout);

// ---- 初始化 ----
urlInput.value = prefs.url;
customWidth.value = String(prefs.customWidth);
customHeight.value = String(prefs.customHeight);
safeAreaToggle.checked = prefs.safeArea;
current = { ...findDevice(prefs.deviceId) };
applyLayout();

// 工程清单是异步的：先按记忆里的地址发起代理并加载 iframe，扫完再对齐下拉框。
void openGame();
void loadProjects().then(() => {
    // 外部链接定位：PlayStudio?project=<工程名>（启动器/文档跳转用，优先于记忆）
    const wanted = new URLSearchParams(location.search).get("project");
    const target = wanted ? projects.find((p) => p.name === wanted && p.port !== null) : null;
    if (target) {
        projectSelect.value = target.name;
        selectProject(target.name);
        return;
    }

    const remembered = projects.find((p) => p.name === prefs.projectName && p.port !== null);
    if (!remembered) {
        projectSelect.value = "";
        return;
    }

    projectSelect.value = remembered.name;
    // 记忆的地址如果落后于端口改动，这里顺手纠正一次。
    if (remembered.url && prefs.url !== remembered.url) {
        prefs.url = remembered.url;
        urlInput.value = remembered.url;
        savePrefs(prefs);
        void openGame();
    }
});
