# AIハンズオン 11/27・12/11

KnowvelのWindows PC 10台で、Dev Container（WSL2＋Docker Desktop）の中でClaude Codeを使う授業用の環境です。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `index.html` | プレビューの最初のページ。同じフォルダーに置いたHTMLは `http://localhost:3000/ファイル名` で見られます |
| `CLAUDE.md` | Claude Code が毎回読むルール（答え方・作り方） |
| `.devcontainer/devcontainer.json` | コンテナの設定（Claude Code の設定、プレビューの起動など） |
| `.devcontainer/Dockerfile` | コンテナのイメージ（Node.js の公式イメージに、日本語のPDFを読むための道具（`pdftoppm`・`pdftotext` と日本語の文字のデータ）、`rg`、Python の `pip` を足したもの） |
| `.devcontainer/server.mjs` | プレビューを表示するための小さなサーバー。ファイルが変わると、開いているページを自動で再読み込みする。`/api/` で始まる呼び出しは `ai.mjs` に取り次ぐ |
| `.devcontainer/ai.mjs` | Day2用の、AIに質問する窓口。`index.html` を読んだり書き換えたりできるAIを動かす |
| `setup/configure-pc.ps1` | PCごとの下準備（スリープ停止・VS Codeの設定と日本語化・キーの登録） |
| `setup/install-pc.ps1` | PCごとの導入（WSL・Docker Desktop・Git・VS Codeを決めた版で入れ、取り出しと `configure-pc.ps1` まで行う。管理者のPowerShellで2回実行する） |

コンテナで開いた VS Code では、`index.html` と学生が作るファイル以外は、エクスプローラーに出さないようにしています（`devcontainer.json` の `files.exclude`）。

## AIチャットの窓口（Day2）

学生は Claude Code に頼んで、`index.html` の中にAIチャットを作ります。AIを呼ぶ部分は `.devcontainer/ai.mjs` に用意してあり、使い方は `CLAUDE.md` の「AIチャットの作り方」に書いてあります。`ai.mjs` は、Claude Code が頼まれて書き換えることがあります。`.devcontainer` は Claude Code が特別に守るフォルダーなので、書き換えのときに確認が出るか、判定役のAIが可否を決めます（Claude Code の許可の設定による）。`ai.mjs` に書きまちがいがあっても、プレビューは動き続け、チャットにはその理由が出ます。

- 窓口は `/api/chat` の1つだけです（POST で質問、GET で会話の取り出し、DELETE で会話のやり直し。やり直しても、前のやり取りは記録に残ります）。AIへの指示文と、AIがWiki（`index.html`）をどこまで使えるか（会話だけ／読む／書き換える）は、`index.html` から呼ぶときに決めます。設定ファイルはありません。
- 会話は、会話の名前ごとに `.devcontainer/chats.json` に残ります（学生には見えません。授業の前に空にしたいときは、このファイルを消します）。
- AIが `index.html` を書き換えると、その直前の状態が `.devcontainer/backup/` に残ります（学生には見えません）。戻したいときは、AIチャットに「さっきの変更を元に戻して」と頼みます。それで直らないときは、スタッフが控えのファイルを `index.html` に写します。
- AIは Claude Agent SDK で動かします（`Dockerfile` で入れています）。チャットのモデルは環境変数 `CHAT_MODEL`、鍵と接続先は Claude Code と同じ環境変数を使います。
- 確かめ方：コンテナのターミナルで `curl -s localhost:3000/api/status` を実行すると、モデル・鍵の有無・接続先が出ます。
- コンテナを使わずに手元で動かすとき：このフォルダーで `npm install --no-save @anthropic-ai/claude-agent-sdk@0.3.337` を1回実行してから、`node --watch .devcontainer/server.mjs`（`--watch` を付けると、`ai.mjs` を変えたときに自動で起動し直す）。環境変数に鍵がなければ、そのPCの Claude Code のログインを使います。

## PCの準備（スタッフ用）

1. WSL2、Docker Desktop、VS Code、Git for Windows を入れる（版は1台目にそろえる）。
2. このリポジトリを取り出す。
   ```powershell
   cd $HOME
   git clone https://github.com/knowvel-co-jp/ai-handson-1127-1211.git ai-handson
   ```
3. 管理者のPowerShellで下準備を実行し、そのPC用のOpenRouterのキーを貼る。
   ```powershell
   cd $HOME\ai-handson
   powershell -ExecutionPolicy Bypass -File setup\configure-pc.ps1
   ```
4. VS Code をすべて閉じてから開き直し、`ai-handson` フォルダーを開く。「作成者を信頼しますか」には「はい」を押し、「Reopen in Container」。
5. Claude Code のパネルを開き、「Trust this folder」の確認が出たら信頼する。短い指示を1つ送って、返事が来ることと、プレビュー（Ports タブの「プレビュー」→ Preview in Editor）に反映されることを確かめる。

キーを差し替えたら、手順3をもう一度実行し、VS Code をすべて閉じてから開き直す（コンテナの作り直しは要らない）。

Day2の前に、各PCで `git pull` のあと、コンテナを作り直す（「Rebuild Container」）。`Dockerfile` と `devcontainer.json` が変わっているため。学生の `index.html` と `取説` フォルダーは残る。
