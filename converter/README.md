# converter/

かな漢字変換を動かす 2 つの実行ファイルのソース。`scripts/build-convert-runtime.sh` で Frame（aarch64）用にビルドし、変換用のアーカイブとしてリリースに付ける。

- `fjk_convert.cc`（`BUILD.bazel`）: Mozc の変換エンジンと辞書。文節に区切り、候補と予測を出し、確定を学習する。
- `fjk_rank.cpp`（`CMakeLists.txt`）: かな漢字変換用の小さな言語モデル zenz を llama.cpp で動かし、Mozc の候補の中から文と直前の文字に合うものを選ぶ。候補に無い文字は出さない。

どちらも標準入出力で 1 行ずつやり取りする（形式は各ファイルの先頭）。使う側は `injector/frame_jp_mozc.py`。
