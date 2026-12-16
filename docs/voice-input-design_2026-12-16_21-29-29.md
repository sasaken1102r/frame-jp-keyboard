# 音声入力 設計メモ（2026-12-16）

キーボードにマイクボタンを足して、話した日本語・英語をそのまま入力できるようにする。認識は Frame の中だけで行い、声も文字も外へ送らない。

- きっかけ: Haru さん（X の DM）からの要望と試作（Haas-ja Ternary + torch、CDP でマイクバーを差し込む別プロセス）。試作は約 2.1GB のメモリを使い、起動に数秒かかり、1 文字ずつ 70ms 間隔で送るので v0.9.4 で直した数字化けを踏む。そのため考え方だけもらって、作りは下のとおり変える。
- UI 案（ささけん OK 済み）: https://claude.ai/artifact/96JSE6vcanyWXWLGC7NaME

## 1. 方式

```
[Frame 本体]
  frame-jp-keyboard.service（差し込み役, Python）
    ├─ 既存: bundle の差し込み、fjkAnthy、fjkUpdateBridge
    └─ 新規: fjkVoice バインディング
         ├─ ダウンロード: 実行ファイル（speech）・認識モデル・VAD モデルを
         │   ~/.local/share/frame-jp-keyboard/voice/ に取得（SHA-256 で確認）
         └─ 録音と認識:
              pw-record --raw --rate 16000 --channels 1 --format s16 -
                → 差し込み役が読む（音量を計算してページへ）
                → speech asr <model> --vad <vad> --rate 16000 --language auto - の stdin へ
              speech の stdout に 1 発話ずつ文字が出る → ページへ
  SharedJSContext（bundle.js）
    ├─ src/voice.js（新規, 純粋な状態機械。update.js と同じ作り）
    ├─ ui.js: マイクボタン、録音中・確認・ダウンロードの表示
    └─ 確定は main.js の既存の送信（createOutput）を通す。1 文字ずつは送らない
```

### 実測（Frame, steamos 20261201, Cortex-X4/A720/A520 の 8 コア）

| | 値 |
|---|---|
| モデル | `cohere-transcribe-2.0-nano` Q5_K（456M, Apache-2.0）, 323,258,208 バイト |
| メモリ（ピーク） | 約 450MB（認識中だけ。録音していないときは 0） |
| 読み込み | 0.2〜0.3 秒 |
| 速さ | 実時間の約 6 倍（9.4 秒の音声 → 1.45 秒）。区切りは最大 10 秒なので、話し終わりから文字まで最大でも約 1.6 秒 |
| 精度 | テスト音声（日本語 3 本・英語 2 本）は全部正解。言語は自動判定で日英とも正しく出た |
| 実行ファイル | speech.cpp 0.18.2（`cada7450294d428390737296067faa742cb79d5f`）、strip 後 7.9MB（gzip 3.5MB）。依存は libc・libm・libgomp だけ（glibc 2.36 まで） |

- `--language ja` に固定すると英語の「Hi.」が「はい。」になった。**既定は auto**。設定で ja / en に固定できるようにする。
- Haas-ja は日本語専用で英語が崩れるので使わない。

## 2. 置き場所とダウンロード

`~/.local/share/frame-jp-keyboard/voice/`（install.sh の share_dir の下。`--uninstall` の `rm -rf "$share_dir"` で一緒に消える）

| ファイル | 取得元（版を固定） | SHA-256 |
|---|---|---|
| `speech` | GitHub Release の別アセット `frame-jp-keyboard-voice-runtime-<rt>-aarch64.tar.gz`（§5） | ビルド時に決めて injector に書く |
| `cohere-transcribe-456M-v2.0-Q5_K.gguf` | `https://huggingface.co/sakasegawa/cohere-transcribe-2.0-nano-GGUF/resolve/4155e4a616703c5ca9c62e75b3fb73c12abaaecf/cohere-transcribe-456M-v2.0-Q5_K.gguf` | `3d302912d2d61db4de9af715f36223272f968001694c5151c7d618ad4929614f`（323,258,208 B） |
| `silero-vad-309K-v6.2-F32.gguf` | `https://huggingface.co/sakasegawa/silero-vad-GGUF/resolve/7fcb7aa2a70c312f8579fc987b3e1cdecf9321ca/silero-vad-309K-v6.2-F32.gguf` | `2fc312514e5fc4fa4ffd02b25c76a4853fa4130e8fb9777d01502183b01238cb`（1,238,624 B） |

- 本体の更新 tar.gz（今 166KB）には入れない。**音声入力を使う人だけ**が、マイクを押して「ダウンロード」を選んだときに取る。
- `<name>.part` に書いて、終わったら SHA-256 を確かめてから rename。合わなければ消してエラー（checksum）。
- 途中で止まったら、次は `.part` の続きから Range で取り直す（UI の「続きから再開します」）。
- 始める前に空き容量を確かめる（合計 + 64MB 未満なら disk エラー）。
- ダウンロード中に Steam が再起動しても、差し込み役（サービス）が生きていれば続く。差し込み役が再起動したら `.part` が残るだけ（次回続きから）。
- 開発用: 環境変数 `FJK_VOICE_RUNTIME_URL` / `FJK_VOICE_RUNTIME_SHA256` で実行ファイルの取得元を差し替えられるようにする（リリース前の実機確認用）。

## 3. 録音と認識（差し込み役）

1. `start`: 2 つのプロセスを起こす。
   - `pw-record --raw --rate 16000 --channels 1 --format s16 -`
   - `speech asr <model> --vad <vad> --rate 16000 --language <lang> --device cpu --threads 8 -`（env `SPEECH_NO_UPDATE_CHECK=1`、`os.nice(10)` 相当で VR より優先度を下げる）
   - pw-record の stdout を読み、そのまま speech の stdin に書く。100ms ごとに RMS を計算して `level` をページへ（10Hz）。
   - speech の stdout を 1 行ずつ読み、空でなければ `text` をページへ。stderr は捨てる（ログには「何秒の音声を何秒で」程度だけ。**文字はログに出さない**）。
2. `stop`: pw-record を止める → speech の stdin を閉じる（EOF）。speech は**話している途中で止めても、その発話を最後まで文字にして**終わる（実測で確認）。終わったら `done`。30 秒で終わらなければ kill して `error: runtime`。
3. `cancel`: 両方 kill して `cancelled`。
4. 録音は最大 120 秒で自動的に `stop` と同じ処理。
5. 音声はディスクに書かない。

## 4. ページとのやり取り（fjkVoice）

ページ → 差し込み役: `fjkVoice(JSON)`（Runtime.addBinding）

| action | 中身 |
|---|---|
| `status` | 入っているか、空き容量 |
| `download` | 3 ファイルを取る（入っているものは飛ばす） |
| `cancelDownload` | 中止（`.part` は残す） |
| `start` | `{ language: 'auto'\|'ja'\|'en' }` |
| `stop` / `cancel` | 上のとおり |

差し込み役 → ページ: `window.__fjk.voice.receive(message)`

| type | 中身 |
|---|---|
| `status` | `{ installed: bool, downloading: bool, partialBytes, totalBytes, freeBytes }`（bytes はまだ入っていないファイルの分だけ） |
| `progress` | `{ doneBytes, totalBytes }`（0.25 秒に 1 回まで） |
| `installed` | ダウンロード完了 |
| `listening` | 録音が始まった |
| `level` | `{ rms: 0..1 }`（生の RMS。話し声で 0.01〜0.3 くらいなので、ページ側で dB にして伸ばす） |
| `text` | `{ text }`（1 発話ぶん、確定した文字） |
| `done` | 認識が全部終わった（120 秒の上限では `stop` なしでも来る） |
| `cancelled` | `{ during: 'download'\|'record' }` |
| `error` | `{ code: 'network'\|'disk'\|'checksum'\|'mic'\|'runtime'\|'busy', during: 'download'\|'record' }` |

- 接続したとき（差し込み後）に `status` を 1 回送る。
- 差し込み役が古い（fjkVoice がない）ときは、ページはマイクボタンを出さない。

## 5. 実行ファイル（speech）のビルドと配布

- `scripts/build-voice-runtime.sh`（Frame の上で実行）: speech.cpp を固定のコミットで取り、podman（rootless）の `docker.io/library/debian:bookworm` コンテナ（gcc 12・glibc 2.36）の中で
  `cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH=armv8.6-a+dotprod+i8mm+bf16+fp16 -DGGML_OPENMP=ON`
  で `speech-cli` だけビルド → strip → speech.cpp と ggml の LICENSE を添えて tar.gz → SHA-256 を出す。
  - Frame の glibc でビルドすると GLIBC_2.43 を要求し、安定版 SteamOS 0.4.5（glibc 2.39）で起動しない。だからコンテナで古い glibc に合わせる。スクリプトは GLIBC の最大が 2.36 を超えるか、libstdc++ に動的に依存していたら失敗にする（libstdc++ は speech.cpp が静的にリンクする）。libgomp は GOMP_4.5 まで。
  - `-mcpu=native`（既定）だと Frame の大小コア混在で dotprod/i8mm が無効になり、半分の速さになる（実測）。だから明示する。
  - gcc 12 は armv9.2-a を知らない。armv8.6-a+dotprod+i8mm+bf16+fp16 で ggml の DOTPROD・MATMUL_INT8・FP16・FMA が有効になる（SVE は無効）。32 秒の音声で 5.64 秒と、前の Frame ネイティブ（armv9.2-a、SVE/SVE2 あり）の 5.68 秒と同じで、armv9-a+…（SVE/SVE2 あり）の 5.77 秒より少し速かった（各 7 回、VR 起動中）。本文も同じ。
  - OpenMP は残す。切ると 32 秒の音声で 5.2 秒 → 6.2〜6.6 秒に遅くなった（CPU 時間も 30 秒 → 38〜40 秒）。依存は libc・libm・libgomp（SteamOS の gcc-libs）。
  - 2026-12-16 のビルド（bookworm）: speech 7,941,176 B、tar.gz 3,515,311 B、SHA-256 `9220f1d19639915804d0871c35baa7aa0c11d3b9b0a29eadbab8bee33507f927`（injector の `RUNTIME_SHA256`）。2 回ビルドして同じハッシュになった。
- リリースのアセットとして置く（本体のリリースとは別のタグ `voice-runtime-1` にして、本体の更新のたびに作り直さない）。**公開はささけん**。
- SteamOS の別チャンネルで動くかは、frameeyeosc のリリーススキルの os_check と同じ考えで確かめる（依存が libc・libm だけなら問題になりにくい）。

## 6. ページ側（voice.js / ui.js / main.js）

状態: `unavailable`（差し込み役が古い）/ `missing` / `prompt` / `downloading` / `error` / `ready`（完了の知らせ）/ `idle` / `recording` / `stopping` / `confirm`

- **マイクボタン**: 日本語は下のバー、英語は上のバー。更新の点の左。モデルがないときは右上に青いダウンロードの印。入力中（読みがあるとき）は、ほかのクリップボードのボタンと同じく隠す。
- **録音中**: 日本語は左の候補欄が録音の表示（聞いています・経過時間・音量のバー・ヒント）、下のバーは「取消」と「停止」。上の行に、届いた文字を順に出す。英語は上のバーが帯になる。キーは薄くして押しても何もしない。
- **確認**: 文字を全部出して「もう一度話す」「取消」。⏎ が青い「確定」になり、押すと送る。
  - 発話をつなぐとき、前の終わりと次の始まりがどちらも ASCII の英数字なら半角スペースを入れる。それ以外はそのままつなぐ（speech 自身のつなぎ方と同じ）。
  - 送るのは `send([{ text }])`（main.js の既存の送信。gamescope の数字化け対策の待ちもそのまま効く）。
- **未ダウンロード**: マイクを押すと案内のカード（323MB・空き容量・メモリ約 0.5GB・声は外へ送らない）、「あとで」「ダウンロード」。ダウンロード中は進み具合と残り時間、「中止」。失敗は理由と「もう一度」。完了したら「使えるようになりました」。
- 文言は日本語と英語（update-strings.js と同じく LANG で切り替え）。
- 設定: `voiceLanguage: 'auto'|'ja'|'en'`（既定 auto）。

## 7. 消し方

- `./install.sh --uninstall`（メニューの `u`）: share_dir ごと消えるので、モデルも消える。
- `./install.sh --remove-voice-model`: 音声入力のファイルだけ消す（キーボードは残る）。
- UI から消す導線は、まず作らない（要望が来たらマイクの長押しで出す）。

## 8. 確かめること

- 単体テスト: voice.js の状態遷移、つなぎ方、表示。
- 差し込み役: `--voice-selftest <wav>`（ダウンロード済みのファイルで wav を認識して、時間とメモリを出す。文字は出してよい：テスト用の音声なので）。
- 実機: マイク → 停止 → 確定でアプリに入ること、数字に化けないこと、日英、ダウンロード（途中で中止して続きから）、`--remove-voice-model` と `--uninstall` でファイルが消えること、VR ゲーム中のカクつき。
