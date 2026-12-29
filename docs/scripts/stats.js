/* Antigravity Telemetry — live stats updater (stats.js)
   Updates Open VSX downloads & GitHub stars directly from public CORS-enabled APIs,
   cached briefly in sessionStorage. Silently keeps verified static fallbacks on error.
   (VS Code Marketplace does not emit browser CORS headers, so it uses its static baseline.) */
(function () {
  "use strict";
  var elOvx = document.getElementById("stat-openvsx");
  var elStars = document.getElementById("stat-stars");
  if (!elOvx && !elStars) return;

  var CACHE_KEY = "agyt-live-stats-v1";
  var TTL = 10 * 60 * 1000;

  function fmt(n) {
    if (typeof n !== "number" || !isFinite(n) || n < 0) return null;
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return String(Math.round(n));
  }

  function apply(data) {
    if (!data) return;
    if (elOvx && data.ovx != null) {
      var v1 = fmt(data.ovx);
      if (v1) {
        elOvx.textContent = v1;
        elOvx.title = Math.round(data.ovx).toLocaleString() + " Open VSX downloads";
      }
    }
    if (elStars && data.stars != null) {
      var v2 = fmt(data.stars);
      if (v2) {
        elStars.textContent = v2;
        elStars.title = Math.round(data.stars).toLocaleString() + " GitHub stars";
      }
    }
  }

  try {
    var cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
    if (cached && Date.now() - cached.ts < TTL) {
      apply(cached);
      return;
    }
  } catch (e) { /* ignore storage errors */ }

  var result = { ts: Date.now(), ovx: null, stars: null };
  var tasks = [];

  if (elOvx) {
    tasks.push(
      fetch("https://open-vsx.org/api/HarshMann/antigravity-telemetry")
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { if (j && typeof j.downloadCount === "number") result.ovx = j.downloadCount; })
        .catch(function () {})
    );
  }
  if (elStars) {
    tasks.push(
      fetch("https://api.github.com/repos/harshmann10/Antigravity-Telemetry")
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { if (j && typeof j.stargazers_count === "number") result.stars = j.stargazers_count; })
        .catch(function () {})
    );
  }

  if (tasks.length && window.Promise) {
    Promise.all(tasks).then(function () {
      if (result.ovx != null || result.stars != null) {
        apply(result);
        try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(result)); } catch (e) {}
      }
    });
  }
})();
