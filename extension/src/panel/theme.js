// Light and dark mode: follows your system until you choose one
document.documentElement.dataset.theme =
  localStorage.getItem("theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

document.addEventListener("DOMContentLoaded", () => {
  const button = document.getElementById("theme");
  const root = document.documentElement;
  const label = () => (button.textContent = root.dataset.theme === "dark" ? "☀ Light" : "☾ Dark");
  button.onclick = () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme", root.dataset.theme);
    label();
  };
  label();
});
