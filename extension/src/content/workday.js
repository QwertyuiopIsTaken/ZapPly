// Workday: resume upload, My Information, My Experience and Application Questions.
// Never clicks "Save and Continue" or Submit.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, ms = 2000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const result = check();
    if (result) return result;
  }
  return null;
}

async function send(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply?.error) throw new Error(reply.error);
}

async function realClick(element) {
  element.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(100);
  const box = element.getBoundingClientRect();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, button: "left", clickCount: 1 };
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send({ type: "cdp", method: "Input.dispatchMouseEvent", params: { type, ...point } });
  }
}

// Saved-answer labels that mean the same as a Workday field (matched by its id)
const ALIASES = {
  "legalName--firstName": ["First Name"],
  "legalName--lastName": ["Last Name"],
  addressLine1: ["Address Line 1", "Street Address"],
  city: ["City"],
  countryRegion: ["State"],
  postalCode: ["Postal Code", "ZIP Code"],
  phoneType: ["Phone Device Type"],
  phoneNumber: ["Phone Number", "Phone"],
  country: ["Country"],
  schoolName: ["School"],
  degree: ["Degree"],
  fieldOfStudy: ["Field of Study", "Discipline"],
  gradeAverage: ["GPA", "overall GPA"],
};

// Exact label first, then "contains". Sponsorship wording can flip a yes/no, so it is handled strictly
function answerFor(key, label, saved) {
  const names = [label, ...(ALIASES[key] || [])].map(autofillClean);
  for (const name of names) {
    const hit = saved.find((f) => f.answer && autofillClean(f.label) === name);
    if (hit) return hit.answer;
  }
  const text = autofillClean(label);
  if (/without.{0,40}sponsor/.test(text)) return "";
  let hits = saved.filter((f) => f.answer && f.mode === "contains" && text.includes(autofillClean(f.label)));
  if (/sponsor/.test(text)) hits = hits.filter((f) => /sponsor/i.test(f.label));
  return new Set(hits.map((f) => f.answer)).size === 1 ? hits[0].answer : "";
}

const digits = (text) => text.replace(/\D/g, "").slice(-10);
const differs = (key, current, answer) =>
  key === "phoneNumber" ? digits(current) !== digits(answer) : autofillMatch(answer, [current], true) < 0;

async function pickFromList(button, answer) {
  await realClick(button);
  const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
    .filter((o) => o.getClientRects().length);
  await waitFor(() => options().length);
  const list = options();
  const option = list[autofillMatch(answer, list.map((o) => o.textContent), list.length >= 50)];
  // Close the list by clicking the button again if nothing matches
  await realClick(option || button);
  return Boolean(option);
}

async function typeText(input, answer) {
  await realClick(input);
  input.focus();
  input.select(); // typing replaces the selection
  await send({ type: "cdp", method: "Input.insertText", params: { text: answer } });
  input.blur(); // Workday saves the value when you leave the box
  return input.value.length > 0;
}

async function press(key, extra = {}) {
  for (const type of ["keyDown", "keyUp"]) {
    await send({ type: "cdp", method: "Input.dispatchKeyEvent", params: { type, key, ...(type === "keyDown" ? extra : {}) } });
  }
}

// Date boxes listen for key presses, one digit at a time
async function typeDate(input, value) {
  await realClick(input);
  input.focus();
  input.select();
  for (const digit of value) await press(digit, { text: digit });
  input.blur();
  return input.value !== "";
}

// Search boxes such as Field of Study: type, press Enter, pick an exact result
async function pickSearch(input, answer) {
  await typeText(input, answer);
  await realClick(input);
  await press("Enter", { text: "\r", windowsVirtualKeyCode: 13 });
  const options = () => [...document.querySelectorAll('[data-automation-id="promptOption"], [role="listbox"] [role="option"]')]
    .filter((o) => o.getClientRects().length);
  await waitFor(() => options().length);
  const list = options();
  const option = list[autofillMatch(answer, list.map((o) => o.textContent), true)];
  if (option) await realClick(option);
  input.blur();
  return Boolean(option);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// Reads jobs from the editable resume: "### Title | Organization | Dates" followed by bullets
function jobsFrom(resumeText) {
  const jobs = [];
  let wanted = false;
  let job = null;
  for (const line of resumeText.split("\n")) {
    if (line.startsWith("## ")) {
      wanted = /experience|employment|extracurricular/i.test(line);
      job = null;
    } else if (wanted && line.startsWith("### ")) {
      const [title = "", company = "", dates = ""] = line.slice(4).split("|").map((p) => p.trim());
      const [start, end] = [...dates.matchAll(/([A-Za-z]{3})[a-z]*\.? (\d{4})/g)]
        .map((m) => [String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0"), m[2]]);
      job = { title, company, start, end, current: /present/i.test(dates), bullets: [] };
      jobs.push(job);
    } else if (job && line.startsWith("- ")) job.bullets.push("• " + line.slice(2));
  }
  return jobs;
}

// Fills the Work Experience boxes already on the page. Never adds or deletes an entry
async function fillJobs(jobs, result) {
  const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const same = (a, b) => a && b && (plain(a).includes(plain(b)) || plain(b).includes(plain(a)));
  const panels = [...document.querySelectorAll('[aria-labelledby^="Work-Experience-"]')];
  const field = (panel, key) => panel.querySelector(`[data-automation-id="formField-${key}"]`);
  const box = (panel, key) => field(panel, key)?.querySelector("input, textarea");
  const unused = [...jobs];
  const take = (job) => job && unused.splice(unused.indexOf(job), 1)[0];
  // Match entries that already have a company or title first, then use the rest for empty ones
  const matches = panels.map((p) => take(unused.find((j) => same(box(p, "companyName")?.value, j.company))
    || unused.find((j) => same(box(p, "jobTitle")?.value, j.title))));
  for (const [i, panel] of panels.entries()) {
    const empty = !box(panel, "companyName")?.value && !box(panel, "jobTitle")?.value;
    const job = matches[i] || (empty ? take(unused[0]) : null);
    if (!job) continue;
    const name = `Job ${i + 1}`;
    for (const [key, value] of [["jobTitle", job.title], ["companyName", job.company], ["roleDescription", job.bullets.join("\n")]]) {
      const input = box(panel, key);
      if (input && !input.value.trim() && value && (await typeText(input, value))) result.filled.push(`${name}: ${key}`);
    }
    const current = box(panel, "currentlyWorkHere");
    if (current && job.current && !current.checked && !field(panel, "endDate")?.querySelector("input")?.value) {
      await realClick(current);
      await sleep(300);
    }
    for (const [key, date] of [["startDate", job.start], ["endDate", job.end]]) {
      const inputs = [...(field(panel, key)?.querySelectorAll('input[data-automation-id^="dateSection"]') || [])];
      if (!date || inputs.length < 2) continue;
      for (const [n, input] of inputs.entries()) {
        if (!input.value) {
          if (await typeDate(input, date[n])) result.filled.push(`${name}: ${key}`);
        } else if (Number(input.value) !== Number(date[n])) {
          result.check.push(`${name} ${key}: page says ${input.value}, your resume says ${date[n]}`);
        }
      }
    }
  }
  for (const job of unused) result.left.push(`Not on the page: ${job.title}, ${job.company} (click Add Another, then fill again)`);
}

// The AI gets only saved answers and notes, never demographic questions, and never guesses
const PRIVATE = /gender|\brace\b|ethnic|hispanic|latino|veteran|disab|orientation|pronoun/i;
const WORK = /sponsor|authori[sz]|visa|citizen/i;
const OPEN = /\b(why|describe|tell us|explain|cover letter)\b/i;

async function askAI(label, answer, options, errors) {
  if (PRIVATE.test(label) || OPEN.test(label) || (!answer && WORK.test(label))) return "";
  const reply = await chrome.runtime.sendMessage({ type: "ai", label, answer, options, skip: PRIVATE.source });
  if (reply?.error) errors.add(`AI: ${reply.error}`);
  return reply?.text || "";
}

async function listOptions(button) {
  await realClick(button);
  const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].filter((o) => o.getClientRects().length);
  await waitFor(() => options().length);
  const texts = options().map((o) => o.textContent.trim()).filter((t) => !/^select one$/i.test(t));
  await realClick(button); // close it again
  return texts;
}

async function fillPage(saved, resumeText) {
  const result = { filled: [], left: [], check: [], byAI: [], learned: [], errors: new Set() };
  const answerOf = (label) => saved.find((f) => f.answer && autofillClean(f.label) === label)?.answer || "";
  for (const group of document.querySelectorAll('[data-automation-id^="formField-"]')) {
    if (group.closest('[aria-labelledby^="Work-Experience-"]')) continue; // handled by fillJobs
    const key = group.dataset.automationId.slice("formField-".length);
    const title = (group.querySelector("legend, label")?.textContent || key).replace(/\*/g, "").trim();
    if (/consent|i accept|i agree|certify|acknowledge|skills/i.test(title)) {
      result.left.push(title);
      continue;
    }
    const button = group.querySelector('button[aria-haspopup="listbox"]');
    const year = group.querySelector('input[data-automation-id="dateSectionYear-input"]');
    const input = group.querySelector('textarea[id], input[type="text"][id], input[id$="--fieldOfStudy"]');
    let answer = answerFor(key, title, saved);
    if (key === "firstYearAttended") answer = answerOf("start date year");
    if (key === "lastYearAttended") answer = answerOf("end date year");
    if (!button && !year && !input) continue; // file boxes and checkboxes
    const current = button ? (button.value ? button.textContent.trim() : "")
      : key === "fieldOfStudy" ? group.querySelector('[data-automation-id="selectedItem"]')?.textContent.trim() || ""
      : (year || input).value.trim();
    if (current) {
      if (answer && differs(key, current, answer)) result.check.push(`${title}: page says "${current}", you saved "${answer}"`);
      continue;
    }
    const apply = (value) => button ? pickFromList(button, value)
      : year ? typeDate(year, value)
      : key === "fieldOfStudy" ? pickSearch(input, value)
      : typeText(input, value);
    if (answer && (await apply(answer))) {
      result.filled.push(title);
      continue;
    }
    // No rule matched, or the saved answer didn't fit: try the AI once
    const guess = year || key === "fieldOfStudy" ? ""
      : await askAI(title, answer, button ? await listOptions(button) : [], result.errors);
    if (guess && (await apply(guess))) {
      result.byAI.push(`${title}: ${guess}`);
      result.learned.push({ label: title, answer: guess, mode: "exact" });
    } else {
      result.left.push(`${title} (${answer || guess ? "couldn't enter the answer" : "no saved answer"})`);
    }
  }
  await fillJobs(jobsFrom(resumeText), result);
  return result;
}

async function uploadResume(input, resume) {
  if (!resume) return "Resume: none saved";
  const bytes = Uint8Array.from(atob(resume.data.split(",")[1]), (c) => c.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], resume.name, { type: resume.type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const shown = await waitFor(() => document.body.innerText.includes(resume.name), 8000);
  return shown ? "Resume uploaded. Check it, then click Continue." : "Resume sent. Check that it appears before you continue.";
}

const page = (name) => document.querySelector(`[data-automation-id="applyFlow${name}"]`);

async function fill({ fields = [], memory = [], resume, resumeText = "" }) {
  const lines = ["Workday page detected"];
  const upload = document.querySelector('input[type="file"]');
  const questions = page("PrimaryQuestionsPage") || page("SecondaryQuestionsPage");
  const experience = page("MyExpPage");
  if (page("MyInfoPage") || experience || questions) {
    await send({ type: "prepare" }); // the debugger banner moves the page, so attach first
    await sleep(300);
    const { filled, left, check, byAI, learned, errors } = await fillPage([...memory, ...fields], experience ? resumeText : "");
    await send({ type: "release" });
    // Attach a resume only on My Experience, and only if none is listed. Question uploads are left alone
    if (experience && upload && !/\.(pdf|docx?)\b/i.test(upload.closest('[role="group"]')?.textContent || "")) {
      lines.push(await uploadResume(upload, resume));
    }
    if (experience && !resumeText) lines.push("Make an editable resume on the Profile tab to fill job entries.");
    lines.push("FILLED:", ...filled, "FILLED BY AI (verify):", ...byAI, "LEFT FOR YOU:", ...left);
    if (check.length || errors.size) lines.push("PROBLEMS:", ...check, ...errors);
    return { lines, learned };
  } else if (upload) {
    lines.push(await uploadResume(upload, resume));
  } else {
    lines.push("This Workday step isn't supported yet.");
  }
  return { lines, learned: [] };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "fill" || window !== top) return;
  fill(message).then(sendResponse, async (error) => {
    await send({ type: "release" }).catch(() => {});
    sendResponse({ lines: [`Error: ${error.message}`], learned: [] });
  });
  return true;
});
