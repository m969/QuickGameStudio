# AssetStudio 角色与武器工作台

本地 3D 资源编辑器：编辑角色 / 武器的显示名称、标签、预览姿势与展示变换，导入 GLB，导出运行清单。

工具本身按与游戏工程相同的五层结构组织（`kernel → present → render → client`，加一个 `server` 边界层），所以它既是一个能用的编辑器，也是"游戏栈怎么写编辑器"的参考实现。

## 开发环境

- Node.js 22+（直接跑 `.ts`，不需要构建服务端）
- 现代浏览器（3D 预览要 WebGL2）

```powershell
npm install
npm run dev
```

`npm run dev` 同时启动两个进程：

| 进程 | 端口 | 作用 |
|------|------|------|
| `npm:api` | 4318 | 本地资源服务：读目录、写 JSON、收 GLB、生成清单 |
| `npm:web` | 1420 | Vite 开发服务器，`/api` 代理到 4318 |

也可以在项目目录中双击 `start-dev.cmd`。构建：`npm run build`（`tsc --noEmit` + `vite build`）。

## 结构

```
src/
  kernel/    纯数据与纯函数：资源模型、校验规则、编辑世界（无 DOM / 无 three / 无 IO）
    model.ts    AssetDocument 类型 + validateAssetDocument（前端与 server 共用同一份校验）
    world.ts    编辑世界：资源列表、选中、draft、筛选、搜索
    rules.ts    唯一改世界的入口 applyIntent + step/snapshot/hashState
    index.ts    层出口
  present/   把编辑快照加工成视图数据（列表行、检查器表单结构、预览参数）
  render/    只碰 DOM 与 three
    scene.ts    3D 预览：GLB 加载 + 程序化占位 + 骨骼动画 + 轨道相机
    hud.ts      三栏界面：列表 / 工具栏 / 检查器 / 提示
    hud.css     界面样式
  client/    装配层：固定步长循环 + HTTP 副作用（读目录、保存、上传、导出）
  server/    本地资源服务（Node http，边界层用 .js 直跑）
```

几条硬约定：

- **kernel 不知道界面存在。** 校验规则只写一份，前端提示与服务端拒绝用的是同一段代码。
- **render 不写状态。** 它只根据视图数据画；改数据一律回到 `applyIntent`。
- **写盘只有一个入口。** 界面上的改动进 `draft`，按「保存更改」才落到 `data/`；导入 GLB 会先保存 `draft` 再传模型，避免服务端拿磁盘旧文档覆盖未保存的改动。
- **预览是视口，不是玩法。** 3D 部分只负责"看得见、转得动"，不参与任何编辑逻辑。

## 当前能力

- 从 `data/characters/`、`data/weapons/` 读取 JSON 元数据，按类型筛选、按名称/标签/ID 搜索。
- 编辑名称、标签、展示位置/旋转/缩放、姿势标识，保存回项目文件；列表、面包屑、预览同步更新。
- 导入单文件 GLB（≤100 MB），存到 `assets/<asset-id>/model.glb` 并立即预览。
- 未绑定 GLB 的资源使用程序化占位模型（角色 / 武器各一套低多边形拼装）。
- GLB 带骨骼动画时按姿势标识匹配 clip（大小写不敏感），对不上回退第一个。
- 生成 `export/manifest.json`；缺模型会列为警告。

## 角色模型构建

`scripts/blender/` 存放用 Blender 后台模式生成角色 GLB 的脚本（Blender 5.2）。以「苍梧」为例：

```powershell
& "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b --python scripts/blender/build_character_cangwu.py
```

脚本会导出 `assets/character.cangwu/model.glb`，并把待机与出拳动作的检查渲染写到
`scripts/blender/preview/`。新建角色时复制脚本并修改 `PALETTE`、`build_character()` 与导出路径即可。

模型带 19 根骨骼的刚性蒙皮与两个动画 clip：`Idle`（呼吸待机）和 `Punch`（收拳-出拳）。
预览器按 `preview.pose` 匹配同名 clip；即在资源属性里把「姿势标识」改为 `punch` 即可查看出拳动作。

## 检查命令

```powershell
npm run build
```

## 数据格式

一份资源就是一个 JSON 文件，`schemaVersion` 固定为 1：

```json
{
  "schemaVersion": 1,
  "id": "character.cangwu",
  "type": "character",
  "name": "苍梧",
  "tags": ["侠客", "拳法"],
  "model": "assets/character.cangwu/model.glb",
  "preview": {
    "camera": "studio",
    "pose": "idle",
    "displayTransform": {
      "position": { "x": 0, "y": 0, "z": 0 },
      "rotationDeg": { "x": 0, "y": 0, "z": 0 },
      "scale": { "x": 1, "y": 1, "z": 1 }
    }
  }
}
```

`id` 必须以 `character.` 或 `weapon.` 开头；`model` 要么是 `null`，要么严格等于 `assets/<id>/model.glb`。

## 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/health` | 存活探测 |
| GET | `/api/catalog` | 读出全部资源文档 |
| PUT | `/api/items/:id` | 校验并写入一份文档 |
| GET | `/api/models/:id` | 取 GLB 二进制 |
| PUT | `/api/models/:id` | 上传 GLB（`Content-Type: model/gltf-binary`），同时把 `model` 写进 JSON |
| POST | `/api/export` | 生成 `export/manifest.json`，返回路径与警告 |
