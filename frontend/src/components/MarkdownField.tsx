import MDEditor from "@uiw/react-md-editor";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { api, errorMessage } from "../api/client";
import {
  markdownComponents,
  Shown,
  safeRehypePlugins,
  safeRemarkPlugins,
} from "./Markdown";

interface Props {
  /** Field name: the markdown is submitted through a hidden input. */
  name: string;
  defaultValue?: string;
  height?: number;
  placeholder?: string;
}

/**
 * A markdown editor (toolbar + preview toggle) that additionally supports
 * dragging or pasting images: each image is uploaded and its markdown
 * `![](url)` is inserted at the caret.
 */
export function MarkdownField({
  name,
  defaultValue = "",
  height = 240,
  placeholder,
}: Props) {
  const [value, setValue] = useState(defaultValue);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const insertAtCaret = (
    textarea: HTMLTextAreaElement | null,
    snippet: string,
  ) => {
    if (!textarea) {
      setValue(`${value}${snippet}`);
      return;
    }
    const start = textarea.selectionStart ?? value.length;
    const end = textarea.selectionEnd ?? value.length;
    setValue(value.slice(0, start) + snippet + value.slice(end));
  };

  const uploadImages = async (
    files: File[],
    textarea: HTMLTextAreaElement | null,
  ) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) {
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const snippets: string[] = [];
      for (const file of images) {
        const { url } = await api.uploadImage(file);
        snippets.push(`![${file.name || "image"}](${url})`);
      }
      insertAtCaret(textarea, `\n${snippets.join("\n")}\n`);
    } catch (e) {
      setError(errorMessage(e, "image upload failed"));
    } finally {
      setUploading(false);
    }
  };

  // Bound to the textarea itself (via textareaProps) rather than a wrapper div:
  // drop/paste belong on the real editing control, and `currentTarget` is then
  // the textarea we insert into. Pasting also keeps image upload reachable
  // without a mouse.
  const onDrop = (e: DragEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.some((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      void uploadImages(files, e.currentTarget);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.some((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      void uploadImages(files, e.currentTarget);
    }
  };

  return (
    <div data-color-mode="dark" className="md-field">
      <input type="hidden" name={name} value={value} />
      {/* A text the preview cannot show is still the writer's: it stays in a
          plain field, to be changed or sent as it is. */}
      <Shown
        otherwise={
          <>
            <textarea
              style={{ height }}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <div className="md-hint">
              The preview could not show this text. It is kept here as it is.
            </div>
          </>
        }
      >
        <MDEditor
          value={value}
          height={height}
          preview="edit"
          onChange={(v) => setValue(v ?? "")}
          previewOptions={{
            components: markdownComponents,
            rehypePlugins: safeRehypePlugins,
            remarkPlugins: safeRemarkPlugins,
          }}
          textareaProps={{
            placeholder:
              placeholder ??
              "Markdown supported — drag or paste an image to upload",
            onDrop,
            onDragOver: (e) => e.preventDefault(),
            onPaste,
          }}
        />
      </Shown>
      {uploading && <div className="md-hint">Uploading image…</div>}
      {error && <div className="alert">{error}</div>}
    </div>
  );
}
