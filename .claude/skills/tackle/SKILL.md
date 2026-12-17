---
name: tackle
description: "spec や ticket をもとに作業を実装する。"
disable-model-invocation: true
---

作業は `issue-<番号>` の branch で行う。今の branch の名前が違えば、`git fetch origin main` してから `git switch --no-track -c issue-<番号> origin/main` で切る。

ユーザーが spec や ticket で示した作業を実装する。

ユーザーが ticket を指定したら、issue tracker から取ってきて、始める前にその title を述べる。指定があいまいなら聞く。

できる所では、あらかじめ合意した境目で Skill tool を "tdd" で呼ぶ。

型チェックと単一のテストファイルはこまめに流し、テスト全体は最後に 1 回流す。

終わったら、Skill tool を "code-review" で呼んで作業を見直す。

作業を今の branch に commit する。
