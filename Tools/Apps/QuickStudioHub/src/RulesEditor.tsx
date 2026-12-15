/**
 * 规则条款编辑器（对应一份 rules.json）。
 *
 * 边界：只编辑 rules 数组，其余顶层字段（note / version / levels / parent / developerOnly）只读展示，
 *       避免在界面上误改规则文件的结构。保存时由服务端再做一次 id 唯一 / level 合法 / 必填校验。
 */

import type { Rule, RulesDocument } from "./types.ts";

interface Props {
  /** 仓库内相对路径，例如 rules.json 或 GamePrograms/rules.json。 */
  path: string;
  /** 磁盘上的那份文档（提供 levels 供下拉选择、note 供展示）。 */
  doc: RulesDocument;
  /** 界面正在编辑的草稿。 */
  draft: Rule[];
  /** 草稿是否与磁盘内容不同。 */
  dirty: boolean;
  saving: boolean;
  /** 服务端返回的校验错误。 */
  errors: string[];
  onChange: (next: Rule[]) => void;
  onSave: () => void;
  /** 放弃草稿，恢复磁盘内容。 */
  onReset: () => void;
}

/** 依据现有 id 推断下一个编号：R-001 → R-002，G-006 → G-007；无规律时回退成 R-<序号>。 */
function nextRuleId(rules: Rule[]): string {
  const parsed = rules
    .map((rule) => /^(.*?)(\d+)$/.exec(rule.id))
    .filter((match): match is RegExpExecArray => match !== null);

  if (parsed.length === 0) return `R-${String(rules.length + 1).padStart(3, "0")}`;

  const prefix = parsed[0][1];
  const maxNumber = Math.max(...parsed.map((match) => Number(match[2])));
  const width = parsed[0][2].length;
  return `${prefix}${String(maxNumber + 1).padStart(width, "0")}`;
}

export default function RulesEditor(props: Props) {
  const { path, doc, draft, dirty, saving, errors } = props;
  const levelOptions = Object.keys(doc.levels ?? {});

  /** 改单条条款的某个字段。 */
  const patch = (index: number, changes: Partial<Rule>) => {
    props.onChange(draft.map((rule, at) => (at === index ? { ...rule, ...changes } : rule)));
  };

  const remove = (index: number) => {
    props.onChange(draft.filter((_, at) => at !== index));
  };

  const add = () => {
    props.onChange([
      ...draft,
      { id: nextRuleId(draft), level: levelOptions[0] ?? "must", title: "", text: "", doc: "" },
    ]);
  };

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>
            <code>{path}</code> <span className="tag">{draft.length} 条</span>
            {dirty && <span className="tag bad">有未保存修改</span>}
          </h2>
          {doc.note && <p className="hint">{doc.note}</p>}
        </div>
        <div className="top-actions">
          <button className="mini" onClick={add} disabled={saving}>
            新增条款
          </button>
          <button className="mini" onClick={props.onReset} disabled={saving || !dirty}>
            撤销修改
          </button>
          <button className="mini primary" onClick={props.onSave} disabled={saving || !dirty}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>

      {errors.length > 0 && (
        <div className="drift">
          {errors.map((message) => (
            <p key={message}>校验失败：{message}</p>
          ))}
        </div>
      )}

      <table>
        <thead>
          <tr>
            <th>id</th>
            <th>level</th>
            <th>标题</th>
            <th>条款正文</th>
            <th>doc</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {draft.map((rule, index) => (
            <tr key={index}>
              <td>
                <input
                  className="cell-id"
                  value={rule.id}
                  onChange={(event) => patch(index, { id: event.target.value })}
                />
              </td>
              <td>
                <select value={rule.level} onChange={(event) => patch(index, { level: event.target.value })}>
                  {levelOptions.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input
                  className="cell-title"
                  value={rule.title}
                  onChange={(event) => patch(index, { title: event.target.value })}
                />
              </td>
              <td>
                <textarea
                  className="cell-text"
                  rows={4}
                  value={rule.text}
                  onChange={(event) => patch(index, { text: event.target.value })}
                />
              </td>
              <td>
                <input
                  className="cell-doc"
                  value={rule.doc}
                  onChange={(event) => patch(index, { doc: event.target.value })}
                />
              </td>
              <td>
                <button className="mini" onClick={() => remove(index)} disabled={saving}>
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {doc.developerOnly && doc.developerOnly.length > 0 && (
        <p className="hint">
          该文件的 developerOnly（界面上只读，需手工改 JSON）：<code>{doc.developerOnly.join("、")}</code>
        </p>
      )}
    </section>
  );
}
