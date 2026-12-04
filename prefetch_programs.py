"""Fetch every programme's subject list from vu.lt/ind ahead of time (for the static site).

Writes data/programs_<sem>.json = {"<programme id>": [subject ids], ...}.
Resumes: programmes already in the file are skipped.
"""
import json
import os
import sys
import time

import scrape_ind

DATA = scrape_ind.DATA


def main():
    for sem in ("autumn", "spring"):
        with open(os.path.join(DATA, f"ind_{sem}.json"), encoding="utf8") as f:
            ind = json.load(f)
        path = os.path.join(DATA, f"programs_{sem}.json")
        out = {}
        if os.path.exists(path):
            with open(path, encoding="utf8") as f:
                out = json.load(f)
        progs = ind["programs"]
        for i, p in enumerate(progs, 1):
            key = str(p["id"])
            if key in out:
                continue
            for attempt in range(3):
                try:
                    ids, unmatched = scrape_ind.program_subject_ids(ind["srautas"], p["id"], ind["subjects"])
                    break
                except Exception as e:  # network hiccup: wait and retry
                    print(f"  retry {p['id']}: {e}", flush=True)
                    time.sleep(5)
            else:
                continue
            out[key] = ids
            print(f"{sem} {i}/{len(progs)} {p['label'][:50]}: {len(ids)} subjects, {unmatched} unmatched", flush=True)
            if i % 10 == 0:
                with open(path, "w", encoding="utf8") as f:
                    json.dump(out, f, separators=(",", ":"))
            time.sleep(0.5)
        with open(path, "w", encoding="utf8") as f:
            json.dump(out, f, separators=(",", ":"))
        print(f"{sem}: {len(out)}/{len(progs)} programmes saved", flush=True)


if __name__ == "__main__":
    sys.exit(main())
