"use strict";

// The interface only draws things. Every rule and all storage live in Rust.
const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => document.querySelectorAll(selector);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props); // text goes in via textContent, never as HTML
  node.append(...children);
  return node;
}

// ---------- Dates (always the phone's local time) ----------
const toISO = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fromISO = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const format = (date, options) => date.toLocaleDateString("en", options);
const formatTime = (hhmm) => {
  if (!hhmm) return "Any time";
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

const state = {
  today: toISO(new Date()),
  selected: toISO(new Date()),
  screen: "home",
  doneTab: false,
  search: "",
  view: null,
};

// ---------- Theme and system bars ----------
function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = theme;
  $("#dark-switch").checked = dark;
  window.AndroidShell?.setDark(dark); // status and navigation bar icons
  try { localStorage.setItem("theme", theme); } catch { /* cache only */ }
}

// Called on start and again by MainActivity.kt whenever the system bars change.
window.applyInsets = () => {
  if (!window.AndroidShell) return;
  const insets = JSON.parse(window.AndroidShell.insets());
  for (const [side, value] of Object.entries(insets)) {
    document.documentElement.style.setProperty(`--safe-${side}`, `${value}px`);
  }
};

// ---------- Messages ----------
let toastTimer;
function toast(message) {
  const box = $("#toast");
  box.textContent = message;
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 2200);
}

const greeting = (hour) =>
  hour < 5 || hour >= 23 ? "Night owl?"
    : hour < 12 ? "Good morning!"
    : hour < 16 ? "Good afternoon!"
    : hour < 20 ? "Good evening!"
    : "Good night!";

// ---------- Motion ----------
const calm = matchMedia("(prefers-reduced-motion: reduce)");
// Returns null when the phone asks for reduced motion.
const animate = (node, frames, options) =>
  calm.matches ? null : node.animate(frames, { duration: 320, easing: "cubic-bezier(.22,1,.36,1)", ...options });

// ---------- Reminders (Android does the alarms; Rust decides what they are) ----------
let sentPlan = "";
async function syncReminders() {
  if (!window.AndroidShell) return;
  const plan = JSON.stringify(await invoke("get_plan"));
  if (plan === sentPlan) return;
  sentPlan = plan;
  window.AndroidShell.syncReminders(plan);
}

const SOUND_NAMES = { soft: "Soft chime", bright: "Bright bell", urgent: "Urgent alert" };

function renderSounds() {
  for (const panel of $$(".sound")) {
    const sound = state.view.sounds[panel.dataset.priority];
    panel.querySelector("small").textContent = sound.key === "custom" ? sound.name || "Your MP3" : SOUND_NAMES[sound.key];
    panel.querySelectorAll("[data-sound]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.sound === sound.key));
  }
  const loud = state.view.sounds.ring_on_silent;
  $("#loud-switch").checked = loud;
  $("#allow").hidden = !window.AndroidShell || window.AndroidShell.notificationsAllowed();

  const ringer = window.AndroidShell?.ringerState() ?? "ok";
  $("#ringer").hidden = loud || ringer === "ok";
  $("#ringer").textContent = {
    vibrate: "Your phone is on vibrate, so reminders will be silent.",
    silent: "Your phone is on silent, so reminders will be silent.",
    muted: "Notification volume is off, so reminders will be silent.",
  }[ringer] ?? "";
}

async function chooseSound(priority, sound) {
  try {
    await invoke("set_sound", { priority, sound });
  } catch (error) {
    toast(String(error));
  }
  await refresh();
}

let playing = null; // priority whose sound is being previewed

function showPlaying(priority) {
  playing = priority;
  for (const panel of $$(".sound")) {
    const on = panel.dataset.priority === priority;
    const button = panel.querySelector(".play");
    button.classList.toggle("playing", on);
    button.setAttribute("aria-label", `${on ? "Stop" : "Play"} the ${panel.dataset.priority} priority sound`);
  }
}

function play(priority, sound) {
  if (!window.AndroidShell) return;
  showPlaying(priority);
  window.AndroidShell.previewSound(sound.key, sound.uri ?? "");
}

function stopPreview() {
  if (!playing) return;
  showPlaying(null);
  window.AndroidShell?.stopPreview();
}
window.onPreviewEnded = () => showPlaying(null);

// "Done" pressed on a notification is stored by Android; Rust applies it here.
async function applyPendingDone() {
  if (!window.AndroidShell) return;
  const applied = [];
  for (const id of JSON.parse(window.AndroidShell.pendingDone())) {
    try {
      await invoke("set_done", { id, done: true });
      applied.push(id);
    } catch (error) {
      if (String(error).includes("no longer exists")) applied.push(id);
    }
  }
  if (!applied.length) return;
  window.AndroidShell.clearPendingDone(JSON.stringify(applied));
  sentPlan = ""; // Android changed its copy, so send the plan again
}
window.onNotificationDone = () => refresh();

// Called by MainActivity.kt.
window.onSoundPicked = async (priority, name, uri) => {
  const sound = { key: "custom", name, uri };
  await chooseSound(priority, sound);
  play(priority, sound);
};
window.onSoundError = (message) => toast(message);
window.onPermissionChanged = () => state.view && renderSounds();

// ---------- Rendering ----------
let latestRequest = 0;
async function refresh() {
  const request = ++latestRequest;
  await applyPendingDone();
  const view = await invoke("get_view", {
    query: { date: state.selected, doneTab: state.doneTab, search: state.search },
  });
  if (request !== latestRequest) return; // a newer search is already on its way
  state.view = view;
  render();
  await syncReminders();
}

function render() {
  const { view } = state;
  applyTheme(view.theme);

  const hour = new Date().getHours();
  $("#greeting").textContent = greeting(hour);
  $("#today-label").textContent = format(fromISO(state.today), { weekday: "long", day: "numeric", month: "long" });
  $("#day-heading").textContent =
    state.selected === state.today
      ? "Today"
      : format(fromISO(state.selected), { weekday: "short", day: "numeric", month: "short" });

  renderDates();
  renderCalendar();
  renderSounds();
  renderCards($("#day-list"), view.day, {
    title: "Nothing planned",
    text: "Tap + to add something for this day.",
  });

  $("#count-active").textContent = view.activeCount;
  $("#count-done").textContent = view.doneCount;
  $$("[data-tab]").forEach((b) => b.setAttribute("aria-pressed", (b.dataset.tab === "done") === state.doneTab));
  renderCards(
    $("#task-list"),
    view.list,
    state.search.trim()
      ? { title: "No matches", text: "Try a different word." }
      : state.doneTab
        ? { title: "Nothing done yet", text: "Finished tasks land here." }
        : { title: "All clear", text: "Tap + to create a task." },
  );

  $("#clear-done").disabled = view.doneCount === 0;
  $("#clear-hint").textContent =
    view.doneCount === 0 ? "Nothing to clear" : `${view.doneCount} finished task${view.doneCount === 1 ? "" : "s"}`;
}

let dateInView = "";
function renderDates() {
  const today = fromISO(state.today);
  const selected = fromISO(state.selected);
  let first = addDays(today, -7);
  let last = addDays(today, 30);
  if (selected < first) first = selected;
  if (selected > last) last = selected;

  const strip = $("#dates");
  const scroll = strip.scrollLeft;
  const chips = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    const iso = toISO(day);
    const chip = el(
      "button",
      { type: "button", className: "date" },
      el("small", { textContent: format(day, { weekday: "short" }) }),
      el("b", { textContent: day.getDate() }),
      el("i"),
    );
    chip.dataset.date = iso;
    chip.classList.toggle("today", iso === state.today);
    chip.classList.toggle("busy", state.view.busyDates.includes(iso));
    chip.setAttribute("aria-pressed", iso === state.selected);
    chip.setAttribute("aria-label", format(day, { weekday: "long", day: "numeric", month: "long" }));
    chips.push(chip);
  }
  strip.replaceChildren(...chips);
  strip.scrollLeft = scroll;
  centerSelectedDate();
}

// Only scrolls when the selection changed, and only once Home is visible.
function centerSelectedDate() {
  const chip = $('.date[aria-pressed="true"]');
  if (state.screen !== "home" || !chip || dateInView === state.selected) return;
  const strip = $("#dates");
  strip.scrollLeft += chip.getBoundingClientRect().left - strip.getBoundingClientRect().left
    - (strip.clientWidth - chip.offsetWidth) / 2;
  dateInView = state.selected;
}

function renderCards(list, tasks, empty) {
  if (tasks.length === 0) {
    list.replaceChildren(
      el("li", { className: "empty" },
        el("div", { className: "blob", textContent: "✓" }),
        el("strong", { textContent: empty.title }),
        el("p", { textContent: empty.text })),
    );
    return;
  }
  // Remember where each card was, so ones that move can glide to their new place.
  const before = new Map([...list.children].map((li) => [li.dataset.id, li.getBoundingClientRect().top]));
  list.replaceChildren(...tasks.map((task) => card(task, before.has(String(task.id)))));
  for (const item of list.children) {
    const moved = (before.get(item.dataset.id) ?? 0) - item.getBoundingClientRect().top;
    if (before.has(item.dataset.id) && moved) {
      animate(item, [{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: 420 });
    }
  }
}

function card(task, seen) {
  const priority = task.priority[0].toUpperCase() + task.priority.slice(1);
  const meta = el("span", { className: "meta" },
    el("span", { textContent: format(fromISO(task.dueDate), { day: "numeric", month: "short" }) }),
    el("span", { textContent: "·" }),
    el("span", { textContent: formatTime(task.dueTime) }),
    el("span", { className: `tag ${task.priority}`, textContent: priority }));
  if (!task.done && task.dueDate < state.today) {
    meta.append(el("span", { className: "tag late", textContent: "Overdue" }));
  }

  const open = el("button", { type: "button", className: "open" },
    el("span", { className: "title", textContent: task.title }), meta);
  open.addEventListener("click", () => openSheet(task, open.parentElement));

  const check = el("button", { type: "button", className: "check" }, el("span", { textContent: "✓" }));
  check.setAttribute("aria-pressed", task.done);
  check.setAttribute("aria-label", `${task.done ? "Mark as not done" : "Mark as done"}: ${task.title}`);

  const item = el("li", { className: `card c${task.color}` }, open, check);
  item.dataset.id = task.id;
  item.classList.toggle("high", task.priority === "high");
  item.classList.toggle("done", task.done);
  if (seen) item.style.animation = "none";

  check.addEventListener("click", async () => {
    check.disabled = true;
    check.classList.add("pop");
    check.setAttribute("aria-pressed", !task.done);
    item.classList.toggle("done", !task.done);
    try {
      await invoke("set_done", { id: task.id, done: !task.done });
      setTimeout(async () => {
        // On the Tasks screen the card leaves this tab, so slide it out first.
        if (item.parentElement?.id === "task-list") {
          await animate(item, [{}, { opacity: 0, transform: "translateX(40px)" }], { duration: 220, fill: "forwards" })?.finished;
        }
        refresh();
      }, 350); // let the tick be seen before the card moves
    } catch (error) {
      toast(String(error));
      refresh();
    }
  });
  return item;
}

// ---------- Screens ----------
function showScreen(name) {
  if (name !== "settings") stopPreview();
  state.screen = name;
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  $$("[data-screen]").forEach((b) =>
    b.dataset.screen === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  moveIndicator();
  centerSelectedDate();
  if (name === "settings" && state.view) renderSounds();
}

function moveIndicator() {
  const button = $('.nav [aria-current="page"]');
  const indicator = $(".indicator");
  indicator.style.width = `${button.offsetWidth}px`;
  indicator.style.transform = `translateX(${button.offsetLeft}px)`;
}
new ResizeObserver(moveIndicator).observe($(".nav"));

// ---------- Overlays ----------
// Each open overlay adds a history entry, so Android's Back button closes it.
const layers = [];
let closing = false;

function openLayer(node, onClose) {
  layers.push({ node, onClose });
  history.pushState({ depth: layers.length }, "");
  node.hidden = false;
  node.offsetHeight; // restart the CSS transition
  node.classList.add("open");
}

function closeLayers(count = 1) {
  if (closing || layers.length === 0) return;
  closing = true;
  history.go(-count);
}

window.addEventListener("popstate", (event) => {
  closing = false;
  const depth = event.state?.depth ?? 0;
  while (layers.length > depth) {
    const { node, onClose } = layers.pop();
    node.classList.remove("open");
    setTimeout(() => {
      if (!node.classList.contains("open")) node.hidden = true;
    }, 350);
    onClose?.();
  }
});

let confirmAnswer = false;
function confirmAction(title, text, okLabel) {
  $("#confirm-title").textContent = title;
  $("#confirm-text").textContent = text;
  $("#confirm-ok").textContent = okLabel;
  confirmAnswer = false;
  return new Promise((resolve) => openLayer($("#confirm"), () => resolve(confirmAnswer)));
}

// ---------- Create / edit ----------
const form = $("#form");
let editing = null;

function openSheet(task = null, source = $("#add")) {
  editing = task;
  form.reset();
  $("#form-error").textContent = "";
  $("#sheet-title").textContent = task ? "Edit task" : "Create task";
  $("#delete").hidden = !task;
  $("#save").disabled = false;

  form.elements.title.value = task?.title ?? "";
  form.elements.details.value = task?.details ?? "";
  form.elements.dueDate.value = task?.dueDate ?? (state.screen === "home" ? state.selected : state.today);
  form.elements.dueTime.value = task?.dueTime ?? "";
  form.elements.priority.value = task?.priority ?? "medium";

  const overlay = $("#sheet");
  const sheet = $(".sheet");
  stopSheetMotion(sheet);
  openLayer(overlay, () => closeSheetInto(task, source));
  sheet.scrollTop = 0;
  if (calm.matches) return;

  // The sheet itself grows out of the + button or card. It stays solid the whole
  // way, and only the form fades in, so nothing behind it can flash through.
  sheet.style.cssText = "transition: none; transform: none";
  sheet.animate([clipTo(source, sheet), fullSheet(sheet)], { duration: 360, easing: EASE });
  for (const part of sheet.children) {
    part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 40, fill: "backwards" });
  }
}

const EASE = "cubic-bezier(.22,1,.36,1)";

function stopSheetMotion(sheet) {
  sheet.getAnimations({ subtree: true }).forEach((motion) => motion.cancel());
  sheet.style.cssText = "";
}

// The part of the sheet that lies over `node`, as a clip shape in its colour.
function clipTo(node, sheet) {
  const from = node.getBoundingClientRect();
  const to = sheet.getBoundingClientRect();
  const within = (value, max) => Math.max(0, Math.min(value, max));
  const top = within(from.top - to.top, to.height - 52);
  const left = within(from.left - to.left, to.width - 52);
  const bottom = within(to.bottom - from.bottom, to.height - top - 52);
  const right = within(to.right - from.right, to.width - left - 52);
  const style = getComputedStyle(node);
  return {
    clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round ${style.borderTopLeftRadius})`,
    backgroundColor: style.backgroundColor,
  };
}

const fullSheet = (sheet) => ({
  clipPath: "inset(0px 0px 0px 0px round 32px 32px 0px 0px)",
  backgroundColor: getComputedStyle(sheet).backgroundColor,
});

// Shrink back into where it came from. Falls back to sliding down.
function closeSheetInto(task, source) {
  const sheet = $(".sheet");
  const target = task ? $(`.screen.active .card[data-id="${task.id}"]`) : source;
  stopSheetMotion(sheet);
  if (!target || calm.matches) return;
  sheet.style.cssText = "transition: none; transform: none";
  for (const part of sheet.children) {
    part.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, fill: "forwards" });
  }
  sheet.animate(
    [{ ...fullSheet(sheet), opacity: 1 }, { opacity: 1, offset: 0.65 }, { ...clipTo(target, sheet), opacity: 0 }],
    { duration: 320, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
  );
}

// ---------- Calendar ----------
const calendar = $("#calendar");
let shownMonth = fromISO(state.today);

function renderCalendar() {
  if (!state.view) return;
  const year = shownMonth.getFullYear();
  const month = shownMonth.getMonth();
  $("#cal-title").textContent = format(shownMonth, { month: "long", year: "numeric" });

  const cells = Array.from({ length: new Date(year, month, 1).getDay() }, () => el("span"));
  const last = new Date(year, month + 1, 0).getDate();
  for (let d = 1; d <= last; d++) {
    const date = new Date(year, month, d);
    const iso = toISO(date);
    const day = el("button", { type: "button", className: "day" }, el("span", { textContent: d }), el("i"));
    day.dataset.date = iso;
    day.classList.toggle("today", iso === state.today);
    day.classList.toggle("busy", state.view.busyDates.includes(iso));
    day.setAttribute("aria-pressed", iso === state.selected);
    day.setAttribute("aria-label", format(date, { weekday: "long", day: "numeric", month: "long" }));
    cells.push(day);
  }
  $("#cal-grid").replaceChildren(...cells);
}

function changeMonth(step) {
  shownMonth = new Date(shownMonth.getFullYear(), shownMonth.getMonth() + step, 1);
  renderCalendar();
  animate($("#cal-grid"), [{ opacity: 0, transform: `translateX(${step * 40}px)` }, { opacity: 1, transform: "none" }]);
}

function showMonthOfSelection() {
  shownMonth = fromISO(state.selected);
  renderCalendar();
}

$("#open-calendar").addEventListener("click", () => {
  showMonthOfSelection();
  openCalendar(0);
});
$("#cal-prev").addEventListener("click", () => changeMonth(-1));
$("#cal-next").addEventListener("click", () => changeMonth(1));
$("#cal-grid").addEventListener("click", (event) => {
  const day = event.target.closest(".day");
  if (!day) return;
  state.selected = day.dataset.date;
  closeLayers();
  refresh();
});

// One "progress" number (0 = hidden, 1 = landed) drives the card, the dimming
// and the blur together, so they can never get out of step.
const home = $("#screen-home");
const panel = $(".calendar");
const scrim = calendar.querySelector(".scrim");
const veil = calendar.querySelector(".veil");
let pull = null;
let motions = [];

const travel = () => panel.offsetHeight + panel.offsetTop + 16;
// Strongest mid-way; already gone shortly before the card lands.
const blurAt = (p) => Math.max(0, Math.min(1, p * 3, (0.9 - p) * 2.5));
const stylesAt = (p, distance) => [
  { transform: `translateY(${(p - 1) * distance}px)` },
  { opacity: p },
  { opacity: blurAt(p) },
];

function followFinger(progress) {
  stylesAt(progress, pull.distance).forEach((style, i) => Object.assign([panel, scrim, veil][i].style, style));
}

// Where the card is right now, if it is still moving.
function progressNow(resting) {
  if (!motions.length) return resting;
  const y = new DOMMatrix(getComputedStyle(panel).transform).m42;
  return Math.max(0, Math.min(1, 1 + y / travel()));
}

// Glide from one progress to another. The open/closed CSS takes over at the end.
function glide(from, to) {
  motions.forEach((motion) => motion.cancel());
  motions = [];
  [panel, scrim, veil].forEach((node) => (node.style.cssText = ""));
  if (calm.matches || from === to) return Promise.resolve();

  const distance = travel();
  const steps = Array.from({ length: 25 }, (_, i) => from + (to - from) * (1 - (1 - i / 24) ** 3));
  const duration = 180 + 160 * Math.abs(to - from);
  motions = [panel, scrim, veil].map((node, n) =>
    node.animate(steps.map((p) => stylesAt(p, distance)[n]), { duration }));
  const running = motions;
  return Promise.all(running.map((m) => m.finished))
    .then(() => { if (motions === running) motions = []; })
    .catch(() => {});
}

function openCalendar(from) {
  openLayer(calendar, () => glide(progressNow(1), 0));
  glide(from, 1);
}

home.addEventListener("touchstart", (event) => {
  const { clientX: x, clientY: y } = event.touches[0];
  const belowGreeting = y >= $("#dates").getBoundingClientRect().top - 8;
  pull = event.touches.length === 1 && home.scrollTop <= 0 && belowGreeting && layers.length === 0
    ? { x, y, dragging: false, progress: 0, speed: 0, lastY: y, lastTime: event.timeStamp }
    : null;
}, { passive: true });

home.addEventListener("touchmove", (event) => {
  if (!pull) return;
  const { clientX, clientY } = event.touches[0];
  const dx = clientX - pull.x;
  const dy = clientY - pull.y;
  pull.speed = (clientY - pull.lastY) / Math.max(1, event.timeStamp - pull.lastTime);
  pull.lastY = clientY;
  pull.lastTime = event.timeStamp;
  if (!pull.dragging) {
    if (dy <= 0 || Math.abs(dx) > dy) {
      if (Math.abs(dx) > 10 || dy < -10) pull = null; // a sideways swipe or a scroll
      return;
    }
    event.preventDefault();
    if (dy < 12) return;
    pull.dragging = true;
    showMonthOfSelection();
    calendar.hidden = false;
    pull.distance = travel();
  }
  event.preventDefault();
  pull.progress = Math.max(0, Math.min(1, (dy - 12) / pull.distance));
  followFinger(pull.progress);
}, { passive: false });

// On release the card carries on from exactly where the finger left it.
function endPull(cancelled) {
  if (pull?.dragging) {
    const { progress, speed } = pull;
    const flicked = speed > 0.4 && progress > 0.15; // a tiny twitch is not a flick
    const open = !cancelled && speed > -0.4 && (flicked || progress > 0.3);
    if (open) {
      openCalendar(progress);
    } else {
      glide(progress, 0).then(() => { if (!calendar.classList.contains("open")) calendar.hidden = true; });
    }
  }
  pull = null;
}
home.addEventListener("touchend", () => endPull(false));
home.addEventListener("touchcancel", () => endPull(true));

// Inside the calendar: swipe up to close, sideways to change month.
let swipe = null;
calendar.addEventListener("touchstart", (event) => (swipe = event.touches[0]), { passive: true });
calendar.addEventListener("touchend", (event) => {
  if (!swipe) return;
  const dx = event.changedTouches[0].clientX - swipe.clientX;
  const dy = event.changedTouches[0].clientY - swipe.clientY;
  swipe = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) changeMonth(dx < 0 ? 1 : -1);
  else if (dy < -60 && panel.scrollHeight <= panel.clientHeight) closeLayers();
});

// ---------- Sound settings ----------
for (const card of $$(".sound")) {
  const { priority } = card.dataset;
  card.querySelector(".play").addEventListener("click", () =>
    playing === priority ? stopPreview() : play(priority, state.view.sounds[priority]));
  card.querySelectorAll("[data-sound]").forEach((button) =>
    button.addEventListener("click", () => {
      const key = button.dataset.sound;
      if (key === "custom") {
        stopPreview();
        if (window.AndroidShell) window.AndroidShell.pickSound(priority);
        else toast("Choosing a file works on the phone.");
        return;
      }
      play(priority, { key });
      chooseSound(priority, { key, name: "", uri: "" });
    }));
}
$("#allow").addEventListener("click", () => window.AndroidShell.requestNotifications());
$("#loud-switch").addEventListener("change", async (event) => {
  try {
    await invoke("set_ring_on_silent", { enabled: event.target.checked });
  } catch (error) {
    toast(String(error));
  }
  await refresh();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#save").disabled = true;
  const data = Object.fromEntries(new FormData(form));
  try {
    const saved = await invoke("save_task", { input: { ...data, id: editing?.id ?? null } });
    if (!editing) state.selected = saved.dueDate;
    document.activeElement?.blur();
    closeLayers();
    toast(editing ? "Task updated" : "Task added");
    await refresh();
  } catch (error) {
    $("#form-error").textContent = String(error);
    $("#save").disabled = false;
  }
});

$("#delete").addEventListener("click", async () => {
  const task = editing;
  const ok = await confirmAction("Delete task?", `“${task.title}” will be removed for good.`, "Delete");
  if (!ok) return;
  try {
    await invoke("delete_task", { id: task.id });
    closeLayers();
    toast("Task deleted");
  } catch (error) {
    toast(String(error));
  }
  await refresh();
});

$("#clear-time").addEventListener("click", () => (form.elements.dueTime.value = ""));
$("#confirm-ok").addEventListener("click", () => {
  confirmAnswer = true;
  closeLayers();
});

// ---------- Other controls ----------
$("#add").addEventListener("click", () => openSheet());
$$("[data-screen]").forEach((b) => b.addEventListener("click", () => showScreen(b.dataset.screen)));
$$("[data-close], [data-cancel]").forEach((b) => b.addEventListener("click", () => closeLayers()));
document.addEventListener("keydown", (e) => e.key === "Escape" && closeLayers());

$("#dates").addEventListener("click", (event) => {
  const chip = event.target.closest(".date");
  if (!chip) return;
  state.selected = chip.dataset.date;
  refresh();
});

$$("[data-tab]").forEach((b) =>
  b.addEventListener("click", () => {
    state.doneTab = b.dataset.tab === "done";
    refresh();
  }));

$("#search").addEventListener("input", (event) => {
  state.search = event.target.value;
  refresh();
});

$("#dark-switch").addEventListener("change", async (event) => {
  const theme = event.target.checked ? "dark" : "light";
  applyTheme(theme); // instant; saved right after
  try {
    await invoke("set_theme", { theme });
  } catch (error) {
    toast(String(error));
  }
  await refresh();
});

$("#clear-done").addEventListener("click", async () => {
  const ok = await confirmAction("Clear completed?", "All finished tasks will be deleted.", "Clear");
  if (!ok) return;
  try {
    const count = await invoke("clear_completed");
    toast(`Cleared ${count} task${count === 1 ? "" : "s"}`);
  } catch (error) {
    toast(String(error));
  }
  await refresh();
});

// If the app stayed open past midnight, move "today" forward.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  const today = toISO(new Date());
  if (state.selected === state.today) state.selected = today;
  state.today = today;
  refresh();
});

// ---------- Start ----------
try {
  applyTheme(localStorage.getItem("theme") === "dark" ? "dark" : "light");
} catch { /* the saved theme arrives with the first refresh */ }
window.applyInsets();
refresh().catch((error) => toast(String(error)));
invoke("app_version").then((version) => ($("#version").textContent = version));
