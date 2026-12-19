// Pages tell each other what just happened, e.g. the board tells an open dashboard tab that a lead moved.
// Works between tabs of the same site in this browser. Nothing is sent anywhere else.
window.bus = (() => {
  let ch = null;
  try { ch = new BroadcastChannel("dashboard"); } catch { /* very old browser: pages just don't hear each other */ }
  return {
    send(type, data = {}) { ch?.postMessage({ type, ...data }); },
    on(fn) { ch?.addEventListener("message", (e) => fn(e.data)); },
  };
})();
