const installDialog = document.getElementById("install-dialog");
const installButton = document.getElementById("install-app");
let installPrompt;
function installed() {
  return (
    navigator.standalone ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}
function syncInstall() {
  document.getElementById("app-install-status").textContent = installed()
    ? "Installed on this device"
    : "Weather & radar";
  installButton.textContent = installed()
    ? "Installation help"
    : "Install TrueCast";
  document.getElementById("install-caption").textContent = installed()
    ? "You’re using the installed app. Updates arrive from the same site."
    : "No account needed. Your saved places stay on this device.";
}
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  syncInstall();
});
installButton.addEventListener("click", async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch {
      installDialog.showModal();
    }
  } else installDialog.showModal();
});
document
  .getElementById("close-install")
  .addEventListener("click", () => installDialog.close());
installDialog.addEventListener("click", (event) => {
  if (event.target === installDialog) installDialog.close();
});
window
  .matchMedia("(display-mode: standalone)")
  .addEventListener("change", syncInstall);
syncInstall();
let workerRegistration;
let applyingUpdate = false;
let manualUpdate = false;
let touched = false;
const build = document.querySelector('meta[name="truecast-build"]')?.content;
function updateReady(registration, worker) {
  workerRegistration = registration;
  if (
    navigator.serviceWorker.controller &&
    registration.active &&
    (registration.waiting || worker?.state === "installed")
  )
    document.getElementById("update-status").textContent =
      "An app update is ready. Tap Check for updates to apply it.";
}
function applyUpdate(registration, candidate) {
  const waiting =
    registration.waiting ||
    (candidate?.state === "installed" ? candidate : null);
  if (!waiting) return false;
  applyingUpdate = true;
  document.getElementById("update-status").textContent = "Applying update…";
  const activate = () => waiting.postMessage({ type: "ACTIVATE_UPDATE" });
  activate();
  // A browser may keep the old controller busy with startup requests.
  // Releasing this document lets a pending activation finish. Allow only
  // one retry per build in the tab, never during a search or other gesture.
  setTimeout(() => {
    if (
      !applyingUpdate ||
      registration.waiting !== waiting ||
      waiting.state !== "installed"
    )
      return;
    activate();
    if ((touched && !manualUpdate) || document.hidden || !build) return;
    try {
      const key = "truecast-update-retry";
      if (sessionStorage.getItem(key) === build) return;
      sessionStorage.setItem(key, build);
    } catch {
      return;
    }
    location.reload();
  }, 4000);
  setTimeout(() => {
    if (
      applyingUpdate &&
      registration.waiting === waiting &&
      waiting.state === "installed"
    ) {
      applyingUpdate = manualUpdate = false;
      document.getElementById("update-status").textContent =
        "Update still waiting. Close other TrueCast windows and try again.";
    }
  }, 12000);
  return true;
}
if ("serviceWorker" in navigator && window.isSecureContext) {
  const sw = navigator.serviceWorker;
  let reloading = false;
  const interacting = () => {
    touched = true;
  };
  for (const type of ["pointerdown", "keydown", "input", "wheel", "touchstart"])
    addEventListener(type, interacting, { once: true, capture: true });
  const reload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  // A waiting worker can activate while iOS recreates the last tab. Ask
  // the active controller which shell it serves to catch that handover.
  const version = () => sw.controller?.postMessage({ type: "SHELL_VERSION" });
  sw.addEventListener("message", (event) => {
    if (
      event.source !== sw.controller ||
      event.data?.type !== "SHELL_VERSION" ||
      !build ||
      event.data.version === build
    )
      return;
    if (!touched || manualUpdate) reload();
    else
      document.getElementById("update-status").textContent =
        "An update is installed. Reopen TrueCast to use it.";
  });
  sw.addEventListener("controllerchange", () => {
    const worker = sw.controller;
    if (!worker) return;
    function switched() {
      if (worker.state === "activating") return;
      worker.removeEventListener("statechange", switched);
      if (worker !== sw.controller || worker.state !== "activated") return;
      if (applyingUpdate && (!touched || manualUpdate)) reload();
      else version();
    }
    worker.addEventListener("statechange", switched);
    switched();
  });
  // An update started during a previous visit may still be downloading.
  // Subscribe to its completion before registering the next check. A newly
  // discovered update during this session simply waits for the next launch.
  const resumeUpdate = (registration) => {
    if (!registration?.active || applyingUpdate) return;
    const candidate = registration.waiting || registration.installing;
    if (!candidate) return;
    function ready() {
      if (candidate.state === "redundant" || candidate.state === "activated") {
        candidate.removeEventListener("statechange", ready);
        return;
      }
      if (candidate.state !== "installed") return;
      candidate.removeEventListener("statechange", ready);
      if (applyingUpdate) return;
      // Let the old worker finish serving the initial render and its
      // resources. A gesture during this grace period defers the update.
      setTimeout(() => {
        if (applyingUpdate || registration.waiting !== candidate) return;
        if (!touched && !document.hidden) applyUpdate(registration, candidate);
        else updateReady(registration, candidate);
      }, 500);
    }
    candidate.addEventListener("statechange", ready);
    ready();
  };
  window.addEventListener("load", async () => {
    try {
      // Finish loading this shell before changing controllers. In particular,
      // do not race another register() with activation of a waiting version.
      const prior = await sw.getRegistration("./");
      if (prior?.active) {
        workerRegistration = prior;
        resumeUpdate(prior);
        if (applyingUpdate || prior.waiting || prior.installing) return;
      }
      const registration = await sw.register("./sw.js", {
        scope: "./",
        updateViaCache: "none",
      });
      workerRegistration = registration;
      if (registration.waiting && !applyingUpdate) updateReady(registration);
      if (!applyingUpdate) version();
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed") updateReady(registration, worker);
        });
      });
    } catch {}
  });
}
document
  .getElementById("check-updates")
  .addEventListener("click", async (event) => {
    const button = event.currentTarget,
      status = document.getElementById("update-status");
    if (!navigator.onLine) {
      status.textContent = "Reconnect to check for an app update.";
      return;
    }
    button.disabled = true;
    status.textContent = "Checking…";
    try {
      const registration =
        workerRegistration ||
        (await navigator.serviceWorker?.getRegistration());
      if (!registration) {
        status.textContent =
          "No app update service is registered in this browser.";
        return;
      }
      manualUpdate = true;
      if (applyUpdate(registration)) return;
      await registration.update();
      const candidate = registration.installing;
      if (candidate) {
        const worker = candidate;
        await new Promise((resolve, reject) => {
          const finish = () => {
            if (worker.state === "installed" || worker.state === "activated")
              resolve();
            else if (worker.state === "redundant")
              reject(new Error("Update incomplete"));
          };
          worker.addEventListener("statechange", finish);
          finish();
        });
      }
      if (!applyUpdate(registration, candidate))
        status.textContent =
          "TrueCast is up to date. Weather refreshes independently.";
    } catch {
      status.textContent =
        "Could not complete the update. Your current app is still available.";
    } finally {
      if (!applyingUpdate) manualUpdate = false;
      button.disabled = false;
    }
  });
