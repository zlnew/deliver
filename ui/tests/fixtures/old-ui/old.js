// Stands in for the old UI (tag `ui-vanilla-final`) on a device that still has it. The part about the
// service worker below, and `sw.js` beside this file, are the old code as it shipped.
document.querySelector("#override").addEventListener("click", () => document.querySelector("dialog").showModal());

if ("serviceWorker" in navigator) {
  const hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) window.location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        // Explicit handover: a freshly loaded page that finds the
        // new worker already waiting (or installing because this
        // very load triggered the update) lets it activate, which
        // retires only older Deliver caches. An update discovered
        // later by this same page stays waiting until a reload.
        const handOver = (worker) => {
          worker?.postMessage("DELIVER_SKIP_WAITING");
        };
        if (registration.waiting !== null) {
          handOver(registration.waiting);
        }
        const installing = registration.installing;
        if (installing !== null) {
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed") {
              handOver(registration.waiting);
            }
          });
        }
      })
      .catch(() => {
        // Shell works without a service worker; registration is best-effort.
      });
  });
}
