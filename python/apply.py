"""Fill a Greenhouse application in a visible browser. Never clicks Submit."""
import re
import sys
import time
from datetime import date
from pathlib import Path

import yaml
from playwright.sync_api import TimeoutError as PWTimeout, sync_playwright

from python.ai_fallback import available, choose as ask_ai
from python.collect import load_jobs, save_jobs

HERE = Path(__file__).parent
LEARNED = HERE / "learned.yaml"  # AI answers you approved: "label": "answer"
AI_ANSWERS = {}

# Never sent to the AI. Only the DEMOGRAPHIC ones may be filled, and only by your rule
DEMOGRAPHIC = re.compile(r"^gender( identity)?$|\(gender( identity)?\)|veteran status|^pronouns?$", re.I)
PRIVATE = re.compile(r"gender|\brace\b|ethnic|hispanic|latino|veteran|disab|orientation|pronoun"
                     r"|consent|i accept|i agree|certify|acknowledge|^search", re.I)
OPEN_ENDED = re.compile(r"\b(why|describe|tell us|explain|cover letter|additional information)\b", re.I)
# The AI may only answer these from a matching rule, never by inference
WORK_STATUS = re.compile(r"sponsor|authori[sz]|visa|citizen", re.I)


def find_form(page):
    """The form may be on the page itself or inside an embedded iframe."""
    for _ in range(20):
        for frame in page.frames:
            try:
                if (frame.locator("#first_name").count()
                        or frame.get_by_label(re.compile(r"^\s*first name\s*\*?\s*$", re.I)).count()):
                    return frame
            except Exception:
                pass  # frame reloaded while we were looking
        page.wait_for_timeout(500)
    return None


def answer_for(label, fields):
    hits = [f for f in fields if re.search(f["match"], label, re.I)]
    # No match, or an ambiguous one: leave it for the human
    return str(hits[0]["answer"]) if len(hits) == 1 else ""


def choose(label, answer, facts, options):
    if PRIVATE.search(label):
        return None
    result = ask_ai(label, answer, facts, options)
    if result:
        AI_ANSWERS[label] = result
    return result


def load_learned():
    if not LEARNED.exists():
        return {}
    return yaml.safe_load(LEARNED.read_text(encoding="utf-8")) or {}


def remember(labels):
    learned = load_learned()
    for name in labels:
        value = AI_ANSWERS[name]
        reply = input(f"Remember {name!r} -> {value!r}? [Enter=yes, n=no, or type the right answer] ").strip()
        if reply.lower() == "n":
            continue
        learned[name] = value if reply.lower() in ("", "y", "yes") else reply
    if learned:
        LEARNED.write_text(yaml.safe_dump(learned, allow_unicode=True, width=1000), encoding="utf-8")


def match_option(answer, texts):
    """Exact match, or 'May 2028' against an option such as 'May/June 2028'."""
    if not answer:
        return None
    exact = re.compile(rf"{re.escape(answer)}(\s*\+\d+)?", re.I)
    hits = [t for t in texts if exact.fullmatch(t)]
    synonym = {"male": "Man", "female": "Woman", "he/him": "He/him/his"}.get(answer.lower())
    if not hits and synonym:
        hits = [t for t in texts if t.lower() == synonym.lower()]
    date = re.fullmatch(r"([A-Za-z]+) (\d{4})", answer)
    if not hits and date:
        month, year = date.groups()
        hits = [t for t in texts if year in t and re.search(rf"\b{month}\b", t, re.I)]
    return hits[0] if len(hits) == 1 else None


def pick_option(form, field, label, answer, facts):
    """Custom dropdowns. Returns 'rule', 'ai' or None."""
    options = form.locator('[role="option"]:visible')

    def read():
        try:
            options.first.wait_for(timeout=3000)
        except PWTimeout:
            return []
        return [t.strip() for t in options.all_inner_texts()]

    field.click()
    typable = field.evaluate("e => e.tagName === 'INPUT' && !e.readOnly")
    if typable and answer:
        field.fill(answer)  # narrows long lists such as schools
    texts = read()
    choice, how = match_option(answer, texts), "rule"
    if not choice:
        if typable and answer:
            field.fill("")  # show the whole list again
        if not options.count():
            field.click()
        texts = read()
        choice = match_option(answer, texts)
        if not choice and texts:
            choice, how = choose(label, answer, facts, texts), "ai"
    if choice:
        options.nth(texts.index(choice)).click()
        return how
    field.press("Escape")
    return None


def fill_field(form, field, label, answer, facts):
    tag = field.evaluate("e => e.tagName.toLowerCase()")
    kind = field.get_attribute("type")
    if field.get_attribute("role") == "combobox" or field.get_attribute("aria-haspopup"):
        return pick_option(form, field, label, answer, facts)
    if tag == "select":
        texts = [t.strip() for t in field.locator("option").all_inner_texts() if t.strip()]
        choice, how = match_option(answer, texts), "rule"
        if not choice:
            choice, how = choose(label, answer, facts, texts), "ai"
        if choice:
            field.select_option(label=choice, timeout=3000)
            return how
    elif tag == "input" and kind in (None, "text", "email", "tel", "url", "number"):
        value, how = answer, "rule"
        if not value and not field.input_value():
            value, how = choose(label, "", facts, []), "ai"
        if value:
            field.fill(value)
            return how
    return None  # checkboxes, radios, etc.


UPLOAD_ERROR = re.compile(r"cannot read properties|reading 'uploadFile'", re.I)


def upload_resume(form, resume):
    """Attach the resume. False means the page's uploader showed an error."""
    upload = form.locator('input[type="file"][id="resume"]')
    if not upload.count():  # custom career sites use other IDs
        upload = form.locator('input[type="file"]')
    if not resume.exists() or upload.count() != 1:
        return None  # nothing to retry
    upload.set_input_files(resume)
    for _ in range(12):  # watch for about 6 seconds
        time.sleep(0.5)
        if form.get_by_text(UPLOAD_ERROR).count():
            return False
        if form.get_by_text(resume.name).count():
            break
    return True


def open_form(page, url, wait):
    page.goto(url)
    try:
        page.wait_for_load_state("networkidle", timeout=10000)
    except PWTimeout:
        pass  # some sites never go quiet
    page.wait_for_timeout(wait)
    return find_form(page)


def fill_form(form, profile, resume_ok):
    filled, by_ai, todo = [], [], []

    (filled if resume_ok else todo).append("Resume")

    facts = list(profile.get("facts") or [])
    for label in form.locator("label[for]").all():
        field_id = label.get_attribute("for")
        field = form.locator(f'[id="{field_id}"]')
        if field.count() != 1 or field.get_attribute("type") == "file":
            continue
        name = " ".join(label.inner_text().replace("*", "").split())
        if not name or name.lower().startswith("search"):
            continue
        if PRIVATE.search(name) and not (DEMOGRAPHIC.search(name) and answer_for(name, profile["fields"])):
            todo.append(f"{name}  [yours to answer]")
            continue
        if OPEN_ENDED.search(name) or field.evaluate("e => e.tagName") == "TEXTAREA":
            todo.append(f"{name}  [open-ended]")
            continue
        saved = profile["learned"].get(name)  # exact label wins over patterns
        answer = str(saved) if saved else answer_for(name, profile["fields"])
        if not answer and WORK_STATUS.search(name):
            todo.append(f"{name}  [no rule for this wording]")
            continue
        try:
            how = fill_field(form, field, name, answer, facts)
        except Exception as error:
            print(f"Could not fill {name!r}: {type(error).__name__}")
            how = None
        {"rule": filled, "ai": by_ai, None: todo}[how].append(name)
    return filled, by_ai, todo


def fill_job(page, url, profile):
    """Open one posting and fill it. Returns the AI-filled labels, or None."""
    AI_ANSWERS.clear()
    profile["learned"] = load_learned()
    # The resume goes first, so a reload loses nothing
    for attempt in range(1, 4):
        form = open_form(page, url, attempt * 1500)  # wait longer each time
        if form is None:
            input("No form found. Click 'Apply' or solve the CAPTCHA, then press Enter...")
            form = find_form(page)
        if form is None:
            print("Still no Greenhouse form found.")
            return None
        resume_ok = upload_resume(form, HERE / profile["resume"])
        if resume_ok is not False:
            break
        print(f"Resume upload error (attempt {attempt} of 3)")
    filled, by_ai, todo = fill_form(form, profile, resume_ok)
    print("\nFILLED:", *filled, sep="\n  ")
    print("\nFILLED BY AI (verify):", *by_ai, sep="\n  ")
    print("\nCHECK THESE YOURSELF:", *todo, sep="\n  ")
    return by_ai


def ask_status():
    choices = {"r": "reload", "a": "applied", "s": "skipped", "l": "new", "q": "quit"}
    while True:
        key = input("\nSubmit in the browser, then type r=reload and refill, a=applied, s=skip, l=later, q=quit: ")
        if key.strip().lower() in choices:
            return choices[key.strip().lower()]


def main():
    profile = yaml.safe_load((HERE / "profile.yaml").read_text(encoding="utf-8"))
    single = sys.argv[1] if len(sys.argv) > 1 else None
    if single and Path(single).exists():
        single = Path(single).resolve().as_uri()
    jobs = [] if single else load_jobs()
    queue = [{"url": single}] if single else [j for j in jobs if j["status"] == "new"]
    if not queue:
        sys.exit("Nothing to do. Run collect.py first, or pass a job URL.")
    print("AI fallback:", "ON" if available() else "OFF (ANTHROPIC_API_KEY not set)")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        context = browser.new_context()
        for number, job in enumerate(queue, 1):
            print(f"\n=== {number}/{len(queue)}: {job.get('title') or job['url']}")
            page = context.new_page()
            status = "reload"
            while status == "reload":
                by_ai = None
                try:
                    by_ai = fill_job(page, job["url"], profile)
                except Exception as error:
                    print(f"Problem with this job: {type(error).__name__}: {error}")
                status = ask_status()
            if status == "quit":
                break
            remember(by_ai or [])
            if not single:
                job["status"] = status
                job["date"] = date.today().isoformat() if status == "applied" else ""
                save_jobs(jobs)
            page.close()
        browser.close()


if __name__ == "__main__":
    main()