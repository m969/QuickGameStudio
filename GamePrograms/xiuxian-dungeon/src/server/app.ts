/**
 * server · 房间式权威战斗服务
 *
 * 定位：五层架构的第五层。每个房间持有一份**同一份** `src/kernel` 的世界，按 30 Hz 推进，
 *       把 15 Hz 快照推给房间里的客户端，把意图收进来。不引 three、不做渲染（TEMPLATE-SPEC §3）。
 *
 * 接口：
 *   POST /api/room/create         → { code }
 *   POST /api/room/join?code=     → { playerId, code }（房间不存在则 404）
 *   GET  /api/stream?code=&pid=   SSE：hello（全量快照）→ snapshot（15 Hz）
 *   POST /api/input?code=&pid=    单条 intent
 *   GET  /api/health              房间数 / 各房间人数
 *   GET  /*                       静态托管 dist/
 *
 * 为什么房间都在一个进程里：小游戏房间数很少（每局 2~4 人、最多几分钟），
 * 单进程 Map 足够；要横向扩展时把 Room 抽成带 redis 的存储即可，内核不用改。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
    addPlayer,
    applyIntent,
    createWorld,
    drainEvents,
    removePlayer,
    snapshot,
    step,
    DT,
    type Intent,
    type World,
} from "../kernel/index.ts";

/** 每推进多少 tick 广播一次快照：30 Hz 模拟 → 15 Hz 快照。 */
const SNAPSHOT_EVERY = 2;

/** 房间空闲多久后回收（毫秒）。 */
const ROOM_IDLE_MS = 5 * 60 * 1000;

/** 单房间人数上限。 */
const MAX_PLAYERS = 4;

/** 静态文件的 MIME 表。 */
const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
};

/** 一个房间：世界 + 连接表 + 事件缓冲。 */
interface Room {
    code: string;
    world: World;
    /** pid → SSE 响应。 */
    clients: Map<string, ServerResponse>;
    /** 攒到下一次广播的事件。 */
    events: unknown[];
    tick: number;
    lastActive: number;
    timer: NodeJS.Timeout;
}

export interface AppOptions {
    root: string;
    serveStatic: boolean;
}

export interface AppHandle {
    listen(port: number, host?: string): Promise<{ port: number; url: string }>;
    close(): Promise<void>;
}

export function createAppServer(opts: AppOptions): AppHandle {
    const rooms = new Map<string, Room>();
    let server: Server | null = null;

    /** 生成 4 位房号（大写字母 + 数字，去掉容易混淆的 0/O/1/I）。 */
    function makeCode(): string {
        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        for (let attempt = 0; attempt < 100; attempt += 1) {
            let code = "";
            for (let i = 0; i < 4; i += 1) {
                code += alphabet[Math.floor(Math.random() * alphabet.length)];
            }
            if (!rooms.has(code)) return code;
        }
        throw new Error("房号生成失败");
    }

    /** 建房间：立刻开一个 30 Hz 的推进器。 */
    function createRoom(): Room {
        const code = makeCode();
        const world = createWorld({ seed: (Math.random() * 0xffffffff) >>> 0 });
        // createWorld 会预置一位单机玩家；房间开局应该空着，等人 join 再进。
        world.players = [];

        const room: Room = {
            code,
            world,
            clients: new Map(),
            events: [],
            tick: 0,
            lastActive: Date.now(),
            timer: setInterval(() => advance(room), Math.round(DT * 1000)),
        };

        rooms.set(code, room);
        return room;
    }

    /** 一个固定步：推进世界 → 收事件 → 每 2 tick 广播。 */
    function advance(room: Room): void {
        step(room.world, DT);
        room.tick += 1;

        const fresh = drainEvents(room.world);
        if (fresh.length > 0) room.events.push(...fresh);

        if (room.tick % SNAPSHOT_EVERY === 0) broadcast(room);

        // 空闲回收：没人连着且超过 5 分钟就销毁，避免定时器泄漏。
        if (room.clients.size === 0 && Date.now() - room.lastActive > ROOM_IDLE_MS) {
            destroyRoom(room);
        }
    }

    function broadcast(room: Room): void {
        if (room.clients.size === 0) {
            room.events = [];
            return;
        }

        const payload = `data: ${JSON.stringify({
            type: "snapshot",
            tick: room.tick,
            snapshot: snapshot(room.world),
            events: room.events,
        })}\n\n`;
        room.events = [];

        for (const client of room.clients.values()) client.write(payload);
    }

    function destroyRoom(room: Room): void {
        clearInterval(room.timer);
        for (const client of room.clients.values()) client.end();
        rooms.delete(room.code);
    }

    /** SSE：先发 hello（全量快照），之后按 15 Hz 推。 */
    function openStream(req: IncomingMessage, res: ServerResponse, code: string, pid: string): void {
        const room = rooms.get(code);
        if (!room) {
            res.writeHead(404).end("room not found");
            return;
        }

        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify({ type: "hello", snapshot: snapshot(room.world), pid })}\n\n`);

        room.clients.set(pid, res);
        room.lastActive = Date.now();

        req.on("close", () => {
            room.clients.delete(pid);
            room.lastActive = Date.now();
            // 断线就移出世界：否则队友会看到一具站着不动、也打不死的身体。
            removePlayer(room.world, pid);
            broadcast(room);
        });
    }

    /** POST /api/input：读一条 Intent 应用到房间世界。 */
    async function handleInput(req: IncomingMessage, res: ServerResponse, code: string, pid: string): Promise<void> {
        const room = rooms.get(code);
        if (!room) {
            res.writeHead(404).end("room not found");
            return;
        }

        const intent = (await readJsonBody(req)) as Intent;
        applyIntent(room.world, intent, pid);
        room.lastActive = Date.now();
        res.writeHead(204).end();
    }

    /** 加入房间：占一个队伍位，返回 pid。 */
    function handleJoin(res: ServerResponse, code: string): void {
        const room = rooms.get(code);
        if (!room) {
            res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: "room not found" }));
            return;
        }
        if (room.world.players.length >= MAX_PLAYERS) {
            res.writeHead(409, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: "room full" }));
            return;
        }

        const pid = `p${room.world.players.length + 1}-${Math.random().toString(36).slice(2, 6)}`;
        addPlayer(room.world, pid, `道友${room.world.players.length + 1}`);
        room.lastActive = Date.now();

        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ playerId: pid, code, players: room.world.players.length }));
    }

    /** 健康检查：房间与人数概览。 */
    function handleHealth(res: ServerResponse): void {
        const listing = [...rooms.values()].map((room) => ({
            code: room.code,
            players: room.world.players.length,
            clients: room.clients.size,
            phase: room.world.phase,
            bossHp: Math.round(room.world.boss.hp),
        }));
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ rooms: listing.length, detail: listing }));
    }

    /** 静态托管：dist/ 下的文件；找不到时回退 index.html。 */
    async function serveStaticFile(res: ServerResponse, urlPath: string): Promise<void> {
        const distDir = path.join(opts.root, "dist");
        const relative = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
        const file = path.resolve(distDir, relative);

        if (!file.startsWith(distDir)) {
            res.writeHead(403).end("forbidden");
            return;
        }

        const body = await readFile(file).catch(() => null);
        if (body) {
            res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
            res.end(body);
            return;
        }

        if (path.extname(relative) !== "") {
            res.writeHead(404).end(`not found: ${relative}`);
            return;
        }

        const index = await readFile(path.join(distDir, "index.html")).catch(() => null);
        if (!index) {
            res.writeHead(404).end("dist/index.html 不存在，先跑 npm run build");
            return;
        }
        res.writeHead(200, { "content-type": MIME[".html"] });
        res.end(index);
    }

    /** 路由：房间三个端点 + 静态回落。 */
    async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? "/", "http://localhost");
        const code = (url.searchParams.get("code") ?? "").toUpperCase();
        const pid = url.searchParams.get("pid") ?? "";

        if (url.pathname === "/api/room/create" && req.method === "POST") {
            const room = createRoom();
            res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ code: room.code }));
            return;
        }
        if (url.pathname === "/api/room/join" && req.method === "POST") {
            handleJoin(res, code);
            return;
        }
        if (url.pathname === "/api/stream") {
            openStream(req, res, code, pid);
            return;
        }
        if (url.pathname === "/api/input" && req.method === "POST") {
            await handleInput(req, res, code, pid);
            return;
        }
        if (url.pathname === "/api/health") {
            handleHealth(res);
            return;
        }
        if (!opts.serveStatic) {
            res.writeHead(404).end("static disabled（SERVE_CLIENT=0）");
            return;
        }

        await serveStaticFile(res, url.pathname);
    }

    function listen(port: number, host = "127.0.0.1"): Promise<{ port: number; url: string }> {
        server = createServer((req, res) => {
            void route(req, res);
        });

        return new Promise((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(port, host, () => resolve({ port, url: `http://${host}:${port}` }));
        });
    }

    function close(): Promise<void> {
        for (const room of rooms.values()) destroyRoom(room);
        if (!server) return Promise.resolve();
        return new Promise((resolve) => server!.close(() => resolve()));
    }

    return { listen, close };
}

/** 读取并解析请求体 JSON。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
