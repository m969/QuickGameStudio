/**
 * ui/copy_release.mjs —— 把发布产物拷进游戏工程的 public/ui/
 *
 * 为什么用拷贝而不是直接发布到 public：发布产物是可丢弃的构建物，
 * 放在 ui/release 便于随时删除重建；游戏只认 public/ui 下的稳定文件名。
 */
import { copyFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELEASE = path.join(HERE, "release");
const TARGET = path.join(HERE, "..", "public", "ui");

await mkdir(TARGET, { recursive: true });

const entries = await readdir(RELEASE);
const copied = [];
for (const name of entries) {
    if (!/\.(fui|png|jpg|webp|fnt|bytes)$/i.test(name)) continue;
    await copyFile(path.join(RELEASE, name), path.join(TARGET, name));
    copied.push(name);
}

console.log(`已拷贝 ${copied.length} 个文件到 public/ui：${copied.join(", ")}`);
