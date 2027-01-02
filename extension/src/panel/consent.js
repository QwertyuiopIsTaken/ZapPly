// First-run notice, and the user's choice about sending data to Anthropic
document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const show = async () => {
    const { aiConsent } = await chrome.storage.local.get(["aiConsent"]);
    $("notice").hidden = aiConsent !== undefined;
    $("aiShare").checked = aiConsent === true;
  };
  const choose = async (aiConsent) => {
    await chrome.storage.local.set({ aiConsent });
    show();
  };
  $("agree").onclick = () => choose(true);
  $("decline").onclick = () => choose(false);
  $("aiShare").onchange = (event) => choose(event.target.checked);
  $("erase").onclick = async (event) => {
    if (!event.target.dataset.sure) {
      event.target.dataset.sure = "1";
      return (event.target.textContent = "Click again to erase everything");
    }
    await chrome.storage.local.clear();
    localStorage.clear();
    location.reload();
  };
  show();
});
