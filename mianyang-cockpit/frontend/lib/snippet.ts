/** 搜索片段:后端用 `<mark>` 包裹命中;这里切成段交给 React 渲染,不注入 HTML。 */
export type Segment = { text: string; hit: boolean };

export function snippetSegments(snippet: string): Segment[] {
  const parts = snippet.split(/(<mark>|<\/mark>)/);
  const out: Segment[] = [];
  let hit = false;
  for (const part of parts) {
    if (part === '<mark>') {
      hit = true;
    } else if (part === '</mark>') {
      hit = false;
    } else if (part !== '') {
      out.push({ text: part, hit });
    }
  }
  return out;
}