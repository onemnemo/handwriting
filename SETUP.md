# Setup

## A new site

1. Create a Supabase project in an EU region.
2. Open the SQL editor and run all of `schema.sql`.
3. Fill in `config.js` with the project URL and the publishable key. The key is meant to be public.
4. In `index.html`, change the team, the contact address, the region, the consent text and the contributor agreement to your own. Replace `qr.svg` with a code for your address.
5. Put the folder on any static host with HTTPS, such as Cloudflare Pages, Netlify or GitHub Pages.

To try it on your own computer, run `python -m http.server` in this folder and open `http://localhost:8000`. It then writes to the project in `config.js`.

## Updating a site that runs version 1

1. Export what you have, as a backup.
2. Run `schema.sql`. It keeps all sessions and samples, and the old page goes on working.
3. Put the new files online and write a line to see that it arrives.
4. Run `close-v1.sql` a day later. It removes the two old functions, which have no limits against spam.

People who agreed to an earlier version of the text are asked again when they come back. Every sample keeps the version it was written under in `consent_version`. Version 1 samples have none there, theirs is in `sessions`.

## Updating a site that runs version 2

Run `schema.sql` again before you put new files online. It changes nothing that is already there.

## Limits

- A network address can start 100 writers and send 5000 lines a day. A writer can send 5000 lines in all.
- At 450 MB the database takes no more, a little before the free plan of Supabase stops at 500 MB. Lines then wait on people's devices. Raise the number in `schema.sql` after moving to a larger plan.
- A free project is paused after a week without use, and it has no backups. Export often.

## Exporting

Create a secret key under Project Settings, API keys, and never put it in this repository or on the page.

```sh
export SUPABASE_URL=https://yourproject.supabase.co
export SUPABASE_SECRET_KEY=sb_secret_...
python tools/export.py            # everything, for training
python tools/export.py --public   # only what may be published
```

In PowerShell, set them with `$env:SUPABASE_URL = "..."`.

Each line of `export/samples.jsonl` is one sample. `strokes` is a list of strokes, each a list of `[x, y, milliseconds, pressure]`. `x` and `y` are CSS pixels from the top left of the pad, whose size is in `width` and `height`. The dashed line is at 65% of the height. About a tenth of the writers are marked `test`. Keep them out of training, so that a model is measured on hands it has never seen. They also get their own words and sentences. `seen` is true when the text of a test sample was written for training as well, which is always so for the anchors. Leave those out to measure on new texts.

Nobody checks on the page whether the right text was written. Run a recognizer over the export and look at every sample where it disagrees with `text`.

`check` says why a sample should be looked at before it is used.

## Deleting

Writers can delete their samples with their code on the page. For a request by email, run this:

```sql
select public.delete_writer('THEIR-CODE');
```

Delete them from your exports as well. Search for the writer number first, with `select writer_no from sessions where id = 'THEIR-CODE'`.

## Changing what people agree to

Change `consentVersion` in `config.js` together with the text. Everybody is asked again before they write more.

## Tests

```sh
npm install --no-save @electric-sql/pglite
npm test
python tests/test_export.py
```

The first line is only for the tests of `schema.sql`, which run in a real Postgres inside Node. They are skipped without it.
