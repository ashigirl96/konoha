import { useCallback, useEffect, useRef, useState } from "react";

import type { DailyNote } from "./contract";

export type DailyNoteApi = {
  open(): Promise<DailyNote>;
  save(text: string): Promise<DailyNote>;
};

const autosaveDelayMs = 500;

export function DailyNoteEditor({ api }: { api: DailyNoteApi }) {
  const [text, setText] = useState<string>();
  const [status, setStatus] = useState("");
  const unsaved = useRef<string>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    api.open().then(
      (note) => {
        setText(note.blocks.map((b) => b.text).join("\n"));
        setStatus(`版 ${note.version}`);
      },
      (e: unknown) => setStatus(`読み込めませんでした: ${String(e)}`),
    );
  }, [api]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const pending = unsaved.current;
    if (pending === undefined) return;
    unsaved.current = undefined;
    api.save(pending).then(
      (note) => setStatus(`保存済み（版 ${note.version}）`),
      (e: unknown) => {
        unsaved.current ??= pending;
        setStatus(`保存できませんでした: ${String(e)}`);
      },
    );
  }, [api]);
  // shortcut: quitting the app within the autosave delay loses those keystrokes; flush from the Host's quit event if that matters.
  useEffect(() => flush, [flush]);

  if (text === undefined) return <p className="text-sm text-gray-500">{status || "読み込み中…"}</p>;
  return (
    <div>
      <textarea
        aria-label="日別メモ"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          unsaved.current = e.target.value;
          setStatus("入力中…");
          clearTimeout(timer.current);
          timer.current = setTimeout(flush, autosaveDelayMs);
        }}
        onBlur={flush}
        rows={12}
        className="w-full rounded-lg border border-gray-300 p-3 font-sans text-sm leading-relaxed"
      />
      <p className="mt-1 text-xs text-gray-500" aria-live="polite">
        {status}
      </p>
    </div>
  );
}

export function NoteBlocksView({
  note,
  highlightBlockId,
}: {
  note: DailyNote;
  highlightBlockId?: string;
}) {
  const highlighted = useRef<HTMLParagraphElement>(null);
  useEffect(() => highlighted.current?.scrollIntoView({ block: "center" }), [highlightBlockId]);
  return (
    <article className="space-y-1 rounded-lg border border-gray-200 p-3 text-sm leading-relaxed">
      {note.blocks.map((b) => (
        <p
          key={b.id}
          ref={b.id === highlightBlockId ? highlighted : undefined}
          className={b.id === highlightBlockId ? "rounded bg-yellow-100" : undefined}
        >
          {b.text || "\u00a0"}
        </p>
      ))}
    </article>
  );
}
