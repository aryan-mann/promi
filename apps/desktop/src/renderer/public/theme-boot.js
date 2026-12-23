// Runs before first paint so the boot screen already matches the saved theme. It is a classic,
// blocking file rather than an inline script because the page allows `script-src 'self'` only.
// Mirrors theme.ts (`promi-theme`: auto | light | dark), which takes over once the app loads.
(function () {
  var theme = "auto";
  try {
    var stored = localStorage.getItem("promi-theme");
    if (stored === "light" || stored === "dark" || stored === "auto") theme = stored;
  } catch (error) {
    // Storage can be unavailable; follow the system.
  }
  if (theme === "auto") theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  var color = document.querySelector('meta[name="theme-color"]');
  if (color) color.setAttribute("content", theme === "light" ? "#f7f6f2" : "#0e1116");
})();
