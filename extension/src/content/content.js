// Fills the resume and your saved fields. Never clicks Submit.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = autofillClean;

async function waitFor(check, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const result = check();
    if (result) return result;
  }
  return null;
}

function fieldByLabel(name) {
  const label = [...document.querySelectorAll("label[for]")].find((l) => clean(l.textContent) === name);
  return label && document.getElementById(label.htmlFor);
}

const NEVER = /consent|i accept|i agree|certify|acknowledge|^search/;

function answerFor(label, fields) {
  const filled = fields.filter((f) => f.label && f.answer);
  let hits = filled.filter((f) => clean(f.label) === label);
  // A question about both can flip the meaning of yes/no, so it needs an exact rule
  const tricky = /sponsor/.test(label) && /authori[sz]/.test(label);
  if (!hits.length && !tricky) hits = filled.filter((f) => f.mode === "contains" && label.includes(clean(f.label)));
  return hits.length === 1 ? hits[0].answer : null; // ambiguous: leave it
}

// React ignores a plain `input.value = x`, so use the native setter and fire an event
function typeInto(input, text) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const problems = []; // shown in the panel so failures can be diagnosed

async function send(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply?.error) throw new Error(reply.error);
}

async function realClick(element, block = "center") {
  // Jump there at once: smooth scrolling would move the target while we click
  element.scrollIntoView({ block, behavior: "instant" });
  let box = element.getBoundingClientRect();
  for (let tries = 0; tries < 10; tries++) {
    await sleep(60);
    const next = element.getBoundingClientRect();
    const still = Math.abs(next.top - box.top) < 1;
    box = next;
    if (still) break;
  }
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, button: "left", clickCount: 1 };
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send({ type: "cdp", method: "Input.dispatchMouseEvent", params: { type, ...point } });
  }
}

// One character at a time, like a person: some searches ignore text that appears all at once
async function realType(text) {
  for (const character of text) {
    await send({ type: "cdp", method: "Input.insertText", params: { text: character } });
    await sleep(15);
  }
}
const visibleOptions = () =>
  [...document.querySelectorAll('[role="option"]')].filter((o) => o.getClientRects().length);
const findOption = (answer) => {
  const options = visibleOptions();
  return options[autofillMatch(answer, options.map((o) => o.textContent))];
};

// Never given to the AI
const PRIVATE = /gender|\brace\b|ethnic|hispanic|latino|veteran|disab|orientation|pronoun/;
const WORK = /sponsor|authori[sz]|visa|citizen/;
const OPEN = /\b(why|describe|tell us|explain|cover letter|additional information)\b/;

async function askAI(label, answer, options) {
  // Without a saved answer, the AI may not fill work-status questions
  if (PRIVATE.test(label) || OPEN.test(label) || (!answer && WORK.test(label))) return null;
  const reply = await chrome.runtime.sendMessage({ type: "ai", label, answer, options, skip: PRIVATE.source });
  if (reply?.error) problems.push(`AI: ${reply.error}`);
  return reply?.text || null;
}

// Returns "rule", "ai" or null
async function pickOption(input, answer, label) {
  if (window !== top) return null; // embedded forms aren't supported yet
  let how = "rule";
  // Each wait is capped at 2 seconds. A blank field is better than a wrong one
  input.blur();
  await sleep(50);
  // Click the whole box, as you would (the input itself is only a few pixels wide),
  // and check that the menu really opened before typing
  const box = input.closest(".select__control") || input;
  const isOpen = () => input.getAttribute("aria-expanded") === "true" || visibleOptions().length > 0;
  for (let tries = 0; tries < 3 && !isOpen(); tries++) {
    if (tries < 2) await realClick(tries ? input : box);
    else {
      input.focus(); // last resort: the down arrow also opens the menu
      for (const type of ["rawKeyDown", "keyUp"]) {
        await send({ type: "cdp", method: "Input.dispatchKeyEvent", params: { type, key: "ArrowDown", windowsVirtualKeyCode: 40 } });
      }
    }
    await waitFor(isOpen, 600);
  }
  const opened = isOpen();
  input.focus();
  const loading = () => document.querySelector(".select__loading-indicator, .select__menu-notice--loading");
  const names = () => visibleOptions().map((o) => o.textContent).join("|");
  const fromList = () => {
    const list = visibleOptions();
    return list[autofillMatch(answer, list.map((o) => o.textContent), list.length >= 50)];
  };
  await waitFor(() => visibleOptions().length, 2000);
  if (loading()) await waitFor(() => !loading(), 3000);
  let option = null;
  if (answer) {
    // Already listed? Long lists such as countries only accept a strict match
    option = fromList();
    if (!option) {
      const before = names();
      await realType(answer);
      option = await waitFor(() => findOption(answer), 2000);
      // Results not in yet? Searched lists such as schools get a little longer
      if (!option && (loading() || names() === before)) option = await waitFor(() => findOption(answer), 4000);
    }
  }
  if (!option) {
    if (input.value) {
      typeInto(input, ""); // what was typed filtered everything out: check the whole list
      await sleep(200);
      await waitFor(() => visibleOptions().length, 1000);
    }
    if (answer) option = fromList();
  }
  if (!option) {
    const texts = visibleOptions().map((o) => o.textContent.trim());
    const guess = texts.length ? await askAI(label, answer, texts) : null;
    option = visibleOptions().find((o) => o.textContent.trim() === guess);
    how = "ai";
    if (!option && answer) problems.push(`"${answer}": no confident match, left blank${opened ? "" : " (the menu did not open)"}`);
  }
  const text = option?.textContent.trim();
  if (option) {
    // Late search results can redraw the list: wait until the same element stays put
    const byText = () => visibleOptions().find((o) => o.textContent.trim() === text);
    for (let tries = 0, last = null; tries < 10; tries++) {
      option = byText();
      if (option && option === last) break;
      last = option;
      await sleep(250);
    }
    if (option) await realClick(option, "nearest");
    const control = input.closest(".select__control");
    const stuck = () => control.querySelector(".select__single-value, .select__multi-value");
    let done = !control || Boolean(await waitFor(stuck, 800));
    if (!done && byText()) {
      option = byText();
      // Backup: highlight the option and press Enter, only while its menu is open
      option.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      await sleep(100);
      if (byText()?.className.includes("is-focused")) {
        for (const type of ["rawKeyDown", "keyUp"]) {
          await send({ type: "cdp", method: "Input.dispatchKeyEvent", params: { type, key: "Enter", windowsVirtualKeyCode: 13 } });
        }
        done = Boolean(await waitFor(stuck, 800));
      }
    }
    if (!done) {
      problems.push(`"${text}": found it, but the selection did not stick`);
      option = null;
    }
  }
  if (!option && input.value) typeInto(input, ""); // leave no half-typed text
  input.blur(); // closes the menu
  return option ? { how, value: text } : null;
}

async function fillField(input, answer, label) {
  if (input.getAttribute("role") === "combobox") return pickOption(input, answer, label);
  if (input.tagName === "SELECT") {
    const options = [...input.options];
    const texts = options.map((o) => o.textContent.trim());
    let how = "rule";
    let option = answer && options[autofillMatch(answer, texts)];
    if (!option) {
      const guess = await askAI(label, answer, texts.filter(Boolean));
      option = guess && options[texts.indexOf(guess)];
      how = "ai";
    }
    if (!option) return null;
    input.value = option.value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { how, value: option.textContent.trim() };
  }
  if (input.tagName !== "INPUT" || !["text", "email", "tel", "url", "number"].includes(input.type)) return null;
  let how = "rule";
  let value = answer;
  if (!value && !input.value) {
    value = await askAI(label, "", []);
    how = "ai";
  }
  if (!value) return null;
  typeInto(input, value);
  return { how, value };
}

async function uploadResume(resume) {
  const input = document.querySelector('input[type="file"]#resume');
  if (!input) return "Resume: no upload field found";
  const bytes = Uint8Array.from(atob(resume.data.split(",")[1]), (c) => c.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], resume.name, { type: resume.type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const failed = await waitFor(() => /reading 'uploadFile'/.test(document.body.innerText), 1500);
  return failed ? "Resume: upload error, refresh and try again" : "Resume: attached (check it)";
}

// Report what you type afterwards right away: submitting the form erases it
let watched = [];
function valueOf(input) {
  const control = input.closest(".select__control");
  if (control) return control.querySelector(".select__single-value")?.textContent || "";
  if (input.tagName === "SELECT") return input.value && input.selectedOptions[0].textContent;
  return input.value || "";
}

function report() {
  const answers = [];
  for (const { input, title, filledWith } of watched) {
    const value = valueOf(input);
    if (value.trim() && value.trim() !== filledWith) {
      answers.push({ label: title, answer: value.trim(), private: PRIVATE.test(clean(title)), long: input.tagName === "TEXTAREA" });
    }
  }
  if (answers.length) chrome.runtime.sendMessage({ type: "typed", answers }).catch(() => {});
}
for (const type of ["input", "change", "focusout", "click"]) {
  document.addEventListener(type, () => { report(); setTimeout(report, 200); }, true);
}

async function fill({ fields, memory = [], resume, onlyEmpty }) {
  const started = Date.now();
  watched = [];
  const watch = [];
  // Attach the debugger first: its banner moves the page, which would make the first click miss
  await send({ type: "prepare" }).catch(() => {});
  await sleep(300);
  const filled = [];
  const byAI = [];
  const left = [];
  const learned = [];
  problems.length = 0;
  const upload = onlyEmpty ? "Refilled empty fields" : resume ? await uploadResume(resume) : "Resume: none saved";
  for (const label of document.querySelectorAll("label[for]")) {
    const input = document.getElementById(label.htmlFor);
    const name = clean(label.textContent);
    if (!input || input.type === "file" || !name || name.startsWith("search")) continue;
    const title = label.textContent.replace(/\*/g, "").trim();
    if (onlyEmpty && valueOf(input)) {
      watch.push({ input, title, filledWith: valueOf(input).trim() });
      continue;
    }
    let result = null;
    try {
      if (!NEVER.test(name)) result = await fillField(input, answerFor(name, memory) || answerFor(name, fields) || "", name);
    } catch (error) {
      problems.push(`${title}: ${error.message}`);
    }
    if (!NEVER.test(name) && ["INPUT", "SELECT", "TEXTAREA"].includes(input.tagName) && !["checkbox", "radio"].includes(input.type)
      && (!result || result.how === "ai")) watch.push({ input, title, filledWith: result?.value });
    if (!result) left.push(title);
    else if (result.how === "ai") {
      byAI.push(`${title}: ${result.value}`);
      learned.push({ label: title, answer: result.value, mode: "exact" });
    } else filled.push(title);
  }
  await send({ type: "release" }).catch(() => {});
  watched = watch;
  const lines = [`${upload} · ${Math.round((Date.now() - started) / 1000)}s`, "", "FILLED:", ...filled, "", "FILLED BY AI (verify):", ...byAI, "", "LEFT FOR YOU:", ...left];
  if (problems.length) lines.push("", "PROBLEMS:", ...new Set(problems));
  return { lines, learned };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only the frame that holds the form answers
  if (message.type !== "fill" || !(document.getElementById("first_name") || fieldByLabel("first name"))) return;
  fill(message).then(sendResponse, (error) => sendResponse({ lines: [`Error: ${error.message}`], learned: [] }));
  return true; // reply comes later
});
