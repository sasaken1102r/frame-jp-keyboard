// Text for voice input (see voice.js), in Japanese and English, switched by Steam's language like
// update-strings.js. `%s` is one value, substituted by fmt() in voice.js.

/**
 * @typedef {object} VoiceStrings
 * @property {string} mic - Mic button label
 * @property {string} micMissing - Mic button label while the model is not downloaded
 * @property {string} listening - Shown while recording
 * @property {string} transcribing - Shown after 停止, until the last words arrive (ui.js animates three dots after it)
 * @property {string} recordHint - Hint in the kana word box while recording, until the first words arrive
 * @property {string} stop - Stop button
 * @property {string} cancel - Cancel button (recording and confirm)
 * @property {string} result - Header of the confirm panel
 * @property {string} secondsFormat - Recording length in the confirm header ("%s 秒")
 * @property {string} retry - Speak-again chip
 * @property {string} commitHint - Hint next to the chips, second line ("「確定」で入力")
 * @property {string} editHint - Hint next to the chips, first line: the kana box can be edited
 * @property {string} commitHintQwerty - The English strip's hint, second line ("⏎「確定」で入力")
 * @property {string} editHintQwerty - The English strip's hint, first line: word taps and ← →
 * @property {string} commit - Label of ⏎ while confirming
 * @property {string} header - Header of the top line while a card is open (kana page)
 * @property {string} promptTitle - Download prompt title
 * @property {string} promptBody - Download prompt body
 * @property {string} promptSizeFormat - "ダウンロード %s MB"
 * @property {string} promptResumeFormat - "残り %s MB（続きから）" when a stopped download resumes
 * @property {string} promptFreeFormat - "空き %s GB"
 * @property {string} promptMemory - "使うメモリ 約 0.5 GB"
 * @property {string} later - Close the prompt
 * @property {string} download - Start the download
 * @property {string} downloadingTitle - Title while downloading
 * @property {string} progressFormat - "%s MB" after the done amount ("116 / %s MB")
 * @property {string} secondsLeftFormat - "残り 約 %s 秒"
 * @property {string} minutesLeftFormat - "残り 約 %s 分"
 * @property {string} estimating - Shown instead of the time left until the speed is known
 * @property {string} downloadingHint - Hint under the progress bar
 * @property {string} abort - Stop the download
 * @property {string} errorTitle - Title of a failed download
 * @property {string} resumeFormat - "続きから再開します（%s MB）"
 * @property {string} close - Close the error card
 * @property {string} again - Retry the download
 * @property {string} readyTitle - The download finished
 * @property {string} readyHint - Where the mic is
 * @property {string} readyHintQwerty - Where the mic is (full-width pages)
 * @property {string} nothingHeard - Recording ended without any words
 * @property {Record<string, string>} downloadErrors - Download error code -> reason (unknown codes fall back to "other")
 * @property {Record<string, string>} recordErrors - Recording error code -> message (unknown codes fall back to "other")
 */

/** @type {Record<'ja'|'en', VoiceStrings>} */
export const VOICE_STRINGS = Object.freeze({
  ja: {
    mic: '音声入力',
    micMissing: '音声入力（準備が必要）',
    listening: '聞いています',
    transcribing: '文字にしています',
    recordHint: '文の切れ目ごとに、ここに文字が出ます。話し終わったら「停止」を押してください。',
    stop: '停止',
    cancel: '取消',
    result: '音声入力の結果',
    secondsFormat: '%s 秒',
    retry: 'もう一度話す',
    commitHint: '「確定」で入力',
    editHint: '文字をタップしてキーで直せます',
    commitHintQwerty: '⏎「確定」で入力',
    editHintQwerty: '単語をタップでカーソル・← → で 1 文字',
    commit: '確定',
    header: '音声入力',
    promptTitle: '音声入力を使う準備',
    promptBody: '音声モデルを一度だけダウンロードします。声は Frame の中だけで文字にして、外へは送りません。',
    promptSizeFormat: 'ダウンロード %s MB',
    promptResumeFormat: '残り %s MB（続きから）',
    promptFreeFormat: '空き %s GB',
    promptMemory: '使うメモリ 約 0.5 GB',
    later: 'あとで',
    download: 'ダウンロード',
    downloadingTitle: '音声モデルをダウンロード中',
    progressFormat: '%s MB',
    secondsLeftFormat: '残り 約 %s 秒',
    minutesLeftFormat: '残り 約 %s 分',
    estimating: '残り時間を計算中…',
    downloadingHint: '閉じても続きます。待っている間もキーボードは使えます。',
    abort: '中止',
    errorTitle: 'ダウンロードできませんでした',
    resumeFormat: '続きから再開します（%s MB）',
    close: '閉じる',
    again: 'もう一度',
    readyTitle: '音声入力が使えるようになりました',
    readyHint: '下のマイクのボタンを押して話してください',
    readyHintQwerty: '上のマイクのボタンを押して話してください',
    nothingHeard: '声を聞き取れませんでした',
    downloadErrors: {
      network: 'ネットにつながっていないようです。Wi-Fi を確かめてから、もう一度お試しください。',
      disk: '空き容量が足りません。ファイルを消して空きを作ってから、もう一度お試しください。',
      checksum: 'ダウンロードしたファイルが壊れていました。もう一度お試しください。',
      busy: 'ほかのダウンロードが動いています。しばらくしてから、もう一度お試しください。',
      other: 'うまくいきませんでした。しばらくしてから、もう一度お試しください。',
    },
    recordErrors: {
      mic: 'マイクを使えませんでした',
      runtime: '音声認識が止まりました',
      busy: '音声入力はいま使えません（ほかで使っています）',
      other: '音声入力がうまくいきませんでした',
    },
  },
  en: {
    mic: 'Voice input',
    micMissing: 'Voice input (setup needed)',
    listening: 'Listening',
    transcribing: 'Transcribing',
    recordHint: 'Text appears here after each sentence. Press "Stop" when you are done.',
    stop: 'Stop',
    cancel: 'Cancel',
    result: 'Voice input',
    secondsFormat: '%s s',
    retry: 'Speak again',
    commitHint: 'Press "Enter" to type it',
    editHint: 'Tap a character, then fix it with the keys',
    commitHintQwerty: '⏎ "Enter" types it',
    editHintQwerty: 'Tap a word for the cursor, ← → for one letter',
    commit: 'Enter',
    header: 'Voice input',
    promptTitle: 'Set up voice input',
    promptBody: 'The speech model is downloaded once. Your voice is turned into text on the Frame only and never sent anywhere.',
    promptSizeFormat: 'Download %s MB',
    promptResumeFormat: '%s MB left (resumes where it stopped)',
    promptFreeFormat: '%s GB free',
    promptMemory: 'Uses about 0.5 GB of memory',
    later: 'Later',
    download: 'Download',
    downloadingTitle: 'Downloading the speech model',
    progressFormat: '%s MB',
    secondsLeftFormat: 'About %s s left',
    minutesLeftFormat: 'About %s min left',
    estimating: 'Estimating time left…',
    downloadingHint: 'It keeps going if you close this. You can type meanwhile.',
    abort: 'Stop',
    errorTitle: "The download didn't finish",
    resumeFormat: 'It will resume where it stopped (%s MB)',
    close: 'Close',
    again: 'Try again',
    readyTitle: 'Voice input is ready',
    readyHint: 'Press the mic button below and speak',
    readyHintQwerty: 'Press the mic button above and speak',
    nothingHeard: 'No speech was heard',
    downloadErrors: {
      network: "Can't reach the internet. Check Wi-Fi and try again.",
      disk: 'Not enough free space. Free some up and try again.',
      checksum: 'The downloaded file was corrupt. Try again.',
      busy: 'Another download is running. Try again in a moment.',
      other: 'Something went wrong. Try again in a moment.',
    },
    recordErrors: {
      mic: "Couldn't use the microphone",
      runtime: 'Speech recognition stopped',
      busy: 'Voice input is in use elsewhere',
      other: 'Voice input went wrong',
    },
  },
});
