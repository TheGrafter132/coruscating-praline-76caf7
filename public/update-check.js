// Perfect Clean - "new version available" banner.
// Checks /api/version (changes on every deploy). When the live app has been
// updated since this page was opened, shows a banner with an "Update now"
// button. Queued hours are synced first, then the page reloads fresh.
(function () {
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  var current = null;
  var shown = false;
  var checking = false;

  function css() {
    var s = document.createElement("style");
    s.textContent =
      "#pcUpdateBar{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9999;" +
      "max-width:560px;margin:0 auto;background:linear-gradient(135deg,#082a4d,#0b4f7c 60%,#008f86);color:#fff;" +
      "border-radius:18px;padding:14px 16px;box-shadow:0 18px 45px rgba(8,42,77,.35);display:flex;gap:12px;align-items:center;" +
      "font-family:Inter,system-ui,-apple-system,'Segoe UI',Arial,sans-serif;animation:pcUpIn .3s ease-out}" +
      "#pcUpdateBar .pcu-txt{flex:1;font-size:15px;line-height:1.35}#pcUpdateBar .pcu-txt b{display:block;font-size:16px}" +
      "#pcUpdateBar button{min-height:46px;margin:0;padding:10px 16px;border:0;border-radius:12px;font-weight:800;font-size:15px;cursor:pointer;width:auto;box-shadow:none}" +
      "#pcUpdateBar .pcu-go{background:#fff;color:#082a4d}#pcUpdateBar .pcu-later{background:transparent;color:#d7e8f7;padding:10px 8px}" +
      "@keyframes pcUpIn{from{transform:translateY(30px);opacity:0}to{transform:none;opacity:1}}" +
      "@media print{#pcUpdateBar{display:none!important}}";
    document.head.appendChild(s);
  }

  function show() {
    if (shown) return;
    shown = true;
    css();
    var bar = document.createElement("div");
    bar.id = "pcUpdateBar";
    bar.setAttribute("role", "alert");
    bar.innerHTML =
      '<div class="pcu-txt"><b>Update available</b>A new version of the app is ready.</div>' +
      '<button type="button" class="pcu-go">Update now</button>' +
      '<button type="button" class="pcu-later" aria-label="Remind me later">Later</button>';
    document.body.appendChild(bar);
    bar.querySelector(".pcu-go").addEventListener("click", update);
    bar.querySelector(".pcu-later").addEventListener("click", function () {
      bar.remove();
      shown = false;
      // Ask again in 10 minutes.
      setTimeout(check, 10 * 60 * 1000);
    });
    try {
      if (navigator.vibrate) navigator.vibrate(120);
    } catch (e) {}
  }

  async function update() {
    var btn = document.querySelector("#pcUpdateBar .pcu-go");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Updating…";
    }
    // Make sure any queued hours are sent before reloading (they also stay
    // safely queued on the device if offline).
    try {
      if (typeof window.pcDbFlush === "function") {
        await Promise.race([window.pcDbFlush(), new Promise(function (r) { setTimeout(r, 5000); })]);
      }
    } catch (e) {}
    var u = new URL(location.href);
    u.searchParams.set("v", Date.now().toString(36));
    location.replace(u.toString());
  }

  async function check() {
    if (checking || shown || navigator.onLine === false) return;
    checking = true;
    try {
      var r = await fetch("/api/version", { cache: "no-store" });
      if (!r.ok) return;
      var d = await r.json();
      if (!d || !d.version || d.version === "unknown") return;
      if (current === null) current = d.version;
      else if (d.version !== current) show();
    } catch (e) {
    } finally {
      checking = false;
    }
  }

  // Clean the cache-busting param out of the address bar after an update.
  try {
    var here = new URL(location.href);
    if (here.searchParams.has("v")) {
      here.searchParams.delete("v");
      history.replaceState(null, "", here.toString());
    }
  } catch (e) {}

  check();
  setInterval(function () {
    if (document.visibilityState === "visible") check();
  }, 60000);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") check();
  });
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
})();
