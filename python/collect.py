"""Build jobs.csv from saved search pages (saved_pages/) and links.txt.
python collect.py           only the postings you found
python collect.py --expand  every matching posting at those companies
"""
import csv
import html
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote
from urllib.request import urlopen

HERE = Path(__file__).parent
JOBS = HERE / "jobs.csv"
COLUMNS = ["url", "title", "location", "status", "date"]

# Edit these to change what gets queued
WANTED = re.compile(r"\bintern(ship)?\b", re.I)
UNWANTED = re.compile(r"\b(spring|fall|winter)\b|\b2026\b|\bph\.?d\b", re.I)
US = re.compile(r"(?i:united states|\busa?\b|remote|new york|san francisco|california)|"
                r", (AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|"
                r"MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b")
LINK = re.compile(r"(?:job-boards|boards)\.greenhouse\.io/([\w-]+)/jobs/(\d+)")


def load_jobs():
    if not JOBS.exists():
        return []
    with JOBS.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def save_jobs(jobs):
    with JOBS.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, COLUMNS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(jobs)


def find_links():
    found = {}  # company -> job IDs
    files = [*HERE.glob("saved_pages/*.htm*"), *HERE.glob("links.txt")]
    for path in files:
        text = unquote(html.unescape(path.read_text(encoding="utf-8", errors="ignore")))
        for company, job_id in LINK.findall(text):
            found.setdefault(company.lower(), set()).add(job_id)
    return found


def board(company):
    url = f"https://boards-api.greenhouse.io/v1/boards/{company}/jobs"
    with urlopen(url, timeout=20) as response:
        return json.load(response)["jobs"]


def main():
    expand = "--expand" in sys.argv
    jobs = load_jobs()
    known = {m.groups() for j in jobs if (m := LINK.search(j["url"]))}
    added = 0

    def add(company, job_id, title="", location="", status="new"):
        nonlocal added
        if (company, job_id) in known:
            return
        known.add((company, job_id))
        jobs.append({"url": f"https://job-boards.greenhouse.io/{company}/jobs/{job_id}",
                     "title": title, "location": location, "status": status, "date": ""})
        added += status == "new"

    for company, ids in find_links().items():
        try:
            postings = {str(p["id"]): p for p in board(company)}
        except Exception as error:
            print(f"{company}: lookup failed ({type(error).__name__}), queuing your links as is")
            for job_id in ids:
                add(company, job_id)
            continue
        for job_id in ids - postings.keys():
            add(company, job_id, status="closed")
        for job_id in (postings if expand else ids & postings.keys()):
            title = postings[job_id]["title"]
            location = (postings[job_id].get("location") or {}).get("name", "")
            fits = WANTED.search(title) and not UNWANTED.search(title) and US.search(location)
            if fits:
                add(company, job_id, title, location)
            elif job_id in ids:  # keep a record, so you can flip it back to "new"
                add(company, job_id, title, location, "filtered")

    save_jobs(jobs)
    print(f"Added {added} jobs to the queue. Open jobs.csv to review them.")


if __name__ == "__main__":
    main()
