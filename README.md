# Handwriting data collection

The website that collects online handwriting samples (pen position, timing, and pressure) to train and evaluate open-source handwriting recognition models. The models run on the device and are also used in the note-taking app Grapho.

Contributors choose a language (English, German, Norwegian, Polish or Chinese) and write the prompts they are shown, preferably with a stylus. No account is needed.

## Data and privacy

- Stored: pen strokes, the prompt, and the optional answers about hand, style and input. No name or email address.
- Samples are not sold.
- Samples are included in the public dataset only with separate consent.
- Contributors can delete everything they wrote with their contribution code.

The contributor agreement makes these promises binding. It is on the page, together with the full privacy notice.

## How it works

The site is a plain web page without a build step, plus a Postgres database at Supabase.

| File | What it does |
|---|---|
| `index.html`, `style.css`, `app.js` | The page |
| `prompts.js`, `phrases.js`, `corpus/` | Choose what someone writes next |
| `checks.js` | Asks when a sample looks incomplete |
| `qr.svg` | The QR code on the start page, which opens write.mnemo.one |
| `outbox.js` | Keeps each sample on the device until the database has it |
| `ink.js`, `tools/ink.py` | The compact stroke format |
| `schema.sql` | Tables, limits and the five functions that visitors can call |
| `tools/export.py` | Downloads the samples and shows what is still missing |

A mixed session of 25 prompts has 7 words, 12 sentences (8 from the corpus and 4 put together on the spot), 4 prompts with numbers and symbols, and 2 that every contributor gets. In a simulation, 500 people wrote more than 6,000 different words in English, and more than 3,000 each in German, Norwegian and Polish. The English corpus has about 11,500 different words. One writer in ten gets words and sentences that nobody else gets, for testing models.

[SETUP.md](SETUP.md) explains how to run your own copy.

## Contributing code

Corrections to the sentences in your own language are welcome. They are in `phrases.js`, and any combination of the parts has to be correct. Run `npm test` and `python tests/test_export.py` before you open a pull request.

## Licence

The code is under the [MIT licence](LICENSE). The font Atkinson Hyperlegible is under the [SIL Open Font License](fonts/OFL.txt). The handwriting itself is not part of this repository.

About 3,800 English sentences come from [Mozilla Common Voice](https://github.com/common-voice/common-voice), where volunteers gave them to the public domain (CC0). They have an id that begins with `en_c_`.
