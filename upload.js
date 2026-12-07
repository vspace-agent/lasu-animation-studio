"use strict";

const API = "https://lasu-animation-ne47r3hq3a-uc.a.run.app";
const BASE = "https://raw.githubusercontent.com/asopozala-prog/mushroom-lasu-visual-library/main/";
const DEVICE_KEY = "lasu-device-token";
const $ = id => document.getElementById(id);
const MAX_FILES = 20;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_TOTAL = 25 * 1024 * 1024;
const PROJECT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/;

let token = localStorage.getItem(DEVICE_KEY);
let selected = [];
let busy = false;
let projectsLoaded = false;

function status(message) {
  $("upload-status").textContent = message;
}

function normalizeProjectName(value) {
  return value.trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[^a-z0-9]+|[_-]+$/g, "")
    .slice(0, 80);
}

function projectName() {
  return $("project").value === "__new__"
    ? normalizeProjectName($("new-project").value)
    : $("project").value;
}

function updateControls() {
  const name = projectName();
  const valid = PROJECT_PATTERN.test(name);
  const isNew = $("project").value === "__new__";

  $("project").disabled = busy || !projectsLoaded;
  $("project-search").disabled = busy || !projectsLoaded;
  if (busy) closeProjectResults();
  $("new-project").disabled = busy;
  $("image-files").disabled = busy;

  $("pairing-form").hidden = Boolean(token);
  $("new-project-controls").hidden = !isNew;

  $("project-name-preview").textContent = isNew
    ? valid
      ? `Project identifier: ${name}`
      : "Enter a project name containing at least one letter or number."
    : "";

  const reason = busy
    ? "Upload in progress."
    : !projectsLoaded
      ? "Waiting for the project list."
      : !token
        ? "Pair this device before uploading."
        : !valid
          ? "Choose an existing project or enter a new project name."
          : !selected.length
            ? "Select files to upload."
            : "";

  $("submit-upload").disabled = Boolean(reason);
  $("upload-readiness").textContent = reason;
  $("upload-readiness").hidden = !reason;
}

async function loadProjects(preferred = "") {
  const response = await fetch(BASE + "catalog.json", {cache: "no-cache"});
  if (!response.ok) throw new Error("Cannot read the GitHub catalog.");
  const catalog = await response.json();
  if (catalog.schema_version !== 1 || !Array.isArray(catalog.assets)) {
    throw new Error("Unexpected catalog format.");
  }
  const projects = new Set();
  for (const asset of catalog.assets) {
    if (typeof asset.path !== "string") continue;
    const parts = asset.path.split("/");
    if (parts.length === 4 && PROJECT_PATTERN.test(parts[2])) {
      projects.add(parts[2]);
    }
  }
  const select = $("project");
  select.replaceChildren(new Option("Choose a project", ""));
  for (const name of [...projects].sort()) select.add(new Option(name, name));
  select.add(new Option("+ New Project", "__new__"));
  if (projects.has(preferred)) select.value = preferred;
  projectsLoaded = true;
  closeProjectResults();
  updateControls();
}

function totalBytes() {
  return selected.reduce((total, item) => total + item.file.size, 0);
}

function splitBatches(items) {
  const batches = [];
  let batch = [];
  let bytes = 0;

  for (const item of items) {
    if (item.file.size < 1 || item.file.size > MAX_FILE) {
      throw new Error("An image exceeds the individual file limit.");
    }
    if (batch.length && (
      batch.length >= MAX_FILES ||
      bytes + item.file.size > MAX_TOTAL
    )) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += item.file.size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function renderSelection() {
  const grid = $("preview-grid");
  grid.replaceChildren();
  selected.forEach((item, index) => {
    const card = document.createElement("article");
    const image = document.createElement("img");
    image.src = item.url;
    image.alt = item.file.name;
    const label = document.createElement("p");
    label.textContent = item.file.name;
    const size = document.createElement("small");
    size.textContent = (item.file.size / 1048576).toFixed(2) + " MiB";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.disabled = busy;
    remove.addEventListener("click", () => {
      if (busy) return;
      URL.revokeObjectURL(item.url);
      selected.splice(index, 1);
      renderSelection();
    });
    card.append(image, label, size, remove);
    grid.append(card);
  });
  $("selection-summary").textContent =
    `${selected.length} files · ${(totalBytes() / 1048576).toFixed(2)} MiB · ${splitBatches(selected).length} automatic batches`;
  updateControls();
}

function addFiles(files) {
  if (busy) return;
  $("upload-progress").hidden = true;
  $("upload-progress").value = 0;
  const rejected = [];
  for (const file of files) {
    if (!/\.(png|jpe?g|webp|gif)$/i.test(file.name)
        || file.size < 1 || file.size > MAX_FILE) {
      rejected.push(file.name);
      continue;
    }
    selected.push({file, url: URL.createObjectURL(file)});
  }
  $("view-gallery").hidden = true;
  status(rejected.length
    ? `Not added: ${rejected.length} unsupported or oversized files. Each file must be PNG, JPEG, WebP or GIF and at most 10 MiB.`
    : "Images and GIFs ready for review.");
  renderSelection();
}


const projectPicker = $("project-picker");
const projectSearch = $("project-search");
const projectResults = $("project-results");
const projectSearchStatus = $("project-search-status");
let projectMatches = [];
let activeProjectIndex = -1;

function projectOptions() {
  return Array.from($("project").options).filter(option => option.value);
}

function closeProjectResults() {
  projectResults.hidden = true;
  projectSearch.setAttribute("aria-expanded", "false");
  projectSearch.removeAttribute("aria-activedescendant");
  activeProjectIndex = -1;
  const select = $("project");
  projectSearch.value = select.value
    ? select.options[select.selectedIndex].text : "";
  projectSearchStatus.textContent = projectsLoaded
    ? `${projectOptions().filter(option => option.value !== "__new__").length} projects`
    : "";
}

function highlightProject(index) {
  activeProjectIndex = index;
  const options = [...projectResults.querySelectorAll('[role="option"]')];
  options.forEach((option, i) =>
    option.classList.toggle("theme-active", i === index));
  if (options[index]) {
    projectSearch.setAttribute("aria-activedescendant", options[index].id);
    options[index].scrollIntoView({block: "nearest"});
  } else {
    projectSearch.removeAttribute("aria-activedescendant");
  }
}

function selectUploadProject(item) {
  if (busy || !projectsLoaded) return;
  $("project").value = item.value;
  $("project").dispatchEvent(new Event("change", {bubbles: true}));
  closeProjectResults();
  if (item.value === "__new__") $("new-project").focus();
}

function showProjectResults(query = "") {
  if (busy || !projectsLoaded) return;
  const keywords = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const options = projectOptions();
  const existing = options.filter(option => option.value !== "__new__");
  projectMatches = existing.filter(option =>
    keywords.every(word => option.text.toLowerCase().includes(word)));
  const count = projectMatches.length;
  const create = options.find(option => option.value === "__new__");
  if (create) projectMatches.push(create);
  projectResults.replaceChildren();
  projectMatches.forEach((item, index) => {
    const option = document.createElement("div");
    option.id = `upload-project-option-${index}`;
    option.className = "theme-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(item.value === $("project").value));
    option.textContent = item.text;
    option.addEventListener("mousedown", event => event.preventDefault());
    option.addEventListener("click", () => selectUploadProject(item));
    projectResults.append(option);
  });
  projectResults.hidden = false;
  projectSearch.setAttribute("aria-expanded", "true");
  projectSearchStatus.textContent = `${count} of ${existing.length} projects`;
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
  $("project").value = "";
  updateControls();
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
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (projectResults.hidden) return;
    const item = projectMatches[activeProjectIndex] ||
      (projectMatches.length === 1 ? projectMatches[0] : null);
    if (item) selectUploadProject(item);
  }
});
document.addEventListener("pointerdown", event => {
  if (!projectPicker.contains(event.target)) closeProjectResults();
});
projectPicker.addEventListener("focusout", event => {
  if (!projectPicker.contains(event.relatedTarget) &&
      !projectResults.matches(":hover")) closeProjectResults();
});

$("project").addEventListener("change", updateControls);

$("new-project").addEventListener("input", updateControls);
$("image-files").addEventListener("change", event => {
  addFiles(event.target.files);
  event.target.value = "";
});

for (const name of ["dragover", "drop"]) {
  $("drop-zone").addEventListener(name, event => {
    event.preventDefault();
    if (name === "drop") addFiles(event.dataTransfer.files);
  });
}

$("pairing-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  const code = $("pairing-code").value.trim().toUpperCase();
  if (!/^[A-Z2-9]{8}$/.test(code)) {
    status("Enter the eight-character pairing code.");
    return;
  }
  button.disabled = true;
  try {
    const body = new FormData();
    body.append("code", code);
    const response = await fetch(API + "/pair", {method: "POST", body});
    if (!response.ok) throw new Error("Pairing failed. Check your code.");
    const result = await response.json();
    if (!result.device_token) throw new Error("No device token received.");
    token = result.device_token;
    localStorage.setItem(DEVICE_KEY, token);
    $("pairing-code").value = "";
    status("Device paired. Ready to upload.");
  } catch (error) {
    status(error.message);
  } finally {
    button.disabled = false;
    updateControls();
  }
});

function uploadBatch(project, batch, onProgress, onCommit) {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("project", project);
    batch.forEach(item => body.append("images", item.file, item.file.name));

    const request = new XMLHttpRequest();
    request.open("POST", API + "/assets/images");
    request.timeout = 240000;
    request.setRequestHeader("Authorization", `Bearer ${token}`);

    request.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };

    request.upload.onload = onCommit;

    request.onload = () => {
      let result;
      try {
        result = JSON.parse(request.responseText);
      } catch {
        result = {};
      }

      if (request.status === 401) {
        token = null;
        localStorage.removeItem(DEVICE_KEY);
        reject(new Error("Device pairing expired. Pair again and retry."));
        return;
      }

      if (request.status < 200 || request.status >= 300 ||
          !Array.isArray(result.assets) ||
          result.assets.length !== batch.length) {
        reject(new Error(typeof result.detail === "string"
          ? result.detail
          : "Batch could not be confirmed. Retry safely; duplicate files are not recreated."));
        return;
      }

      resolve(result.assets);
    };

    request.onerror = request.ontimeout = request.onabort = () => {
      reject(new Error("Batch result unknown. Retry safely; existing asset hashes prevent duplication."));
    };

    request.send(body);
  });
}

$("upload-form").addEventListener("submit", async event => {
  event.preventDefault();
  const project = projectName();
  if (busy || !token || !PROJECT_PATTERN.test(project) || !selected.length) return;

  const batches = splitBatches(selected);
  const total = totalBytes();
  const count = selected.length;

  let completedBytes = 0;
  let completed = 0;
  let created = 0;
  let existing = 0;

  busy = true;
  renderSelection();

  const progress = $("upload-progress");
  progress.hidden = false;
  progress.value = 0;
  $("view-gallery").hidden = true;

  try {
    for (let index = 0; index < batches.length; index++) {
      const batch = batches[index];
      const bytes = batch.reduce((sum, item) => sum + item.file.size, 0);
      const label = `Batch ${index + 1}/${batches.length} · ${completed}/${count} files saved`;

      status(`${label} · Uploading…`);

      const assets = await uploadBatch(
        project,
        batch,
        fraction => {
          progress.value = Math.min(
            99, 100 * (completedBytes + bytes * Math.min(fraction, 1)) / total
          );
        },
        () => {
          status(`${label} · Validating and saving to GitHub…`);
        }
      );

      const newCount = assets.filter(asset => asset.created).length;
      created += newCount;
      existing += assets.length - newCount;
      completed += batch.length;
      completedBytes += bytes;

      const confirmed = new Set(batch);
      batch.forEach(item => URL.revokeObjectURL(item.url));
      selected = selected.filter(item => !confirmed.has(item));

      progress.value = 100 * completedBytes / total;
      renderSelection();
    }

    progress.value = 100;
    status(`Saved all ${count} files to ${project}: ${created} new, ${existing} already present.`);
    $("view-gallery").hidden = false;

    try {
      await loadProjects(project);
      if ($("project").value !== project) {
        $("project").value = "__new__";
        $("new-project").value = project;
        closeProjectResults();
      }
    } catch {
      status(`All ${count} files saved to ${project}. Project refresh failed.`);
    }
  } catch (error) {
    progress.value = 100 * completedBytes / total;
    $("view-gallery").hidden = completed === 0;
    status(`${completed}/${count} files confirmed saved. ${selected.length} remain selected. ${error.message}`);
  } finally {
    busy = false;
    renderSelection();
  }
});

updateControls();
loadProjects().catch(error => status(error.message));
