/**
 * EditorStudio · 编辑器工作台
 *
 * 定位：把若干个**编辑器工程**装进同一个外壳里切换，省掉"记端口、开窗口、对地址"。
 *       现在还会替你**把没启动的编辑器拉起来**（没启动时显示「启动」，点它就跑 `npm run dev`）。
 *       与 PlayStudio 的分工：PlayStudio 看游戏（手机设备框），EditorStudio 看编辑器（桌面尺寸）。
 *
 * 工程清单来自 dev 中间件 `GET /api/editors`：扫 `Tools/Apps/*` 里带 vite.config.ts 的工程。
 * 进程启停走 `POST /api/editors/start|stop`，状态走 `GET /api/editors/status`。
 * 拿不到接口（静态部署时）就只剩手填地址。
 *
 * 输入：顶栏下拉 / 手填地址 / 启动与停止按钮 / 尺寸预设
 * 输出：桌面尺寸的 iframe + 底部信息条
 * 副作用：写 localStorage（记住选择）；启动/停止目标工程的 dev server（经中间件）
 */
import "./style.css";

const STORAGE_KEY = "editorstudio.prefs.v1";
const STATUS_POLL_MS = 2500;
const START_POLL_MS = 600;
const START_TIMEOUT_MS = 30000;

/** 画布预设：桌面编辑器常用的几种。 */
const SIZES = [
    { id: "1440x900", name: "1440×900", width: 1440, height: 900 },
    { id: "1280x800", name: "1280×800", width: 1280, height: 800 },
    { id: "1600x900", name: "1600×900", width: 1600, height: 900 },
    { id: "1920x1080", name: "1920×1080", width: 1920, height: 1080 },
    { id: "fit", name: "铺满", width: 0, height: 0 },
];

interface EditorEntry {
    name: string;
    dir: string;
    packageName: string;
    port: number | null;
    url: string | null;
    kind: "editor" | "other";
    running?: boolean;
}

interface EditorStatus {
    dir: string;
    port: number | null;
    running: boolean;
    starting: boolean;
    logs: string[];
}

interface Prefs {
    url: string;
    editorName: string;
    size: string;
}

const DEFAULTS: Prefs = { url: "http://localhost:4332", editorName: "TuningEditor", size: "1440x900" };

function loadPrefs(): Prefs {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) } : { ...DEFAULTS };
    } catch {
        return { ...DEFAULTS };
    }
}

function savePrefs(prefs: Prefs): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}

// ---- DOM ----
const select = document.querySelector("#editor") as HTMLSelectElement;
const urlInput = document.querySelector("#url") as HTMLInputElement;
const openButton = document.querySelector("#open") as HTMLButtonElement;
const reloadButton = document.querySelector("#reload") as HTMLButtonElement;
const powerButton = document.querySelector("#power") as HTMLButtonElement;
const stateDot = document.querySelector("#state") as HTMLElement;
const stateText = document.querySelector("#state-text") as HTMLElement;
const sizesBar = document.querySelector("#sizes") as HTMLElement;
const area = document.querySelector("#area") as HTMLElement;
const frame = document.querySelector("#frame") as HTMLElement;
const iframe = document.querySelector("#app") as HTMLIFrameElement;
const info = document.querySelector("#info") as HTMLElement;

let prefs = loadPrefs();
let editors: EditorEntry[] = [];
/** 当前选中的工程（用于启停与状态轮询）；手填地址时为 null。 */
let currentEditor: EditorEntry | null = null;
let currentRunning = false;
let starting = false;

// ---- 尺寸按钮 ----
const sizeButtons = new Map<string, HTMLButtonElement>();
for (const size of SIZES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "size";
    button.textContent = size.name;
    button.addEventListener("click", () => {
        prefs.size = size.id;
        savePrefs(prefs);
        applyLayout();
    });
    sizesBar.append(button);
    sizeButtons.set(size.id, button);
}

/** 应用画布尺寸：按预设设定 iframe，再整体等比缩放到可用区域。 */
function applyLayout(): void {
    const preset = SIZES.find((item) => item.id === prefs.size) ?? SIZES[0];
    const available = area.getBoundingClientRect();
    const padding = 28;

    // 「铺满」= iframe 直接跟容器尺寸，不做缩放。
    const width = preset.width || Math.max(available.width - padding * 2, 320);
    const height = preset.height || Math.max(available.height - padding * 2, 240);

    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    iframe.style.width = `${width}px`;
    iframe.style.height = `${height}px`;

    const scale = preset.width === 0 ? 1 : Math.min((available.width - padding) / width, (available.height - padding) / height, 1);
    frame.style.transform = `scale(${Math.max(scale, 0.2)})`;

    for (const [id, button] of sizeButtons) button.classList.toggle("active", id === prefs.size);

    const current = currentEditor;
    info.textContent = [
        current ? `${current.name}（${current.packageName}）` : "自定义地址",
        `${Math.round(width)}×${Math.round(height)}`,
        preset.id === "fit" ? "铺满" : `缩放 ${Math.round(scale * 100)}%`,
        current ? (currentRunning ? "运行中" : "未启动") : "",
        iframe.src,
    ]
        .filter(Boolean)
        .join(" · ");
}

// ---- 状态显示 ----
function renderPower(): void {
    stateDot.className = `dot ${starting ? "starting" : currentRunning ? "running" : "stopped"}`;
    stateText.textContent = starting ? "启动中…" : currentRunning ? "运行中" : "未启动";
    powerButton.disabled = !currentEditor || !currentEditor.port || starting;
    powerButton.textContent = starting ? "启动中…" : currentRunning ? "停止" : "启动";
    powerButton.title = currentEditor
        ? `${currentRunning ? "停掉" : "拉起"} ${currentEditor.name} 的 dev server（${currentEditor.port}）`
        : "先选一个编辑器";
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 查询某个工程的运行状态。 */
async function fetchStatus(dir: string): Promise<EditorStatus | null> {
    try {
        const response = await fetch(`/api/editors/status?dir=${encodeURIComponent(dir)}`);
        if (!response.ok) return null;
        return (await response.json()) as EditorStatus;
    } catch {
        return null;
    }
}

/** 打开（或重新加载）地址。 */
function openApp(): void {
    const value = urlInput.value.trim();
    if (!value) return;
    prefs.url = value;
    savePrefs(prefs);
    iframe.src = value;
    applyLayout();
}

/**
 * 确保当前工程在跑：在跑就直接打开；没跑就先 `POST /start`，轮询等端口起来后再打开。
 * 启动失败时把日志尾巴写到信息条上（而不是只留控制台）。
 */
async function openWhenRunning(reloadAfterStart: boolean): Promise<void> {
    const editor = currentEditor;
    if (!editor || !editor.url) {
        openApp();
        return;
    }
    if (starting) return;

    if (currentRunning) {
        openApp();
        return;
    }

    starting = true;
    renderPower();

    try {
        const response = await fetch("/api/editors/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dir: editor.dir }),
        });
        const result = (await response.json()) as { ok?: boolean; already?: boolean; error?: string };
        if (!result.ok) {
            info.textContent = `启动 ${editor.name} 失败：${result.error ?? "未知原因"}`;
            return;
        }

        // 轮询等端口起来（vite 冷启动一般 1~3 秒）
        const deadline = Date.now() + START_TIMEOUT_MS;
        let lastLogs: string[] = [];
        while (Date.now() < deadline) {
            await sleep(START_POLL_MS);
            const status = await fetchStatus(editor.dir);
            if (!status) break;
            lastLogs = status.logs;
            if (status.running) {
                currentRunning = true;
                if (reloadAfterStart) openApp();
                return;
            }
            if (!status.starting) break; // 进程已退出：下面按失败处理
        }

        info.textContent = `启动 ${editor.name} 超时。日志：${lastLogs.slice(-2).join(" | ") || "（没有输出）"}`;
    } finally {
        starting = false;
        renderPower();
        applyLayout();
    }
}

/** 停掉当前工程的 dev server。 */
async function stopCurrent(): Promise<void> {
    const editor = currentEditor;
    if (!editor || starting) return;
    try {
        await fetch("/api/editors/stop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dir: editor.dir }),
        });
    } catch {
        // 停不掉也把状态刷成未启动，下一次轮询会纠正。
    }
    currentRunning = false;
    renderPower();
    applyLayout();
}

/** 选中编辑器：填地址；在跑就直接打开，没跑就先启动再打开。 */
function selectEditor(name: string): void {
    const editor = editors.find((item) => item.name === name);

    if (!editor || !editor.url) {
        currentEditor = null;
        currentRunning = false;
        prefs.editorName = "";
        savePrefs(prefs);
        renderPower();
        return;
    }

    currentEditor = editor;
    currentRunning = editor.running === true;
    prefs.editorName = editor.name;
    urlInput.value = editor.url;
    prefs.url = editor.url;
    savePrefs(prefs);
    renderPower();
    void openWhenRunning(true);
}

/** 拉取可切换的编辑器清单（带运行状态）。 */
async function loadEditors(): Promise<void> {
    try {
        const response = await fetch("/api/editors");
        const data = (await response.json()) as { editors?: EditorEntry[] };
        editors = data.editors ?? [];
    } catch {
        editors = [];
    }

    select.innerHTML = "";

    if (editors.length === 0) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "（未发现编辑器，请手填地址）";
        select.append(option);
        select.disabled = true;
        return;
    }

    const manual = document.createElement("option");
    manual.value = "";
    manual.textContent = "（手填地址）";
    select.append(manual);

    // 分两组：本职编辑器在前，其它本地 Web 工具在后（也能看，但不保证体验）。
    const groups: Array<{ label: string; kind: "editor" | "other" }> = [
        { label: "编辑器", kind: "editor" },
        { label: "其它工具", kind: "other" },
    ];

    for (const group of groups) {
        const members = editors.filter((editor) => editor.kind === group.kind);
        if (members.length === 0) continue;

        const optgroup = document.createElement("optgroup");
        optgroup.label = group.label;

        for (const editor of members) {
            const option = document.createElement("option");
            option.value = editor.name;
            const mark = editor.running ? "● " : "○ ";
            option.textContent = editor.port ? `${mark}${editor.name} · ${editor.port}` : `${editor.name} · 未配置端口`;
            option.disabled = editor.port === null;
            optgroup.append(option);
        }

        select.append(optgroup);
    }

    const remembered = editors.find((editor) => editor.name === prefs.editorName && editor.port !== null);
    select.value = remembered ? remembered.name : "";
}

/** 后台轮询当前工程的运行状态，更新状态点与按钮（不起进程、不重载 iframe）。 */
async function pollStatus(): Promise<void> {
    if (!currentEditor || starting) return;
    const status = await fetchStatus(currentEditor.dir);
    if (!status) return;
    if (status.running !== currentRunning) {
        currentRunning = status.running;
        renderPower();
        applyLayout();
    }
}

// ---- 事件 ----
select.addEventListener("change", () => selectEditor(select.value));
openButton.addEventListener("click", () => {
    // 手填地址指向某个已发现的工程时，也走"确保在跑"的逻辑。
    const matched = editors.find((editor) => editor.url && editor.url === urlInput.value.trim());
    if (matched) {
        select.value = matched.name;
        selectEditor(matched.name);
        return;
    }
    currentEditor = null;
    renderPower();
    openApp();
});
reloadButton.addEventListener("click", () => {
    iframe.src = "about:blank";
    requestAnimationFrame(() => {
        iframe.src = prefs.url;
    });
});
powerButton.addEventListener("click", () => {
    if (!currentEditor) return;
    if (currentRunning) {
        void stopCurrent();
    } else {
        void openWhenRunning(true);
    }
});
urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") openButton.click();
});
window.addEventListener("resize", applyLayout);

// ---- 初始化 ----
urlInput.value = prefs.url;
renderPower();
applyLayout();
iframe.src = prefs.url;
void loadEditors().then(() => {
    // 外部链接定位：EditorStudio?editor=<工程名>（启动器跳转用，优先于记忆）
    const wanted = new URLSearchParams(location.search).get("editor");
    const target = wanted ? editors.find((editor) => editor.name === wanted && editor.port !== null) : null;
    if (target) {
        select.value = target.name;
        selectEditor(target.name);
        return;
    }

    const remembered = editors.find((editor) => editor.name === prefs.editorName && editor.port !== null);
    if (!remembered) {
        select.value = "";
        return;
    }
    select.value = remembered.name;
    currentEditor = remembered;
    currentRunning = remembered.running === true;
    if (remembered.url && prefs.url !== remembered.url) {
        prefs.url = remembered.url;
        urlInput.value = remembered.url;
        savePrefs(prefs);
    }
    renderPower();
    applyLayout();
    // 记住的编辑器没在跑：直接帮你拉起来（否则 iframe 就是"拒绝连接"）。
    if (!currentRunning) void openWhenRunning(true);
});

setInterval(() => void pollStatus(), STATUS_POLL_MS);
