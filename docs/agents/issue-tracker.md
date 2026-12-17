# Issue tracker: GitHub

この repo の issue と spec は GitHub の issue に置く。操作はすべて `gh` CLI で行う。

## 決まりごと

- **issue を作る**: `gh issue create --title "..." --body "..."`。本文が複数行になるときは heredoc を使う。
- **issue を読む**: `gh issue view <number> --json number,title,body,labels,comments`。
- **issue を一覧する**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` に、必要に応じて `--label` と `--state` で絞り込みを付ける。
- **issue を親の sub-issue（子 issue）にする**: `gh issue create --parent <parent> ...`、または作った後に `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94 以降）。古い `gh` では `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（database id。下の **依存関係** と同じ）。sub-issue が使えなければ、子の本文の先頭に `Part of #<parent>` と書く。
- **依存関係**: GitHub の **issue の依存関係の機能** を使う。画面にも出る正式な表し方である。`gh issue create --blocked-by <n>,<n> ...` か `gh issue edit <child> --add-blocked-by <blocker>`（`gh` 2.94 以降）で関係を足す。古い `gh` では `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`。`<blocker-db-id>` は先に片付けるべき issue の数値の **database id**（`gh api repos/<owner>/<repo>/issues/<n> --jq .id`）で、`#number` や `node_id` では _ない_。依存関係の機能が使えなければ、子の本文の先頭に `Blocked by: #<n>, #<n>` の行を書く。先に片付けるべき issue がすべて閉じたら、その ticket は着手できる。
- **未完了の依存先を数える**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（開いているものだけを数える。0 なら着手できる）。`gh issue view <n> --json blockedBy` は閉じたものも並べるので、`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'` で絞る。
- **issue にコメントする**: `gh issue comment <number> --body "..."`
- **ラベルを付ける・外す**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **閉じる**: 理由を `gh issue comment <number> --body "..."` で書いてから `gh issue close <number>` する。すでに閉じた issue に `gh issue close --comment` を使うと、コメントは捨てられるのに終了コードは 0 になる。

対象の repo は `git remote -v` から決まる。clone の中で動かせば `gh` が自動で判断する。

issue はユーザー自身の repo にだけ作る。これらの skill の出どころである `mattpocock/skills` には、ユーザーがその持ち主でない限り作らない。fork の中では `gh` が上流の親 repo を既定にすることがあるので、session で最初に `gh issue create` する前に `gh repo view --json nameWithOwner` で対象を確かめ、ユーザーの repo でなければ本人に確認する。

## pull request を振り分けの対象にするか

**PR を要望の窓口として扱う: no.** _（外部からの PR を機能の要望として扱う repo なら `yes` にする。`/triage` がこの値を読む。）_

`yes` のときは、PR も issue と同じラベルと状態で扱い、対応する `gh pr` のコマンドを使う:

- **PR を読む**: `gh pr view <number>` の後に `gh pr view <number> --comments`（端末につながっていないと `--comments` は本文を出さずコメントだけを出す）、差分は `gh pr diff <number>`。
- **振り分ける外部の PR を一覧する**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **コメント・ラベル・閉じる**: `gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub では issue と PR が同じ番号の並びを使うので、`#42` だけではどちらか分からない。`gh pr view 42` で調べ、だめなら `gh issue view 42` を使う。

## skill が「issue tracker に公開する」と言ったとき

GitHub の issue を作る。

## skill が「関係する ticket を取ってくる」と言ったとき

上の **issue を読む** のとおりに読む。

## Wayfinding の操作

`/wayfinder` が使う。**map** は 1 つの issue で、ticket はその **子** の issue になる。

- **Map**: `wayfinder:map` のラベルを付けた 1 つの issue。本文に Notes / Decisions-so-far / Fog を持つ。`gh issue create --label wayfinder:map`。
- **子の ticket**: GitHub の sub-issue として map につないだ issue（**issue を親の sub-issue にする** を参照）。sub-issue が使えなければ、map の本文のタスクリストに子を足し、子の本文の先頭に `Part of #<map>` と書く。ラベルは `wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。着手したら、作業する開発者を担当者にする。
- **依存関係**: 決まりごとの **依存関係** を参照。
- **次に着手できるものを探す**: map の開いている子を一覧し（`gh issue list --state open` を map の sub-issue かタスクリストに絞る）、未完了の依存先があるもの（**未完了の依存先を数える** を使うか、`Blocked by` の行に開いた issue があるか）と担当者がいるものを除く。map の並びで最初のものを選ぶ。
- **着手する**: `gh issue edit <n> --add-assignee @me`。session で最初の書き込みにする。
- **片付ける**: `gh issue comment <n> --body "<answer>"`、続けて `gh issue close <n>`。その後、map の Decisions-so-far に要点とリンクを書き足す。
