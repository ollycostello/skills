// Runs in <head> so the page never flashes the wrong theme. The reader's pick is
// kept per browser; storage can be missing or blocked, and then the toggle
// still works for this visit.
(function () {
  var KEY = "pr-content-visualiser-theme", root = document.documentElement;
  try { var saved = localStorage.getItem(KEY); if (saved === "light" || saved === "dark") root.dataset.theme = saved; } catch (e) {}
  document.addEventListener("DOMContentLoaded", function () {
    var button = document.querySelector("button.theme");
    if (!button) return;
    button.addEventListener("click", function () {
      var dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
      root.dataset.theme = dark ? "light" : "dark";
      try { localStorage.setItem(KEY, root.dataset.theme); } catch (e) {}
    });
  });
})();
