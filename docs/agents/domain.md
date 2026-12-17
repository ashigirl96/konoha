# Domain Docs

コードベースを調べるとき、各 skill がこの repo のドメイン文書をどう読むかを決める。

## 調べる前に読むもの

- repo 直下の **`GLOSSARY.md`**。または、
- repo 直下に **`GLOSSARY-MAP.md`** があればそちら。文脈ごとの `GLOSSARY.md` を指しているので、扱う話題に関わるものを読む。
- **`docs/adr/`**: これから触る領域に関わる ADR を読む。複数の文脈に分かれた repo では、文脈ごとの決定を `src/<context>/docs/adr/` でも確かめる。

これらのファイルがなければ、**何も言わずに先へ進む**。無いことを指摘したり、先回りして作るよう勧めたりしない。用語や決定が実際に固まったときに、`/domain-modeling` skill（`/grill-with-docs` や `/improve-codebase-architecture` から呼ばれる）が必要に応じて作る。

## ファイルの構成

single-context の repo（ほとんどの repo）:

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

multi-context の repo（repo 直下に `GLOSSARY-MAP.md` がある）:

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system 全体の決定
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← その文脈だけの決定
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 用語集の言葉を使う

出力の中でドメインの概念を名指すとき（issue の title、リファクタリングの提案、仮説、テスト名など）は、`GLOSSARY.md` で定義された用語を使う。用語集が避けると明記している同義語に流れない。

必要な概念がまだ用語集にないなら、それは兆しである。この project で使わない言葉を作り出しているか（考え直す）、本当に抜けがあるか（`/domain-modeling` 用に書き留める）のどちらかだ。

## ADR との食い違いを示す

出力が既存の ADR と食い違うなら、黙って上書きせずにはっきり示す:

> _ADR-0007（event-sourced orders）と食い違うが、…のため見直す価値がある_
