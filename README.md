# Japanese reader

A reading app for the Birkenbihl method. It runs only on this computer (`127.0.0.1`).

    ./start.sh

The browser opens at http://127.0.0.1:5177/. Stop it with Ctrl+C.
Another port: `PORT=6000 ./start.sh`.

## How to use it with the Birkenbihl method

1. **Decode.** Read with “Word-for-word” on. Every piece has its literal meaning underneath, in Japanese
   word order. Click a piece for its Jisho entry and its kanji. If the automatic translation is wrong for
   the story, change it in the panel; the change applies to that word in the whole text.
2. **Listen actively.** Play the recording and follow the word-for-word line. Slow it down if needed.
   Repeat until you understand it without looking at the translation. Tick “Translation” to see each whole sentence
   in English below it (not for texts you added yourself).
3. **Listen passively.** Tick “Repeat” and let it run in the background while you do something else.
4. **Use it.** Turn off “Word-for-word”, then “Furigana”, and read aloud.

Drag across several pieces to look them up together. The ← and → keys turn pages, Esc closes the panel.

## Anki

Click “Add to Anki” next to a word or a kanji, adjust the card, and add it.

- **Directly:** install the AnkiConnect add-on once (Anki: Tools → Add-ons → Get Add-ons, code `2055492159`,
  restart). While Anki is open, cards go straight into the deck set on the Cards page.
- **Without the add-on:** cards wait on the Cards page. Export them there and import the file into Anki.

## Where things are

- `translations/`: the English of every sentence, one list per paragraph, shown when “Translation” is ticked. Levels 1 to 3 were
  translated by Claude, levels 4 and 5 by a local language model, so expect some mistakes there.
- `texts/`: one JSON file per text. `names` explains names, `phrases` corrects the reading or meaning of words in that text. `audio/`: recordings.
- `data/user.db`: your cards, changed translations and cached Jisho answers. Back this up.
- `data/dict.db`: dictionaries. Delete it and run `start.sh` to download the latest version.
- `app/glosses.py`: literal meanings of particles, endings and common words. Easy to edit.

## Sources

- Levels 1 and 2: [KCよむよむ](https://www.jpf.go.jp/j/kansai/clip/yomyom/), Japan Foundation Japanese-Language
  Institute, Kansai. CC BY-NC 2.1 JP. Text taken from the PDFs without the pictures.
- Levels 3 to 5: [Aozora Bunko](https://www.aozora.gr.jp/), public domain in Japan.
  Recordings of these: [LibriVox](https://librivox.org/), public domain.
- Dictionaries: JMdict and KANJIDIC2, © [EDRDG](https://www.edrdg.org/edrdg/licence.html), CC BY-SA 4.0.
  Word lookups: [jisho.org](https://jisho.org/). Tokenizer: SudachiPy.
