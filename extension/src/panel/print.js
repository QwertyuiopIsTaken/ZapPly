chrome.storage.local.get(["resumeText"]).then(({ resumeText = "" }) => {
  renderResume(resumeText, document.getElementById("page"));
  setTimeout(() => window.print(), 300); // choose "Save as PDF"
});
