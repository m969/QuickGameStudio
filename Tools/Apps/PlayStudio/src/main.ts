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
 * 输入：顶栏填游戏地址（默认 http://localhost:4350）、选设备或填自定义宽高
 * 输出：设备框内的 iframe + 底部信息条（分辨率 / 宽高比 / 缩放比）
 * 副作用：写 localStorage（记住地址、设备、自定义宽高、安全区开关）
 *
 * 限制：iframe 与游戏不同源（端口不同），因此读不到游戏内部状态（FPS、canvas 尺寸），
 *       信息条里的数字都来自本地设置，不是从游戏里探的。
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

async function loadProjects(): Promise<void> {
    try {
        const response = await fetch("/api/projects");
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
    openGame();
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

/** 打开（或重新加载）游戏地址。 */
function openGame(): void {
    const value = urlInput.value.trim();
    if (!value) return;

    prefs.url = value;
    savePrefs(prefs);
    iframe.src = value;
}

// ---- 事件绑定 ----
openButton.addEventListener("click", openGame);
reloadButton.addEventListener("click", () => {
    // 重置 src 才能强制重新加载（只设相同值浏览器不会重载）。
    iframe.src = "about:blank";
    requestAnimationFrame(() => {
        iframe.src = prefs.url;
    });
});
urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") openGame();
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

// 工程清单是异步的：先按记忆里的地址把 iframe 挂上，扫完再对齐下拉框。
iframe.src = prefs.url;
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
        iframe.src = remembered.url;
    }
});
