"""Scrape the VU individual studies list (https://www.vu.lt/ind/) for both semesters.

Writes data/ind_<sem>.json where sem is 'autumn' or 'spring'.
Each subject keeps its timetable link (faculty, slug, semester id) so the
timetable scraper (scraper.js) knows what to fetch.
"""
import html
import json
import os
import re
import urllib.request

BASE = "https://www.vu.lt/ind/"
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 DalykuPicker"})
    raw = urllib.request.urlopen(req, timeout=120).read()
    return raw.decode("cp1257", errors="replace")


def text(fragment):
    fragment = re.sub(r"<br\s*/?>", " ", fragment)
    fragment = re.sub(r"<[^>]+>", "", fragment)
    return re.sub(r"\s+", " ", html.unescape(fragment)).strip()


def semester_options(page):
    m = re.search(r'<select name="p_lpd_srautas_id"[^>]*>(.*?)</select>', page, re.S)
    return re.findall(r'<option value="(\d+)"[^>]*>([^<]*)</option>', m.group(1))


def programs(page):
    """Study programmes from the 'p_kam_skirta' select: [{id, label, faculty}]."""
    m = re.search(r'<select[^>]*name="p_kam_skirta"[^>]*>(.*?)</select>', page, re.S)
    out = []
    if not m:
        return out
    for fac, body in re.findall(r'<optgroup label="([^"]*)">(.*?)</optgroup>', m.group(1), re.S):
        for val, label in re.findall(r'<option value="(\d+)"[^>]*>([^<]*)</option>', body):
            out.append({"id": int(val), "label": text(label), "faculty": text(fac)})
    return out


def subject_key(s):
    return f"{s['name']}|{s['lecturer']}|{s['faculty']}|{s['credits']}|{s['block']}"


def program_subject_ids(srautas, program_id, subjects):
    """Fetch vu.lt/ind filtered by programme and map its rows to ids in our full list."""
    page = fetch(f"{BASE}?p_kalba_name=lt&p_lpd_srautas_id={srautas}&p_kam_skirta={program_id}")
    index = {}
    for s in subjects:
        index.setdefault(subject_key(s), []).append(s["id"])
    ids, unmatched = [], 0
    for s in parse(page):
        hit = index.get(subject_key(s))
        if hit:
            ids.append(hit.pop(0))  # identical rows: take one id per row
        else:
            unmatched += 1
    return sorted(set(ids)), unmatched


def parse(page):
    body = page[page.find('<th title="Dalykų blokas">'):]
    rows = re.split(r"<tr[ >]", body)
    faculty = None
    out = []
    for row in rows:
        head = re.match(r'class="active"><td colspan="11"><b>(.*?)</b>', row)
        if head:
            name = text(head.group(1))
            if name != "VILNIAUS UNIVERSITETAS":
                faculty = name
            continue
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(cells) < 11 or not text(cells[0]).isdigit():
            continue
        name_cell = cells[1]
        nm = re.search(r"<b>(.*?)</b>", name_cell, re.S)
        name = text(nm.group(1)) if nm else text(name_cell)
        lang = re.search(r"dėst\. kalba:\s*([^<]+)", name_cell)
        seats = text(cells[7])
        sm = re.match(r"(\d+)\s*/\s*(\d+)", seats)
        desc = cells[8]
        tt = re.search(r'href="(https://tvarkarasciai\.vu\.lt/([^/]+)/subjects/([^/]+)/\?[^"]*?defaultSemester=(\d+)[^"]*)"', desc)
        pdf = re.search(r'href="(files/[^"]+\.pdf)"', desc)
        out.append({
            "id": len(out) + 1,          # unique within the list
            "n": int(text(cells[0])),    # number shown on vu.lt/ind (restarts per faculty)
            "name": name,
            "lang": text(lang.group(1)) if lang else "",
            "credits": text(cells[2]),
            "hours": text(cells[3]),
            "assessment": text(cells[4]),
            "mode": text(cells[5]),
            "lecturer": text(cells[6]),
            "seats": int(sm.group(1)) if sm else None,
            "taken": int(sm.group(2)) if sm else None,
            "requirements": text(cells[9]),
            "block": text(cells[10]),
            "faculty": faculty,
            "pdf": (BASE + html.unescape(pdf.group(1))) if pdf else None,
            "tt": {
                "url": html.unescape(tt.group(1)),
                "fac": tt.group(2),
                "slug": tt.group(3),
                "sem": int(tt.group(4)),
            } if tt else None,
        })
    return out


def main():
    os.makedirs(DATA, exist_ok=True)
    first = fetch(BASE)
    for sid, label in semester_options(first):
        key = "spring" if "pavasario" in label.lower() else "autumn"
        page = fetch(f"{BASE}?p_kalba_name=lt&p_lpd_srautas_id={sid}")
        subjects = parse(page)
        with open(os.path.join(DATA, f"ind_{key}.json"), "w", encoding="utf8") as f:
            json.dump({"label": label, "srautas": int(sid), "programs": programs(page), "subjects": subjects}, f, ensure_ascii=False)
        with_tt = sum(1 for s in subjects if s["tt"])
        print(f"{label}: {len(subjects)} subjects, {with_tt} with timetable links")


if __name__ == "__main__":
    main()
