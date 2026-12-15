# Handwriting collection site

A single static page (`index.html`) that collects online handwriting samples and stores them in Supabase.

## Setup

1. Create a Supabase project and pick an EU region (this one runs in Ireland).
2. Open the SQL editor and run `schema.sql`.
3. In Project Settings, API: copy the Project URL and the anon / publishable key.
4. Open `index.html` and fill in the `CONFIG` block at the top of the script:
   `supabaseUrl`, `supabaseAnonKey`, `controller` (your team or organisation name), `contactEmail` and `region`.
   The anon key is meant to be public. With this schema it can only call `start_session` and `submit_sample`.
5. Deploy the folder to any static host: Cloudflare Pages, Netlify (drag and drop) or GitHub Pages.

With an empty `supabaseUrl` the page runs in preview mode and uploads nothing.

## Prompt corpus

`corpus/<lang>.json` holds the prompts (words, short and long phrases, eval items and 10 shared eval anchors per language). The page loads the file for the chosen language and falls back to the short built-in lists if it is missing. Sentences longer than the drawing pad can fit are skipped automatically. Anchors are shown to every contributor now and then (about 10% of sentence prompts, each at most once per session) so writers can be compared on the same text. Samples can be matched back to corpus ids and splits by `language` + `prompt`.

## Data format

Each row in `samples` is one written word or sentence.

- `prompt`: the word or sentence shown
- `kind`: `word` or `phrase`
- `language`: the language the contributor picked (`en`, `de`, `pl`, `nb`, `zh`). Add more in `CONFIG.languages`.
- `strokes`: array of strokes, each an array of `[x, y, t, pressure]`
  - `x`, `y` in CSS pixels, origin top left of the drawing area
  - `t` in milliseconds since the first point of that word
  - `pressure` 0 to 1 (0.5 for mouse or devices without pressure)
- `width`, `height`: drawing area size, for normalising
- `input_type`: pen, touch or mouse

The dashed guide line sits at 64% of the drawing area height. It is not part of the data.

## Exporting

Everything (for training):

```sql
select s.id, s.prompt, s.strokes, s.width, s.height, s.input_type, s.created_at
from samples s;
```

Only samples whose contributor ticked the public dataset box:

```sql
select s.prompt, s.strokes, s.width, s.height, s.input_type
from samples s join sessions x on x.id = s.session_id
where x.consent_public;
```

How much you have per language:

```sql
select language, count(*) from samples group by language order by 2 desc;
```

Use the SQL editor's CSV download, or `psql` with the database connection string.

## Deletion requests

Contributors get their contribution code (the session id) at the end. To delete everything they wrote:

```sql
delete from sessions where id = 'THEIR-CODE-HERE';
```

Samples are removed with it (cascade).

## Changing the consent text

If you change what the data is used for, bump `consentVersion` in `CONFIG`. Each session stores the version its contributor agreed to.
