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

function projectName() {
  return $("project").value === "__new__"
    ? $("new-project").value.trim().toLowerCase().replace(/\s+/g, "_")
    : $("project").value;
}

function updateControls() {
  const valid = PROJECT_PATTERN.test(projectName());
  $("project").disabled = busy || !projectsLoaded;
  $("new-project").disabled = busy;
  $("image-files").disabled = busy;
  $("submit-upload").disabled =
    busy || !projectsLoaded || !token || !valid || !selected.length;
  $("pairing-form").hidden = Boolean(token);
  $("new-project-controls").hidden = $("project").value !== "__new__";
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
  updateControls();
}

function totalBytes() {
  return selected.reduce((total, item) => total + item.file.size, 0);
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
    `${selected.length} images · ${(totalBytes() / 1048576).toFixed(2)} MiB`;
  updateControls();
}

function addFiles(files) {
  if (busy) return;
  const rejected = [];
  for (const file of files) {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)
        || file.size < 1 || file.size > MAX_FILE) {
      rejected.push(file.name);
      continue;
    }
    if (selected.length >= MAX_FILES || totalBytes() + file.size > MAX_TOTAL) {
      rejected.push(file.name);
      continue;
    }
    if (selected.some(item =>
      item.file.name === file.name &&
      item.file.size === file.size &&
      item.file.lastModified === file.lastModified
    )) continue;
    selected.push({file, url: URL.createObjectURL(file)});
  }
  $("view-gallery").hidden = true;
  status(rejected.length
    ? "Not added (format or upload limits): " + rejected.join(", ")
    : "Images ready for review.");
  renderSelection();
}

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

$("upload-form").addEventListener("submit", event => {
  event.preventDefault();
  const project = projectName();
  if (busy || !token || !PROJECT_PATTERN.test(project) || !selected.length) return;

  const body = new FormData();
  body.append("project", project);
  selected.forEach(item => body.append("images", item.file, item.file.name));

  busy = true;
  renderSelection();
  $("upload-progress").hidden = false;
  $("upload-progress").value = 0;
  $("view-gallery").hidden = true;
  status("Uploading original images…");

  const request = new XMLHttpRequest();
  request.open("POST", API + "/assets/images");
  request.timeout = 240000;
  request.setRequestHeader("Authorization", `Bearer ${token}`);

  request.upload.onprogress = event => {
    if (event.lengthComputable) {
      $("upload-progress").value = 100 * event.loaded / event.total;
    }
  };

  request.upload.onload = () => {
    $("upload-progress").removeAttribute("value");
    status("Validating images and committing the batch to GitHub…");
  };

  function finish() {
    busy = false;
    $("upload-progress").hidden = true;
    renderSelection();
  }

  request.onload = async () => {
    let result;
    try {
      result = JSON.parse(request.responseText);
    } catch {
      result = {};
    }

    if (request.status === 401) {
      token = null;
      localStorage.removeItem(DEVICE_KEY);
      status("Device pairing expired. Pair again and retry.");
      finish();
      return;
    }

    if (request.status < 200 || request.status >= 300 ||
        !Array.isArray(result.assets) ||
        result.assets.length !== selected.length) {
      status(typeof result.detail === "string"
        ? result.detail
        : "Upload could not be confirmed. Retry safely; duplicate images are not recreated.");
      finish();
      return;
    }

    const created = result.assets.filter(asset => asset.created).length;
    const existing = result.assets.length - created;
    selected.forEach(item => URL.revokeObjectURL(item.url));
    selected = [];
    status(`Saved to ${project}: ${created} new, ${existing} already present.`);
    $("view-gallery").hidden = false;
    finish();
    try {
      await loadProjects(project);
    } catch {
      status(`Images saved to ${project}. Project refresh failed.`);
    }
  };

  request.onerror = request.ontimeout = () => {
    status("Upload result unknown. Retry safely; existing image hashes prevent duplication.");
    finish();
  };

  request.send(body);
});

updateControls();
loadProjects().catch(error => status(error.message));
