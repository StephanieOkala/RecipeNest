// Apply the saved theme immediately.
(function () {
    const savedTheme = localStorage.getItem("recipenest-theme") || "light";
    document.documentElement.setAttribute("data-theme", savedTheme);
})();