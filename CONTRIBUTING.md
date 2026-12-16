# 参与贡献 QuickGameStudio

欢迎提交 Issue 与 Pull Request。动手前请先读 [`README.md`](./README.md) 与根目录 [`rules.json`](./rules.json)（`level: "must"` 为硬条款）。

## 环境

- Node.js ≥ 22.18（服务端直接 `node src/server/index.ts` 运行 TypeScript）
- npm

## 开始之前

1. 阅读 [`rules.json`](./rules.json) 与对应槽位的规则文档：
   - 工具：[`Tools/README.md`](./Tools/README.md)
   - 游戏工程：[`GamePrograms/README.md`](./GamePrograms/README.md)、[`GamePrograms/rules.json`](./GamePrograms/rules.json)
   - 外部依赖：[`Packages/README.md`](./Packages/README.md)
   - 模板：[`Tools/Cli/GameGen/TEMPLATE-SPEC.md`](./Tools/Cli/GameGen/TEMPLATE-SPEC.md)
2. 遵守仓库测试禁令：**不新增测试代码、单元测试或无头模拟脚本**。

## developerOnly 文件

以下文件由维护者手工维护，**请在 Issue / PR 中给出建议条目，不要直接修改**：

- `rules.json`、`AGENTS.md`
- `GamePrograms/rules.json`、`GamePrograms/README.md`

`Tools/manifest.json` 可直接在 PR 中登记工具；新增 / 改名后请运行 `node Tools/gf.mjs docs` 派生索引表。
`GamePrograms/manifest.json` 可直接在 PR 中登记游戏工程；新增 / 改名后请运行 `node Tools/gf.mjs programs` 派生索引表。
`Packages/manifest.json` 可直接在 PR 中登记外部依赖副本，并同步更新 `Packages/README.md` 的来源与能力表。
索引表（`Tools/README.md` 与 `GamePrograms/README.md` 的生成区段）由 `Tools/gf.mjs` 派生，请不要手改。

## 提交前自检

```powershell
node Tools/gf.mjs docs --check          # 工具索引表是否与 manifest 一致
node Tools/gf.mjs programs --check      # 游戏索引表是否与 manifest 一致
node Tools/Cli/GameGen/template_spec_check.mjs --all   # 改过模板时必跑

# 改到具体游戏/工具时，进入该目录：
npm run typecheck
npm run build
```

## 几条约定

- **一目录一工程**：工具放在 `Tools/<形态>/<PascalCase 名>/`，游戏放在 `GamePrograms/<工程名>/`，依赖源码副本放在 `Packages/<名>/`。
- **参数化定位**：工具通过 `--project` / `--out` / `--data-dir` 等参数确定目标工程，不用跨目录数层数的相对路径。
- **产物落回工程**：工具目录只放自身元数据；游戏资产与配置导出到目标游戏工程目录。
- **文档即注释**：新增代码用中文写清定位 / 输入 / 输出 / 副作用；每个工具目录必须有 `README.md`。
- **外部依赖保留整份源码副本**：并在副本 `README.md` 标注来源 URL、来源 commit 与同步方向。
- **启动脚本**用 `%~dp0` 定位自身，保证整体搬迁目录后仍可用。
- **语言**：Issue 与 PR 描述建议使用中文；代码注释用中文。

## 许可

提交贡献即表示你同意你的贡献以仓库的 [MIT License](./LICENSE) 发布。
`Packages/` 中的外部依赖副本遵循其各自目录下的许可证。
