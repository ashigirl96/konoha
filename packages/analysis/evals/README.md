# 整理の実モデル評価

`fixtures/` の評価例を実際の Claude で整理し、期待する判定と比べる。API の利用料がかかるので、モデルか指示文（`src/prompt.ts`）を変えたときだけ手で流す。通常の `bun test` からは呼ばれない。

## 流し方

```sh
# Keychain（service dev.kotoha.app、name anthropic-api-key）のキーを使う
bun run --cwd packages/analysis eval
# キーを環境変数で渡す・モデルを指定する・評価例を絞る
ANTHROPIC_API_KEY=sk-ant-... KOTOHA_EVAL_MODEL=claude-opus-5-5 bun run --cwd packages/analysis eval 1-extra-to
```

結果は `results/<実行時刻>.json` に残る。モデル、指示文の版（`ANALYSIS_PROMPT_VERSION`）、評価例ごとの期待値・判定・実際の整理結果を持つ。前の版の結果と `passed` / `failed` を比べ、悪化した評価例は採用前に中身を確かめる。

## 判定

各評価例の `checks` を `judge.ts` で判定する。

- `pass` / `fail`: 今の整理結果の形で確かめられる判定（訂正の原文と修正例、訂正の数、既存の項目と用法への関連付け、出典の ID、学習の出来事の結果・助け・言い直し、つまずきと自発使用の数）。
- `unchecked`: 星など、整理結果がまだ持たない判定。`needs` に期待する内容を書いておき、結果の形が揃ったら判定に置き換える。

指示文を変えたら `src/prompt.ts` の `ANALYSIS_PROMPT_VERSION` を上げる。
