// YPJ-481(spec 0292 §5 D):「## 验证清单」票面段落解析——纯函数。
// 约定(docs/agent/workflow.md §验证清单):
//   - [ ] e2e:all            或 e2e:web/e2e/board.spec.ts
//   - [ ] api.http:<说明>    (恒全量执行,说明仅供人读)
//   - [ ] manual test:<可独立照做的步骤>

const SECTION = /^##\s*(验证清单|验证)\s*$/;
const NEXT_SECTION = /^##\s+/;
const BOX = /^\s*-\s*\[[ xX]\]\s*(.+?)\s*$/;

export function parseChecklist(description) {
  const plan = { hasSection: false, e2e: null, apiHttp: false, manualTests: [], unknown: [] };
  const lines = String(description ?? "").split(/\r?\n/);
  let inside = false;
  for (const line of lines) {
    if (!inside) {
      if (SECTION.test(line.trim())) {
        inside = true;
        plan.hasSection = true;
      }
      continue;
    }
    if (NEXT_SECTION.test(line.trim())) break;
    const m = BOX.exec(line);
    if (!m) continue;
    const entry = m[1];
    const e2e = /^e2e\s*[:：]\s*(.+)$/i.exec(entry);
    if (e2e) {
      const target = e2e[1].trim();
      plan.e2e = /^(all|全部|全量)$/i.test(target) ? "all" : target;
      continue;
    }
    if (/^api\.http\s*[:：]/i.test(entry)) {
      plan.apiHttp = true;
      continue;
    }
    const mt = /^manual\s*test\s*[:：]\s*(.*)$/i.exec(entry);
    if (mt) {
      plan.manualTests.push(mt[1].trim() || "(未写步骤)");
      continue;
    }
    plan.unknown.push(entry);
  }
  return plan;
}

/** D4/D6:一张票要跑什么。manualTest = 不跑自动化,直接转人工。 */
export function planSummary(plan) {
  return {
    runE2e: plan.e2e !== null,
    runApiHttp: plan.apiHttp,
    manual: plan.manualTests.length > 0,
    nothing: plan.e2e === null && !plan.apiHttp && plan.manualTests.length === 0,
  };
}