import MDEditor from "@uiw/react-md-editor";
import {
  Component,
  type ComponentProps,
  memo,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { api } from "../api/client";
import { onlyLineMarks } from "./lineMarks";
import { Mermaid } from "./Mermaid";

/** A list of plugins as the preview takes one. */
type Plugins = NonNullable<
  ComponentProps<typeof MDEditor.Markdown>["rehypePlugins"]
>;

// The preview pipeline enables rehype-raw (raw HTML in markdown becomes real
// elements), and findings/comments are untrusted user content — in a tool whose
// whole job is storing attack payloads. Appending rehype-sanitize runs an
// allowlist AFTER rehype-raw, stripping <script>/<iframe>/on* handlers and
// javascript: URLs. It is appended before rehype-prism-plus, so syntax
// highlighting still applies, and the default schema keeps `language-*` class
// names, so ```mermaid detection below still works.
//
// The list is the default one without `<picture>` and `<source>`: a source's
// address is one the browser asks for on the text's say-so, whatever image
// stands beside it. An image here is an upload, shown by `UploadImage`.
const elements = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter(
    (tag) => tag !== "picture" && tag !== "source",
  ),
};
export const safeRehypePlugins: Plugins = [[rehypeSanitize, elements]];

export const safeRemarkPlugins: Plugins = [onlyLineMarks];

/**
 * One text that cannot be shown takes only itself off the page: what stands
 * around it, the rest of the finding and the other comments, stays. Without
 * `otherwise` a line says so in the text's place.
 */
export class Shown extends Component<
  { children: ReactNode; otherwise?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      this.props.otherwise ?? (
        <p className="md-text-error">This text could not be shown.</p>
      )
    );
  }
}

// Recursively reconstruct the raw source text of a code block from its hast
// node — needed because syntax highlighting turns `children` into token spans.
function codeText(
  nodes: Array<{ type?: string; value?: string; children?: unknown[] }> = [],
): string {
  return nodes.reduce((acc, node) => {
    if (node.type === "text" && typeof node.value === "string") {
      return acc + node.value;
    }
    if (Array.isArray(node.children)) {
      return acc + codeText(node.children as typeof nodes);
    }
    return acc;
  }, "");
}

/**
 * The path of an upload as the server names them: `/api/uploads/` and one file
 * name. Nothing else is an image here. The content policy refuses images from
 * other sites and `data:` anyway, and any other path on this site is not a
 * picture: showing it would make the reader's browser ask for that address.
 */
const UPLOAD = /^\/api\/uploads\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,126}$/;

function isUpload(src: string | undefined): src is string {
  return src !== undefined && UPLOAD.test(src) && !src.includes("..");
}

/**
 * Renders an uploaded image.
 *
 * Serving uploads is auth-gated, so the browser cannot load them directly — see
 * `api.fetchUpload`. This fetches the bytes with credentials attached and hands
 * the <img> an object URL instead, which the CSP's `img-src blob:` permits.
 */
function UploadImage({ src, alt }: { src?: string; alt?: string }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isUpload(src)) {
      return;
    }
    let active = true;
    let created: string | null = null;
    setFailed(false);
    api
      .fetchUpload(src)
      .then((blob) => {
        if (!active) {
          return;
        }
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      })
      .catch(() => {
        if (active) {
          setFailed(true);
        }
      });
    return () => {
      active = false;
      // Object URLs pin the blob in memory until explicitly released.
      if (created) {
        URL.revokeObjectURL(created);
      }
    };
  }, [src]);

  if (!isUpload(src) || failed) {
    return <span className="md-image-error">{alt || "image unavailable"}</span>;
  }
  if (!objectUrl) {
    return <span className="md-image-loading">{alt || "loading image…"}</span>;
  }
  return <img src={objectUrl} alt={alt ?? ""} />;
}

/** Renderer overrides: ```mermaid blocks become diagrams; other code is default. */
export const markdownComponents = {
  img: UploadImage,
  code({
    className,
    children,
    node,
  }: {
    className?: string;
    children?: React.ReactNode;
    node?: { children?: unknown[] };
  }) {
    if (/language-mermaid/.test(className ?? "")) {
      const source = node
        ? codeText(node.children as never)
        : String(children ?? "");
      return <Mermaid code={source.replace(/\n$/, "")} />;
    }
    return <code className={className}>{children}</code>;
  },
};

/**
 * Renders markdown (GFM + mermaid) for the read views. A text is read again
 * only when it has changed, and a changed text gets a new try at being shown.
 */
export const Markdown = memo(function Markdown({ source }: { source: string }) {
  return (
    <div data-color-mode="dark" className="md-render">
      <Shown key={source}>
        <MDEditor.Markdown
          source={source || "_(empty)_"}
          components={markdownComponents}
          rehypePlugins={safeRehypePlugins}
          remarkPlugins={safeRemarkPlugins}
        />
      </Shown>
    </div>
  );
});
