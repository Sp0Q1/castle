/**
 * Which diagrams are drawn.
 *
 * mermaid reads three things in a diagram's text as data of their own: a block
 * between `---` lines at its beginning and `%%{ … }%%` anywhere in it, which
 * are settings, and `@{ … }` behind a node, which is that node's data.
 * Settings change how the page draws, and reading any of the three can take
 * longer than a reader will wait. A text that has one is not drawn.
 *
 * mermaid rewrites a text before it looks for them, so nothing here looks for
 * them. Three rules leave it nowhere to find them:
 *
 * - a text begins with `---` only as three lines: `---`, a title, `---`;
 * - two percent signs stand only at the start of a line, as a remark
 *   (`%% words`);
 * - no `{` follows an `@`, nor with semicolons between the two, which mermaid
 *   takes out of a line.
 *
 * The test beside this file asks mermaid itself what it read.
 */

// One line, with none of the characters YAML makes a list, a map or a
// reference to another value from.
const TITLED = /^---\r?\ntitle:[ \t]+[^\r\n[\]{}&*]{1,200}\r?\n---\r?\n/;
const REMARK = /^[ \t]*%%(?:[ \t](?:[^%]|%(?!%))*)?$/;
const NODE_DATA = /@;*\{/;

/** Why a diagram is not drawn, in words for its writer; `null` when it is. */
export function notDrawn(code: string): string | null {
  if (code.trimStart().startsWith("---") && !TITLED.test(code)) {
    return "Before a diagram only its title is read here, as three lines: ---, title: …, ---. Take the rest out.";
  }
  const lines = code.split(/\r\n?|\n/);
  if (lines.some((line) => line.includes("%%") && !REMARK.test(line))) {
    return "In a diagram %% begins a remark, on a line of its own. A diagram's own settings (%%{ … }%%) are not read here: take that line out.";
  }
  if (NODE_DATA.test(code)) {
    return "A node's own data (@{ … }) is not read here. Write the node the short way, as in A[(Database)].";
  }
  return null;
}
