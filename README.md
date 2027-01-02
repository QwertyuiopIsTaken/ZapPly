<img src="extension/icons/icon128.png" width="80" alt="">

# Appzy

A Chrome extension that helps you find internships on Greenhouse and Workday and fill the applications. **It never presses Submit: you review every application yourself.**

## Features
- Builds a Google search for Greenhouse or Workday and saves the job links from each results page
- Shows (for Greenhouse) requirements, skills match and possible eligibility problems
- Fills applications one at a time, or in batches of five on Greenhouse
- Remembers answers you choose to save
- Optional AI: form help, an editable resume and per-job tailoring

## Install
1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder.
4. Pin the extension and click its icon to open the side panel.

## How to use
1. **Profile:** add your resume, click **Add common fields** and fill in your answers. The left box is the question's label; the right box is your answer.
2. **Find positions:** search Google, click **Save jobs on this page** on each results page, and remove jobs you don't want.
3. **Apply:** click **Open next job** or **Open 5 in tabs**. Check each form, submit it, then click **I applied**.

Don't scroll or click while a form is filling. Chrome shows a "started debugging this browser" banner meanwhile; this is expected.

## Workday
Workday support is new and less tested than Greenhouse.

1. Save jobs from a Workday search, or open a posting yourself.
2. Click **Apply**, then create an account or sign in. Appzy never does this for you.
3. Click **Fill this page** on each step: Autofill with Resume, My Information, My Experience and Application Questions.
4. Check everything, then click **Save and Continue** and submit yourself.

Job entries need an editable resume. Job details, skills match, eligibility checks, resume tailoring, batch tabs and saving typed answers work with Greenhouse only.

## AI features (optional)
Paste your own [Anthropic API key](https://platform.claude.com) on the Profile tab. Usage is billed to your account. It adds resume reading and editing, tailoring, better job summaries and help with unmatched fields.

## Privacy and permissions
See the [privacy policy](PRIVACY.md). AI features send nothing until you agree.

- Your data is stored in your browser. The API key is stored **unencrypted**.
- With a key, your saved answers (demographic ones are filtered out), notes, resume and job text may be sent to Anthropic.
- The panel loads its fonts from Google Fonts.
- `debugger`: sends real clicks and keystrokes so dropdowns work.
- `scripting` and Google access (asked on first use): reads links from the results page.
- Site access: Greenhouse pages and job API, Workday pages (`myworkdayjobs.com`), and the Anthropic API.

## Limitations
- Works on `job-boards.greenhouse.io` and `boards.greenhouse.io`, not company-hosted forms.
- Workday (early): resume upload, **My Information**, **My Experience** and **Application Questions**. Create your account and sign in yourself, then click **Fill this page**.
- AI, matching and eligibility checks can be wrong. Verify everything before you submit.
- Follow the terms of the sites you use.

## Project structure
```
extension/
  manifest.json
  icons/
  src/background/   browser input and AI form help
  src/content/      reads and fills application forms
  src/panel/        side panel, job analysis, resume tools
python/             original command-line prototype
```

## Python version
The earlier prototype, with fewer features than the extension.

```
cd python
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
playwright install chromium
cp profile.example.yaml profile.yaml
python apply.py "<Greenhouse job URL>"
```

For a queue, put job links in `links.txt`, then run `python collect.py` and `python apply.py`.
