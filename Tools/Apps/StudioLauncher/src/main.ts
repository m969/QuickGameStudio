/**
 * StudioLauncher · QuickGameStudio 启动器
 *
 * 定位：本地入口页——两个页签：
 *   · 启动器：本地游戏（GamePrograms/manifest.json）与本地编辑器（Tools/Apps）卡片，点一下启动/打开。
 *   · 模板商城：拉远程索引（GameProgramTemplates/templates.json），把成品工程整包 zip 装成
 *     `GamePrograms/<新名字>/`（改写 package.json 的 name 与 vite.config.ts 的 port），
 *     不执行模板脚本、不自动 npm install，最后给一段可粘贴的 manifest 条目。
 *
 * 启停走 `/api/launcher/*`，**子进程独立存活**（启动器关了，游戏/编辑器照跑）。
 * 副作用：轮询 `/api/launcher/state`（2.5 秒）；剪贴板（复制 manifest 条目）。
 */
import "./style.css";

interface GameEntry {
    name: string;
    title: string;
    path: string;
    purpose: string;
    engine: string;
    category: string;
    port: number;
    url: string;
    kind: "game";
    running: boolean;
    starting: boolean;
}

interface EditorEntry {
    name: string;
    title: string;
    purpose: string;
    port: number | null;
    url: string | null;
    scope: string;
    kind: "editor" | "other";
    running: boolean;
    starting: boolean;
}

interface LauncherState {
    repo: string;
    games: GameEntry[];
    editors: EditorEntry[];
    unregistered: string[];
}

interface TemplateEntry {
    id: string;
    name: string;
    version: string;
    engine: string;
    category: string;
    tags: string[];
    summary: string;
    description: string;
    author: string;
    license: string;
    preview: string | null;
    source: { type: "zip"; url: string; sha256?: string; size?: number };
}

interface TemplatesPayload {
    source: { kind: "remote" | "local" | "cache" | "none"; url: string };
    templates: TemplateEntry[];
    fetchedAt: number | null;
    suggestedPort: number;
}

const POLL_MS = 2500;
const START_WAIT_MS = 20000;

const gamesHost = document.querySelector("#games") as HTMLElement;
const editorsHost = document.querySelector("#editors") as HTMLElement;
const gamesCount = document.querySelector("#games-count") as HTMLElement;
const editorsCount = document.querySelector("#editors-count") as HTMLElement;
const summary = document.querySelector("#summary") as HTMLElement;
const bottom = document.querySelector("#bottom") as HTMLElement;
const search = document.querySelector("#search") as HTMLInputElement;
const stopAll = document.querySelector("#stop-all") as HTMLButtonElement;
const unregisteredBox = document.querySelector("#unregistered") as HTMLElement;

const viewHome = document.querySelector("#view-home") as HTMLElement;
const viewStore = document.querySelector("#view-store") as HTMLElement;
const storeSource = document.querySelector("#store-source") as HTMLElement;
const storeRefresh = document.querySelector("#store-refresh") as HTMLButtonElement;
const templatesHost = document.querySelector("#templates") as HTMLElement;
const tabs = [...document.querySelectorAll<HTMLButtonElement>("#tabs button")];

const modal = document.querySelector("#install-modal") as HTMLElement;
const installTitle = document.querySelector("#install-title") as HTMLElement;
const installSummary = document.querySelector("#install-summary") as HTMLElement;
const installName = document.querySelector("#install-name") as HTMLInputElement;
const installPort = document.querySelector("#install-port") as HTMLInputElement;
const installNote = document.querySelector("#install-note") as HTMLElement;
const installCancel = document.querySelector("#install-cancel") as HTMLButtonElement;
const installConfirm = document.querySelector("#install-confirm") as HTMLButtonElement;
const installResult = document.querySelector("#install-result") as HTMLElement;

let state: LauncherState | null = null;
let templates: TemplatesPayload | null = null;
let activeTab: "home" | "store" = "home";
let keyword = "";
let pendingTemplate: TemplateEntry | null = null;
let installing = false;
/** 正在执行启动/停止的条目（"game:xxx" / "editor:xxx"），按钮置灰防连点。 */
const busy = new Set<string>();

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchState(): Promise<LauncherState | null> {
    try {
        const response = await fetch("/api/launcher/state", { headers: { Accept: "application/json" } });
        if (!response.ok) return null;
        return (await response.json()) as LauncherState;
    } catch {
        return null;
    }
}

async function post(path: string, body?: unknown): Promise<any> {
    try {
        const response = await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body ?? {}),
        });
        return await response.json();
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

function matches(text: string, needle: string): boolean {
    return text.toLowerCase().includes(needle);
}

async function startEntry(kind: "game" | "editor", dir: string): Promise<boolean> {
    const key = `${kind}:${dir}`;
    if (busy.has(key)) return false;
    busy.add(key);
    render();

    try {
        const result = await post("/api/launcher/start", { kind, dir });
        if (!result.ok) {
            bottom.textContent = `启动失败：${result.error ?? "未知原因"}`;
            return false;
        }

        const deadline = Date.now() + START_WAIT_MS;
        while (Date.now() < deadline) {
            await sleep(700);
            const next = await fetchState();
            if (!next) break;
            state = next;
            const entry =
                kind === "game"
                    ? next.games.find((game) => game.path === dir || game.name === dir)
                    : next.editors.find((editor) => editor.name === dir);
            if (entry?.running) {
                render();
                return true;
            }
        }
        return false;
    } finally {
        busy.delete(key);
        render();
    }
}

async function stopEntry(kind: "game" | "editor", dir: string): Promise<void> {
    const key = `${kind}:${dir}`;
    if (busy.has(key)) return;
    busy.add(key);
    render();
    try {
        await post("/api/launcher/stop", { kind, dir });
        await sleep(500);
        const next = await fetchState();
        if (next) state = next;
    } finally {
        busy.delete(key);
        render();
    }
}

async function openAfterEnsuring(ensure: { kind: "editor"; dir: string } | null, url: string): Promise<void> {
    const win = window.open("about:blank", "_blank");
    let ok = true;
    if (ensure) {
        const already = state?.editors.find((editor) => editor.name === ensure.dir)?.running === true;
        if (!already) ok = await startEntry(ensure.kind, ensure.dir);
    }
    if (!ok) {
        win?.close();
        bottom.textContent = "启动失败，已取消打开。";
        return;
    }
    if (win) win.location.href = url;
    else window.open(url, "_blank");
}

// ---------------------------------------------------------------- 卡片小工具

function cardShell(title: string, subtitle: string): { root: HTMLElement } {
    const root = document.createElement("article");
    root.className = "card";
    const head = document.createElement("div");
    head.className = "card-head";
    const name = document.createElement("strong");
    name.textContent = title;
    const id = document.createElement("span");
    id.className = "card-id";
    id.textContent = subtitle;
    head.append(name, id);
    root.append(head);
    return { root };
}

function badge(text: string, cls = ""): HTMLElement {
    const span = document.createElement("span");
    span.className = `badge ${cls}`.trim();
    span.textContent = text;
    return span;
}

function statusPill(running: boolean, starting: boolean): HTMLElement {
    const pill = document.createElement("span");
    pill.className = `status ${starting ? "starting" : running ? "running" : "stopped"}`;
    pill.innerHTML = `<i></i>${starting ? "启动中…" : running ? "运行中" : "未启动"}`;
    return pill;
}

function button(label: string, onClick: () => void, opts: { primary?: boolean; disabled?: boolean; title?: string } = {}): HTMLButtonElement {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    if (opts.primary) el.className = "primary";
    if (opts.title) el.title = opts.title;
    el.disabled = opts.disabled === true;
    el.addEventListener("click", onClick);
    return el;
}

// ---------------------------------------------------------------- 渲染：启动器页签

function renderGames(needle: string): void {
    gamesHost.textContent = "";
    const list = (state?.games ?? []).filter((game) =>
        needle ? matches(`${game.title} ${game.name} ${game.purpose} ${game.category} ${game.engine}`, needle) : true
    );
    gamesCount.textContent = `${list.length} / ${state?.games.length ?? 0} 个`;

    for (const game of list) {
        const key = `game:${game.path}`;
        const isBusy = busy.has(key);
        const { root } = cardShell(game.title, game.name);
        root.classList.toggle("is-running", game.running);

        const purpose = document.createElement("p");
        purpose.className = "card-purpose";
        purpose.textContent = game.purpose;
        root.append(purpose);

        const tags = document.createElement("div");
        tags.className = "tags";
        if (game.engine) tags.append(badge(game.engine.toUpperCase(), `engine-${game.engine}`));
        if (game.category) tags.append(badge(game.category));
        tags.append(badge(`:${game.port}`, "port"));
        tags.append(statusPill(game.running, game.starting || isBusy));
        root.append(tags);

        const actions = document.createElement("div");
        actions.className = "card-actions";
        if (game.running) {
            actions.append(button("打开", () => window.open(game.url, "_blank"), { primary: true }));
            actions.append(button("停止", () => void stopEntry("game", game.path), { disabled: isBusy }));
        } else {
            actions.append(
                button(game.starting || isBusy ? "启动中…" : "启动", () => void startEntry("game", game.path), {
                    primary: true,
                    disabled: isBusy,
                })
            );
        }
        actions.append(
            button(
                "在 PlayStudio 试玩",
                () =>
                    void openAfterEnsuring(
                        { kind: "editor", dir: "PlayStudio" },
                        `http://localhost:4326/__playstudio/?project=${encodeURIComponent(game.name)}`
                    ),
                { title: "用设备框试玩（会先确保 PlayStudio 在跑）" }
            )
        );
        root.append(actions);
        gamesHost.append(root);
    }
}

function renderEditors(needle: string): void {
    editorsHost.textContent = "";
    const list = (state?.editors ?? []).filter((editor) =>
        needle ? matches(`${editor.name} ${editor.purpose} ${editor.scope}`, needle) : true
    );
    editorsCount.textContent = `${list.length} / ${state?.editors.length ?? 0} 个`;

    for (const editor of list) {
        const key = `editor:${editor.name}`;
        const isBusy = busy.has(key);
        const { root } = cardShell(editor.name, editor.kind === "editor" ? "编辑器" : "其它工具");
        root.classList.toggle("is-running", editor.running);

        const purpose = document.createElement("p");
        purpose.className = "card-purpose";
        purpose.textContent = editor.purpose || "（未在 Tools/manifest.json 登记用途）";
        root.append(purpose);

        const tags = document.createElement("div");
        tags.className = "tags";
        if (editor.port) tags.append(badge(`:${editor.port}`, "port"));
        const scope = editor.scope === "generic" ? "通用" : editor.scope ? editor.scope.replace("game:", "专用 · ") : "";
        if (scope) tags.append(badge(scope));
        tags.append(statusPill(editor.running, editor.starting || isBusy));
        root.append(tags);

        const actions = document.createElement("div");
        actions.className = "card-actions";
        if (editor.running) {
            if (editor.url) actions.append(button("打开", () => window.open(editor.url as string, "_blank"), { primary: true }));
            if (editor.port) actions.append(button("停止", () => void stopEntry("editor", editor.name), { disabled: isBusy }));
        } else if (editor.port) {
            actions.append(
                button(editor.starting || isBusy ? "启动中…" : "启动", () => void startEntry("editor", editor.name), {
                    primary: true,
                    disabled: isBusy,
                })
            );
        }
        if (editor.name !== "EditorStudio" && editor.name !== "StudioLauncher" && editor.port) {
            actions.append(
                button(
                    "在 EditorStudio 打开",
                    () =>
                        void openAfterEnsuring(
                            { kind: "editor", dir: "EditorStudio" },
                            `http://localhost:4334/?editor=${encodeURIComponent(editor.name)}`
                        ),
                    { title: "用桌面尺寸预览（会先确保 EditorStudio 在跑）" }
                )
            );
        }
        root.append(actions);
        editorsHost.append(root);
    }
}

/** 未登记工程提示（刚由模板商城装出来、还没写进 GamePrograms/manifest.json 的那些）。 */
function renderUnregistered(): void {
    const list = state?.unregistered ?? [];
    unregisteredBox.hidden = list.length === 0;
    if (list.length === 0) return;
    unregisteredBox.textContent = `未登记到 GamePrograms/manifest.json：${list.join("、")}（在 manifest 里补一条并运行 node Tools/gf.mjs programs 后会出现在游戏列表里）`;
}

// ---------------------------------------------------------------- 渲染：模板商城

function renderTemplates(): void {
    templatesHost.textContent = "";
    if (!templates) {
        templatesHost.append(textHint("正在读取模板索引…"));
        storeSource.textContent = "";
        return;
    }

    const kindLabel = { remote: "远程索引", local: "本地索引（仓库未推送时的兜底）", cache: "缓存（离线）", none: "没有索引" }[templates.source.kind];
    storeSource.textContent = `${kindLabel}：${templates.source.url || "—"}${templates.fetchedAt ? `（${new Date(templates.fetchedAt).toLocaleString()}）` : ""}`;

    const needle = keyword.trim().toLowerCase();
    const list = templates.templates.filter((t) =>
        needle ? matches(`${t.name} ${t.id} ${t.summary} ${t.tags.join(" ")} ${t.category}`, needle) : true
    );
    if (list.length === 0) {
        templatesHost.append(textHint("没有匹配的模板"));
        return;
    }

    for (const template of list) {
        const root = document.createElement("article");
        root.className = "card template-card";

        if (template.preview) {
            const img = document.createElement("img");
            img.className = "template-preview";
            // 预览图由中间件转流：本地索引时它是 D:\ 下的文件，浏览器不能直接加载
            img.src = `/api/launcher/template-preview?id=${encodeURIComponent(template.id)}`;
            img.alt = template.name;
            img.loading = "lazy";
            root.append(img);
        }

        const head = document.createElement("div");
        head.className = "card-head";
        const name = document.createElement("strong");
        name.textContent = template.name;
        const version = document.createElement("span");
        version.className = "card-id";
        version.textContent = `v${template.version}`;
        head.append(name, version);
        root.append(head);

        const purpose = document.createElement("p");
        purpose.className = "card-purpose";
        purpose.textContent = template.summary;
        root.append(purpose);

        const tags = document.createElement("div");
        tags.className = "tags";
        if (template.engine) tags.append(badge(template.engine.toUpperCase(), `engine-${template.engine}`));
        if (template.category) tags.append(badge(template.category));
        const seenTags = new Set([template.engine.toLowerCase(), template.category]);
        for (const tag of template.tags) {
            if (seenTags.has(tag.toLowerCase())) continue;
            seenTags.add(tag.toLowerCase());
            tags.append(badge(tag));
        }
        if (template.source.size) tags.append(badge(`${Math.round(template.source.size / 1024)} KB`));
        root.append(tags);

        const actions = document.createElement("div");
        actions.className = "card-actions";
        actions.append(button("安装到 GamePrograms", () => openInstall(template), { primary: true, title: "解压到 GamePrograms/<新工程名>/" }));
        if (template.author) {
            const meta = document.createElement("span");
            meta.className = "template-meta";
            meta.textContent = `${template.author}${template.license ? ` · ${template.license}` : ""}`;
            root.append(meta);
        }
        root.append(actions);
        templatesHost.append(root);
    }
}

function textHint(text: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = text;
    return p;
}

// ---------------------------------------------------------------- 安装弹窗

function openInstall(template: TemplateEntry): void {
    pendingTemplate = template;
    installTitle.textContent = `安装模板：${template.name}`;
    installSummary.textContent = template.description || template.summary;
    installName.value = template.id;
    installPort.value = String(templates?.suggestedPort ?? 4490);
    installNote.textContent = "会下载 zip → 校验 sha256 → 解压到 GamePrograms/<工程名>/ → 改写 package.json 的 name 与 vite.config.ts 的 port；不执行模板脚本、不自动 npm install。";
    installResult.hidden = true;
    installResult.textContent = "";
    installConfirm.disabled = false;
    installConfirm.textContent = "安装";
    modal.hidden = false;
    installName.focus();
}

function closeInstall(): void {
    if (installing) return;
    modal.hidden = true;
    pendingTemplate = null;
}

async function confirmInstall(): Promise<void> {
    const template = pendingTemplate;
    if (!template || installing) return;

    const name = installName.value.trim();
    const port = Number(installPort.value);
    installing = true;
    installConfirm.disabled = true;
    installConfirm.textContent = "安装中…";
    installResult.hidden = false;
    installResult.textContent = "正在下载并校验…";

    try {
        const result = await post("/api/launcher/templates/install", {
            id: template.id,
            name,
            port: Number.isFinite(port) ? port : null,
        });

        if (!result.ok) {
            installResult.className = "result error";
            installResult.textContent = `安装失败：${result.error ?? "未知原因"}`;
            return;
        }

        installResult.className = "result ok";
        installResult.textContent = "";

        const okLine = document.createElement("p");
        okLine.textContent = `已安装：GamePrograms/${result.name}/（${result.files} 个文件，端口 ${result.port}）`;
        installResult.append(okLine);

        const next = document.createElement("p");
        next.className = "result-next";
        next.textContent = `下一步：cd GamePrograms/${result.name} && npm install && npm run dev（http://localhost:${result.port}）`;
        installResult.append(next);

        const hint = document.createElement("p");
        hint.className = "result-next";
        hint.textContent = "要出现在启动器的游戏列表里，把下面这段粘进 GamePrograms/manifest.json 的 programs，再运行 node Tools/gf.mjs programs：";
        installResult.append(hint);

        const snippet = document.createElement("pre");
        snippet.className = "snippet";
        const entry = JSON.stringify({ [result.name]: result.manifestEntry }, null, 2);
        snippet.textContent = entry.replace(/^\{|\}$/g, "").trim().replace(/,$/, "");
        installResult.append(snippet);

        const copy = button("复制 manifest 条目", () => {
            void navigator.clipboard?.writeText(snippet.textContent ?? "").then(() => {
                copy.textContent = "已复制";
                setTimeout(() => (copy.textContent = "复制 manifest 条目"), 1500);
            });
        });
        installResult.append(copy);

        await refresh();
    } finally {
        installing = false;
        installConfirm.disabled = false;
        installConfirm.textContent = "安装";
    }
}

// ---------------------------------------------------------------- 总渲染

function render(): void {
    const needle = keyword.trim().toLowerCase();
    renderGames(needle);
    renderEditors(needle);
    renderUnregistered();
    if (activeTab === "store") renderTemplates();

    const runningGames = state?.games.filter((game) => game.running).length ?? 0;
    const runningEditors = state?.editors.filter((editor) => editor.running).length ?? 0;
    summary.textContent = `运行中：游戏 ${runningGames} · 编辑器 ${runningEditors}`;
    bottom.textContent = state ? `仓库：${state.repo}　·　进程独立存活：关掉启动器，已启动的游戏/编辑器继续运行` : "正在连接启动器服务…";
    stopAll.disabled = busy.size > 0;
}

function switchTab(tab: "home" | "store"): void {
    activeTab = tab;
    for (const button of tabs) button.classList.toggle("active", button.dataset.tab === tab);
    viewHome.hidden = tab !== "home";
    viewStore.hidden = tab !== "store";
    search.placeholder = tab === "store" ? "搜索模板（名称、标签、分类）" : "搜索（名称、定位、分类）";
    render();
    if (tab === "store" && !templates) void loadTemplates();
}

async function loadTemplates(force = false): Promise<void> {
    if (templates && !force) return;
    storeRefresh.disabled = true;
    storeRefresh.textContent = "读取中…";
    try {
        const response = await fetch("/api/launcher/templates", { headers: { Accept: "application/json" } });
        if (response.ok) templates = (await response.json()) as TemplatesPayload;
    } catch {
        templates = templates ?? null;
    } finally {
        storeRefresh.disabled = false;
        storeRefresh.textContent = "刷新索引";
        renderTemplates();
    }
}

async function refresh(): Promise<void> {
    const next = await fetchState();
    if (!next) return;
    const changed = JSON.stringify(next) !== JSON.stringify(state);
    state = next;
    if (changed) render();
}

// ---------------------------------------------------------------- 事件与初始化

search.addEventListener("input", () => {
    keyword = search.value;
    render();
});

for (const button of tabs) {
    button.addEventListener("click", () => switchTab((button.dataset.tab as "home" | "store") ?? "home"));
}

stopAll.addEventListener("click", () => {
    void (async () => {
        stopAll.disabled = true;
        await post("/api/launcher/stopAll");
        await sleep(500);
        await refresh();
    })();
});

storeRefresh.addEventListener("click", () => void loadTemplates(true));
installCancel.addEventListener("click", closeInstall);
installConfirm.addEventListener("click", () => void confirmInstall());

render();
void refresh();
setInterval(() => void refresh(), POLL_MS);
