# Japanese reader for Android

The phone version of the reading app in the folder above, made for the Galaxy S23 Ultra and its S Pen.
It needs Android 11 or later and works without the PC.

## Install

- **By cable:** turn on USB debugging on the phone (Settings → About phone → Software information → tap
  “Build number” seven times, then Settings → Developer options → USB debugging), connect it, and run

      ~/.local/platform-tools/adb install -r yomu.apk

- **Without a cable:** copy `yomu.apk` to the phone, tap it in “My Files”, and allow the installation.
  If Samsung’s Auto Blocker stops it, switch that off under Settings → Security and privacy for the installation.

The first start unpacks the dictionaries (about 290 MB). Installing a newer version over the old one keeps your cards.

## What the S Pen does

- **Read:** hold the pen over a word to see its meaning when “Word-for-word” is off. Tap a word to look it up.
  Drag across several words to look them up together. A finger scrolls as usual.
  Tick “Translation” to see the whole sentence in English below it (not for texts you added yourself).
- **Draw:** write a kanji or kana, pick it from the suggestions, and add more characters to build a word.
  Stroke order does not matter much here.
- **Write what you look up:** a word with kanji opens with its strokes, numbered and played in order. Write over
  them straight away, or tap another kanji of the word to go to it. The Jisho entries are below the pad.
- **Practise writing** (at each kanji and on each card) works the same way. Every stroke is checked for shape,
  direction and order.
- After you first use the pen, the pad ignores your hand and fingers. “Draw with finger” turns them on again.

## Flashcards

“Add card” in any lookup makes a card. Under Cards:

- **Read** shows the Japanese; you recall the meaning. **Write** shows the meaning; you draw the word.
  Each has its own schedule: Again and Hard bring a card back soon, Good and Easy push it further away.
- **Go through all cards** flips through everything without changing the schedule. Tap to turn, swipe for the next.
- **Save a backup** now and then. Cards are stored only on the phone. “Export for Anki” writes a text file
  that Anki and AnkiDroid can import.

Lookups go to jisho.org. Without a connection, the app uses the dictionary on the phone.

## Build

    export ANDROID_HOME=~/Android/Sdk
    tools/assets.sh                    # collects texts, recordings and dictionaries from the PC app
    ./gradlew :app:assembleRelease && cp app/build/outputs/apk/release/app-release.apk yomu.apk
    tools/parity.sh                    # checks that phone and PC break texts down identically

Updates must be signed with the same key, which is this PC’s `~/.android/debug.keystore`.

- `core/`: text analysis and card scheduling. `app/src/main/kotlin/`: storage, lookups, the Android screen.
- `app/src/main/assets/www/`: the interface. `ink.js` is the pad, `strokes.js` recognises and checks strokes.
- `tools/strokes.py`: makes `strokes.json` from KanjiVG.

## Sources

Texts, recordings and dictionaries: see the README in the folder above. The Japan Foundation texts are
CC BY-NC, so do not sell the app. Stroke data: [KanjiVG](https://kanjivg.tagaini.net/) by Ulrich Apel,
CC BY-SA 3.0; `strokes.json` is a converted version under the same licence. Tokenizer: Sudachi, Apache 2.0.
