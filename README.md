# DalykuPicker

Shows every VU individual-studies subject (www.vu.lt/ind) together with its timetable from the faculty
timetable sites (tvarkarasciai.vu.lt/<faculty>/) and filters out the ones that clash with your own timetable.
There is a switch for the autumn and spring semesters.

## Run

Double-click `start.bat`, or:

```
python server.py
```

Then open http://localhost:8765/ in your browser. The first start downloads the subject list from vu.lt/ind.
`python server.py --refresh` downloads the subject list again.

## Import your timetable

1. Go to https://tvarkarasciai.vu.lt/mif/ and open your group.
2. Click **Eksportuoti**, untick the electives you don't take, and download the `.ics` file.
3. Do the same for the other semester (change the semester at the top of the timetable site).
4. In the app, click **Import .ics file(s)**.

The **Sessions counted as busy** list lets you untick lectures or subgroups you don't go to.
If your timetable has subgroups, choose **Your subgroup** so the other subgroup's sessions don't count as clashes.

Pick your **Programme** under Filters to see only the subjects vu.lt/ind offers to it (the same list as its
"Studijų programa, kuriai yra skirtas dalykas" filter). The server fetches that list from vu.lt/ind and caches it in `data/prog_*.json`.
After `python server.py --refresh`, run a sync too, and delete the `data/prog_*.json` files.

## Refresh subject timetables

tvarkarasciai.vu.lt only works in a real browser, so the timetables are read by a bookmarklet that runs in your browser:

1. In the app, open **Data → Refresh timetables** and drag **DalykuPicker sync** to your bookmarks bar.
2. Open tvarkarasciai.vu.lt and click the bookmark, then allow the popup.
3. When it says it's done, reload the app.

## Website (GitHub Pages)

Every push to `main` builds `site/` with `build_site.py` and publishes it through `.github/workflows/pages.yml`.
The website has no server, so:

- The programme filter reads `data/programs_*.json`. Run `python prefetch_programs.py` after `--refresh`
  (delete those two files first so they are fetched again).
- Group choice is stored in your browser. Only groups whose timetable is in `data/mygroups.json` can be picked;
  everyone else imports their `.ics` file.
- Syncing only works in the local app. To update the website, sync locally, then commit and push the `data/` files.

## How clashes are counted

- A subject's sessions without a subgroup (lectures) all have to fit.
- When a session type has subgroups (for example Pratybos 1 and 2), you only attend one, so the subgroup with the fewest clashes is the one counted.
- **Only count upcoming dates** ignores sessions that are already over.
- Subjects that vu.lt/ind doesn't link to a timetable are matched by name on the faculty's subject list. If that doesn't find exactly one match, the subject is marked "no timetable".

## Files

- `scrape_ind.py` downloads the vu.lt/ind list into `data/ind_autumn.json` and `data/ind_spring.json`.
- `scraper.js` runs inside tvarkarasciai.vu.lt and collects the timetables into `data/tt_*.json`, `data/groups.json` and `data/mygroups.json`.
- `receiver.html` and `bridge.html` pass that data back to the local server.
- `index.html`, `app.js` and `style.css` are the app.
