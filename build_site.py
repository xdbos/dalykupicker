"""Build the static website into site/ (for GitHub Pages).

The hosted app has no local server: programme lists come from data/programs_*.json
(run prefetch_programs.py first) and your group choice is kept in the browser.
"""
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(HERE, "site")
FILES = ["index.html", "app.js", "style.css"]
DATA = ["ind_autumn", "ind_spring", "tt_autumn", "tt_spring", "groups", "mygroups", "programs_autumn", "programs_spring"]


def main():
    os.makedirs(os.path.join(SITE, "data"), exist_ok=True)
    for f in FILES:
        shutil.copy2(os.path.join(HERE, f), os.path.join(SITE, f))
    for d in DATA:
        src = os.path.join(HERE, "data", d + ".json")
        if not os.path.exists(src):
            if d.startswith("programs_"):  # programme filter just won't work for that semester
                print(f"warning: data/{d}.json missing")
                continue
            raise SystemExit(f"missing data/{d}.json")
        shutil.copy2(src, os.path.join(SITE, "data", d + ".json"))
    open(os.path.join(SITE, ".nojekyll"), "w").close()  # serve files as-is
    print("site/ is ready")


if __name__ == "__main__":
    main()
