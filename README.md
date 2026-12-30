# frame-jp-keyboard

Steam Frame の VR キーボードに、スマホでおなじみの**12 キーのフリック入力**、**かな漢字変換**、**英単語の候補つきの QWERTY**、**音声入力**を重ねて表示する。Steam のファイルは書き換えない。Steam クライアントの中（SharedJSContext）に Chrome DevTools Protocol で JS を差し込んで動かす。

- 変換には、Mozc（Google 日本語入力のオープンソース版）と、小さな言語モデル zenz を使う。Mozc が候補を出し、zenz がその中から文に合うもの（「薬がよく**効く**」と「話をよく**聞く**」など）を選ぶ。どちらも Frame の中だけで動き、入力した文字は外へ送らない。IBus は使わないので、純正キーボードの状態には触らない。
- 自作キーボードで足りないときは、いつでも純正キーボードに切り替えられる。

> **非公式のツールです。** Valve とは関係ありません。Steam の非公開の仕組みに頼っているので、Steam の更新で動かなくなることがあります。自己責任で使ってください（下の「注意」を読んでください）。

## スクリーンショット

日本語（左に変換候補、右に 12 キーのフリック。候補の下に閉じる・切り取り・コピー・貼り付け・更新・Steam ⌨）:

![日本語のフリック配列](docs/images/kana.png)

入力中。打つたびに、文全体の変換から先頭の文節の候補までが左に並ぶ:

![変換候補が並んだ状態](docs/images/candidates.png)

英語（PC と同じ並び。キー右上の文字は上フリックで入る）:

![英語の QWERTY 配列](docs/images/qwerty.png)

## 必要なもの

- 開発者モードを有効にした Steam Frame（設定 → システム → 開発者モードを有効化。開発者の項目でパスワードを設定）。開発者モードのときだけ、Steam が本体の中からだけ届くデバッグ用の口（`127.0.0.1:8080`）を開くので、それを使う。
- 本体に SSH などでファイルをコピーできること。
- sudo は要らない。

## インストール／アンインストール（Frame 本体）

### いちばんかんたん：Frame の中だけで入れる（おすすめ）

PC は要りません。Frame の Konsole（画面下のバーの ＋ →「プログラムを起動」→ Konsole）で次のコマンドを入力して Enter を押し、メニューで **2**（frame-jp-keyboard）を選びます。

```sh
curl -fsSL https://frame.sasaken1102s.net | sh
```

- 最初の 1 回だけ、Steam 設定 → システム →「開発者モードを有効化」をオンにしておきます（オフだと ＋ の一覧に Konsole が出ません）
- ほかのアプリ（frameeyeosc・frame-mic-tuner・frame-perf-overlay）も同じメニューから一緒に入れられます
- 更新は、同じコマンドで同じ番号を選ぶだけ。アンインストールはメニューの `u` から
- くわしい手順と動画：https://frame.sasaken1102s.net
- 質問なしで入れるなら `curl -fsSL https://frame.sasaken1102s.net | sh -s -- install keyboard`

入るもの・オプションは、下の「PC から入れる」と同じです（中で `install.sh` を実行しています）。

### PC から入れる

リリースの `frame-jp-keyboard-<バージョン>.tar.gz` を本体にコピーして、本体の上で:

```sh
tar xzf frame-jp-keyboard-*.tar.gz
cd frame-jp-keyboard
./install.sh              # 入れる・更新する（サービスを再起動して、その場で差し直す）
./install.sh --uninstall  # 外す（音声入力のファイルも消える。そのあと Steam を再起動すると完全に純正に戻る）
./install.sh --remove-voice-model  # 音声入力のファイル（約 330 MB）だけ消す（キーボードは残る）
```

- 置き場所: `~/.local/share/frame-jp-keyboard/`（bundle.js と差し込み役、更新用の frame-update.sh。かな漢字変換の `convert/` と学習データの `mozc/`。音声入力を使うと `voice/` にモデルなど）、`~/.config/systemd/user/frame-jp-keyboard.service`、`~/.config/frame-jp-keyboard/install-args`（更新のときに使う）
- かな漢字変換のファイル（約 89 MB）は、`install.sh` が最初の 1 回だけこのリポジトリのリリース `convert-runtime-1` から取ってくる（SHA-256 が合うものだけを使う。更新のたびには取らない）。ネットにつながらないときは、リリースの `frame-jp-keyboard-convert-runtime-1-aarch64.tar.gz` を `install.sh` と同じフォルダーに置けばそれを使う。取れなかったときは、本体に入っている anthy で変換しながら（精度はかなり落ちる）、動いている間に自動で取り直す。取れたらその場で切り替わる。
- Steam が起動するたびに、サービスが自動で差し込む。

## 使い方

スマホのフリック入力や QWERTY と同じ感覚で使える。VR ならではのところだけ:

- **フリック**: キーの上でトリガーを引いたまま、レーザーを上下左右に振って離す。
- **変換**: 打つと左に候補が出るので、タップで選ぶ（後ろに文節が続くときは次の文節へ進み、最後の文節なら確定）。「空白」で次の候補、「⏎」で全部確定。選んだ候補は次から上に来る。
- **あA**: 日本語 ⇔ 英語。英語では、打っている単語がキーの上に出て、スペース・記号・⏎・候補のタップで確定する。
- **☺記**: 記号のページ。
- **esc・tab・ctrl・alt、コピー・貼り付け**: 英語の配列は PC と同じ並び（左上に esc、a の左に tab、左下に ctrl と alt、あA は space の右、その右に ← ↑ ↓ →）。ctrl・alt は押すと光り、次のキーと一緒に送られる（ctrl → c でコピーなど。もう一度押すと取り消し）。⇧ を押してから ← → を押すと Shift+矢印（選択）になる。切り取り・コピー・貼り付けのボタンは、英語では上の行、日本語では候補の下のバーにある（入力中は隠れる）。
- **音声入力**: 更新の点の左のマイクを押して話し、「停止」→ 出た文を確かめて ⏎（確定）で入る。日本語と英語は自動で見分ける。はじめて使うときだけ、案内に従ってモデル（約 330 MB）を一度ダウンロードする（中止しても次は続きから）。「もう一度話す」でやり直し、「取消」で捨てる。録音中と確認中は、ほかのキーは効かない。
- **閉じる・純正キーボードに戻す**: 左端の閉じるボタンと右端の「Steam ⌨」（日本語は候補の下のバー、英語・数字・記号は上の候補の行）。あA の長押しでも純正に戻る。自作に戻すときは右上の「あ」。自作キーボードを使っている間は、コントローラーのボタンは B（閉じる）など一部を除いて効かない（操作はレーザーで）。

## 更新

- **点**: 「Steam ⌨」のすぐ左にある点（日本語は候補の下のバー、英語・数字・記号は上の候補の行）。新しい版があると青く光る。入力中は隠れる。
- **確かめる**: 点をタップすると、その場で GitHub の最新版を確かめる。
- **更新する**: 新しい版があれば「更新する／やめる」が出る。「更新する」で裏で入れ替わる（サービスが再起動するので、キーボードが一瞬消えることがある）。
- **自動の確認**: 起動時と 1 時間ごと（GitHub に聞くのは 1 日 1 回まで）。止めるなら `__fjk.settings.updateCheck = false; __fjk.setEnabled(true)`（保存されて、次の確認から効く。点のタップはいつでも使える）。
- **記録**: うまくいかないときは `~/.cache/frame-jp-keyboard/update.log` を見る。

## 設定

Steam の CDP コンソール（SharedJSContext）で変えられる。値は Steam の localStorage に保存される。

```js
__fjk.settings.toggleInput = true;   // 同じキーの連打で あ→い→う…（既定はオフ）
__fjk.settings.flickThreshold = 24;  // フリックとみなす距離（px）
__fjk.settings.conversion = false;   // かな漢字変換を使わない（ひらがなを直接入力。差し直し後に有効）
__fjk.settings.liveDelayMs = 150;    // 打つ手を止めてから候補を出すまでの時間（ms、差し直し後に有効）
__fjk.settings.predictions = true;   // 予測（前に確定した言葉）も候補に出す（差し直し後に有効）
__fjk.settings.suggestions = true;   // 英語の QWERTY で単語の候補を出す
__fjk.settings.autoCapitalize = true; // 「. 」や改行のあとの最初の文字を自動で大文字にする（既定はオフ）
__fjk.settings.updateCheck = true;   // 起動時と 1 時間ごとに更新を自動で確かめる（点のタップには関係ない）
__fjk.settings.nonAsciiSettleMs = 200; // 日本語を確定した直後の ⏎・⌫・英字などを待たせる時間（ms、0 で待たない）
__fjk.settings.voiceLanguage = 'auto'; // 音声入力の言語: 'auto'（自動で見分ける。既定）、'ja'、'en'
__fjk.setEnabled(true);              // 自作キーボードのオン／オフ
```

- `__fjk.settings` を直接変えた値は、次に `setEnabled` を呼んだときやモードを切り替えたときに保存される。
- `mode`（`'kana'` か `'qwerty'`）は、あA で切り替えると自動で保存される。

## うまく動かないとき

- **ログを見る**: `journalctl --user -u frame-jp-keyboard -f`。JS 側のログは `[fjk]` 付きで出る。
  - `mozc started (with the language model)` と `conversion ready` … 変換が使える。
  - `libanthy loaded` … 変換のファイルが無いか動かないので、本体の anthy で変換している（精度が低い）。取れていないだけなら、動いている間に自動で取り直す（30 秒後、そのあとは間隔を空けて。`could not get the conversion files` に理由が出る）。すぐ取り直すには `./install.sh` をもう一度実行する。
  - `conversion backend unavailable` / `libanthy unavailable` … 変換が使えないので、ひらがなをそのまま入力している（候補の欄に「変換なし」と出る）。
- **差し直す**: `python3 ~/.local/share/frame-jp-keyboard/frame_jp_keyboard_injector.py --once`。古いものを外してから新しいものを入れる。
- **その場で外す**: CDP コンソールで `__fjk.uninstall()`。ただしサービスが動いていると、数秒後にまた差し込まれる。止めるなら `systemctl --user stop frame-jp-keyboard` のあとに `__fjk.uninstall()`。完全に消すなら `./install.sh --uninstall` のあと Steam を再起動する。
- **調査用の記録**: CDP コンソールで `__fjk.debug.recorders(true)` のあと差し直すと、押した前後の入力・フリックの判定・Steam のキーボードへの呼び出しをログに出す（入力した文字は出さない。代わりに、実行中のアプリの ID やオーバーレイの名前は出る。`recorders(false)` で戻す）。既定はオフで、そのときは Steam の関数を一切包まない。
- 必要な Steam の中身が見つからないときは何もしないで、純正キーボードをそのまま残す（ログに `[fjk]` の警告が出る）。
- 開発用: CDP コンソールで `__fjk.debug.capture(true)` のあと `await __fjk.debug.type('かんじ')`、`await __fjk.debug.key('space')` などで、ヘッドセットなしに変換を試せる（確定した文字は入力先に送らず `output` にたまる）。`__fjk.debug.live()` で、いまの候補と時間（候補の計算 `lastMs`）が見られる。英語は `await __fjk.debug.english('helo')`、`await __fjk.debug.suggestion(1)`。画面の寸法は `__fjk.debug.measure('kana')`。
- 表示の位置がおかしいとき: 自作キーボードは純正キーボードのキーの枠にぴったり重ねる。その枠の位置が変なとき（ポップアップの大きさが変わったときなど）は、ポップアップ全体から下の 41 px（SteamVR の移動バーの場所）を除いた範囲に出す。

## 既知の問題

- **確定した日本語の一部が、まれに数字（1、2、3…）に化ける**ことがある（例: 3 文字目だけ「3」になる）。原因は gamescope の一時的なキーの割り当て（n 文字目を「n」のキーで打つ）で、アプリが読む前に元の配列に戻ると数字になる。確定の直後の ⏎ などを少し待たせるなどの対策で減らしたが、なくなりはしない。起きたら消して打ち直してください。
- **Chrome や Steam の入力欄では、「」が〈〉になる**（フリック・記号のページ・音声入力のどれでも）。gamescope は文字をキーの番号（keysym）に直してアプリに渡すが、「」だけは昔の半角カナ用の番号（`kana_openingbracket` / `kana_closingbracket`）になり、Chrome と同じ部品（CEF）で動くアプリがそれを〈〉として受け取る。『』【】（）などはそのまま入る。キーボードの側では直せないので、「」が要るときは『』などで代えてください。
- **両手のレーザーをキーボードに向けていると、片方の手ではフリック中の案内が動かない**。SteamVR がその手の位置を離すまで送ってこないため。フリック自体はできて、離したときに入る文字が光る。片手だけ向ければ普通に出る。

## 注意

- **非公式**のツールです。Valve が作ったり、確認したり、サポートしたりしているものではありません。Steam および Steam Frame は、米国および／またはその他の国における Valve Corporation の商標および／または登録商標です。本プロジェクトは Valve と提携・承認・後援関係にありません。
- Steam の画面の中で自作の JavaScript を動かしますが、使うのは開発者モードのときだけ Valve 自身が開くデバッグ用の口（`127.0.0.1:8080`、Chrome DevTools Protocol）だけで、ディスク上の Steam のファイルは一切書き換えません。とはいえ、[Steam 利用規約](https://store.steampowered.com/subscriber_agreement/?l=japanese)には、これに当てはまり得る条項が 2 つあります。**2.G** は、Steam のソフトウェアやコンテンツのリバースエンジニアリング・複製・改変などを、「適用される法律に基づき別途許可される場合を除き」禁じています。**4.B** は、「Valve が別途許可しない限り」Steam の実行プロセスを改ざんしないこと、認められていないサードパーティソフトウェアで Steam のプロセスや UI とやり取り・制御しないことに同意する、としています。同じ仕組みの Decky Loader などは広く使われていますが、Valve が公式に認めたものではありません。**使うかどうかはご自身で判断してください。**
- 無保証です（LICENSE を参照）。**このソフトウェアの使用によって生じたいかなる損害（本体やアカウントに関するものを含む）についても、作者は一切の責任を負いません。**
- Steam の非公開の中身（SharedJSContext の内部オブジェクト、`VirtualKeyboardManager`、`SteamClient.OpenVR`、`SteamClient.Input`）に頼っている。**Steam クライアントの更新で動かなくなることがある**。そのときは何もしないで純正キーボードに戻るように作ってあるので、ログを見て対応する。
- 確定した言葉は Mozc が学習する（`~/.local/share/frame-jp-keyboard/mozc/`。更新しても残り、`--uninstall` で消える）。前の版まで使っていた anthy の学習データ（`~/.anthy`、純正キーボードと共通）は引き継がない。候補を出すための変換（打つたびの自動変換）では学習しない。
- 前に選んだ候補は上に来やすくなるが、文に明らかに合わないときは、文に合うほうを優先する。
- zenz に渡すのは、いま打っている読みと、その直前にこのキーボードで打った文字（最大 40 文字）だけ。入力先の文章は読まない。
- 更新を確かめるため、サービスが GitHub（`api.github.com`。更新するときは `github.com` とダウンロード先の `githubusercontent.com` も）に接続する。送るのは接続元の IP アドレスと curl の標準のヘッダだけで、入力した文字や本体・アカウントを識別する情報は送らない（最初の確認は、入れたあとの起動時）。入れるのは SHA256SUMS が付いていて、中身のハッシュが合うリリースだけ。SHA256SUMS は同じリリースに付けたもので、ダウンロードの破損を防ぐためのもの。署名ではないので、作者の GitHub アカウントが乗っ取られた場合までは防げない。更新では、リリースに入っている install.sh を実行する。表示の言語は `~/.steam/registry.vdf` の言語設定を読むだけで、書き換えない。Valve のサービスには接続しない。
- 音声入力の声は、Frame の中だけで文字にする。音声は保存も送信もせず、聞き取った文字もログに出さない。ネットにつなぐのは、はじめのダウンロードのときだけ。取ってくるのは、認識のモデルと声の区切りを見つけるモデル（Hugging Face から、版を固定）と、それを動かす speech.cpp の実行ファイル（このリポジトリの GitHub のリリース `voice-runtime-1` から）。どれも SHA-256 が合うものだけを使う。ライセンスは `THIRD_PARTY_LICENSES.md`。
- 英単語の一覧は 12dicts 6.0.2（Alan Beale）から作った（`data/12dicts-6.0.2/`、作り直しは `npm run words`）。使ったリストは AGID（Kevin Atkinson）に依存しているのでパブリックドメインではなく、AGID・WordNet 1.6・UK Advanced Cryptics Dictionary の著作権表示を残す条件つき（再配布・改変は自由）。全文は `THIRD_PARTY_LICENSES.md`。

## 開発

```sh
npm install
npm test          # 単体テスト
python3 test/test_mozc.py  # 変換の差し込み役の側のテスト
npm run build     # dist/bundle.js を作る（配布用に圧縮）
npm run build -- --debug  # 調査用: 読みやすい未圧縮の bundle.js を作る
npm run package   # テストとビルドのあと、dist/frame-jp-keyboard-<バージョン>.tar.gz と dist/SHA256SUMS を作る
```

- ビルドは PC（Node.js）で行う。本体では Python 3（aiohttp。SteamOS に入っている）で差し込み役が動くだけ。
- かな漢字変換の実行ファイルは `converter/` にソースがあり、x86_64 の Linux（WSL でよい）で `scripts/build-convert-runtime.sh` を実行して作る。変えたときは `RUNTIME_REV` を上げ、`injector/fetch-convert.sh` の `rev` と `sha256` を合わせて、アーカイブをリリース `convert-runtime-<番号>` に付ける（`/releases/latest` に出ないよう `--latest=false` で）。
- リリースには、アーカイブと一緒に `dist/SHA256SUMS` も付ける（無いと点からの更新で入れられない）。
- `vendor/frame-updater/` は、同じ作者の frame-updater リポジトリ（非公開）の写しで、この写し自体は本プロジェクトの MIT ライセンスで配る。`cpp/` は他のアプリ用で、ここでは使わない。手で直さず、あちらの `sync.sh` で取り込み直す（`npm run package` が `MANIFEST.sha256` と照合する）。
- 開発中に Steam の中身を調べたメモやファイルは `research/`（Steam 内部の調査メモ置き場・非公開）に置く。`.gitignore` で除外していて**コミットしない**。

このプロジェクトは、設計・レビュー・検証・修正を作者（人間）が行い、AI アシスタント（Claude）と一緒に書いて、ユニットテストと実機の Steam Frame で確認しています。

## ライセンス

MIT。[LICENSE](LICENSE) を参照してください。注意: MIT ライセンスが対象とするのはこのプロジェクト自体のコードで、ビルドに埋め込んでいる英単語の一覧（`src/data/words-en.js`。12dicts / AGID 由来）は**対象外**です。こちらには別の著作権表示があります（[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)）。
