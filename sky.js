import { Sky } from "./pkg/truecast.js";
import { $, reducedMotion } from "./api.js";

export function createSky() {
  const canvas = $("sky-motion");
  const context = canvas.getContext("2d");
  const box = $("current-sky");
  const art = $("scenery");
  let width = 0,
    height = 0,
    frame = 0,
    previous = 0,
    visible = false,
    simulation = null;
  let scene = "unknown",
    generation = 0,
    wind,
    direction;

  function rebuild() {
    simulation?.free();
    simulation =
      scene === "unknown" ? null : new Sky(scene, wind, direction, width);
    playback();
  }
  function playback() {
    cancelAnimationFrame(frame);
    previous = 0;
    if (!simulation || reducedMotion()) {
      context?.clearRect(0, 0, width, height);
      return;
    }
    if (
      context &&
      width &&
      visible &&
      !document.hidden &&
      document.body.dataset.screen === "today" &&
      !document.querySelector("dialog[open]")
    ) {
      frame = requestAnimationFrame(draw);
    }
  }
  function draw(now) {
    frame = requestAnimationFrame(draw);
    const elapsed = now - previous;
    const falling = ["rain", "storm", "snow"].includes(scene);
    if (previous && elapsed < (falling ? 15 : 45)) return;
    const points = simulation.step(previous ? elapsed / 1000 : 0);
    previous = now;
    context.clearRect(0, 0, width, height);
    const ctx = context;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#caeaff";
    const slope = simulation.drift();
    for (let i = 0; i < points.length; i += 4) {
      const x = points[i] * width,
        y = points[i + 1] * height,
        z = points[i + 2];
      ctx.globalAlpha = points[i + 3];
      if (scene === "rain" || scene === "storm") {
        const length = 6 + z * 13;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + length * slope * 0.42, y + length);
        ctx.lineWidth = 0.5 + 0.6 * z;
        ctx.stroke();
      } else if (scene === "night" || scene === "snow") {
        ctx.beginPath();
        ctx.arc(
          x,
          y,
          0.35 + z * (scene === "snow" ? 1.7 : 0.83),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      } else if (
        scene === "overcast" ||
        scene === "clouds" ||
        scene === "fog"
      ) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(1, 0.26);
        const radius = width * (0.19 + 0.17 * z);
        const light = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        light.addColorStop(0, "#effaff");
        light.addColorStop(1, "#effaff00");
        ctx.fillStyle = light;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
        ctx.restore();
      } else if (width / height < 3.7) {
        ctx.fillRect(x, y, 1 + z * 6, 1);
      }
    }
    ctx.globalAlpha = 1;
  }
  new ResizeObserver(() => {
    // Padding belongs to the foreground text. Draw across the entire scene.
    width = box.clientWidth;
    height = box.clientHeight;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context?.setTransform(scale, 0, 0, scale, 0, 0);
    rebuild();
  }).observe(box);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    playback();
  }).observe(box);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
    "change",
    playback,
  );
  $("motion-mode").addEventListener("change", playback);
  document.addEventListener("visibilitychange", playback);
  addEventListener("truecast:route", playback);
  // Freeze the last frame behind a sheet so its blurred backdrop doesn't
  // have to be composited for every raindrop. Watching the native open
  // attribute handles drag dismissal, Escape and nested sheets alike.
  const sheets = new MutationObserver(playback);
  for (const dialog of document.querySelectorAll("dialog"))
    sheets.observe(dialog, { attributeFilter: ["open"] });

  function show(next, current = {}) {
    if (
      scene === next &&
      current.wind_speed_10m === wind &&
      direction === current.wind_direction_10m
    )
      return;
    wind = current.wind_speed_10m;
    direction = current.wind_direction_10m;
    const change = scene !== next;
    scene = next;
    box.dataset.scene = scene;
    rebuild();
    if (!change) return;
    const own = ++generation;
    if (next === "unknown") {
      art.replaceChildren();
      return;
    }
    const image = new Image();
    image.alt = "";
    image.decoding = "async";
    image.fetchPriority = "high";
    image.src = "./assets/" + (next === "fog" ? "overcast" : next) + ".webp";
    image
      .decode()
      .then(() => {
        if (own !== generation) return;
        const previous = art.lastElementChild;
        art.replaceChildren(...(previous ? [previous] : []), image);
        const effect = reducedMotion()
          ? null
          : image.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: 480,
              easing: "ease-out",
            });
        if (effect) effect.onfinish = () => previous?.remove();
        else previous?.remove();
      })
      .catch(() => {
        if (own === generation) art.replaceChildren();
      });
  }
  return { show };
}
