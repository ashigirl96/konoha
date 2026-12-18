import { useEffect, useState } from "react";

import type { KnowledgeItem, KnowledgeKind, KnowledgeSource, Usage } from "./contract";

export type LibraryApi = {
  search(kind: KnowledgeKind, query: string): Promise<KnowledgeItem[]>;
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

  useEffect(() => {
    let current = true;
    api.search(kind, query).then(
      (found) => current && setItems(found),
      (e: unknown) => current && setError(String(e)),
    );
    return () => {
      current = false;
    };
  }, [api, kind, query]);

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
              <button
                type="button"
                onClick={() => onReview(item)}
                className="shrink-0 rounded-lg border border-indigo-300 px-2 text-xs text-indigo-700 hover:bg-indigo-50"
              >
                復習する
              </button>
            </div>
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
