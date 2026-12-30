// fjk-rank: picks the candidates that read best, for frame-jp-keyboard.
//
// Mozc (fjk_convert.cc) offers the segments and their candidates; this program runs zenz, a small
// kana-kanji conversion language model, over them with llama.cpp and answers which candidate of
// each segment fits the sentence and the text before it. The model never writes anything itself: it
// only chooses among Mozc's candidates, so the result always matches the reading.
//
// How: at each token, only tokens that continue some path through the candidates are allowed, and
// the likeliest one is taken. A whole draft (Mozc's own best path) is evaluated in one batch, and
// evaluation restarts only where the model disagrees with it, so most sentences take 1 to 3 passes.
//
// A line server like fjk-convert, started by the injector (injector/frame_jp_mozc.py):
//   hello                                        -> ok
//   pick <text before> <katakana> <segments>     -> ok <index,index,...>   (one per segment)
//   anything else, or a failure                  -> error <kind>
// Segments are joined with RS (0x1e), the candidates of a segment with US (0x1f). A candidate that
// starts with GS (0x1d) was picked by the user before: it gets a head start (kLearnedBonus...), which
// decides when the sentence does not, but does not beat a clear context. Nothing typed is ever
// printed anywhere but in the replies (which hold only indexes).

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <string_view>
#include <vector>

#include "llama.h"

namespace {

constexpr int kContextTokens = 512;
// Added to the logit of a learned candidate's tokens. Measured with 25 picked words and 14 sentences
// where the word picked before is the wrong one: in a sentence, 3 spoils none of them and 5 already
// spoils 5. A word on its own says nothing about which one is meant, so there the earlier pick decides
// (3 brings back only 16 of the 25 picks, 8 all of them); 4 is the middle for a word after other text.
constexpr float kLearnedBonusSentence = 3.0f;
constexpr float kLearnedBonusAfterText = 4.0f;
constexpr float kLearnedBonusAlone = 8.0f;
// After this long, the rest of the sentence keeps Mozc's order (very long readings on a busy Frame).
constexpr std::chrono::milliseconds kBudget(600);
constexpr const char* kInputTag = "\xEE\xB8\x80";    // U+EE00
constexpr const char* kOutputTag = "\xEE\xB8\x81";   // U+EE01
constexpr const char* kContextTag = "\xEE\xB8\x82";  // U+EE02

std::vector<std::string> Split(std::string_view text, char separator) {
    std::vector<std::string> parts;
    size_t start = 0;
    while (true) {
        const size_t end = text.find(separator, start);
        parts.emplace_back(text.substr(start, end - start));
        if (end == std::string_view::npos) return parts;
        start = end + 1;
    }
}

// zenz was trained with ideographic spaces only.
std::string WideSpaces(std::string_view text) {
    std::string out;
    for (const char c : text) {
        if (c == ' ') out += "\xE3\x80\x80";
        else out += c;
    }
    return out;
}

class Ranker {
public:
    Ranker(llama_model* model, llama_context* context)
        : vocab_(llama_model_get_vocab(model)), context_(context), n_vocab_(llama_vocab_n_tokens(vocab_)),
          end_(Tokenize("</s>")) {}

    std::string Handle(std::string_view line) {
        const std::vector<std::string> f = Split(line, '\t');
        if (f[0] == "hello") return "ok";
        if (f[0] != "pick" || f.size() != 4) return "error\tbad request";
        std::string prompt;
        if (!f[1].empty()) prompt += kContextTag + WideSpaces(f[1]);
        prompt += kInputTag + WideSpaces(f[2]) + kOutputTag;
        Segments segments;
        learned_.clear();
        for (const std::string& segment : Split(f[3], '\x1e')) {
            segments.emplace_back();
            learned_.push_back(-1);
            for (std::string_view candidate : Split(segment, '\x1f')) {
                if (!candidate.empty() && candidate[0] == '\x1d') {
                    candidate.remove_prefix(1);
                    learned_.back() = static_cast<int>(segments.back().size());
                }
                segments.back().push_back(Tokenize(WideSpaces(candidate)));
                if (segments.back().back().empty()) return "error\tempty candidate";
            }
        }
        bonus_ = segments.size() > 1 ? kLearnedBonusSentence : f[1].empty() ? kLearnedBonusAlone : kLearnedBonusAfterText;
        // The end of the text is a last segment of its own, so that "渡" does not win over "渡る" just
        // because it is complete earlier.
        segments.push_back({end_});
        learned_.push_back(-1);
        std::vector<int> picks;
        if (!Pick(Tokenize(prompt), segments, &picks)) return "error\tdecode";
        picks.pop_back();
        std::string reply = "ok\t";
        for (size_t i = 0; i < picks.size(); ++i) reply += (i ? "," : "") + std::to_string(picks[i]);
        return reply;
    }

private:
    // A place inside the candidates: the next token is segments[segment][candidate][offset].
    struct Node {
        int segment;
        int candidate;
        int offset;
        int from;  // index in `finished` of the candidate chosen for the previous segment, or -1
    };
    struct Finished {
        int candidate;
        int from;
    };
    using Segments = std::vector<std::vector<std::vector<llama_token>>>;

    // Without a start token: the model was trained without one (its GGUF names [PAD] as BOS), and
    // with one it mostly repeats itself. The merges stay inside characters, so candidates
    // tokenized on their own join up to the same tokens as the whole text.
    std::vector<llama_token> Tokenize(const std::string& text) const {
        std::vector<llama_token> tokens(text.size() + 2);
        const int n = llama_tokenize(vocab_, text.data(), static_cast<int>(text.size()), tokens.data(),
                                     static_cast<int>(tokens.size()), false, true);
        tokens.resize(std::max(n, 0));
        return tokens;
    }

    // Make the KV cache hold exactly `tokens` and compute the logits after each token from
    // `first_logits` on. Reuses the part evaluated before.
    bool Evaluate(const std::vector<llama_token>& tokens, size_t first_logits) {
        size_t keep = 0;
        while (keep < cached_.size() && keep < tokens.size() && cached_[keep] == tokens[keep]) ++keep;
        keep = std::min(keep, first_logits);
        llama_memory_seq_rm(llama_get_memory(context_), 0, static_cast<llama_pos>(keep), -1);
        cached_.resize(keep);
        const int n = static_cast<int>(tokens.size() - keep);
        llama_batch batch = llama_batch_init(n, 0, 1);
        batch.n_tokens = n;
        for (int i = 0; i < n; ++i) {
            batch.token[i] = tokens[keep + i];
            batch.pos[i] = static_cast<llama_pos>(keep + i);
            batch.n_seq_id[i] = 1;
            batch.seq_id[i][0] = 0;
            batch.logits[i] = keep + i >= first_logits;
        }
        const bool ok = llama_decode(context_, batch) == 0;
        llama_batch_free(batch);
        if (ok) {
            cached_ = tokens;
        } else {
            llama_memory_clear(llama_get_memory(context_), true);
            cached_.clear();
        }
        batch_start_ = keep;
        return ok;
    }

    const float* LogitsAfter(size_t position) {
        return llama_get_logits_ith(context_, static_cast<int>(position - batch_start_));
    }

    bool Pick(const std::vector<llama_token>& prompt, const Segments& segments, std::vector<int>* picks) {
        std::vector<Finished> finished;
        std::vector<Node> live;
        for (int c = 0; c < static_cast<int>(segments[0].size()); ++c) live.push_back({0, c, 0, -1});
        std::vector<llama_token> tokens = prompt;  // the prompt and the tokens chosen so far
        const int last = static_cast<int>(segments.size()) - 1;
        const auto deadline = std::chrono::steady_clock::now() + kBudget;
        while (true) {
            // Draft: the first live path, then Mozc's best candidate of every later segment.
            std::vector<llama_token> draft = tokens;
            const size_t start = tokens.size();
            const auto& head = segments[live[0].segment][live[0].candidate];
            draft.insert(draft.end(), head.begin() + live[0].offset, head.end());
            for (int s = live[0].segment + 1; s <= last; ++s) {
                draft.insert(draft.end(), segments[s][0].begin(), segments[s][0].end());
            }
            if (draft.size() > kContextTokens) return false;
            if (start > prompt.size() && std::chrono::steady_clock::now() > deadline) {
                picks->clear();
                picks->push_back(live[0].candidate);
                for (int f = live[0].from; f >= 0; f = finished[f].from) picks->push_back(finished[f].candidate);
                std::reverse(picks->begin(), picks->end());
                picks->resize(segments.size(), 0);
                return true;
            }
            // The logits after the last draft token are never needed.
            const std::vector<llama_token> input(draft.begin(), draft.end() - 1);
            if (!Evaluate(input, start - 1)) return false;
            for (size_t at = start; at < draft.size(); ++at) {
                const float* logits = LogitsAfter(at - 1);
                llama_token best = -1;
                float best_score = 0;
                for (const Node& node : live) {
                    const llama_token token = segments[node.segment][node.candidate][node.offset];
                    if (token < 0 || token >= n_vocab_) return false;
                    const float score = logits[token] + (node.candidate == learned_[node.segment] ? bonus_ : 0);
                    if (best < 0 || score > best_score) {
                        best = token;
                        best_score = score;
                    }
                }
                std::vector<Node> next;
                int done = -1;
                for (Node node : live) {
                    const auto& candidate = segments[node.segment][node.candidate];
                    if (candidate[node.offset] != best) continue;
                    if (++node.offset < static_cast<int>(candidate.size())) {
                        next.push_back(node);
                        continue;
                    }
                    finished.push_back({node.candidate, node.from});
                    const int from = static_cast<int>(finished.size()) - 1;
                    if (node.segment == last) {
                        if (done < 0) done = from;
                        continue;
                    }
                    // Another path may already have entered the next segment: the earlier one wins.
                    const bool entered = std::any_of(next.begin(), next.end(), [&](const Node& other) {
                        return other.segment == node.segment + 1 && other.offset == 0;
                    });
                    if (entered) continue;
                    for (int c = 0; c < static_cast<int>(segments[node.segment + 1].size()); ++c) {
                        next.push_back({node.segment + 1, c, 0, from});
                    }
                }
                tokens.push_back(best);
                if (done >= 0) {
                    picks->clear();
                    for (int f = done; f >= 0; f = finished[f].from) picks->push_back(finished[f].candidate);
                    std::reverse(picks->begin(), picks->end());
                    return true;
                }
                live = std::move(next);
                if (live.empty()) return false;
                if (best != draft[at]) break;  // evaluate again from here with a new draft
            }
        }
    }

    const llama_vocab* vocab_;
    llama_context* context_;
    const int n_vocab_;
    const std::vector<llama_token> end_;
    std::vector<int> learned_;  // per segment: the candidate the user picked before, or -1
    float bonus_ = 0;           // for those candidates
    std::vector<llama_token> cached_;
    size_t batch_start_ = 0;
};

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        std::cerr << "usage: fjk-rank MODEL.gguf [THREADS]" << std::endl;
        return 2;
    }
    const int threads = argc > 2 ? std::max(1, std::atoi(argv[2])) : 2;
    llama_log_set([](ggml_log_level, const char*, void*) {}, nullptr);
    llama_backend_init();
    llama_model_params model_params = llama_model_default_params();
    model_params.n_gpu_layers = 0;
    // Read the model instead of mapping it: ggml rearranges the weights for the CPU into memory of its
    // own, and a mapping would keep the file's 70 MB resident next to that copy (172 MB instead of 111
    // on the Frame, at the same speed).
    model_params.load_mode = LLAMA_LOAD_MODE_NONE;
    // The model names its tokenizer "gpt2-small-japanese-char", which llama.cpp does not know: it is
    // GPT-2's byte-level BPE with merges only inside characters.
    llama_model_kv_override overrides[2] = {};
    overrides[0].tag = LLAMA_KV_OVERRIDE_TYPE_STR;
    std::snprintf(overrides[0].key, sizeof(overrides[0].key), "tokenizer.ggml.pre");
    std::snprintf(overrides[0].val_str, sizeof(overrides[0].val_str), "gpt-2");
    model_params.kv_overrides = overrides;
    llama_model* model = llama_model_load_from_file(argv[1], model_params);
    if (model == nullptr) {
        std::cerr << "cannot load the model" << std::endl;
        return 1;
    }
    llama_context_params context_params = llama_context_default_params();
    context_params.n_ctx = kContextTokens;
    context_params.n_batch = kContextTokens;
    context_params.n_ubatch = kContextTokens;
    context_params.n_threads = threads;
    context_params.n_threads_batch = threads;
    llama_context* context = llama_init_from_model(model, context_params);
    if (context == nullptr) {
        std::cerr << "cannot create the context" << std::endl;
        return 1;
    }
    Ranker ranker(model, context);
    std::string line;
    while (std::getline(std::cin, line)) std::cout << ranker.Handle(line) << std::endl;
    return 0;
}
