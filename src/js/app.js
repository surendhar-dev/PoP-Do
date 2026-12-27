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

// ---------- Rendering ----------
let latestRequest = 0;
async function refresh() {
  const request = ++latestRequest;
  const view = await invoke("get_view", {
    query: { date: state.selected, doneTab: state.doneTab, search: state.search },
  });
  if (request !== latestRequest) return; // a newer search is already on its way
  state.view = view;
  render();
}

function render() {
  const { view } = state;
  applyTheme(view.theme);

  const hour = new Date().getHours();
  $("#greeting").textContent =
    hour < 5 ? "Night owl?" : hour < 12 ? "Good morning!" : hour < 17 ? "Good afternoon!" : "Good evening!";
  $("#today-label").textContent = format(fromISO(state.today), { weekday: "long", day: "numeric", month: "long" });
  $("#day-heading").textContent =
    state.selected === state.today
      ? "Today"
      : format(fromISO(state.selected), { weekday: "short", day: "numeric", month: "short" });

  renderDates();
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
  const alreadyShown = new Set([...list.children].map((li) => li.dataset.id));
  list.replaceChildren(...tasks.map((task) => card(task, alreadyShown.has(String(task.id)))));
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
  open.addEventListener("click", () => openSheet(task));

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
    check.setAttribute("aria-pressed", !task.done);
    item.classList.toggle("done", !task.done);
    try {
      await invoke("set_done", { id: task.id, done: !task.done });
      setTimeout(refresh, 300); // let the tick be seen before the card moves
    } catch (error) {
      toast(String(error));
      refresh();
    }
  });
  return item;
}

// ---------- Screens ----------
function showScreen(name) {
  state.screen = name;
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  $$("[data-screen]").forEach((b) =>
    b.dataset.screen === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  centerSelectedDate();
}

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

function openSheet(task = null) {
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

  openLayer($("#sheet"));
  $(".sheet").scrollTop = 0;
}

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
