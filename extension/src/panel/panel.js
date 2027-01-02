const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;
const COMMON = ["First Name", "Last Name", "Email", "Phone", "Country", "Location (City)", "School",
  "Degree", "Discipline", "Start date month", "Start date year", "End date month", "End date year",
  "LinkedIn", "GitHub", "U.S. citizen", "require sponsorship",
  "Address Line 1", "City", "State", "Postal Code", "Phone Device Type",
  "legally authorized to work", "anticipate graduating", "overall GPA", "major GPA"];

for (const button of document.querySelectorAll("[data-tab]")) {
  button.onclick = () => {
    for (const section of document.querySelectorAll("section")) section.hidden = section.id !== button.dataset.tab;
    for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", b === button);
    if (button.dataset.tab === "memory") showPreview();
  };
}

// Shows results as one card per group
function say(text) {
  let card;
  const cards = [];
  for (const line of text.split("\n").filter(Boolean)) {
    const heading = /^[A-Z][A-Z ]+( \(verify\))?:$/.test(line);
    if (heading || !card) {
      card = document.createElement("div");
      card.className = "card";
      cards.push(card);
    }
    const item = document.createElement(heading ? "h4" : "div");
    if (heading) card.dataset.kind = line;
    item.textContent = heading ? line.slice(0, -1) : line;
    card.append(item);
  }
  // Leave out groups with nothing under their heading
  $("log").replaceChildren(...cards.filter((c) => !c.dataset.kind || c.children.length > 1));
}

const LISTS = { rows: "fields", memoryRows: "memory" }; // screen list -> storage key

function readRows(id) {
  return [...$(id).children].map((row) => {
    const [label, answer, mode] = row.children;
    return { label: label.value.trim(), answer: answer.value.trim(), mode: mode.value };
  });
}

async function save(id) {
  await store.set({ [LISTS[id]]: readRows(id) });
  showPreview();
}

function addRow({ label = "", answer = "", mode = "exact" } = {}, id = "rows") {
  const row = document.createElement("div");
  row.className = "row";
  row.innerHTML = `<input placeholder="Label"><input placeholder="Answer">
    <select><option value="exact">exact</option><option value="contains">contains</option></select>
    <button title="Remove">×</button>`;
  const [a, b, select, remove] = row.children;
  a.value = label;
  b.value = answer;
  select.value = mode;
  row.oninput = () => save(id);
  remove.onclick = () => { row.remove(); save(id); };
  $(id).append(row);
}

// New answers replace older ones with the same label
function remember(items) {
  for (const { label, answer } of items) {
    const old = [...$("memoryRows").children].find((r) => r.children[0].value.toLowerCase() === label.toLowerCase());
    if (old) old.children[1].value = answer;
    else addRow({ label, answer }, "memoryRows");
  }
  save("memoryRows");
}

function showPreview() {
  const hidden = /gender|\brace\b|ethnic|hispanic|latino|veteran|disab|orientation|pronoun/i;
  const known = [...readRows("memoryRows"), ...readRows("rows")]
    .filter((f) => f.answer && !hidden.test(f.label)).map((f) => `${f.label}: ${f.answer}`);
  $("preview").textContent = [...known, $("notes").value].join("\n").trim() || "Nothing yet.";
}
$("addMemory").onclick = () => addRow({}, "memoryRows");

$("add").onclick = () => addRow();
$("common").onclick = () => {
  const have = [...$("rows").children].map((row) => row.children[0].value.trim().toLowerCase());
  for (const label of COMMON) {
    if (!have.includes(label.toLowerCase())) {
      addRow({ label, mode: ["LinkedIn", "GitHub", "require sponsorship", "legally authorized to work", "anticipate graduating", "overall GPA", "major GPA"].includes(label) ? "contains" : "exact" });
    }
  }
  save("rows");
};

store.get(["fields", "school", "apiKey", "resume", "memory", "notes", "queue"]).then((data) => {
  const old = data.school ? [{ label: "School", answer: data.school }] : [];
  (data.fields || old).forEach((field) => addRow(field));
  (data.memory || []).forEach((item) => addRow(item, "memoryRows"));
  $("notes").value = data.notes || "";
  queue = data.queue || [];
  showCount();
  if ((data.fields || []).some((f) => f.answer)) document.querySelector('[data-tab="apply"]').click(); // set up already
  $("apiKey").value = data.apiKey || "";
  $("fromResume").hidden = !data.resume;
  if (data.resume) $("saved").textContent = `Saved: ${data.resume.name}`;
});

$("notes").oninput = async () => { await store.set({ notes: $("notes").value }); showPreview(); };
$("apiKey").oninput = () => store.set({ apiKey: $("apiKey").value });

$("resume").onchange = () => {
  const file = $("resume").files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return ($("saved").textContent = "That file is over 2 MB. Please choose a smaller PDF.");
  const reader = new FileReader();
  reader.onload = async () => {
    await store.set({ resume: { name: file.name, type: file.type, data: reader.result } });
    $("saved").textContent = `Saved: ${file.name}`;
    $("fromResume").hidden = false;
  };
  reader.readAsDataURL(file);
};

let queue = [];
const tabs = new Map(); // tab id -> { job, typed, log, learned, batch }
let shown = null; // tab whose results the panel shows
let busy = false;

const JOB = /(?:job-boards|boards)\.greenhouse\.io\/([\w-]+)\/jobs\/(\d+)/;
const WORKDAY = /https:\/\/([\w-]+)\.wd\d+\.myworkdayjobs\.com\/[^\s?#]*?\/job\/[^\s?#]+/;
const API = "https://boards-api.greenhouse.io/v1/boards";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const note = (text) => ($("note").textContent = text);

function showCount() {
  const count = (status) => queue.filter((job) => job.status === status).length;
  $("count").textContent = `To do: ${count("new")} · Applied: ${count("applied")} · Skipped: ${count("skipped")}`;
  $("list").replaceChildren(...queue.map((job) => {
    const row = document.createElement("div");
    row.className = "job";
    const link = document.createElement("a");
    link.href = job.url;
    link.target = "_blank";
    link.textContent = job.title || job.url;
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.onclick = () => { queue.splice(queue.indexOf(job), 1); saveQueue(); };
    const meta = document.createElement("span");
    meta.textContent = `${job.company || "?"} · ${job.status === "new" ? "to do" : job.status}`;
    row.append(link, meta, remove);
    if (!job.platform) jobExtras(row, job); // details come from Greenhouse only
    return row;
  }));
}

async function saveQueue() {
  await store.set({ queue });
  showCount();
}

// Adds Greenhouse links, looks up their titles and drops closed postings
async function addJobs(links, allowWorkday = false) {
  let added = 0;
  for (const { url = "", title = "" } of links) {
    const workday = allowWorkday && url.match(WORKDAY);
    if (workday) {
      const address = workday[0].replace(/\/apply(\/.*)?$/, "");
      if (queue.some((job) => job.url === address)) continue;
      queue.push({ url: address, company: workday[1], title: title || decodeURIComponent(address.split("/").pop()).replace(/[-_]+/g, " "), status: "new", platform: "workday" });
      added++;
      continue;
    }
    const [, company, id] = url.match(JOB) || [];
    if (!id) continue;
    const clean = `https://job-boards.greenhouse.io/${company}/jobs/${id}`;
    if (queue.some((job) => job.url === clean)) continue;
    const job = { url: clean, company, title, status: "new" };
    try {
      const response = await fetch(`${API}/${company}/jobs/${id}`);
      if (response.status === 404) continue; // closed
      if (response.ok) job.title = (await response.json()).title;
    } catch { /* keep the title from the search page */ }
    queue.push(job);
    added++;
  }
  await saveQueue();
  note(`Added ${added} job(s).`);
}

const excluded = () => $("exclude").value.split(",").map((w) => w.trim()).filter(Boolean);
const quote = (text) => `"${text.replace(/"/g, "")}"`;

function buildQuery() {
  const [role, place, term] = ["role", "place", "term"].map((id) => $(id).value.trim());
  $("query").value = [
    $("source").value === "workday" ? "site:myworkdayjobs.com" : "(site:boards.greenhouse.io OR site:job-boards.greenhouse.io)",
    place && quote(place),
    role && `intitle:${quote(role)}`,
    '(intitle:"Intern" OR intitle:"Internship")',
    term && quote(term),
    ...excluded().map((word) => `-${quote(word)}`),
  ].filter(Boolean).join(" ");
}
for (const id of ["source", "role", "place", "term", "exclude"]) $(id).oninput = buildQuery;
buildQuery();

$("search").onclick = () => chrome.tabs.create({ url: `https://www.google.com/search?q=${encodeURIComponent($("query").value)}` });

$("collect").onclick = async () => {
  if (!(await chrome.permissions.request({ origins: ["https://www.google.com/*"] }))) return;
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: (await activeTab()).id },
      func: () => [...document.querySelectorAll("a[href]")].map((a) => ({ url: a.href, title: a.querySelector("h3")?.textContent })),
    });
    await addJobs(result, true); // results pages may hold either kind
  } catch {
    note("Open a google.com results page first.");
  }
};
$("addLinks").onclick = () => { addJobs($("links").value.split(/\s+/).map((url) => ({ url }))); $("links").value = ""; };
$("addPage").onclick = async () => addJobs([await activeTab()]);

$("expand").onclick = async () => {
  const role = $("role").value.trim().toLowerCase();
  const term = $("term").value.toLowerCase();
  const place = $("place").value.trim().toLowerCase();
  const US = /united states|\busa?\b|remote|new york|california|, (A[LKZR]|C[AOT]|DC|DE|FL|GA|HI|I[DLNA]|KS|KY|LA|M[EDAINSOT]|N[EVHJMYCD]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])\b/i;
  const found = [];
  for (const company of new Set(queue.filter((job) => !job.platform).map((job) => job.company).filter(Boolean))) {
    note(`Checking ${company}...`);
    try {
      const { jobs } = await (await fetch(`${API}/${company}/jobs`)).json();
      for (const posting of jobs) {
        const title = posting.title.toLowerCase();
        const where = posting.location?.name || "";
        const season = title.match(/spring|summer|fall|winter/)?.[0];
        if (/\bintern(ship)?\b/.test(title) && title.includes(role)
          && !(term && season && !term.includes(season))
          && !excluded().some((w) => title.includes(w.toLowerCase()))
          && (place === "united states" ? US.test(where) : where.toLowerCase().includes(place))) {
          found.push({ url: `https://job-boards.greenhouse.io/${company}/jobs/${posting.id}`, title: posting.title });
        }
      }
    } catch { /* skip a company that can't be read */ }
  }
  await addJobs(found);
};

// Says which resume was attached, with the new wording and the PDF to check
function showTailored(tailored) {
  $("tailored").replaceChildren();
  $("tailored").className = tailored ? "card" : "";
  if (!tailored) return;
  el("div", tailored.note, $("tailored"));
  if (!tailored.resume) return;
  const link = el("a", "View the attached resume", $("tailored"));
  const bytes = Uint8Array.from(atob(tailored.resume.data.split(",")[1]), (c) => c.charCodeAt(0));
  link.href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  link.target = "_blank";
  const list = el("ul", "", $("tailored"));
  for (const line of tailored.changes) el("li", line.slice(2), list);
}

// Shows the results and buttons belonging to one tab
function show(tabId) {
  shown = tabId;
  const state = tabs.get(tabId);
  $("status").hidden = !state;
  $("prompt").hidden = true;
  $("current").textContent = state?.job ? `${state.job.title || state.job.url} (${state.job.status})` : "";
  say(state?.log || "");
  showTailored(state?.tailored);
  $("keep").hidden = !state?.learned?.length;
  $("keep").onclick = () => { remember(state.learned); state.learned = []; $("keep").hidden = true; };
}
chrome.tabs.onActivated.addListener(({ tabId }) => { if (!busy) show(tabId); });

async function fillTab(tabId, job, batch = false, onlyEmpty = false) {
  const state = { typed: {}, ...tabs.get(tabId), job, batch, log: "Filling...", learned: [] };
  if (!onlyEmpty) state.typed = {};
  tabs.set(tabId, state);
  show(tabId);
  // The API key is deliberately not sent to the page
  let { fields = [], memory = [], resume, resumeText = "" } = await store.get(["fields", "memory", "resume", "resumeText"]);
  if (!onlyEmpty) state.tailored = null;
  if (!onlyEmpty && $("tailor").checked) {
    state.log = "Tailoring your resume...";
    show(tabId);
    state.tailored = await tailorResume(job?.url || (await chrome.tabs.get(tabId)).url || "");
    resume = state.tailored.resume || resume;
    state.log = "Filling...";
    show(tabId);
  }
  try {
    const results = await chrome.tabs.sendMessage(tabId, { type: "fill", fields, memory, resume, resumeText, onlyEmpty });
    state.log = results ? results.lines.join("\n") : "No Greenhouse form found on this page.";
    state.learned = results?.learned || [];
  } catch {
    state.log = "Can't reach this page. Open a Greenhouse or Workday application, refresh it, and try again.";
  }
  show(tabId);
}

async function loadAndFill(tabId, job, batch) {
  for (let i = 0; i < 30 && (await chrome.tabs.get(tabId)).status !== "complete"; i++) await sleep(500);
  await sleep(1200); // let the form settle
  await fillTab(tabId, job, batch);
}

// One filling run at a time, so runs never fight over the visible tab
async function run(work) {
  if (busy) return;
  busy = true;
  try { await work(); } finally { busy = false; }
}

async function openNext() {
  const job = queue.find((j) => j.status === "new");
  if (!job) return (say("No jobs left in the queue."));
  const tab = await activeTab();
  await chrome.tabs.update(tab.id, { url: job.url });
  if (job.platform === "workday") {
    // Signing in is yours to do, so stop here
    tabs.set(tab.id, { job, typed: {}, learned: [], batch: false, log: "Workday job opened. Click Apply, sign in, then click Fill this page on each step." });
    return show(tab.id);
  }
  await sleep(500);
  await loadAndFill(tab.id, job, false);
}
$("next").onclick = () => run(openNext);

$("batch").onclick = () => run(async () => {
  const open = new Set([...tabs.values()].map((s) => s.job?.url));
  for (const job of queue.filter((j) => j.status === "new" && !j.platform && !open.has(j.url)).slice(0, 5)) {
    const tab = await chrome.tabs.create({ url: job.url, active: true });
    await sleep(500);
    await loadAndFill(tab.id, job, true);
  }
});

$("fill").onclick = () => run(async () => {
  const tab = await activeTab();
  await fillTab(tab.id, queue.find((job) => tab.url?.includes(job.platform ? job.url.split("/job/")[1] : job.url)));
});

$("refill").onclick = () => run(async () => {
  const start = (await activeTab()).id;
  for (const [tabId, state] of tabs) {
    if (state.job && state.job.status !== "new") continue;
    try { await chrome.tabs.update(tabId, { active: true }); } catch { tabs.delete(tabId); continue; }
    await fillTab(tabId, state.job, state.batch, true);
  }
  await chrome.tabs.update(start, { active: true });
  show(start);
});

chrome.runtime.onMessage.addListener((message, sender) => {
  const state = tabs.get(sender.tab?.id);
  if (message.type !== "typed" || !state) return;
  for (const item of message.answers) state.typed[item.label] = item;
});
chrome.tabs.onRemoved.addListener((tabId) => tabs.delete(tabId));

async function finish(status) {
  const state = tabs.get(shown);
  if (!state) return;
  const { job } = state;
  if (job) {
    job.status = status;
    if (status === "applied") job.date = new Date().toISOString().slice(0, 10);
    if (status === "new") queue.push(...queue.splice(queue.indexOf(job), 1)); // to the back
    await saveQueue();
  }
  tabs.delete(shown);
  if (!state.batch) return run(openNext);
  const nextTab = [...tabs].find(([, s]) => s.batch)?.[0];
  if (nextTab) await chrome.tabs.update(nextTab, { active: true });
  show(nextTab);
}

for (const button of $("status").querySelectorAll("button")) {
  button.onclick = () => {
    const status = button.dataset.status;
    const answers = Object.values(tabs.get(shown)?.typed || {});
    if (busy) return;
    if (status !== "applied" || !answers.length) return finish(status);
    $("status").hidden = true;
    $("prompt").hidden = false;
    $("choices").replaceChildren(...answers.map((item) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !item.private && !item.long; // you opt in to these
      box.item = item;
      label.append(box, ` ${item.label}: ${item.answer.slice(0, 80)}`);
      return label;
    }));
  };
}
$("saveTyped").onclick = () => {
  remember([...$("choices").querySelectorAll("input:checked")].map((box) => box.item));
  finish("applied");
};
$("dontSave").onclick = () => finish("applied");

for (const button of document.querySelectorAll("[data-go]")) {
  button.onclick = () => document.querySelector(`[data-tab="${button.dataset.go}"]`).click();
}
