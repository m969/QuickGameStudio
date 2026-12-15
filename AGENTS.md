# QuickGameStudio 项目规则入口

本仓库的**顶级规则条款**以根目录 [`rules.json`](./rules.json) 为唯一真相源。本文只做入口与导读，**不复制条款正文**——改规则请改 `rules.json`，不要在本文里另写一份。

## 规则位置

| 内容 | 位置 |
|------|------|
| 本仓库专属的顶级条款（槽位契约、工具准入、命名、产物归属等） | [`rules.json`](./rules.json)（仓库根） |
| 装进 `GamePrograms/` 的游戏工程需遵守的槽位规则 | [`GamePrograms/rules.json`](./GamePrograms/rules.json) |
| 游戏工程注册表与准入（索引表来源） | [`GamePrograms/manifest.json`](./GamePrograms/manifest.json)、[`GamePrograms/README.md`](./GamePrograms/README.md) |
| 通用编码规范（中文回复、注释即文档、Unity 不支持的现代 C# 特性、禁止测试代码等） | [`docs/CODING-STANDARDS.md`](./docs/CODING-STANDARDS.md)，本仓库不重复 |
| 框架定位与槽位说明（叙述性文档） | [`README.md`](./README.md) |
| 工具槽注册表与准入规则 | [`Tools/manifest.json`](./Tools/manifest.json)、[`Tools/README.md`](./Tools/README.md) |
| GameGen 模板规范（五层结构、内核纯净、改动过校验） | `rules.json` 的 R-013 ~ R-015；细则见 [`Tools/Cli/GameGen/TEMPLATE-SPEC.md`](./Tools/Cli/GameGen/TEMPLATE-SPEC.md) |
| 依赖槽清单与副本来源 | [`Packages/manifest.json`](./Packages/manifest.json)、[`Packages/README.md`](./Packages/README.md) |

## 读取顺序

1. 先读根目录 `rules.json` 的 `rules`：`level: "must"` 为硬约束，`level: "should"` 偏离时需在回复里说明理由。
2. 涉及 `GamePrograms/` 下的工程时，再读 [`GamePrograms/rules.json`](./GamePrograms/rules.json)；它是槽位局部规则，上位规则仍是根 `rules.json`。
3. 涉及游戏工程清单/端口时读 [`GamePrograms/manifest.json`](./GamePrograms/manifest.json)：工程索引用 `node Tools/gf.mjs programs` 生成、工具索引用 `node Tools/gf.mjs docs` 生成，均支持 `--check`。
4. 条款里的 `doc` 指向展开说明的文档，需要细节时再读，不必全量加载。
5. 两个 `rules.json` 的 `developerOnly` 列出的文件由开发者手工维护，Agent 只读不写。
