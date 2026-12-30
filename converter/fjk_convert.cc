// fjk-convert: kana-kanji conversion for frame-jp-keyboard, on Mozc's conversion engine.
//
// A small line server for the injector (injector/frame_jp_mozc.py), which starts it as a child
// process and talks over stdin/stdout. It links Mozc's engine and its OSS dictionary directly: no
// mozc_server, no IPC socket and no input-method framework. It is built inside a Mozc checkout by
// scripts/build-convert-runtime.sh.
//
// One request per line, tab-separated; one reply line per request. Every request is self-contained
// (the reading and the segment lengths), like the injector's protocol with the page. Lengths and
// indexes count characters (code points). Lists of texts are joined with US (0x1f), segments with
// RS (0x1e); a segment is its reading followed by its candidates, joined with US. A candidate that is
// first only because the user picked it before starts with GS (0x1d).
//
//   hello                                        -> ok
//   convert <reading> <lengths|->                -> ok <segments>
//   resize <reading> <lengths|-> <index> <delta> -> ok <segments>
//   predict <reading>                            -> ok <texts>
//   commit <reading> <lengths> <texts>           -> ok | no    (learns; one text per segment)
//   commitPrediction <reading> <text>            -> ok | no    (learns)
//   anything else, or a failure                  -> error <kind>
//
// Only commit and commitPrediction write the learning data (--profile DIR). Nothing typed is ever
// printed anywhere but in the replies.

#include <cstddef>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "absl/flags/flag.h"
#include "absl/status/statusor.h"
#include "absl/strings/numbers.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/str_join.h"
#include "absl/strings/str_split.h"
#include "absl/strings/string_view.h"
#include "base/init_mozc.h"
#include "base/system_util.h"
#include "composer/composer.h"
#include "config/character_form_manager.h"
#include "config/config_handler.h"
#include "converter/attribute.h"
#include "converter/candidate.h"
#include "converter/converter_interface.h"
#include "converter/segments.h"
#include "engine/engine.h"
#include "engine/engine_factory.h"
#include "protocol/commands.pb.h"
#include "protocol/config.pb.h"
#include "request/conversion_request.h"

ABSL_FLAG(std::string, profile, "", "directory for the learning data (must exist)");

namespace fjk {
namespace {

using ::mozc::ConversionRequest;
using ::mozc::ConversionRequestBuilder;
using ::mozc::Segment;
using ::mozc::Segments;

constexpr size_t kMaxCandidates = 50;
constexpr size_t kMaxPredictions = 20;
constexpr absl::string_view kUnit = "\x1f";
constexpr absl::string_view kRecord = "\x1e";
constexpr absl::string_view kLearned = "\x1d";

// Half-width digits, letters and ASCII symbols, as on a phone (Mozc's own default is full width
// until the user picks a half-width one).
mozc::config::Config MakeConfig() {
  mozc::config::Config config = mozc::config::ConfigHandler::DefaultConfig();
  config.set_preedit_method(mozc::config::Config::KANA);
  for (mozc::config::Config::CharacterFormRule& rule :
       *config.mutable_character_form_rules()) {
    if (rule.conversion_character_form() == mozc::config::Config::LAST_FORM) {
      rule.set_conversion_character_form(mozc::config::Config::HALF_WIDTH);
    }
  }
  return config;
}

class Server {
 public:
  explicit Server(std::unique_ptr<mozc::Engine> engine)
      : engine_(std::move(engine)),
        config_(MakeConfig()),
        converter_(engine_->GetConverter()) {
    mozc::config::CharacterFormManager::GetCharacterFormManager()->ReloadConfig(config_);
  }

  std::string Handle(absl::string_view line) {
    const std::vector<std::string> f = absl::StrSplit(line, '\t');
    const std::string& op = f[0];
    if (op == "hello") return "ok";
    if (f.size() < 2 || f[1].empty()) return "error\tbad request";
    const std::string& reading = f[1];
    if (op == "convert" && f.size() == 3) {
      Segments segments;
      if (!Load(reading, f[2], &segments)) return "error\tconvert";
      return absl::StrCat("ok\t", Format(segments));
    }
    if (op == "resize" && f.size() == 5) {
      int index = 0;
      int delta = 0;
      if (!absl::SimpleAtoi(f[3], &index) || !absl::SimpleAtoi(f[4], &delta)) {
        return "error\tbad request";
      }
      Segments segments;
      if (!Load(reading, f[2], &segments)) return "error\tconvert";
      if (index >= 0 && index < static_cast<int>(segments.conversion_segments_size()) &&
          (delta == 1 || delta == -1)) {
        // False when it cannot get any shorter or longer: the segments stay as they are.
        (void)converter_->ResizeSegment(&segments, Request(reading, ConversionRequest::CONVERSION),
                                        index, delta);
      }
      return absl::StrCat("ok\t", Format(segments));
    }
    if (op == "predict" && f.size() == 2) {
      Segments segments;
      return absl::StrCat("ok\t", absl::StrJoin(Predict(reading, &segments), kUnit));
    }
    if (op == "commit" && f.size() == 4) return Commit(reading, f[2], f[3]) ? "ok" : "no";
    if (op == "commitPrediction" && f.size() == 3) return CommitPrediction(reading, f[2]) ? "ok" : "no";
    return "error\tunknown op";
  }

 private:
  ConversionRequest Request(absl::string_view reading, ConversionRequest::RequestType type) {
    mozc::composer::Composer composer(request_, config_);
    composer.SetPreeditTextForTestOnly(reading);
    ConversionRequest::Options options;
    options.request_type = type;
    options.use_actual_converter_for_realtime_conversion = true;
    return ConversionRequestBuilder()
        .SetComposer(composer)
        .SetRequestView(request_)
        .SetConfigView(config_)
        .SetOptions(std::move(options))
        .Build();
  }

  // Convert a reading, then cut it at the given segment lengths ("-" = Mozc's own segments).
  bool Load(absl::string_view reading, absl::string_view lengths, Segments* segments) {
    const ConversionRequest request = Request(reading, ConversionRequest::CONVERSION);
    if (!converter_->StartConversion(request, segments)) return false;
    if (lengths == "-" || lengths.empty()) return true;
    std::vector<uint8_t> sizes;
    size_t total = 0;
    for (absl::string_view part : absl::StrSplit(lengths, ',')) {
      uint32_t size = 0;
      if (!absl::SimpleAtoi(part, &size) || size == 0 || size > 255) return false;
      sizes.push_back(static_cast<uint8_t>(size));
      total += size;
    }
    size_t have = 0;
    bool same = sizes.size() == segments->conversion_segments_size();
    for (size_t i = 0; i < segments->conversion_segments_size(); ++i) {
      const size_t length = segments->conversion_segment(i).key_len();
      have += length;
      same = same && length == sizes[i];
    }
    if (same || total != have) return true;
    return converter_->ResizeSegments(segments, request, 0, sizes);
  }

  // Candidates that are commands (e.g. "turn on incognito mode") are not text to type.
  static bool IsText(const mozc::converter::Candidate& candidate) {
    return !(candidate.attributes & mozc::converter::Attribute::COMMAND_CANDIDATE) &&
           !candidate.value.empty();
  }

  static std::vector<std::string> Texts(const Segment& segment, size_t max) {
    std::vector<std::string> texts;
    for (size_t i = 0; i < segment.candidates_size() && texts.size() < max; ++i) {
      if (IsText(segment.candidate(i))) texts.emplace_back(segment.candidate(i).value);
    }
    return texts;
  }

  static std::string Format(const Segments& segments) {
    std::vector<std::string> out;
    for (size_t i = 0; i < segments.conversion_segments_size(); ++i) {
      const Segment& segment = segments.conversion_segment(i);
      std::vector<std::string> fields = {std::string(segment.key())};
      for (std::string& text : Texts(segment, kMaxCandidates)) fields.push_back(std::move(text));
      if (fields.size() > 1 && IsText(segment.candidate(0)) &&
          (segment.candidate(0).attributes &
           mozc::converter::Attribute::USER_SEGMENT_HISTORY_REWRITER)) {
        fields[1].insert(0, kLearned);
      }
      out.push_back(absl::StrJoin(fields, kUnit));
    }
    return absl::StrJoin(out, kRecord);
  }

  std::vector<std::string> Predict(absl::string_view reading, Segments* segments) {
    if (!converter_->StartPrediction(Request(reading, ConversionRequest::PREDICTION), segments) ||
        segments->conversion_segments_size() == 0) {
      return {};
    }
    return Texts(segments->conversion_segment(0), kMaxPredictions);
  }

  // Learning can reorder candidates between showing and committing, so they are found by text.
  static int Find(const Segment& segment, absl::string_view text) {
    for (size_t i = 0; i < segment.candidates_size(); ++i) {
      if (IsText(segment.candidate(i)) && segment.candidate(i).value == text) return static_cast<int>(i);
    }
    return -1;
  }

  bool Commit(absl::string_view reading, absl::string_view lengths, absl::string_view joined) {
    Segments segments;
    if (!Load(reading, lengths, &segments)) return false;
    const std::vector<std::string> texts = absl::StrSplit(joined, kUnit);
    if (texts.size() != segments.conversion_segments_size()) return false;
    std::vector<int> picks;
    for (size_t i = 0; i < texts.size(); ++i) {
      picks.push_back(Find(segments.conversion_segment(i), texts[i]));
      if (picks.back() < 0) return false;
    }
    for (size_t i = 0; i < picks.size(); ++i) {
      if (!converter_->CommitSegmentValue(&segments, i, picks[i])) return false;
    }
    converter_->FinishConversion(Request(reading, ConversionRequest::CONVERSION), &segments);
    return engine_->Sync();
  }

  bool CommitPrediction(absl::string_view reading, absl::string_view text) {
    Segments segments;
    Predict(reading, &segments);
    if (segments.conversion_segments_size() == 0) return false;
    const int pick = Find(segments.conversion_segment(0), text);
    if (pick < 0 || !converter_->CommitSegmentValue(&segments, 0, pick)) return false;
    converter_->FinishConversion(Request(reading, ConversionRequest::PREDICTION), &segments);
    return engine_->Sync();
  }

  std::unique_ptr<mozc::Engine> engine_;
  const mozc::commands::Request request_;
  const mozc::config::Config config_;
  std::shared_ptr<const mozc::ConverterInterface> converter_;
};

}  // namespace
}  // namespace fjk

int main(int argc, char** argv) {
  mozc::InitMozc(argv[0], &argc, &argv);
  const std::string profile = absl::GetFlag(FLAGS_profile);
  if (profile.empty()) {
    std::cerr << "--profile DIR is required" << std::endl;
    return 2;
  }
  mozc::SystemUtil::SetUserProfileDirectory(profile);
  absl::StatusOr<std::unique_ptr<mozc::Engine>> engine = mozc::EngineFactory::Create();
  if (!engine.ok()) {
    std::cerr << "cannot create the engine" << std::endl;
    return 1;
  }
  fjk::Server server(*std::move(engine));
  std::string line;
  while (std::getline(std::cin, line)) std::cout << server.Handle(line) << std::endl;
  return 0;
}
