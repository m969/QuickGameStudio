/**
 * QuickStudioHub 主界面。
 *
 * 定位：仓库装配层的**只读总览 + 两个受控动作**。
 *   - 只读：三个槽位（Tools / Packages / GamePrograms）现在装了什么、注册表与目录是否漂移；
 *   - 动作：校验索引表（gf.mjs docs --check）、重新派生索引表（gf.mjs docs）、打开槽位目录。
 * 编辑 manifest.json 仍由开发者手工完成，本界面不提供写入入口（规则 R-006：manifest 是唯一真相源）。
 */

import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { fetchOverview, fetchRules, openDirectory, runCheck, runDocs, saveRules } from "./api.ts";
import RulesEditor from "./RulesEditor.tsx";
import type { Overview, Rule, RulesDocumentPayload, ToolEntry } from "./types.ts";

/** 状态码 → 中文标签，与 Tools/gf.mjs 的 STATUS_LABELS 保持一致。 */
const STATUS_LABELS: Record<string, string> = {
  prototype: "原型",
  usable: "可用",
  frozen: "冻结",
};

/** scope → 「专用 / 通用」列标签，与 Tools/gf.mjs 的 scopeLabel() 保持一致。 */
function scopeLabel(scope: string): string {
  if (scope === "generic") return "通用";
  if (scope.startsWith("game:")) return `专用 · ${scope.slice("game:".length)}`;
  return scope || "—";
}

export default function App() {
  const [overview, setOverview] = useState<Overview | null>(null);
  /** 正在执行的动作标识，用于禁用按钮并给出"进行中"提示。 */
  const [busy, setBusy] = useState<string | null>(null);
  /** 一次性操作结果（成功类），展示在顶部状态条。 */
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 两份 rules.json 的磁盘内容。 */
  const [ruleDocs, setRuleDocs] = useState<RulesDocumentPayload[]>([]);
  /** 以文件路径为键的条款草稿；与磁盘内容不同即为未保存修改。 */
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, Rule[]>>({});
  /** 服务端校验错误，按文件路径分组。 */
  const [ruleErrors, setRuleErrors] = useState<Record<string, string[]>>({});
  const [savingRulePath, setSavingRulePath] = useState<string | null>(null);

  /** 拉取总览。所有动作结束后都会调用它，保证界面反映磁盘真实状态。 */
  const load = useCallback(async () => {
    setOverview(await fetchOverview());
  }, []);

  /**
   * 拉取两份规则文件并把草稿重置为磁盘内容。
   * 单独抽出来：只有首次加载与保存成功后调用，否则会默默抹掉正在编辑的草稿。
   */
  const loadRules = useCallback(async () => {
    const { documents } = await fetchRules();
    setRuleDocs(documents);
    setRuleDrafts(Object.fromEntries(documents.map((item) => [item.path, item.document.rules.map((rule) => ({ ...rule }))])));
  }, []);

  useEffect(() => {
    load().catch((cause: Error) => setError(cause.message));
    loadRules().catch((cause: Error) => setError(cause.message));
  }, [load, loadRules]);

  /** 统一的动作执行器：置忙 → 执行 → 刷新 → 展示结果或错误。 */
  const perform = async (key: string, action: () => Promise<string>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      setNotice(message);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handlers = {
    refresh: () => perform("refresh", async () => "已重新读取仓库状态"),

    check: () =>
      perform("check", async () => {
        const result = await runCheck();
        return result.ok ? `索引表与 manifest 一致：${result.output}` : `索引表已过期，请重新派生文档`;
      }),

    docs: () =>
      perform("docs", async () => {
        const result = await runDocs();
        return result.output || "已根据 Tools/manifest.json 重新生成索引表";
      }),

    open: (path: string) =>
      perform(`open:${path}`, async () => {
        const result = await openDirectory(path);
        return `已在文件管理器中打开：${result.opened}`;
      }),
  };

  /** 复制启动命令；剪贴板不可用时把错误交给统一错误提示。 */
  const copyStart = (entry: ToolEntry) =>
    perform(`copy:${entry.name}`, async () => {
      await navigator.clipboard.writeText(entry.startLine);
      return `已复制启动命令：${entry.startLine}`;
    });

  /** 保存一份规则文件的条款草稿；校验错误由服务端返回并就地展示。 */
  const saveRuleDoc = async (relativePath: string) => {
    setSavingRulePath(relativePath);
    setNotice(null);
    setError(null);
    setRuleErrors((current) => ({ ...current, [relativePath]: [] }));
    try {
      const result = await saveRules(relativePath, ruleDrafts[relativePath]);
      await loadRules();
      setNotice(
        result.warnings.length > 0
          ? `已保存 ${result.saved}；提示：${result.warnings.join("；")}`
          : `已保存 ${result.saved}`
      );
    } catch (cause) {
      setRuleErrors((current) => ({ ...current, [relativePath]: (cause as Error).message.split("；") }));
    } finally {
      setSavingRulePath(null);
    }
  };

  if (!overview) {
    return (
      <main className="app">
        <p className="hint">{error ? `读取失败：${error}` : "正在读取仓库状态…"}</p>
      </main>
    );
  }

  const { tools, packages, gamePrograms, docsIndex } = overview;
  const toolCount = tools.entries.length;

  return (
    <main className="app">
      <header className="top">
        <div className="brand-block">
          <span className="brand-mark">Q</span>
          <div>
            <h1>QuickStudioHub</h1>
            <p className="repo" title={overview.repo}>
              仓库根：<code>{overview.repo}</code>
            </p>
          </div>
        </div>
        <div className="top-actions">
          <button onClick={handlers.refresh} disabled={busy !== null}>
            {busy === "refresh" ? "读取中…" : "刷新"}
          </button>
          <button onClick={handlers.check} disabled={busy !== null}>
            {busy === "check" ? "校验中…" : "校验索引"}
          </button>
          <button className="primary" onClick={handlers.docs} disabled={busy !== null}>
            {busy === "docs" ? "派生中…" : "重新派生索引表"}
          </button>
          <button
            className="theme-toggle"
            type="button"
            data-theme-toggle="1"
            title="切换暗色 / 亮色主题"
            aria-label="切换暗色 / 亮色主题"
          >
            <span className="theme-icon sun-icon" aria-hidden="true">☀</span>
            <span className="theme-icon moon-icon" aria-hidden="true">☾</span>
          </button>
        </div>
      </header>

      <div className="status-row">
        <span className={docsIndex.ok ? "badge ok" : "badge warn"}>
          索引表：{docsIndex.ok ? "最新" : "已过期"}
        </span>
        <span className="badge">
          Tools {toolCount} 个 · Packages {packages.entries.length} 个 · 游戏工程 {gamePrograms.length} 个
        </span>
        {notice && <span className="badge info">{notice}</span>}
        {error && <span className="badge error">错误：{error}</span>}
      </div>

      <Section
        title="Tools 工具槽"
        subtitle="注册表 Tools/manifest.json 是唯一真相源；索引表由 node Tools/gf.mjs docs 派生。"
        slotPath="Tools"
        onOpen={handlers.open}
        disabled={busy !== null}
      >
        <table>
          <thead>
            <tr>
              <th>工具</th>
              <th>形态</th>
              <th>用途</th>
              <th>专用 / 通用</th>
              <th>状态</th>
              <th>启动命令</th>
            </tr>
          </thead>
          <tbody>
            {tools.entries.map((entry) => (
              <tr key={entry.name} className={entry.dirExists ? undefined : "row-bad"}>
                <td>
                  <code>{entry.name}</code>
                  {!entry.dirExists && <span className="tag bad">目录缺失</span>}
                </td>
                <td className="tight">{entry.form}</td>
                <td className="wrap">{entry.purpose}</td>
                <td className="tight">{scopeLabel(entry.scope)}</td>
                <td className="tight">{STATUS_LABELS[entry.status] ?? entry.status}</td>
                <td>
                  <div className="start-cell">
                    <code>{entry.startLine}</code>
                    {entry.hasStartScript && <span className="tag">可双击 start-dev.cmd</span>}
                    <button className="mini" onClick={() => copyStart(entry)} disabled={busy !== null}>
                      复制
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Drift
          unregistered={tools.unregistered}
          missing={tools.missing}
          unregisteredText="目录存在但 manifest 未登记"
          missingText="manifest 登记了但目录缺失"
        />
      </Section>

      <Section
        title="Packages 依赖槽"
        subtitle="外部依赖以整份源码副本入库，来源 URL 与 commit 登记在 Packages/README.md。"
        slotPath="Packages"
        onOpen={handlers.open}
        disabled={busy !== null}
      >
        <table>
          <thead>
            <tr>
              <th>副本</th>
              <th>用途</th>
              <th>形态</th>
              <th>来源</th>
              <th>目录</th>
            </tr>
          </thead>
          <tbody>
            {packages.entries.map((entry) => (
              <tr key={entry.name} className={entry.dirExists ? undefined : "row-bad"}>
                <td>
                  <code>{entry.name}</code>
                </td>
                <td className="wrap">
                  {entry.purpose || "—"}
                  {entry.use && <div className="hint">{entry.use}</div>}
                </td>
                <td>{entry.form || "—"}</td>
                <td className="wrap">
                  <a href={entry.url} target="_blank" rel="noreferrer">
                    {entry.url}
                  </a>
                </td>
                <td>
                  {entry.dirExists ? "存在" : "缺失"}
                  {entry.nested && <span className="tag">嵌套：{entry.actualPath}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Drift
          unregistered={packages.unregistered}
          missing={packages.missing}
          unregisteredText="副本目录未在 Packages/manifest.json 登记"
          missingText="manifest 登记了但副本目录缺失"
        />
      </Section>

      <Section
        title="GamePrograms 游戏工程槽"
        subtitle="本槽位没有注册表（下有什么就是什么），因此直接扫一级子目录。"
        slotPath="GamePrograms"
        onOpen={handlers.open}
        disabled={busy !== null}
      >
        {gamePrograms.length === 0 ? (
          <p className="hint">槽位为空。把工程根放进 GamePrograms/&lt;工程名&gt; 后即可在这里看到。</p>
        ) : (
          <ul className="project-list">
            {gamePrograms.map((project) => (
              <li key={project.name}>
                <code>{project.name}</code>
                <button className="mini" onClick={() => handlers.open(project.path)} disabled={busy !== null}>
                  打开目录
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <section className="rules-block">
        <div className="card-head rules-head">
          <div>
            <h2>规则条款（rules.json）</h2>
            <p className="hint">
              仓库级与槽位级的顶级规则都以文件为唯一真相源；这里只能改 <code>rules</code> 数组，
              <code>note / levels / developerOnly</code> 等结构字段需手工改 JSON。保存时服务端会校验 id 唯一与 level 合法。
            </p>
          </div>
        </div>
        {ruleDocs.map((item) => (
          <RulesEditor
            key={item.path}
            path={item.path}
            doc={item.document}
            draft={ruleDrafts[item.path] ?? item.document.rules}
            dirty={
              JSON.stringify(ruleDrafts[item.path] ?? item.document.rules) !== JSON.stringify(item.document.rules)
            }
            saving={savingRulePath === item.path}
            errors={ruleErrors[item.path] ?? []}
            onChange={(next) => setRuleDrafts((current) => ({ ...current, [item.path]: next }))}
            onSave={() => void saveRuleDoc(item.path)}
            onReset={() =>
              setRuleDrafts((current) => ({
                ...current,
                [item.path]: item.document.rules.map((rule) => ({ ...rule })),
              }))
            }
          />
        ))}
      </section>

      <footer className="foot">
        <code>Tools/manifest.json</code> / <code>Packages/manifest.json</code> 只能手工编辑（规则 R-006），
        改完点「重新派生索引表」。本界面可编辑的只有两份 <code>rules.json</code> 的条款。
      </footer>
    </main>
  );
}

/** 槽位区块外壳：标题 + 说明 + 「打开目录」按钮。 */
function Section(props: {
  title: string;
  subtitle: string;
  slotPath: string;
  onOpen: (path: string) => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>{props.title}</h2>
          <p className="hint">{props.subtitle}</p>
        </div>
        <button className="mini" onClick={() => props.onOpen(props.slotPath)} disabled={props.disabled}>
          打开目录
        </button>
      </div>
      {props.children}
    </section>
  );
}

/** 漂移提示：注册表与目录两侧对不上时列出具体路径。 */
function Drift(props: {
  unregistered: string[];
  missing: string[];
  unregisteredText: string;
  missingText: string;
}) {
  if (props.unregistered.length === 0 && props.missing.length === 0) {
    return <p className="hint ok-text">注册表与目录一致，无漂移。</p>;
  }
  return (
    <div className="drift">
      {props.missing.length > 0 && (
        <p>
          {props.missingText}：<code>{props.missing.join("、")}</code>
        </p>
      )}
      {props.unregistered.length > 0 && (
        <p>
          {props.unregisteredText}：<code>{props.unregistered.join("、")}</code>
        </p>
      )}
    </div>
  );
}
