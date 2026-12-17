/**
 * Behind a code block's language the highlighter reads which lines to mark
 * (`{1,3-5}`), and makes a list of every number in a range. Up to eight
 * entries below 1000 are passed on to it as written. Anything else on that
 * line is not passed on.
 */
const MARKS = /^\{\d{1,3}(?:-\d{1,3})?(?:,[ \t]*\d{1,3}(?:-\d{1,3})?){0,7}\}$/;

export interface MarkdownNode {
  type: string;
  meta?: string | null;
  children?: MarkdownNode[];
}

/** A remark plugin. */
export function onlyLineMarks() {
  return (tree: MarkdownNode) => {
    // Not by recursion: a text can nest as deep as it is long.
    const todo = [tree];
    for (let node = todo.pop(); node; node = todo.pop()) {
      if (node.type === "code" && !MARKS.test(node.meta ?? "")) {
        node.meta = null;
      }
      for (const child of node.children ?? []) {
        todo.push(child);
      }
    }
  };
}
