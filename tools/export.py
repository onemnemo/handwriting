"""Downloads the samples and reports what is still missing. Needs Python 3.10 and nothing else.

    set SUPABASE_URL and SUPABASE_SECRET_KEY (Project Settings, API keys, the secret one, never the publishable one)
    python tools/export.py                  everything, for training
    python tools/export.py --public         only what may be published, with new writer numbers
    python tools/export.py --from old.jsonl the report for an earlier export, without a connection

Writes export/samples.jsonl, one sample per line, and export/samples-report.txt. The folder is ignored by git. Keep it private:
handwriting is personal data. Contribution codes are never exported.
"""
import argparse
import collections
import json
import os
import pathlib
import random
import statistics
import sys
import urllib.parse
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import ink  # noqa: E402

PAGE = 500
FIELDS = "id,prompt,kind,source,language,strokes,ink,width,height,dpr,input_type,doubtful,created_at," \
         "sessions(id,writer_no,consent_public,hand,style,tool)"


def download(url, key):
    last = 0
    while True:
        query = urllib.parse.urlencode({"select": FIELDS, "order": "id", "limit": PAGE, "id": f"gt.{last}"})
        head = {"apikey": key} | ({"Authorization": f"Bearer {key}"} if key.startswith("ey") else {})
        request = urllib.request.Request(f"{url.rstrip('/')}/rest/v1/samples?{query}", headers=head)
        with urllib.request.urlopen(request, timeout=60) as answer:
            rows = json.load(answer)
        if not rows:
            return
        yield from rows
        last = rows[-1]["id"]
        print(f"\r{last}", end="", file=sys.stderr)


def split_of(code):
    """Whole writers go to one side, so a model is always tested on hands it has never seen. The page does the same, see isTester in prompts.js."""
    return "test" if code.lower() < "1a" else "train"


def mark_seen(samples):
    """Marks test samples whose text was also written for training. Leave them out to measure on new texts only."""
    trained = {(s["language"], s["text"]) for s in samples if s["split"] == "train"}
    for s in samples:
        s["seen"] = s["split"] == "test" and (s["language"], s["text"]) in trained


def sample_of(row):
    who = row["sessions"]
    strokes = row["strokes"] if row["strokes"] else ink.unpack(bytes.fromhex(row["ink"].removeprefix("\\x")))
    return {"id": row["id"], "writer": who["writer_no"], "split": split_of(who["id"]), "text": row["prompt"],
            "language": row["language"], "kind": row["kind"], "source": row["source"], "input": row["input_type"],
            "hand": who["hand"], "style": who["style"], "tool": who["tool"], "public": who["consent_public"],
            "width": row["width"], "height": row["height"], "dpr": row["dpr"], "doubtful": row["doubtful"],
            "created": row["created_at"], "strokes": strokes}


def for_publishing(samples, rng=random.SystemRandom()):
    """Only with consent, in a new order and with new numbers, so nothing leads back to the full export."""
    samples = [s for s in samples if s["public"] is True]
    writers = sorted({s["writer"] for s in samples})
    rng.shuffle(writers)
    number = {w: i + 1 for i, w in enumerate(writers)}
    rng.shuffle(samples)
    return [{k: v for k, v in s.items() if k not in ("id", "public", "created", "dpr")} | {"writer": number[s["writer"]]} for s in samples]


def measure(s):
    points = [p for stroke in s["strokes"] for p in stroke]
    letters = max(1, sum(c.isalnum() for c in s["text"]))
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return {"wide": (max(xs) - min(xs)) / letters, "time": sum(st[-1][2] - st[0][2] for st in s["strokes"]) / letters, "points": len(points),
            "strokes": len(s["strokes"]) / letters, "outside": max(xs) > s["width"] + 2 or max(ys) > s["height"] + 2 or min(xs) < -2 or min(ys) < -2}


def check(samples):
    """Marks samples that a person should look at. It compares each one with the other samples of the same writer."""
    of = collections.defaultdict(list)
    for s in samples:
        of[s["writer"], s["language"]].append((s, measure(s)))
    for group in of.values():
        usual = {k: statistics.median(m[k] for _, m in group) for k in ("wide", "time", "strokes")}
        for s, m in group:
            why = ["asked on the page"] if s.get("doubtful") else []
            if m["points"] < 3:
                why.append("almost empty")
            if len(group) >= 8 and len(s["text"]) >= 4:
                why += [f"unusual {k}" for k in usual if usual[k] and not 1 / 3.5 < m[k] / usual[k] < 3.5]
            if m["outside"]:
                why.append("outside the pad")
            s["check"] = why


def report(samples):
    out, count = [], collections.Counter
    say = out.append
    writers = {s["writer"] for s in samples}
    say(f"{len(samples)} samples from {len(writers)} writers, {sum(s['split'] == 'test' for s in samples)} samples kept for testing "
        f"({len({s['writer'] for s in samples if s['split'] == 'test'})} writers, "
        f"{sum(s['split'] == 'test' and not s.get('seen') for s in samples)} with a text that is not in training), {sum(bool(s['check']) for s in samples)} to look at")
    first = {s["writer"]: s for s in samples}.values()
    for key in ("hand", "style", "tool"):
        say(f"  {key}: " + ", ".join(f"{k or 'not said'} {n}" for k, n in count(s[key] for s in first).most_common()))
    say("  input: " + ", ".join(f"{k} {n}" for k, n in count(s["input"] for s in samples).most_common()))
    for language, n in count(s["language"] for s in samples).most_common():
        mine = [s for s in samples if s["language"] == language]
        per = count(s["writer"] for s in mine)
        letters, people = count(), collections.defaultdict(set)
        for s in mine:
            for c in s["text"]:
                if not c.isspace():
                    letters[c] += 1
                    people[c].add(s["writer"])
        texts = len({s["text"] for s in mine})
        say(f"\n{language}: {n} samples, {len(per)} writers, {texts} different texts ({100 * texts // n}%)")
        say(f"  busiest writer {100 * max(per.values()) // n}% of all, median {statistics.median(per.values()):g} samples each")
        rare = sorted((c for c in letters if ord(c) < 0x2000), key=lambda c: (len(people[c]), letters[c]))[:24]
        say("  fewest writers: " + "  ".join(f"{c} {len(people[c])}" for c in rare))
    odd = [s for s in samples if s["check"]]
    if odd:
        say("\nTo look at (id: text, why)")
        out.extend(f"  {s.get('id', '-')}: {s['text']!r}, {', '.join(s['check'])}" for s in odd[:200])
    return "\n".join(out) + "\n"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("--public", action="store_true")
    args.add_argument("--from", dest="source")
    args.add_argument("--to", default="export")
    args = args.parse_args()
    if args.source:
        samples = [json.loads(line) for line in open(args.source, encoding="utf-8")]
    else:
        url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SECRET_KEY")
        if not url or not key:
            sys.exit("Set SUPABASE_URL and SUPABASE_SECRET_KEY first.")
        samples = [sample_of(row) for row in download(url, key)]
    if not samples:
        sys.exit("No samples.")
    check(samples)
    mark_seen(samples)
    if args.public:
        samples = for_publishing(samples)
    folder = pathlib.Path(args.to)
    folder.mkdir(parents=True, exist_ok=True)
    name = "public" if args.public else "samples"
    with open(folder / f"{name}.jsonl", "w", encoding="utf-8", newline="\n") as f:
        f.writelines(json.dumps(s, ensure_ascii=False, separators=(",", ":")) + "\n" for s in samples)
    text = report(samples) if samples else "Nobody has agreed to publishing yet.\n"
    (folder / f"{name}-report.txt").write_text(text, encoding="utf-8")
    print("\n" + text)


if __name__ == "__main__":
    main()
