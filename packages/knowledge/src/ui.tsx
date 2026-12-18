import { useEffect, useState } from "react";

import type {
  Correction,
  EditableField,
  KnowledgeEdit,
  KnowledgeItem,
  KnowledgeKind,
  KnowledgeSource,
  Usage,
} from "./contract";

export type LibraryApi = {
  search(kind: KnowledgeKind, query: string): Promise<KnowledgeItem[]>;
  edit(id: string, edit: KnowledgeEdit): Promise<KnowledgeItem>;
  unprotect(id: string, field: EditableField): Promise<KnowledgeItem>;
  retractCorrection(itemId: string, correction: Correction): Promise<void>;
  deletionImpact(itemId: string): Promise<{ sources: number; usages: number }>;
  delete(itemId: string): Promise<void>;
};

const fieldLabel: Record<EditableField, string> = {
  kind: "種類",
  meaning: "意味",
  corrections: "訂正",
};

const pages: { kind: KnowledgeKind; label: string }[] = [
  { kind: "word", label: "単語" },
  { kind: "phrase", label: "フレーズ" },
  { kind: "example", label: "例文" },
  { kind: "distinction", label: "使い分け" },
];

export function Library({
  api,
  onOpenSource,
  onOpenUsage,
  onReview,
}: {
  api: LibraryApi;
  onOpenSource(source: KnowledgeSource): void;
  onOpenUsage(usage: Usage): void;
  onReview(item: KnowledgeItem): void;
}) {
  const [kind, setKind] = useState<KnowledgeKind>("word");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<KnowledgeItem[]>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [changes, setChanges] = useState(0);
  const [deleted, setDeleted] = useState(0);

  useEffect(() => {
    let current = true;
    api.search(kind, query).then(
      (found) => current && setItems(found),
      (e: unknown) => current && setError(String(e)),
    );
    return () => {
      current = false;
    };
  }, [api, kind, query, changes, deleted]);

  const change = (done: Promise<unknown>) =>
    done.then(
      () => {
        setEditing(undefined);
        setChanges((n) => n + 1);
      },
      (e: unknown) => setError(String(e)),
    );

  return (
    <section>
      <nav className="mb-4 flex gap-2" aria-label="項目の種類">
        {pages.map((p) => (
          <button
            key={p.kind}
            type="button"
            aria-pressed={p.kind === kind}
            onClick={() => setKind(p.kind)}
            className="rounded-full border px-4 py-1 text-sm aria-pressed:bg-indigo-600 aria-pressed:text-white"
          >
            {p.label}
          </button>
        ))}
      </nav>
      <input
        type="search"
        aria-label="ライブラリを検索"
        placeholder="見出しや意味で検索"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="mb-4 w-full rounded-lg border border-gray-300 p-2 text-sm"
      />
      {error && <p className="text-red-600">{error}</p>}
      {items?.length === 0 && <p className="text-sm text-gray-500">項目はありません</p>}
      <ul className="space-y-4">
        {items?.map((item) => (
          <li key={item.id} className="rounded-lg border border-gray-200 p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold">{item.headword}</p>
              <div className="flex shrink-0 items-start gap-2">
                <button
                  type="button"
                  onClick={() => onReview(item)}
                  className="shrink-0 rounded-lg border border-indigo-300 px-2 text-xs text-indigo-700 hover:bg-indigo-50"
                >
                  復習する
                </button>
                <DeleteItem
                  api={api}
                  item={item}
                  onDeleted={() => setDeleted((n) => n + 1)}
                  onError={(e) => setError(String(e))}
                />
              </div>
            </div>
            {editing === item.id ? (
              <ItemEditor
                item={item}
                onSave={(edit) => change(api.edit(item.id, edit))}
                onCancel={() => setEditing(undefined)}
              />
            ) : (
              <>
                <p className="text-sm text-gray-700">{item.meaning}</p>
                {item.examples.map((ex) => (
                  <p key={ex} className="text-sm text-gray-600 italic">
                    {ex}
                  </p>
                ))}
                {item.corrections.map((c) => (
                  <p key={`${c.original}→${c.corrected}`} className="mt-1 text-sm">
                    <s className="text-gray-500">{c.original}</s> → {c.corrected}
                    <span className="text-gray-600">（{c.reason}）</span>
                    <button
                      type="button"
                      onClick={() => change(api.retractCorrection(item.id, c))}
                      className="ml-2 text-xs text-red-700 hover:underline"
                    >
                      訂正を取り消す
                    </button>
                  </p>
                ))}
                <button
                  type="button"
                  onClick={() => setEditing(item.id)}
                  className="mt-1 mr-2 text-xs text-indigo-700 hover:underline"
                >
                  種類・意味・訂正を直す
                </button>
              </>
            )}
            {item.editedFields.map((f) => (
              <p key={f} className="text-xs text-gray-600">
                {fieldLabel[f]}は本人の修正を保っています
                <button
                  type="button"
                  onClick={() => change(api.unprotect(item.id, f))}
                  className="ml-2 text-indigo-700 hover:underline"
                >
                  自動更新に戻す
                </button>
              </p>
            ))}
            {item.usages.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => onOpenUsage(u)}
                className="mt-1 mr-2 rounded-full border border-indigo-300 px-2 text-xs text-indigo-700 hover:bg-indigo-50"
              >
                用法: {u.pattern}
              </button>
            ))}
            <ul className="mt-2 space-y-1">
              {item.sources.map((s) => (
                <li key={`${s.date}:${"blockId" in s ? s.blockId : s.utteranceId}:${s.excerpt}`}>
                  <button
                    type="button"
                    onClick={() => onOpenSource(s)}
                    className="text-left text-xs text-indigo-700 hover:underline"
                  >
                    {s.date} の{"blockId" in s ? "メモ" : "会話"}: {s.excerpt}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Sends only the fields that changed, since each one sent is kept from later analysis.
function ItemEditor({
  item,
  onSave,
  onCancel,
}: {
  item: KnowledgeItem;
  onSave(edit: KnowledgeEdit): void;
  onCancel(): void;
}) {
  const [kind, setKind] = useState(item.kind);
  const [meaning, setMeaning] = useState(item.meaning);
  const [corrections, setCorrections] = useState(item.corrections);
  const setCorrection = (i: number, patch: Partial<Correction>) =>
    setCorrections((all) => all.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const save = () =>
    onSave({
      ...(kind !== item.kind && { kind }),
      ...(meaning.trim() !== item.meaning && { meaning }),
      ...(JSON.stringify(corrections) !== JSON.stringify(item.corrections) && { corrections }),
    });

  return (
    <form
      className="mt-2 space-y-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="block">
        種類
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as KnowledgeKind)}
          className="ml-2 rounded border border-gray-300 p-1"
        >
          {pages.map((p) => (
            <option key={p.kind} value={p.kind}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        意味
        <input
          value={meaning}
          onChange={(e) => setMeaning(e.target.value)}
          className="mt-1 w-full rounded border border-gray-300 p-1"
        />
      </label>
      {corrections.map((c, i) => (
        <fieldset key={c.original} className="rounded border border-gray-200 p-2">
          <legend className="text-gray-500">訂正: {c.original}</legend>
          <input
            aria-label="直した形"
            value={c.corrected}
            onChange={(e) => setCorrection(i, { corrected: e.target.value })}
            className="w-full rounded border border-gray-300 p-1"
          />
          <input
            aria-label="理由"
            value={c.reason}
            onChange={(e) => setCorrection(i, { reason: e.target.value })}
            className="mt-1 w-full rounded border border-gray-300 p-1"
          />
        </fieldset>
      ))}
      <button type="submit" className="rounded bg-indigo-600 px-3 py-1 text-white">
        保存
      </button>
      <button type="button" onClick={onCancel} className="ml-2 text-gray-600">
        やめる
      </button>
    </form>
  );
}

// Asks first, showing what the item is linked to; the usage, sources and history themselves stay.
function DeleteItem({
  api,
  item,
  onDeleted,
  onError,
}: {
  api: LibraryApi;
  item: KnowledgeItem;
  onDeleted(): void;
  onError(e: unknown): void;
}) {
  const [impact, setImpact] = useState<{ sources: number; usages: number }>();
  if (!impact)
    return (
      <button
        type="button"
        onClick={() => api.deletionImpact(item.id).then(setImpact, onError)}
        className="text-xs text-gray-500 hover:text-red-700"
      >
        削除
      </button>
    );
  return (
    <div role="alertdialog" aria-label={`${item.headword} を削除`} className="text-right text-xs">
      <p>
        この項目と、出典 {impact.sources} 件・用法 {impact.usages}{" "}
        件との関連付けを外します。用法・元の会話・メモ・復習履歴は残ります。
      </p>
      <button
        type="button"
        onClick={() => api.delete(item.id).then(onDeleted, onError)}
        className="mt-1 mr-2 rounded bg-red-700 px-2 py-0.5 text-white"
      >
        削除する
      </button>
      <button type="button" onClick={() => setImpact(undefined)} className="text-gray-600">
        やめる
      </button>
    </div>
  );
}
