/**
 * 服务端 GET /api/overview 的响应结构。
 * 与 server/index.js 的 buildOverview() 一一对应；改字段时两边同步。
 */

/** node Tools/gf.mjs 的执行结果；ok=false 在 --check 场景表示"索引表已过期"。 */
export interface GfResult {
  ok: boolean;
  exitCode: number;
  output: string;
}

/** Tools 槽的一个注册条目。 */
export interface ToolEntry {
  name: string;
  /** 仓库内相对路径，例如 Tools/Apps/AssetStudio。 */
  path: string;
  /** 形态，取自路径一级目录（Apps / Editor / Cli / Shared）。 */
  form: string;
  purpose: string;
  scope: string;
  start: string;
  status: string;
  /** manifest 登记了，但目录实际不存在。 */
  dirExists: boolean;
  /** 目录内带 start-dev.cmd，可直接双击启动。 */
  hasStartScript: boolean;
  /** 可复制的启动命令，写法与 Tools/README.md 索引表一致。 */
  startLine: string;
}

/** Packages 槽的一个登记条目。 */
export interface PackageEntry {
  name: string;
  url: string;
  /** 期望位置（顶层 Packages/<名>）。 */
  path: string;
  /** 实际命中位置，嵌套时为多层路径；未命中为空字符串。 */
  actualPath: string;
  dirExists: boolean;
  /** 命中的目录不在顶层，而是嵌在另一个副本里。 */
  nested: boolean;
  /** 一行用途摘要（来自 manifest，选型时不用进目录）。 */
  purpose: string;
  /** 适合用来做什么。 */
  use: string;
  /** 形态：app = 可运行演示项目，library = 可被引用的代码库。 */
  form: string;
}

/** GamePrograms 槽内的一个工程目录（本槽位无注册表，扫目录得出）。 */
export interface GameProgramEntry {
  name: string;
  path: string;
}

/** 一次完整总览。 */
export interface Overview {
  repo: string;
  generatedAt: string;
  tools: {
    entries: ToolEntry[];
    /** 目录存在但 manifest 未登记。 */
    unregistered: string[];
    /** manifest 登记了但目录缺失。 */
    missing: string[];
  };
  packages: {
    entries: PackageEntry[];
    /** 目录存在但 Packages/manifest.json 未登记。 */
    unregistered: string[];
    /** manifest 登记了但副本目录缺失（例如登记了嵌套在别人的副本里）。 */
    missing: string[];
  };
  gamePrograms: GameProgramEntry[];
  /** 索引文档（Tools/README.md 生成区段）是否为最新。 */
  docsIndex: GfResult;
}

/** 一条规则条款，对应两份 rules.json 里的 rules[] 元素。 */
export interface Rule {
  id: string;
  /** must / should，取值必须是所属文档 levels 的键。 */
  level: string;
  title: string;
  text: string;
  /** 展开说明所在的文档路径（相对仓库根），~ 开头表示仓库外的全局路径。 */
  doc: string;
}

/** 一份 rules.json 的完整结构；界面只允许改 rules 数组。 */
export interface RulesDocument {
  note?: string;
  version?: number;
  scope?: string;
  parent?: string;
  levels: Record<string, string>;
  rules: Rule[];
  developerOnly?: string[];
}

/** GET /api/rules 的单份文档载荷。 */
export interface RulesDocumentPayload {
  path: string;
  document: RulesDocument;
}

/** POST /api/rules 的响应。 */
export interface SaveRulesResult {
  ok: boolean;
  saved: string;
  /** 不阻断保存的提示（例如 doc 指向的文件不存在）。 */
  warnings: string[];
  document: RulesDocument;
}
