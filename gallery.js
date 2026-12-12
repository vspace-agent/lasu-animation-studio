(() => {

"use strict";

const BASE = "https://raw.githubusercontent.com/asopozala-prog/mushroom-lasu-visual-library/main/";
const categorySelect = document.querySelector("#gallery-category");
const projectSelect = document.querySelector("#gallery-project");
const grid = document.querySelector("#gallery-grid");
const status = document.querySelector("#gallery-status");
const more = document.querySelector("#gallery-more");
const PAGE_SIZE = 24;
const LABELS = {
  "animations/gifs": "GIF Animations",
  "animations/mp4": "MP4 Animations",
  "images/covers": "Cover Images",
  "images/sprite_sheets": "Sprite Sheets",
  "images/Lasu_images": "Lasu Images"
};

let assets = [];
let visible = [];
let rendered = 0;
let publishedAt = "";
const deviceToken = localStorage.getItem("lasu-device-token");
const moveAPI = "https://lasu-animation-ne47r3hq3a-uc.a.run.app/assets/move";
const moveTools = document.querySelector("#gallery-move-tools");
const moveDestination = document.querySelector("#gallery-move-destination");
const moveButton = document.querySelector("#gallery-move-selected");
const selectAll = document.querySelector("#gallery-select-all");
const clearSelection = document.querySelector("#gallery-clear-selection");
const moveStatus = document.querySelector("#gallery-move-status");
const selected = new Set();
let moving = false;
moveTools.hidden = !deviceToken;

function movable(asset) {
  if (!deviceToken) return false;
  const parts = asset.path.split("/");
  if (parts.length !== 4) return false;
  const [family, category, project, filename] = parts;
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(project)) return false;
  const identity = filename.split(".");
  if (identity.length !== 2 || !/^[a-f0-9]{64}$/.test(identity[0])) return false;
  const formats = {
    "images/Lasu_images": ["png", "jpg"],
    "images/sprite_sheets": ["png", "jpg"],
    "images/covers": ["png", "jpg"],
    "animations/gifs": ["gif"],
    "animations/mp4": ["mp4"]
  };
  return (formats[family + "/" + category] || []).includes(identity[1]);
}

function selectedAssets() {
  return assets.filter(asset => selected.has(asset.path));
}

function eligibleVisible() {
  const source = projectOf(selectedAssets()[0] || {path: ""});
  return visible.slice(0, rendered).filter(asset =>
    movable(asset) && (!selected.size || projectOf(asset) === source)
  );
}

function updateMoveSelection() {
  if (!deviceToken) return;
  const source = selectedAssets()[0];
  const projects = assets.map(projectOf).filter(project =>
    /^[a-z0-9][a-z0-9_-]{0,79}$/.test(project) &&
    (!source || project !== projectOf(source))
  );
  options(moveDestination, projects, "Choose destination", readable);
  moveDestination.disabled = moving || !selected.size;
  moveButton.disabled = moving || !selected.size || !moveDestination.value;
  moveButton.textContent = `Move Selected (${selected.size})`;
  clearSelection.disabled = moving || !selected.size;
  selectAll.disabled = moving || selected.size >= 100 ||
    !eligibleVisible().some(asset => !selected.has(asset.path));
  for (const input of grid.querySelectorAll(".gallery-move-checkbox")) {
    input.checked = selected.has(input.dataset.path);
    input.disabled = moving || (!input.checked && (
      selected.size >= 100 ||
      (source && input.dataset.project !== projectOf(source))
    ));
  }
}

selectAll.addEventListener("click", () => {
  const candidates = eligibleVisible();
  const source = projectOf(selectedAssets()[0] || candidates[0] || {path: ""});
  for (const asset of candidates) {
    if (selected.size >= 100) break;
    if (projectOf(asset) === source) selected.add(asset.path);
  }
  updateMoveSelection();
});

clearSelection.addEventListener("click", () => {
  selected.clear();
  updateMoveSelection();
});
moveDestination.addEventListener("change", updateMoveSelection);

moveButton.addEventListener("click", async () => {
  const files = selectedAssets();
  const destination = moveDestination.value;
  if (moving || !files.length || !destination) return;
  const source = projectOf(files[0]);
  if (source === destination || files.some(asset => projectOf(asset) !== source)) return;
  if (!window.confirm(`Move ${files.length} file(s) from "${source}" to "${destination}"?`)) return;
  moving = true;
  updateMoveSelection();
  moveStatus.textContent = "Moving selected files…";
  try {
    const response = await fetch(moveAPI, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        source_project: source,
        destination_project: destination,
        paths: files.map(asset => asset.path)
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(
      typeof result.detail === "string" ? result.detail : "Move failed."
    );
    if (!Array.isArray(result.moved)) throw new Error("Unexpected move response.");
    const movedPaths = new Set(result.moved.map(item => item.from));
    const destinations = new Map(assets.map(asset => [asset.path, asset]));
    for (const item of result.moved) {
      const original = destinations.get(item.from);
      if (original) {
        destinations.set(item.to, {
          ...(destinations.get(item.to) || original),
          path: item.to,
          workspace_archived: false
        });
      }
    }
    assets = [...destinations.values()].filter(asset => !movedPaths.has(asset.path));
    selected.clear();
    options(projectSelect, assets.filter(asset =>
      !categorySelect.value || asset.category === categorySelect.value
    ).map(projectOf), "All projects", readable);
    closeProjectResults();
    filter();
    moveStatus.textContent = `Moved ${result.moved.length} file(s) to ${readable(destination)}.`;
  } catch (error) {
    moveStatus.textContent = `${error.message} Reload the library before retrying.`;
  } finally {
    moving = false;
    updateMoveSelection();
  }
});

function assetURL(asset) {
  return BASE + asset.path.split("/").map(encodeURIComponent).join("/");
}

function projectOf(asset) {
  const parts = asset.path.split("/");
  return parts.length > 3 ? parts[2] : "General";
}

function readable(value) {
  return value.replace(/_/g, " ");
}

function validAsset(asset) {
  if (!asset || typeof asset.path !== "string") return false;
  const parts = asset.path.split("/");
  return parts.length >= 3 &&
    ["images", "animations"].includes(parts[0]) &&
    parts.every(p => p && !p.startsWith(".") && !p.includes("\\")) &&
    asset.category === parts.slice(0, 2).join("/") &&
    asset.filename === parts[parts.length - 1] &&
    /\.(png|jpe?g|webp|gif|mp4|webm|avif)$/i.test(asset.path) &&
    Number.isSafeInteger(asset.bytes) && asset.bytes >= 0;
}

function options(select, values, allLabel, label) {
  const selected = select.value;
  select.replaceChildren(new Option(allLabel, ""));
  for (const value of [...new Set(values)].sort()) {
    select.add(new Option(label(value), value));
  }
  if ([...select.options].some(o => o.value === selected)) {
    select.value = selected;
  }
}

async function download(asset, button) {
  button.disabled = true;
  button.textContent = "Downloading…";
  try {
    const response = await fetch(assetURL(asset));
    if (!response.ok) throw new Error("Download failed");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = asset.filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    button.textContent = "Download original";
  } catch {
    button.textContent = "Retry download";
  } finally {
    button.disabled = false;
  }
}

function card(asset) {
  const article = document.createElement("article");
  article.className = "public-gallery-card";
  const video = /\.(mp4|webm)$/i.test(asset.path);
  const media = document.createElement(video ? "video" : "img");
  if (video) {
    media.controls = true;
    media.preload = "none";
    media.playsInline = true;
  } else {
    media.loading = "lazy";
    media.decoding = "async";
    media.alt = (LABELS[asset.category] || readable(asset.category)) +
      " · " + readable(projectOf(asset));
  }
  media.src = assetURL(asset);

  const details = document.createElement("div");
  details.className = "public-gallery-details";
  const title = document.createElement("p");
  title.textContent = readable(projectOf(asset));
  const meta = document.createElement("small");
  meta.textContent = (LABELS[asset.category] || readable(asset.category)) +
    " · " + (asset.bytes / 1048576).toFixed(2) + " MB";
  const filename = document.createElement("small");
  filename.textContent = asset.filename.length > 28
    ? asset.filename.slice(0, 16) + "…" + asset.filename.split(".").pop()
    : asset.filename;
  filename.title = asset.filename;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Download original";
  button.addEventListener("click", () => download(asset, button));
  if (movable(asset)) {
    const label = document.createElement("label");
    label.className = "gallery-selection-label";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "gallery-move-checkbox";
    input.dataset.path = asset.path;
    input.dataset.project = projectOf(asset);
    input.addEventListener("change", () => {
      if (input.checked) selected.add(asset.path);
      else selected.delete(asset.path);
      updateMoveSelection();
    });
    input.setAttribute("aria-label", "Select for move");
    label.append(input);
    details.append(label);
  }
  details.append(title, meta, filename, button);
  article.append(media, details);
  return article;
}

function renderNext() {
  const batch = visible.slice(rendered, rendered + PAGE_SIZE);
  const fragment = document.createDocumentFragment();
  for (const asset of batch) fragment.append(card(asset));
  grid.append(fragment);
  rendered += batch.length;
  more.hidden = rendered >= visible.length;
  updateMoveSelection();
  status.textContent = `${rendered} of ${visible.length} assets` +
    (publishedAt ? ` · Updated ${publishedAt}` : "");
}

function filter() {
  selected.clear();
  visible = assets.filter(a =>
    (!categorySelect.value || a.category === categorySelect.value) &&
    (!projectSelect.value || projectOf(a) === projectSelect.value)
  );
  rendered = 0;
  grid.replaceChildren();
  renderNext();
}


const projectPicker = document.querySelector("#gallery-project-picker");
const projectSearch = document.querySelector("#gallery-project-search");
const projectResults = document.querySelector("#gallery-project-results");
let projectMatches = [];
let activeProjectIndex = -1;

function closeProjectResults() {
  projectResults.hidden = true;
  projectSearch.setAttribute("aria-expanded", "false");
  projectSearch.removeAttribute("aria-activedescendant");
  activeProjectIndex = -1;
  projectSearch.value = projectSelect.value
    ? projectSelect.options[projectSelect.selectedIndex].text : "";
}

function highlightProject(index) {
  activeProjectIndex = index;
  const rows = [...projectResults.querySelectorAll('[role="option"]')];
  rows.forEach((row, i) => row.classList.toggle("theme-active", i === index));
  if (rows[index]) {
    projectSearch.setAttribute("aria-activedescendant", rows[index].id);
    rows[index].scrollIntoView({block: "nearest"});
  } else {
    projectSearch.removeAttribute("aria-activedescendant");
  }
}

function chooseProject(item) {
  projectSelect.value = item.value;
  projectSelect.dispatchEvent(new Event("change", {bubbles: true}));
  closeProjectResults();
}

function showProjectResults(query = "") {
  if (projectSearch.disabled) return;
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  projectMatches = [...projectSelect.options].filter(option =>
    !option.value || words.every(word => option.text.toLowerCase().includes(word)));
  projectResults.replaceChildren();
  projectMatches.forEach((item, index) => {
    const row = document.createElement("div");
    row.id = `gallery-project-option-${index}`;
    row.className = "theme-option";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(item.value === projectSelect.value));
    row.textContent = item.text;
    row.addEventListener("mousedown", event => event.preventDefault());
    row.addEventListener("click", () => chooseProject(item));
    projectResults.append(row);
  });
  if (!projectMatches.some(item => item.value)) {
    const empty = document.createElement("div");
    empty.className = "theme-empty";
    empty.textContent = "No matching projects";
    projectResults.append(empty);
  }
  projectResults.hidden = false;
  projectSearch.setAttribute("aria-expanded", "true");
  highlightProject(-1);
}

projectSearch.addEventListener("focus", () => {
  projectSearch.select();
  showProjectResults();
});
projectSearch.addEventListener("click", () => {
  if (projectResults.hidden) showProjectResults();
});
projectSearch.addEventListener("input", () => {
  if (!projectSearch.value && projectSelect.value) {
    projectSelect.value = "";
    projectSelect.dispatchEvent(new Event("change", {bubbles: true}));
  }
  showProjectResults(projectSearch.value);
});
projectSearch.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape" || event.key === "Tab") {
    if (event.key === "Escape") event.preventDefault();
    closeProjectResults();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (projectResults.hidden) showProjectResults();
    const count = projectMatches.length;
    if (!count) return;
    const direction = event.key === "ArrowDown" ? 1 : -1;
    highlightProject(activeProjectIndex < 0
      ? (direction === 1 ? 0 : count - 1)
      : (activeProjectIndex + direction + count) % count);
  } else if (event.key === "Enter" && !projectResults.hidden) {
    event.preventDefault();
    const matchingProjects = projectMatches.filter(item => item.value);
    const item = projectMatches[activeProjectIndex] ||
      (matchingProjects.length === 1 ? matchingProjects[0] : null);
    if (item) chooseProject(item);
  }
});
document.addEventListener("pointerdown", event => {
  if (!projectPicker.contains(event.target)) closeProjectResults();
});
projectPicker.addEventListener("focusout", event => {
  if (!projectPicker.contains(event.relatedTarget) &&
      !projectResults.matches(":hover")) closeProjectResults();
});

categorySelect.addEventListener("change", () => {
  options(projectSelect, assets.filter(a =>
    !categorySelect.value || a.category === categorySelect.value
  ).map(projectOf), "All projects", readable);
  closeProjectResults();
  filter();
});
projectSelect.addEventListener("change", filter);
more.addEventListener("click", renderNext);

async function initialize() {
  try {
    const response = await fetch(BASE + "catalog.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Catalog unavailable");
    const catalog = await response.json();
    if (catalog.schema_version !== 1 || !Array.isArray(catalog.assets)) {
      throw new Error("Invalid catalog");
    }
    assets = catalog.assets.filter(asset =>
      validAsset(asset) && asset.workspace_archived !== true
    ).sort((a, b) =>
      String(b.updated || "").localeCompare(String(a.updated || "")) ||
      a.path.localeCompare(b.path)
    );
    publishedAt = catalog.published_at
      ? new Date(catalog.published_at).toLocaleDateString() : "";
    options(categorySelect, assets.map(a => a.category), "All categories",
      c => LABELS[c] || readable(c));
    const gifCategory = [...categorySelect.options].find(option =>
      /(?:^|\/)gif$/i.test(option.value) ||
      /\bgif\b/i.test(option.textContent)
    );
    if (gifCategory) categorySelect.value = gifCategory.value;

    options(projectSelect, assets.filter(asset =>
      !categorySelect.value || asset.category === categorySelect.value
    ).map(projectOf), "All projects", readable);
    projectSearch.disabled = false;
    closeProjectResults();
    filter();
  } catch (error) {
    status.textContent = "Gallery unavailable. Please reload to try again.";
    console.error(error);
  }
}

initialize();

})();
