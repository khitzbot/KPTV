(function () {
  if (location.hash === "#403") {
    document.getElementById("title").textContent = "Device access unavailable";
    document.getElementById("detail").textContent =
      "Check this box’s registration with your operator, then press OK to retry.";
  }
  document.getElementById("retry").focus();
})();
