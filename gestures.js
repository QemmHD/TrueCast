import { $, reducedMotion } from "./api.js";

const curve = "cubic-bezier(.2,.78,.2,1)";
const smallScreen = matchMedia(
  "(max-width:760px), (pointer:coarse) and (max-height:500px)",
);

export function enterScreen(screen, direction = 1) {
  if (!screen || reducedMotion() || screen.classList.contains("map-screen"))
    return;
  screen.animate(
    [
      {
        opacity: 0.3,
        transform:
          "translate3d(" +
          (smallScreen.matches ? direction * 12 : 0) +
          "px," +
          (smallScreen.matches ? 0 : 9) +
          "px,0)",
      },
      { opacity: 1, transform: "translate3d(0,0,0)" },
    ],
    { duration: 280, easing: curve },
  );
}

// Track the portion of the viewport above the on-screen keyboard. Keep
// native pinch zoom intact instead of disabling zoom in the viewport tag.
export function fitKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const sync = () => {
    if (Math.abs(viewport.scale - 1) > 0.01) return;
    const height = Math.round(viewport.height);
    const bottom = Math.max(
      0,
      window.innerHeight - height - Math.round(viewport.offsetTop),
    );
    document.documentElement.toggleAttribute(
      "data-tight-keyboard",
      height < 295 && bottom > 80,
    );
    document.documentElement.style.setProperty("--keyboard", bottom + "px");
    document.documentElement.style.setProperty(
      "--visual-height",
      height + "px",
    );
  };
  viewport.addEventListener("resize", sync, { passive: true });
  viewport.addEventListener("scroll", sync, { passive: true });
  addEventListener("orientationchange", sync);
  sync();
}

// Only capture drags on the dedicated handle or the title. Scrolling the
// contents and interacting with the map or a slider keep their native gestures.
export function sheetGesture(dialog) {
  let pointer = null,
    start = 0,
    startAt = 0,
    distance = 0;
  const reset = () => {
    pointer = null;
    distance = 0;
    dialog.style.removeProperty("transform");
  };
  for (const target of dialog.querySelectorAll(
    ".sheet-handle,.dialog-heading",
  )) {
    target.addEventListener("pointerdown", (e) => {
      if (
        !smallScreen.matches ||
        e.target.closest("button,input,select,a") ||
        e.button !== 0 ||
        !e.isPrimary
      )
        return;
      pointer = e.pointerId;
      start = e.clientY;
      startAt = e.timeStamp;
      distance = 0;
      target.setPointerCapture(pointer);
    });
    target.addEventListener("pointermove", (e) => {
      if (pointer !== e.pointerId) return;
      distance = Math.max(0, e.clientY - start);
      dialog.style.transform = "translate3d(0," + distance + "px,0)";
    });
    target.addEventListener("pointerup", (e) => {
      if (pointer !== e.pointerId) return;
      const dismiss =
        distance > Math.min(105, dialog.clientHeight * 0.23) ||
        (distance > 35 && distance / Math.max(1, e.timeStamp - startAt) > 0.6);
      const from = distance;
      reset();
      if (dismiss) dialog.close();
      else if (!reducedMotion() && from)
        dialog.animate(
          [{ transform: "translateY(" + from + "px)" }, { transform: "none" }],
          { duration: 245, easing: curve },
        );
    });
    target.addEventListener("pointercancel", reset);
  }
  dialog.addEventListener("close", reset);
}

export function pullRefresh() {
  const main = $("main");
  const indicator = $("pull-indicator");
  let origin,
    dy = 0;
  const dismiss = () => {
    origin = null;
    dy = 0;
    indicator.removeAttribute("style");
    indicator.removeAttribute("data-ready");
  };
  const touch = (e) => (e.touches.length === 1 ? e.touches[0] : null);
  main.addEventListener(
    "touchstart",
    (e) => {
      const p = touch(e);
      if (
        !p ||
        main.scrollTop > 0 ||
        document.body.dataset.screen !== "today" ||
        $("refresh-weather").disabled ||
        e.target.closest(".preview-hours,dialog,select,input")
      )
        return;
      origin = { x: p.clientX, y: p.clientY };
    },
    { passive: true },
  );
  main.addEventListener(
    "touchmove",
    (e) => {
      if (!origin) return;
      const p = touch(e);
      if (!p || main.scrollTop > 0) return dismiss();
      const vertical = p.clientY - origin.y;
      if (vertical < 0 || Math.abs(p.clientX - origin.x) > vertical * 1.15)
        return dismiss();
      if (vertical < 6 && !dy) return;
      if (e.cancelable) e.preventDefault();
      dy = vertical;
      indicator.dataset.ready = String(dy >= 88);
      indicator.style.setProperty("--pull", Math.min(1, dy / 88));
    },
    { passive: false },
  );
  main.addEventListener(
    "touchend",
    () => {
      if (origin && dy >= 88) $("refresh-weather").click();
      dismiss();
    },
    { passive: true },
  );
  main.addEventListener("touchcancel", dismiss, { passive: true });
  addEventListener("truecast:route", dismiss);
}
