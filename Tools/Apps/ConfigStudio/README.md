# ConfigStudio 持久世界配置台

编辑 `data/world/world.config.json`：世界尺寸、复活点、角色数值、魔魂刷新点、炼丹房经济，右侧面板按小节分组，左边是 Three.js 地图预览（真实尺寸的地面 + 复活点/刷新点标记）。

工具按与游戏工程相同的五层结构组织（`kernel → present → render → client`，加一个 `server` 边界层）。

## 开发环境

- Node.js 22+（直接跑 `.ts`，不需要构建服务端）
- 现代浏览器（地图预览要 WebGL2）

```powershell
npm install
npm run dev
```

| 进程 | 端口 | 作用 |
|------|------|------|
| `npm:api` | 4317 | 本地配置服务：读 JSON、校验、原子写回、导出 |
| `npm:web` | 1421 | Vite 开发服务器，`/api` 代理到 4317 |

也可以在项目目录中双击 `start-dev.cmd`。构建：`npm run build`（`tsc --noEmit` + `vite build`）。

## 结构

```
src/
  kernel/    纯数据与纯函数：配置模型、校验规则、字段表、编辑世界
    model.ts    WorldConfigDocument 类型 + validateWorldConfig（前端与 server 共用）
    schema.ts   字段表：每组的字段、点路径、步进、上下限（界面和校验的唯一来源）
    world.ts    编辑世界：config / draft / 脏标记 / 当前小节
    rules.ts    applyIntent + step/snapshot/hashState
    index.ts    层出口
  present/   快照 → 视图数据（按字段表填当前值、标出越界、给地图几何）
  render/
    map.ts      3D 地图：地面/网格/金边/两个标记 + 轨道相机
    hud.ts      左侧导航 + 参数表单（由字段表生成）+ 顶栏 + 提示
    hud.css     界面样式
  client/    装配层：固定步长循环 + HTTP 副作用
  server/    本地配置服务（Node http，边界层用 .js 直跑）
```

### 为什么有一张字段表

改造前每个字段都手写一遍 JSX，输入框的 `min`/`max`、校验函数的范围、保存时的错误文案各写一次，很容易漂移。现在 `kernel/schema.ts` 里的 `SECTIONS` 是唯一来源：

- 界面按它建出输入框（`kind` 决定 type、`step`/`min`/`max` 直接落到 DOM 属性）
- 编辑按它的 `path` 写进 `draft`（`writePath` 走点路径，不再逐字段手写 `{ ...current, world: { ...current.world } }`）
- `model.ts` 的校验范围与它紧挨着写，改边界时两处对照

新增一个配置项 = 在 `SECTIONS` 加一行 + 在 `model.ts` 校验里加一行。

## 交互约定

- 输入框清空即视为无效（NaN）：字段立刻标红、地图预览盖上提示、保存按钮锁住，避免把空值写进磁盘。
- 越界值不走"静默截断"，而是标红 + 保存时由同一份校验给出具体原因（例如「角色初始生命不能超过最大生命」这种跨字段规则只有校验层知道）。
- 导出前先保存：导出读的是磁盘文件，不先落盘会导出旧值。
- 侧栏导航点哪一节就滚到哪一节（瞬时滚动，跳转类操作不需要动画）。

## 数据格式

```json
{
  "schemaVersion": 1,
  "id": "world.main",
  "name": "持久世界基础配置",
  "world": { "mapWidth": 80, "mapDepth": 80, "respawnPoint": { "x": 40, "z": 40 } },
  "character": { "moveSpeedPerSecond": 5, "initialHealth": 1500, "maxHealth": 1500, "respawnDelaySeconds": 5 },
  "monster": {
    "id": "monster.soul",
    "spawnPointId": "spawn.soul",
    "type": "soul",
    "name": "魔魂",
    "position": { "x": 60, "z": 40 },
    "maxHealth": 60,
    "attackDamage": 5,
    "attackIntervalSeconds": 2,
    "respawnDelaySeconds": 15,
    "killReward": { "resourceCode": "spirit.stone", "amount": 3 }
  },
  "alchemyRoom": {
    "buildingType": "alchemy_room",
    "buildCost": { "resourceCode": "wood", "amount": 100 },
    "buildDurationSeconds": 30,
    "productionCost": { "resourceCode": "herb", "amount": 5 },
    "productionDurationSeconds": 60,
    "output": { "itemCode": "pill.heal", "amount": 1, "healAmount": 200 }
  }
}
```

`schemaVersion` 固定 1，`id` 固定 `world.main`。所有坐标都必须落在地图范围内——把地图改小之后，越界的复活点/刷新点会被拒绝保存，而不是被悄悄夹到边界。

## 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/health` | 存活探测 |
| GET | `/api/world-config` | 读出并校验配置 |
| PUT | `/api/world-config` | 校验后原子写回（先写临时文件再 rename） |
| POST | `/api/world-config/export` | 导出 `export/persistent-world-config.json` |

## 备注

- 当前游戏服务端还没有读取这份 JSON；导出文件是给运行时接入用的中间产物。
- 端口与 AssetStudio（1420 / 4318）错开，两个编辑工具可以同时运行。
