console.log("🔥 VERSION CLEAN COORDINATE MAIN JS");

import * as THREE from "https://esm.sh/three@0.160.0";
import { GLTFLoader } from "https://esm.sh/three@0.160.0/examples/jsm/loaders/GLTFLoader";
import { OrbitControls } from "https://esm.sh/three@0.160.0/examples/jsm/controls/OrbitControls";

// =========================
// CONFIG / CONSTANTS
// =========================
const BASE_URL = "";
const ENABLE_FLOOR5_HELPER = false;
const ENABLE_TAG_DEBUG_LABELS_DEFAULT = true;
const DEBUG_MODE = false;

const MIN_FLOOR = 1;
const MAX_FLOOR = 6;

const TAG_LABEL_Y_OFFSET = 1.8;
const TAG_LABEL_SCALE = 2.2;

const TAG_VISUAL_OFFSET_Y = 0.6;
const GATEWAY_VISUAL_OFFSET_Y = 0.0;

const TAG_STALE_MS = 5000;
const TAG_BASE_LERP_ALPHA = 0.08;
const TAG_MAX_LERP_ALPHA = 0.30;
const FRONTEND_MAX_JUMP = 20.0;

const FLOOR_CLICK_HELPER_Y = {
  5: 142.0,
};

const CONFIG = {
  LINK_SELECTED_COLOR: 0x33ccff,
  LINK_RELATED_COLOR: 0xffff66,
  LINK_SELECTED_OPACITY: 0.95,
  LINK_RELATED_OPACITY: 0.65,
  BEACON_MAX_AGE_MS: 30000,
};

const TAG_HISTORY_MAX_POINTS = 80;
const TAG_HISTORY_MIN_DISTANCE = 0.25;

const TAG_TRAIL_COLOR = 0x00ffff;
const TAG_TRAIL_OPACITY = 0.6;

const HEATMAP_CELL_SIZE = 1.0;
const HEATMAP_MIN_DISTANCE = 0.35;
const HEATMAP_MAX_POINTS = 5000;

const HEATMAP_MIN_SCALE = 0.25;
const HEATMAP_MAX_SCALE = 1.10;

const HEATMAP_FADE_MS = 60000;          
const HEATMAP_MIN_OPACITY = 0.05;       
const HEATMAP_BASE_OPACITY = 0.45;      
const HEATMAP_SHRINK_ON_FADE = true;  

let showHeatmap = true;

let showTagTrails = true;

// =========================
// GLOBAL STATE
// =========================
let currentFloor = 2;
let showAllFloors = false;
let placingGatewayMode = false;
let showTagDebugLabels = ENABLE_TAG_DEBUG_LABELS_DEFAULT;
let selectedTagMac = null;

let clickableMeshes = [];
let modelRoot = null;

// =========================
// UI ELEMENTS
// =========================
const viewerEl = document.getElementById("viewer");
const floorSelectorEl = document.getElementById("floorSelector");
const connectionStatusEl = document.getElementById("connectionStatus");
const toggleAllFloorsBtnEl = document.getElementById("toggleAllFloorsBtn");
const viewerLoadingEl = document.getElementById("viewerLoading");

const statFloorEl = document.getElementById("statFloor");
const statTagsEl = document.getElementById("statTags");
const statGatewaysEl = document.getElementById("statGateways");

const tagMacEl = document.getElementById("tagMac");
const tagFloorEl = document.getElementById("tagFloor");
const tagXEl = document.getElementById("tagX");
const tagYEl = document.getElementById("tagY");
const tagZEl = document.getElementById("tagZ");
const tagStateEl = document.getElementById("tagState");
const tagConfidenceEl = document.getElementById("tagConfidence");
const tagAccuracyEl = document.getElementById("tagAccuracy");
const tagGatewayCountEl = document.getElementById("tagGatewayCount");
const tagDetectedFloorEl = document.getElementById("tagDetectedFloor");
const tagHeldEl = document.getElementById("tagHeld");
const tagGeometryScoreEl = document.getElementById("tagGeometryScore");
const tagRawXEl = document.getElementById("tagRawX");
const tagRawZEl = document.getElementById("tagRawZ");
const tagPrevXEl = document.getElementById("tagPrevX");
const tagPrevZEl = document.getElementById("tagPrevZ");
const tagLastUpdateAgeEl = document.getElementById("tagLastUpdateAge");

const selectedGatewayDebugListEl = document.getElementById("selectedGatewayDebugList");
const selectedGatewayDebugCountEl = document.getElementById("selectedGatewayDebugCount");
const selectedGatewayMiniTableEl = document.getElementById("selectedGatewayMiniTable");

const rawBeaconDiagnosticsListEl = document.getElementById("rawBeaconDiagnosticsList");
const rawBeaconCountEl = document.getElementById("rawBeaconCount");

const compareModeListEl = document.getElementById("compareModeList");
const compareModeCountEl = document.getElementById("compareModeCount");

const toggleTrailsBtnEl = document.getElementById("toggleTrailsBtn");
const toggleHeatmapBtnEl = document.getElementById("toggleHeatmapBtn");
const clearHeatmapBtnEl = document.getElementById("clearHeatmapBtn");

const historySamplesEl = document.getElementById("historySamples");
const historyTrailPointsEl = document.getElementById("historyTrailPoints");
const historyDistanceEl = document.getElementById("historyDistance");
const historyFirstSeenEl = document.getElementById("historyFirstSeen");
const historyLastSeenEl = document.getElementById("historyLastSeen");
const historyHeatHitsEl = document.getElementById("historyHeatHits");
const historyAvgAccuracyEl = document.getElementById("historyAvgAccuracy");

// =========================
// HELPERS
// =========================
function debugLog(...args) {
  if (DEBUG_MODE) console.log(...args);
}

function normalizeMac(value) {
  if (value == null) return "";
  return String(value).toUpperCase().replace(/[^0-9A-F]/g, "");
}

function prettyMac(value) {
  const mac = normalizeMac(value);
  return mac.match(/.{1,2}/g)?.join(":") ?? mac;
}

function formatAgeSeconds(ts) {
  if (!ts) return "-";
  const ageMs = Date.now() - ts;
  const sec = Math.max(0, Math.floor(ageMs / 1000));
  return `${sec}s ago`;
}

function formatDateTime(ts) {
  if (!ts) return "-";

  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");

  return `${hh}:${mm}:${ss}`;
}

function sceneDbToLocalPoint(dbX, dbY, dbZ) {
  return new THREE.Vector3(Number(dbX), Number(dbY), Number(dbZ));
}

function localPointToSceneDb(localPoint) {
  return {
    x: Number(localPoint.x.toFixed(3)),
    y: Number(localPoint.y.toFixed(3)),
    z: Number(localPoint.z.toFixed(3)),
  };
}

function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

// =========================
// DATA STRUCTURES
// =========================
const tagMarkers = new Map();
const beaconGatewayTagMap = new Map();

const tagHistoryMap = new Map();
const tagTrailMap = new Map();

const heatmapCellMap = new Map();
const heatmapMeshMap = new Map();
const tagHeatStatsMap = new Map();

// =========================
// TAG HISTORY
// =========================

function addTagHistory(tagMac, position, meta = {}) {

  const normalizedTagMac = normalizeMac(tagMac);

  if (!tagHistoryMap.has(normalizedTagMac)) {
    tagHistoryMap.set(normalizedTagMac, []);
  }

  const history = tagHistoryMap.get(normalizedTagMac);

  const last = history.length ? history[history.length - 1] : null;

  if (last && last.position.distanceTo(position) < TAG_HISTORY_MIN_DISTANCE) {
    return;
  }

  const entry = {
    position: position.clone(),
    ts: meta.ts ?? Date.now(),
    accuracy: meta.accuracy ?? null,
    floor: meta.floor ?? null
  };

  history.push(entry);

  if (history.length > TAG_HISTORY_MAX_POINTS) {
    history.shift();
  }

  updateTagTrail(normalizedTagMac);
}

function updateTagTrail(tagMac) {

  if (!showTagTrails) return;

  const history = tagHistoryMap.get(tagMac);
  if (!history || history.length < 2) return;

  if (tagTrailMap.has(tagMac)) {

    const old = tagTrailMap.get(tagMac);

    if (old.geometry) old.geometry.dispose();
    if (old.material) old.material.dispose();

    linkGroup.remove(old);
  }

  const points = history.map(h => h.position);
  const geometry = new THREE.BufferGeometry().setFromPoints(points);

  const material = new THREE.LineBasicMaterial({
    color: TAG_TRAIL_COLOR,
    transparent: true,
    opacity: TAG_TRAIL_OPACITY
  });

  const line = new THREE.Line(geometry, material);

  linkGroup.add(line);

  tagTrailMap.set(tagMac, line);
}

function setTagTrailsVisible(visible) {
  showTagTrails = !!visible;

  if (!showTagTrails) {
    for (const trail of tagTrailMap.values()) {
      linkGroup.remove(trail);
    }
  } else {
    for (const [tagMac] of tagHistoryMap) {
      updateTagTrail(tagMac);
    }
  }

  updateTopbarButtons();
  setConnectionStatus("connecting");
  console.log("🧭 showTagTrails =", showTagTrails);
}

function calculateHistoryDistance(history) {

  if (!Array.isArray(history) || history.length < 2) return 0;

  let distance = 0;

  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1].position;
    const b = history[i].position;
    distance += a.distanceTo(b);
  }

  return distance;
}

// =========================
// HEATMAP
// =========================

function makeHeatmapCellKey(position) {
  const cellX = Math.round(position.x / HEATMAP_CELL_SIZE) * HEATMAP_CELL_SIZE;
  const cellY = Math.round(position.y / HEATMAP_CELL_SIZE) * HEATMAP_CELL_SIZE;
  const cellZ = Math.round(position.z / HEATMAP_CELL_SIZE) * HEATMAP_CELL_SIZE;

  return `${cellX}|${cellY}|${cellZ}`;
}

function parseHeatmapCellKey(key) {
  const [x, y, z] = key.split("|").map(Number);
  return new THREE.Vector3(x, y, z);
}

function getHeatmapColor(count, maxCount) {
  const t = maxCount > 0 ? count / maxCount : 0;

  const color = new THREE.Color();

  if (t < 0.33) {
    color.setRGB(0.0, 0.7, 1.0); // blue-cyan
  } else if (t < 0.66) {
    color.setRGB(1.0, 0.85, 0.0); // yellow
  } else {
    color.setRGB(1.0, 0.25, 0.1); // red-orange
  }

  return color;
}

function updateHeatmapCellMesh(cellKey) {
  const cell = heatmapCellMap.get(cellKey);
  if (!cell) return;

  const maxCount = Math.max(
    1,
    ...Array.from(heatmapCellMap.values()).map((v) => v.count)
  );

  let mesh = heatmapMeshMap.get(cellKey);

  if (!mesh) {
    mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 12, 12),
      new THREE.MeshStandardMaterial({
        transparent: true,
        opacity: HEATMAP_BASE_OPACITY,
        depthWrite: false
      })
    );

    heatmapGroup.add(mesh);
    heatmapMeshMap.set(cellKey, mesh);
  }

  const color = getHeatmapColor(cell.count, maxCount);
  const scaleT = maxCount > 0 ? cell.count / maxCount : 0;
  const baseScale =
    HEATMAP_MIN_SCALE +
    (HEATMAP_MAX_SCALE - HEATMAP_MIN_SCALE) * scaleT;

  // ✅ อายุของ cell
  const ageMs = Date.now() - (cell.last_update || Date.now());
  const fadeT = Math.max(0, 1 - ageMs / HEATMAP_FADE_MS);

  // ✅ opacity จะค่อย ๆ ลดลงตามเวลา
  const opacity = Math.max(HEATMAP_MIN_OPACITY, HEATMAP_BASE_OPACITY * fadeT);

  // ✅ scale จะค่อย ๆ ลดลงตามเวลา (ถ้าเปิดใช้)
  const fadedScale = HEATMAP_SHRINK_ON_FADE
    ? baseScale * Math.max(0.35, fadeT)
    : baseScale;

  mesh.position.copy(cell.position);
  mesh.material.color.copy(color);
  mesh.material.opacity = opacity;
  mesh.visible = showHeatmap && fadeT > 0;
  mesh.scale.set(fadedScale, fadedScale, fadedScale);
}

function addHeatmapPoint(tagMac, position) {
  const key = makeHeatmapCellKey(position);
  const normalizedTagMac = normalizeMac(tagMac);

  if (normalizedTagMac) {
    if (!tagHeatStatsMap.has(normalizedTagMac)) {
      tagHeatStatsMap.set(normalizedTagMac, {
        total_hits: 0,
        last_hit_ts: null
      });
    }

    const stats = tagHeatStatsMap.get(normalizedTagMac);
    stats.total_hits += 1;
    stats.last_hit_ts = Date.now();
  }

  if (!heatmapCellMap.has(key)) {
    heatmapCellMap.set(key, {
      position: parseHeatmapCellKey(key),
      count: 0,
      last_update: Date.now()
    });
  }

  const cell = heatmapCellMap.get(key);
  cell.count += 1;
  cell.last_update = Date.now();

  if (heatmapCellMap.size > HEATMAP_MAX_POINTS) {
    const oldestKey = heatmapCellMap.keys().next().value;

    const oldMesh = heatmapMeshMap.get(oldestKey);
    if (oldMesh) {
      if (oldMesh.geometry) oldMesh.geometry.dispose();
      if (oldMesh.material) oldMesh.material.dispose();
      heatmapGroup.remove(oldMesh);
      heatmapMeshMap.delete(oldestKey);
    }

    heatmapCellMap.delete(oldestKey);
  }

  updateHeatmapCellMesh(key);
  refreshAllHeatmapMeshes();
}

function refreshAllHeatmapMeshes() {
  for (const key of heatmapCellMap.keys()) {
    updateHeatmapCellMesh(key);
  }
}

function updateHeatmapFade() {
  const now = Date.now();
  const keysToDelete = [];

  for (const [key, cell] of heatmapCellMap.entries()) {
    const ageMs = now - (cell.last_update || now);

    // อัปเดต mesh ให้ค่อย ๆ fade
    updateHeatmapCellMesh(key);

    // ถ้าเก่าเกินเวลาที่กำหนด ให้ลบออกจริง
    if (ageMs >= HEATMAP_FADE_MS) {
      keysToDelete.push(key);
    }
  }

  for (const key of keysToDelete) {
    const mesh = heatmapMeshMap.get(key);

    if (mesh) {
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) mesh.material.dispose();
      heatmapGroup.remove(mesh);
      heatmapMeshMap.delete(key);
    }

    heatmapCellMap.delete(key);
  }
}

function clearHeatmap() {
  heatmapCellMap.clear();
  tagHeatStatsMap.clear();

  for (const mesh of heatmapMeshMap.values()) {
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) mesh.material.dispose();
    heatmapGroup.remove(mesh);
  }

  heatmapMeshMap.clear();

  console.log("🔥 Heatmap cleared");
  updateTopbarButtons();
}

function setHeatmapVisible(visible) {
  showHeatmap = !!visible;

  for (const mesh of heatmapMeshMap.values()) {
    mesh.visible = showHeatmap;
  }

  updateTopbarButtons();
  console.log("🔥 showHeatmap =", showHeatmap);
}

// =========================
// THREE OBJECTS / SCENE SETUP
// =========================
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf0f0f0);

const tagGroup = new THREE.Group();
const gatewayGroup = new THREE.Group();
const linkGroup = new THREE.Group();
const heatmapGroup = new THREE.Group();

const camera = new THREE.PerspectiveCamera(
  60,
  viewerEl.clientWidth / viewerEl.clientHeight,
  0.1,
  100000
);
camera.position.set(30, 30, 30);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(viewerEl.clientWidth, viewerEl.clientHeight);
renderer.setPixelRatio(1);
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
viewerEl.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = false;
controls.update();

scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.2));
const dir = new THREE.DirectionalLight(0xffffff, 0.8);
dir.position.set(50, 80, 50);
dir.castShadow = true;
scene.add(dir);

if (DEBUG_MODE) {
  scene.add(new THREE.GridHelper(500, 50));
  scene.add(new THREE.AxesHelper(50));
}

const groundGeo = new THREE.PlaneGeometry(2000, 2000);
const groundMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  transparent: true,
  opacity: 0.15,
});
const ground = new THREE.Mesh(groundGeo, groundMat);
ground.rotation.x = -Math.PI / 2;
ground.position.y = 0;
ground.receiveShadow = true;
scene.add(ground);

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

const markerRadius = 0.4;
const clickMarker = new THREE.Mesh(
  new THREE.SphereGeometry(markerRadius, 16, 16),
  new THREE.MeshStandardMaterial({ color: 0xff0000 })
);
clickMarker.visible = false;
scene.add(clickMarker);

// =========================
// UI STATE / CONTROLS
// =========================
function setConnectionStatus(status) {
  if (!connectionStatusEl) return;

  connectionStatusEl.classList.remove(
    "status-connected",
    "status-connecting",
    "status-disconnected",
    "connected",
    "connecting",
    "disconnected"
  );

  if (status === "connected") {
    connectionStatusEl.textContent = "Connected";
    connectionStatusEl.classList.add("status-connected", "connected");
    return;
  }

  if (status === "disconnected") {
    connectionStatusEl.textContent = "Disconnected";
    connectionStatusEl.classList.add("status-disconnected", "disconnected");
    return;
  }

  connectionStatusEl.textContent = "Connecting...";
  connectionStatusEl.classList.add("status-connecting", "connecting");
}

function updateTopbarButtons() {
  if (toggleAllFloorsBtnEl) {
    toggleAllFloorsBtnEl.textContent = `Show All Floors: ${showAllFloors ? "ON" : "OFF"}`;
  }

  if (toggleTrailsBtnEl) {
    toggleTrailsBtnEl.classList.remove("isOn", "isOff", "isDanger");
    toggleTrailsBtnEl.classList.add(showTagTrails ? "isOn" : "isOff");
    toggleTrailsBtnEl.title = `Trails: ${showTagTrails ? "ON" : "OFF"}`;
    toggleTrailsBtnEl.setAttribute("aria-label", `Trails: ${showTagTrails ? "ON" : "OFF"}`);
  }

  if (toggleHeatmapBtnEl) {
    toggleHeatmapBtnEl.classList.remove("isOn", "isOff", "isDanger");
    toggleHeatmapBtnEl.classList.add(showHeatmap ? "isOn" : "isOff");
    toggleHeatmapBtnEl.title = `Heatmap: ${showHeatmap ? "ON" : "OFF"}`;
    toggleHeatmapBtnEl.setAttribute("aria-label", `Heatmap: ${showHeatmap ? "ON" : "OFF"}`);
  }

  if (clearHeatmapBtnEl) {
    clearHeatmapBtnEl.classList.remove("isOn", "isOff");
    clearHeatmapBtnEl.classList.add("isDanger");
    clearHeatmapBtnEl.title = "Clear Heatmap";
    clearHeatmapBtnEl.setAttribute("aria-label", "Clear Heatmap");
  }
}

function updateSystemStats() {
  statFloorEl.textContent = String(currentFloor);

  let visibleTagCount = 0;
  for (const marker of tagMarkers.values()) {
    if (marker.visible) visibleTagCount++;
  }

  statTagsEl.textContent = String(visibleTagCount);
  statGatewaysEl.textContent = String(gatewayGroup.children.length);
}

function setFloor(newFloor) {
  currentFloor = Math.max(MIN_FLOOR, Math.min(MAX_FLOOR, Number(newFloor)));
  if (floorSelectorEl) floorSelectorEl.value = String(currentFloor);
  if (statFloorEl) statFloorEl.textContent = String(currentFloor);

  if (showAllFloors) {
    loadAllGateways().catch(console.error);
  } else {
    loadGatewaysForFloor(currentFloor).catch(console.error);
  }

  updateTagVisibility();
  if (selectedTagMac) {
    updateSelectedTagPanel(selectedTagMac);
  }
}

async function toggleAllFloors() {
  showAllFloors = !showAllFloors;
  updateTopbarButtons();

  try {
    if (showAllFloors) {
      await loadAllGateways();
    } else {
      await loadGatewaysForFloor(currentFloor);
    }
  } catch (err) {
    console.error("❌ toggleAllFloors failed:", err);
  }

  updateTagVisibility();
  updateSystemStats();

  if (selectedTagMac) {
    updateSelectedTagPanel(selectedTagMac);
    updateSelectedGatewayDebugPanel(selectedTagMac);
    updateRawBeaconDiagnosticsPanel(selectedTagMac);
    updateCompareModePanel(selectedTagMac);
    updateLocalHistorySummaryPanel(selectedTagMac);
  }
}

updateTopbarButtons();

if (floorSelectorEl) {
  floorSelectorEl.value = String(currentFloor);
  floorSelectorEl.addEventListener("change", () => setFloor(floorSelectorEl.value));
}

if (toggleAllFloorsBtnEl) {
  toggleAllFloorsBtnEl.addEventListener("click", async () => {
    await toggleAllFloors();
  });
}

if (toggleTrailsBtnEl) {
  toggleTrailsBtnEl.addEventListener("click", () => {
    setTagTrailsVisible(!showTagTrails);
  });
}

if (toggleHeatmapBtnEl) {
  toggleHeatmapBtnEl.addEventListener("click", () => {
    setHeatmapVisible(!showHeatmap);
  });
}

if (clearHeatmapBtnEl) {
  clearHeatmapBtnEl.addEventListener("click", () => {
    clearHeatmap();
  });
}


// =========================
// TAG DEBUG LABELS
// =========================
function createTextSprite(text) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
  roundRect(ctx, 12, 12, canvas.width - 24, canvas.height - 24, 18);
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
  ctx.lineWidth = 2;
  roundRect(ctx, 12, 12, canvas.width - 24, canvas.height - 24, 18);
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 24px sans-serif";

  const lines = String(text).split("\n");
  const startY = 52;
  const lineHeight = 34;

  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], 28, startY + i * lineHeight);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  texture.minFilter = THREE.LinearFilter;

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });

  const sprite = new THREE.Sprite(material);
  sprite.scale.set(TAG_LABEL_SCALE * 4.0, TAG_LABEL_SCALE * 2.0, 1);
  return sprite;
}

function getTagLabelText(marker) {
  const d = marker.userData || {};
  const mac = d.tag_mac || "-";
  const shortMac = mac.length > 8 ? mac.slice(-8) : mac;

  const floor = d.floor ?? "-";
  const confidence = Number.isFinite(d.confidence) ? d.confidence.toFixed(2) : "-";
  const accuracy = Number.isFinite(d.accuracy) ? d.accuracy.toFixed(2) : "-";
  const gatewayCount = d.gateway_count ?? "-";
  const state = d.state || "-";
  const held = d.is_held ? "Y" : "N";

  const fx = Number.isFinite(d.x) ? d.x.toFixed(1) : "-";
  const fz = Number.isFinite(d.z) ? d.z.toFixed(1) : "-";

  const rx = Number.isFinite(d.raw_x) ? d.raw_x.toFixed(1) : "-";
  const rz = Number.isFinite(d.raw_z) ? d.raw_z.toFixed(1) : "-";

  const px = Number.isFinite(d.prev_x) ? d.prev_x.toFixed(1) : "-";
  const pz = Number.isFinite(d.prev_z) ? d.prev_z.toFixed(1) : "-";

  return [
    `TAG ${shortMac}`,
    `F:${floor} FX:${fx} FZ:${fz}`,
    `RX:${rx} RZ:${rz} PX:${px} PZ:${pz}`,
    `C:${confidence} A:${accuracy} GW:${gatewayCount}`,
    `S:${state} H:${held}`,
  ].join("\n");
}

function ensureTagDebugLabel(marker) {
  if (marker.userData.debugLabel) return marker.userData.debugLabel;

  const sprite = createTextSprite(getTagLabelText(marker));
  sprite.position.set(0, TAG_LABEL_Y_OFFSET, 0);
  sprite.visible = showTagDebugLabels;

  marker.add(sprite);
  marker.userData.debugLabel = sprite;
  return sprite;
}

function updateTagDebugLabel(marker) {
  const label = ensureTagDebugLabel(marker);
  const newText = getTagLabelText(marker);

  if (label.userData?.lastText === newText) {
    label.visible = showTagDebugLabels && marker.visible;
    return;
  }

  if (label.material?.map) label.material.map.dispose();
  if (label.material) label.material.dispose();

  const newSprite = createTextSprite(newText);
  newSprite.position.copy(label.position);
  newSprite.visible = showTagDebugLabels && marker.visible;
  newSprite.userData.lastText = newText;

  marker.remove(label);
  marker.add(newSprite);
  marker.userData.debugLabel = newSprite;
}

function removeTagDebugLabel(marker) {
  const label = marker.userData?.debugLabel;
  if (!label) return;

  marker.remove(label);
  if (label.material?.map) label.material.map.dispose();
  if (label.material) label.material.dispose();
  marker.userData.debugLabel = null;
}

function updateAllTagDebugLabelsVisibility() {
  for (const marker of tagMarkers.values()) {
    const label = ensureTagDebugLabel(marker);
    label.visible = showTagDebugLabels && marker.visible;
  }
}

// =========================
// TAG MARKERS
// =========================
function makeTagMarker(tagMac) {
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.8, 20, 20),
    new THREE.MeshStandardMaterial({
      color: 0xffff00,
      transparent: true,
      opacity: 1.0,
    })
  );

  marker.castShadow = true;
  marker.userData = {
    tag_mac: tagMac,
    confidence: 0.5,
    state: "tracked",
    is_held: false,
    lastUpdateTs: Date.now(),
  };

  return marker;
}

function updateTagAppearance(marker) {
  const state = marker.userData?.state || "tracked";
  const age = Date.now() - (marker.userData?.lastUpdateTs || 0);
  const stale = age > TAG_STALE_MS;
  const isSelected = marker.userData?.tag_mac === selectedTagMac;

  if (stale) {
    marker.material.color.setHex(0xff3300);
    marker.material.opacity = 0.2;
    marker.material.transparent = true;
    return;
  }

  if (state === "tracked") {
    marker.material.color.setHex(0x00ff66);
    marker.material.opacity = 1.0;
  } else if (state === "low_confidence") {
    marker.material.color.setHex(0xffff00);
    marker.material.opacity = 0.95;
  } else if (state === "held") {
    marker.material.color.setHex(0xff9900);
    marker.material.opacity = 0.95;
  } else if (state === "unstable") {
    marker.material.color.setHex(0xff3300);
    marker.material.opacity = 0.85;
  } else {
    marker.material.color.setHex(0xffffff);
    marker.material.opacity = 1.0;
  }

  if (isSelected) {
    marker.material.emissive = new THREE.Color(0x3399ff);
    marker.material.emissiveIntensity = 0.8;
  } else {
    marker.material.emissive = new THREE.Color(0x000000);
    marker.material.emissiveIntensity = 0.0;
  }

  marker.material.transparent = true;
}

function updateTagVisibility() {
  for (const marker of tagMarkers.values()) {
    marker.visible = showAllFloors ? true : marker.userData.floor === currentFloor;

    const label = marker.userData?.debugLabel;
    if (label) {
      label.visible = showTagDebugLabels && marker.visible;
    }
  }

  updateSystemStats();
}
window.updateTagVisibility = updateTagVisibility;

function clearTagMarkers() {
  for (const marker of tagMarkers.values()) {
    removeTagDebugLabel(marker);
    tagGroup.remove(marker);

    if (marker.geometry) marker.geometry.dispose();
    if (marker.material) {
      if (Array.isArray(marker.material)) {
        marker.material.forEach((m) => m.dispose());
      } else {
        marker.material.dispose();
      }
    }
  }

  tagMarkers.clear();
  updateSystemStats();

  if (selectedTagMac) {
    selectedTagMac = null;
    updateSelectedTagPanel(null);
  }

  clearTagGatewayLinks();

  tagHistoryMap.clear();

  for (const trail of tagTrailMap.values()) {
    if (trail.geometry) trail.geometry.dispose();
    if (trail.material) trail.material.dispose();
  }

  tagTrailMap.clear();
  clearHeatmap();
}
window.clearTagMarkers = clearTagMarkers;

function upsertTagMarker(tagData) {
  const {
    tag_mac,
    x,
    y,
    z,
    floor,
    accuracy,
    gateway_count,
    confidence,
    state,
    is_held,
    geometry_score,
    timestamp,
  } = tagData;

  const normalizedTagMac = normalizeMac(tag_mac);

  let pLocal = sceneDbToLocalPoint(x, y, z);
  pLocal.y += TAG_VISUAL_OFFSET_Y;

  let marker = tagMarkers.get(normalizedTagMac);

  if (!marker) {
    marker = makeTagMarker(normalizedTagMac);
    marker.position.copy(pLocal);
    tagMarkers.set(normalizedTagMac, marker);
    tagGroup.add(marker);
  }

  const prevTarget = marker.userData?.targetPosition
    ? marker.userData.targetPosition.clone()
    : marker.position.clone();

  const jump = prevTarget.distanceTo(pLocal);
  if (jump > FRONTEND_MAX_JUMP) {
    console.warn("⚠️ Frontend jump guard:", normalizedTagMac, "jump=", jump.toFixed(2));
    pLocal = prevTarget.clone().lerp(pLocal, 0.2);
  }

  marker.userData.targetPosition = pLocal.clone();

  // ✅ อ่าน history เดิมก่อน push จุดใหม่
  const historyBefore = tagHistoryMap.get(normalizedTagMac) || [];
  const lastHistoryBefore =
    historyBefore.length > 0 ? historyBefore[historyBefore.length - 1] : null;

  const shouldAddHeat =
    !lastHistoryBefore ||
    lastHistoryBefore.position.distanceTo(pLocal) >= HEATMAP_MIN_DISTANCE;

  addTagHistory(normalizedTagMac, pLocal, {
    ts: Date.now(),
    accuracy: accuracy,
    floor: floor
  });

  // ✅ แสดง heatmap เฉพาะ tag ที่เลือก
  if ((!selectedTagMac || selectedTagMac === normalizedTagMac) && shouldAddHeat) {
    addHeatmapPoint(normalizedTagMac, pLocal);
  }
  marker.userData.tag_mac = normalizedTagMac;
  marker.userData.floor = floor;
  marker.userData.x = x;
  marker.userData.y = y;
  marker.userData.z = z;
  marker.userData.accuracy = accuracy;
  marker.userData.gateway_count = gateway_count;
  marker.userData.confidence = confidence ?? 0.5;
  marker.userData.state = state ?? "tracked";
  marker.userData.is_held = !!is_held;
  marker.userData.geometry_score = geometry_score ?? null;
  marker.userData.lastUpdateTs = Date.now();
  marker.userData.serverTimestamp = timestamp ?? null;

  marker.userData.raw_x = tagData.raw_x ?? null;
  marker.userData.raw_z = tagData.raw_z ?? null;
  marker.userData.prev_x = tagData.prev_x ?? null;
  marker.userData.prev_z = tagData.prev_z ?? null;
  marker.userData.detected_floor = tagData.detected_floor ?? floor;

  marker.userData.selected_gateways = Array.isArray(tagData.selected_gateways)
    ? tagData.selected_gateways.map(normalizeMac)
    : [];

  marker.userData.selected_gateway_debug = Array.isArray(tagData.selected_gateway_debug)
    ? tagData.selected_gateway_debug.map((g) => ({
        ...g,
        gateway_mac: normalizeMac(g.gateway_mac),
      }))
    : [];

  marker.userData.raw_rssi_map = Object.fromEntries(
    Object.entries(tagData.raw_rssi_map ?? {}).map(([k, v]) => [normalizeMac(k), v])
  );

  updateTagAppearance(marker);
  updateTagDebugLabel(marker);

  if (selectedTagMac === normalizedTagMac) {
    updateSelectedTagPanel(normalizedTagMac);
    updateGatewayHighlightForSelectedTag();
    updateTagGatewayLinks();
  }

  console.log(
    "TAG mapping",
    normalizedTagMac,
    "DB:",
    x,
    y,
    z,
    "MODEL:",
    pLocal.x,
    pLocal.y,
    pLocal.z,
    "state:",
    marker.userData.state,
    "confidence:",
    marker.userData.confidence
  );

  debugLog("📡 TAG raw DB:", normalizedTagMac, floor, x, y, z);
  debugLog("📡 TAG model local:", pLocal.x, pLocal.y, pLocal.z);
}
window.upsertTagMarker = upsertTagMarker;

window.getTagState = function (tagMac) {
  const marker = tagMarkers.get(normalizeMac(tagMac));
  if (!marker) return null;

  return {
    tag_mac: marker.userData.tag_mac,
    floor: marker.userData.floor,
    x: marker.userData.x,
    y: marker.userData.y,
    z: marker.userData.z,
    raw_x: marker.userData.raw_x,
    raw_z: marker.userData.raw_z,
    prev_x: marker.userData.prev_x,
    prev_z: marker.userData.prev_z,
    accuracy: marker.userData.accuracy,
    gateway_count: marker.userData.gateway_count,
    confidence: marker.userData.confidence,
    state: marker.userData.state,
    is_held: marker.userData.is_held,
    geometry_score: marker.userData.geometry_score,
    detected_floor: marker.userData.detected_floor,
    selected_gateways: marker.userData.selected_gateways,
    selected_gateway_debug: marker.userData.selected_gateway_debug,
    raw_rssi_map: marker.userData.raw_rssi_map,
    lastUpdateTs: marker.userData.lastUpdateTs,
    targetPosition: marker.userData.targetPosition
      ? {
          x: marker.userData.targetPosition.x,
          y: marker.userData.targetPosition.y,
          z: marker.userData.targetPosition.z,
        }
      : null,
  };
};

window.dumpAllTagStates = function () {
  const result = [];
  for (const [tagMac] of tagMarkers.entries()) {
    result.push(window.getTagState(tagMac));
  }
  console.table(
    result.map((d) => ({
      tag_mac: d.tag_mac,
      floor: d.floor,
      x: d.x,
      z: d.z,
      raw_x: d.raw_x,
      raw_z: d.raw_z,
      prev_x: d.prev_x,
      prev_z: d.prev_z,
      confidence: d.confidence,
      accuracy: d.accuracy,
      state: d.state,
      is_held: d.is_held,
      gateway_count: d.gateway_count,
    }))
  );
  return result;
};

window.setTagDebugLabels = function (visible) {
  showTagDebugLabels = !!visible;
  updateAllTagDebugLabelsVisibility();
  console.log("🏷️ showTagDebugLabels =", showTagDebugLabels);
};

window.toggleTagDebugLabels = function () {
  showTagDebugLabels = !showTagDebugLabels;
  updateAllTagDebugLabelsVisibility();
  console.log("🏷️ showTagDebugLabels =", showTagDebugLabels);
  return showTagDebugLabels;
};

window.getTagGatewayDebug = function (tagMac) {
  const marker = tagMarkers.get(normalizeMac(tagMac));
  if (!marker) return null;

  const rows = (marker.userData.selected_gateway_debug || []).map((g) => ({
    gateway_mac: prettyMac(g.gateway_mac),
    score: g.score,
    smooth_rssi: g.smooth_rssi,
    x: g.x,
    z: g.z,
    raw_rssi: marker.userData.raw_rssi_map?.[g.gateway_mac] ?? null,
  }));

  console.table(rows);
  return rows;
};

// =========================
// GATEWAY MARKERS / LINKS
// =========================
function makeGatewayMarker(floor) {
  const r = 0.45;
  const floorColors = {
    1: 0xff0000,
    2: 0x0066ff,
    3: 0x00aa00,
    4: 0xffaa00,
    5: 0xaa00ff,
    6: 0x00cccc,
  };

  const color = floorColors[floor] ?? 0x333333;
  const material = new THREE.MeshStandardMaterial({ color });
  const marker = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 16), material);

  marker.castShadow = true;
  marker.userData.baseColor = color;
  marker.userData.baseScale = r;
  return marker;
}

function createFloor5CeilingHelper() {
  const geo = new THREE.PlaneGeometry(500, 500);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x00ffff,
    transparent: true,
    opacity: 0.2,
    visible: true,
    side: THREE.DoubleSide,
  });

  const ceiling = new THREE.Mesh(geo, mat);
  ceiling.rotation.x = -Math.PI / 2;
  ceiling.position.y = FLOOR_CLICK_HELPER_Y[5];
  ceiling.position.x = 0;
  ceiling.position.z = 0;
  ceiling.name = "FLOOR5_CEILING_HELPER";

  scene.add(ceiling);
  clickableMeshes.push(ceiling);
  console.log("✅ FLOOR5 helper added:", ceiling.position);
}

function clearGatewayMarkers() {
  while (gatewayGroup.children.length) {
    const child = gatewayGroup.children[0];
    gatewayGroup.remove(child);

    if (child.parent) child.parent.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  }
}

function resetGatewayHighlight() {
  for (const gatewayMarker of gatewayGroup.children) {
    const baseColor = gatewayMarker.userData?.baseColor ?? 0x333333;
    gatewayMarker.material.color.setHex(baseColor);
    gatewayMarker.material.emissive = new THREE.Color(0x000000);
    gatewayMarker.material.emissiveIntensity = 0.0;
    gatewayMarker.scale.set(1, 1, 1);
  }
}

function updateGatewayHighlightForSelectedTag() {
  resetGatewayHighlight();

  const normalizedSelectedTagMac = normalizeMac(selectedTagMac);
  if (!normalizedSelectedTagMac || !tagMarkers.has(normalizedSelectedTagMac)) return;

  const marker = tagMarkers.get(normalizedSelectedTagMac);
  const d = marker.userData || {};

  const selectedGatewayMacs = new Set(
    Array.isArray(d.selected_gateways) ? d.selected_gateways : []
  );

  const debugGatewayRows = Array.isArray(d.selected_gateway_debug)
    ? d.selected_gateway_debug
    : [];

  const debugGatewayMap = new Map();
  for (const row of debugGatewayRows) {
    if (row?.gateway_mac) {
      debugGatewayMap.set(normalizeMac(row.gateway_mac), row);
    }
  }

  for (const gatewayMarker of gatewayGroup.children) {
    const gatewayMac = normalizeMac(
      gatewayMarker.userData?.mac_address || gatewayMarker.userData?.gateway_mac || null
    );

    if (!gatewayMac) continue;

    const isSolverSelected = selectedGatewayMacs.has(gatewayMac);
    const hasDebugRow = debugGatewayMap.has(gatewayMac);

    if (isSolverSelected) {
      gatewayMarker.material.emissive = new THREE.Color(CONFIG.LINK_SELECTED_COLOR);
      gatewayMarker.material.emissiveIntensity = 1.2;
      gatewayMarker.scale.set(1.9, 1.9, 1.9);
    } else if (hasDebugRow) {
      gatewayMarker.material.emissive = new THREE.Color(CONFIG.LINK_RELATED_COLOR);
      gatewayMarker.material.emissiveIntensity = 0.7;
      gatewayMarker.scale.set(1.45, 1.45, 1.45);
    }
  }
}

function clearTagGatewayLinks() {
  while (linkGroup.children.length) {
    const child = linkGroup.children[0];
    linkGroup.remove(child);

    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  }
}

function findGatewayMarkerByMac(mac) {
  const normalized = normalizeMac(mac);

  for (const gatewayMarker of gatewayGroup.children) {
    const gatewayMac = normalizeMac(
      gatewayMarker.userData?.mac_address || gatewayMarker.userData?.gateway_mac || null
    );
    if (gatewayMac && gatewayMac === normalized) return gatewayMarker;
  }

  return null;
}

function updateTagGatewayLinks() {
  clearTagGatewayLinks();

  const normalizedSelectedTagMac = normalizeMac(selectedTagMac);
  if (!normalizedSelectedTagMac || !tagMarkers.has(normalizedSelectedTagMac)) return;

  const tagMarker = tagMarkers.get(normalizedSelectedTagMac);
  if (!tagMarker) return;

  const d = tagMarker.userData || {};
  const selectedGatewayMacs = new Set(
    Array.isArray(d.selected_gateways) ? d.selected_gateways.map(normalizeMac) : []
  );

  const debugRows = Array.isArray(d.selected_gateway_debug)
    ? [...d.selected_gateway_debug].sort((a, b) => (b.score ?? -999) - (a.score ?? -999))
    : [];

  if (!debugRows.length) return;

  const tagPos = tagMarker.position.clone();

  for (const row of debugRows) {
    const gatewayMac = normalizeMac(row.gateway_mac);
    if (!gatewayMac) continue;

    const gatewayMarker = findGatewayMarkerByMac(gatewayMac);
    if (!gatewayMarker) continue;

    const gatewayPos = gatewayMarker.position.clone();
    const isSolverSelected = selectedGatewayMacs.has(gatewayMac);

    const geometry = new THREE.BufferGeometry().setFromPoints([tagPos, gatewayPos]);
    const material = new THREE.LineBasicMaterial({
      color: isSolverSelected ? CONFIG.LINK_SELECTED_COLOR : CONFIG.LINK_RELATED_COLOR,
      transparent: true,
      opacity: isSolverSelected ? CONFIG.LINK_SELECTED_OPACITY : CONFIG.LINK_RELATED_OPACITY,
    });

    const line = new THREE.Line(geometry, material);
    line.userData = {
      tag_mac: normalizedSelectedTagMac,
      gateway_mac: gatewayMac,
      isSolverSelected,
    };

    linkGroup.add(line);
  }
}

async function loadGatewaysForFloor(floor) {
  clearGatewayMarkers();

  const url = `${BASE_URL}/api/gateways?floor=${encodeURIComponent(floor)}`;
  console.log("🌐 load gateways:", url);

  const res = await fetch(url);
  const json = await res.json();

  if (!json.success) {
    console.error("❌ load gateways failed:", json);
    return;
  }

  const gateways = json.gateways || [];
  console.log(`✅ gateways floor ${floor}:`, gateways.length);

  if (!modelRoot) return;

  for (const gw of gateways) {
    const pLocal = sceneDbToLocalPoint(gw.x, gw.y, gw.z);
    pLocal.y += GATEWAY_VISUAL_OFFSET_Y;

    console.log(
      "GW mapping",
      gw.mac_address,
      gw.name,
      "DB:",
      gw.x,
      gw.y,
      gw.z,
      "MODEL:",
      pLocal.x,
      pLocal.y,
      pLocal.z
    );

    const m = makeGatewayMarker(gw.floor);
    m.position.copy(pLocal);
    m.userData = {
      ...gw,
      mac_address: normalizeMac(gw.mac_address),
    };

    gatewayGroup.add(m);
  }

  updateSystemStats();
  updateGatewayHighlightForSelectedTag();
  updateTagGatewayLinks();
}

async function loadAllGateways() {
  clearGatewayMarkers();

  const url = `${BASE_URL}/api/gateways`;
  console.log("🌐 load all gateways:", url);

  const res = await fetch(url);
  const json = await res.json();

  if (!json.success) {
    console.error("❌ load gateways failed:", json);
    return;
  }

  const gateways = json.gateways || [];
  console.log(`✅ all gateways:`, gateways.length);

  if (!modelRoot) return;

  for (const gw of gateways) {
    const pLocal = sceneDbToLocalPoint(gw.x, gw.y, gw.z);
    pLocal.y += GATEWAY_VISUAL_OFFSET_Y;

    console.log(
      "GW mapping",
      gw.mac_address,
      gw.name,
      "DB:",
      gw.x,
      gw.y,
      gw.z,
      "MODEL:",
      pLocal.x,
      pLocal.y,
      pLocal.z
    );

    const m = makeGatewayMarker(gw.floor);
    m.position.copy(pLocal);
    m.userData = {
      ...gw,
      mac_address: normalizeMac(gw.mac_address),
    };

    gatewayGroup.add(m);
  }

  updateSystemStats();
  updateGatewayHighlightForSelectedTag();
  updateTagGatewayLinks();
}

async function saveGatewayToDB({ mac_address, floor, x, y, z, name = "" }) {
  const url = `${BASE_URL}/api/gateways`;
  const body = {
    mac_address: normalizeMac(mac_address),
    floor,
    x,
    y,
    z,
    name,
  };

  console.log("💾 save gateway body:", body);

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const json = await res.json();
  if (!json.success) {
    console.error("❌ save gateway failed:", json);
    alert("save gateway failed: " + (json.error || "unknown"));
    return false;
  }

  console.log("✅ saved gateway:", json.gateway || body);
  return true;
}

// =========================
// UI PANELS
// =========================
function updateSelectedGatewayDebugPanel(tagMac) {
  if (!selectedGatewayDebugListEl) return;

  const normalizedTagMac = normalizeMac(tagMac);
  if (!normalizedTagMac || !tagMarkers.has(normalizedTagMac)) {
    selectedGatewayDebugListEl.innerHTML = `<div class="panelItem">No tag selected</div>`;
    if (selectedGatewayDebugCountEl) selectedGatewayDebugCountEl.textContent = "0";
    return;
  }

  const marker = tagMarkers.get(normalizedTagMac);
  const d = marker.userData || {};
  const rows = Array.isArray(d.selected_gateway_debug)
    ? [...d.selected_gateway_debug].sort((a, b) => (b.score ?? -999) - (a.score ?? -999))
    : [];
  const rawRssiMap = d.raw_rssi_map || {};
  const selectedGateways = Array.isArray(d.selected_gateways)
    ? d.selected_gateways.map(normalizeMac)
    : [];

  if (!rows.length) {
    selectedGatewayDebugListEl.innerHTML = `<div class="panelItem">No gateway debug data</div>`;
    if (selectedGatewayDebugCountEl) selectedGatewayDebugCountEl.textContent = "0";
    return;
  }

  if (selectedGatewayDebugCountEl) {
    selectedGatewayDebugCountEl.textContent = String(rows.length);
  }

  selectedGatewayDebugListEl.innerHTML = rows
    .map((g) => {
      const gatewayMac = normalizeMac(g.gateway_mac) || "-";
      const rawRssi = rawRssiMap[gatewayMac] ?? null;
      const isSelected = selectedGateways.includes(gatewayMac);

      const smoothRssiText = Number.isFinite(g.smooth_rssi) ? g.smooth_rssi.toFixed(2) : "-";
      const scoreText = Number.isFinite(g.score) ? g.score.toFixed(2) : "-";
      const xText = Number.isFinite(g.x) ? g.x.toFixed(2) : "-";
      const zText = Number.isFinite(g.z) ? g.z.toFixed(2) : "-";

      return `
        <div class="gatewayDebugCard">
          <div class="gatewayDebugTitle">${prettyMac(gatewayMac)}</div>
          <div class="gatewayDebugRow">Selected: <strong>${isSelected ? "Yes" : "No"}</strong></div>
          <div class="gatewayDebugRow">Raw RSSI: <strong>${rawRssi ?? "-"}</strong></div>
          <div class="gatewayDebugRow">Smooth RSSI: <strong>${smoothRssiText}</strong></div>
          <div class="gatewayDebugRow">Score: <strong>${scoreText}</strong></div>
          <div class="gatewayDebugRow">X: <strong>${xText}</strong></div>
          <div class="gatewayDebugRow">Z: <strong>${zText}</strong></div>
        </div>
      `;
    })
    .join("");
}

function updateSelectedGatewayMiniTable(tagMac) {
  if (!selectedGatewayMiniTableEl) return;

  const normalizedTagMac = normalizeMac(tagMac);
  if (!normalizedTagMac || !tagMarkers.has(normalizedTagMac)) {
    selectedGatewayMiniTableEl.innerHTML = `<div class="panelItem">No tag selected</div>`;
    return;
  }

  const marker = tagMarkers.get(normalizedTagMac);
  const d = marker.userData || {};

  const rows = Array.isArray(d.selected_gateway_debug)
    ? [...d.selected_gateway_debug].sort((a, b) => (b.score ?? -999) - (a.score ?? -999))
    : [];

  const rawRssiMap = d.raw_rssi_map || {};
  const selectedGateways = Array.isArray(d.selected_gateways)
    ? d.selected_gateways.map(normalizeMac)
    : [];

  if (!rows.length) {
    selectedGatewayMiniTableEl.innerHTML = `<div class="panelItem">No gateway debug data</div>`;
    return;
  }

  selectedGatewayMiniTableEl.innerHTML = `
    <table class="miniTable">
      <thead>
        <tr>
          <th>Gateway</th>
          <th>Raw</th>
          <th>Smooth</th>
          <th>Score</th>
          <th>Sel</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((g) => {
            const gatewayMac = normalizeMac(g.gateway_mac);
            const rawRssi = rawRssiMap[gatewayMac] ?? "-";
            const smoothRssi = Number.isFinite(g.smooth_rssi) ? g.smooth_rssi.toFixed(1) : "-";
            const score = Number.isFinite(g.score) ? g.score.toFixed(2) : "-";
            const isSelected = selectedGateways.includes(gatewayMac);

            return `
              <tr>
                <td>${prettyMac(gatewayMac)}</td>
                <td>${rawRssi}</td>
                <td>${smoothRssi}</td>
                <td>${score}</td>
                <td class="${isSelected ? "miniTableSelectedYes" : "miniTableSelectedNo"}">
                  ${isSelected ? "Y" : "N"}
                </td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function updateRawBeaconDiagnosticsPanel(tagMac) {
  if (!rawBeaconDiagnosticsListEl) return;

  const normalizedTagMac = normalizeMac(tagMac);
  if (!normalizedTagMac) {
    rawBeaconDiagnosticsListEl.innerHTML = `<div class="panelItem">No tag selected</div>`;
    if (rawBeaconCountEl) rawBeaconCountEl.textContent = "0";
    return;
  }

  const rows = Array.from(beaconGatewayTagMap.values())
    .filter((row) => normalizeMac(row.tag_mac) === normalizedTagMac)
    .sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));

  if (rawBeaconCountEl) rawBeaconCountEl.textContent = String(rows.length);

  if (!rows.length) {
    rawBeaconDiagnosticsListEl.innerHTML = `<div class="panelItem">No raw beacon data for selected tag</div>`;
    return;
  }

  rawBeaconDiagnosticsListEl.innerHTML = `
    <table class="rawBeaconTable">
      <thead>
        <tr>
          <th>Gateway</th>
          <th>RSSI</th>
          <th>Seen</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((row) => {
            const rssiClass = Number.isFinite(row.rssi) && row.rssi >= -70 ? "rawBeaconStrong" : "rawBeaconWeak";
            return `
              <tr>
                <td>${prettyMac(row.gateway_mac)}</td>
                <td class="${rssiClass}">${row.rssi ?? "-"}</td>
                <td>${formatAgeSeconds(row.last_update)}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function updateCompareModePanel(tagMac) {
  if (!compareModeListEl) return;

  const normalizedTagMac = normalizeMac(tagMac);
  if (!normalizedTagMac || !tagMarkers.has(normalizedTagMac)) {
    compareModeListEl.innerHTML = `<div class="panelItem">No tag selected</div>`;
    if (compareModeCountEl) compareModeCountEl.textContent = "0";
    return;
  }

  const tagMarker = tagMarkers.get(normalizedTagMac);
  const d = tagMarker.userData || {};

  const selectedGateways = Array.isArray(d.selected_gateways)
    ? d.selected_gateways.map(normalizeMac)
    : [];
  const debugRows = Array.isArray(d.selected_gateway_debug) ? d.selected_gateway_debug : [];
  const rawRows = Array.from(beaconGatewayTagMap.values()).filter(
    (row) => normalizeMac(row.tag_mac) === normalizedTagMac
  );

  const debugMap = new Map();
  for (const row of debugRows) {
    const mac = normalizeMac(row.gateway_mac);
    if (mac) debugMap.set(mac, row);
  }

  const rawMap = new Map();
  for (const row of rawRows) {
    const mac = normalizeMac(row.gateway_mac);
    if (mac) rawMap.set(mac, row);
  }

  const allGatewayMacs = new Set([...selectedGateways, ...debugMap.keys(), ...rawMap.keys()]);

  const combinedRows = Array.from(allGatewayMacs).map((gatewayMac) => {
    const debugRow = debugMap.get(gatewayMac) || null;
    const rawRow = rawMap.get(gatewayMac) || null;
    const isSelected = selectedGateways.includes(gatewayMac);

    return {
      gateway_mac: gatewayMac,
      has_raw: !!rawRow,
      in_debug: !!debugRow,
      selected: isSelected,
      raw_rssi: rawRow?.rssi ?? null,
      score: debugRow?.score ?? null,
    };
  });

  combinedRows.sort((a, b) => {
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    if (a.has_raw !== b.has_raw) return a.has_raw ? -1 : 1;
    return (b.score ?? -999) - (a.score ?? -999);
  });

  if (compareModeCountEl) compareModeCountEl.textContent = String(combinedRows.length);

  if (!combinedRows.length) {
    compareModeListEl.innerHTML = `<div class="panelItem">No compare data for selected tag</div>`;
    return;
  }

  compareModeListEl.innerHTML = `
    <table class="compareTable">
      <thead>
        <tr>
          <th>Gateway</th>
          <th>Raw</th>
          <th>Debug</th>
          <th>Sel</th>
          <th>RSSI</th>
          <th>Score</th>
        </tr>
      </thead>
      <tbody>
        ${combinedRows
          .map((row) => {
            const rawClass = row.has_raw ? "compareYes" : "compareNo";
            const debugClass = row.in_debug ? "compareYes" : "compareNo";
            const selectedClass = row.selected ? "compareYes" : "compareNo";
            const scoreText = Number.isFinite(row.score) ? row.score.toFixed(2) : "-";
            const rssiText = row.raw_rssi ?? "-";

            return `
              <tr>
                <td>${prettyMac(row.gateway_mac)}</td>
                <td class="${rawClass}">${row.has_raw ? "Y" : "N"}</td>
                <td class="${debugClass}">${row.in_debug ? "Y" : "N"}</td>
                <td class="${selectedClass}">${row.selected ? "Y" : "N"}</td>
                <td>${rssiText}</td>
                <td>${scoreText}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function updateLocalHistorySummaryPanel(tagMac) {
  if (
    !historySamplesEl ||
    !historyTrailPointsEl ||
    !historyDistanceEl ||
    !historyFirstSeenEl ||
    !historyLastSeenEl ||
    !historyHeatHitsEl ||
    !historyAvgAccuracyEl
  ) {
    return;
  }

  const normalizedTagMac = normalizeMac(tagMac);

  if (!normalizedTagMac) {
    historySamplesEl.textContent = "-";
    historyTrailPointsEl.textContent = "-";
    historyDistanceEl.textContent = "-";
    historyFirstSeenEl.textContent = "-";
    historyLastSeenEl.textContent = "-";
    historyHeatHitsEl.textContent = "-";
    historyAvgAccuracyEl.textContent = "-";
    return;
  }

  const history = tagHistoryMap.get(normalizedTagMac) || [];
  const heatStats = tagHeatStatsMap.get(normalizedTagMac) || null;

  const samples = history.length;
  const trailPoints = history.length;
  const totalDistance = calculateHistoryDistance(history);

  let avgAccuracy = null;
  const accuracyValues = history
    .map((h) => h.accuracy)
    .filter((v) => Number.isFinite(v));

  if (accuracyValues.length > 0) {
    avgAccuracy =
      accuracyValues.reduce((a, b) => a + b, 0) / accuracyValues.length;
  }

  let firstSeenTs = null;
  let lastSeenTs = null;

  if (history.length > 0) {
    firstSeenTs = history[0].ts ?? null;
    lastSeenTs = history[history.length - 1].ts ?? null;
  }

  historySamplesEl.textContent = String(samples);
  historyTrailPointsEl.textContent = String(trailPoints);
  historyDistanceEl.textContent = `${totalDistance.toFixed(2)} m`;
  historyFirstSeenEl.textContent = formatDateTime(firstSeenTs);
  historyLastSeenEl.textContent = formatDateTime(lastSeenTs);
  historyHeatHitsEl.textContent = String(heatStats?.total_hits ?? 0);
  historyAvgAccuracyEl.textContent =
    avgAccuracy != null ? `${avgAccuracy.toFixed(2)} m` : "-";
}

function updateSelectedTagPanel(tagMac) {
  const normalizedTagMac = normalizeMac(tagMac);

  if (!normalizedTagMac || !tagMarkers.has(normalizedTagMac)) {
    tagMacEl.textContent = "-";
    tagFloorEl.textContent = "-";
    tagXEl.textContent = "-";
    tagYEl.textContent = "-";
    tagZEl.textContent = "-";
    tagStateEl.textContent = "-";
    tagConfidenceEl.textContent = "-";
    tagAccuracyEl.textContent = "-";
    tagGatewayCountEl.textContent = "-";
    tagDetectedFloorEl.textContent = "-";
    tagHeldEl.textContent = "-";
    tagGeometryScoreEl.textContent = "-";
    tagRawXEl.textContent = "-";
    tagRawZEl.textContent = "-";
    tagPrevXEl.textContent = "-";
    tagPrevZEl.textContent = "-";
    tagLastUpdateAgeEl.textContent = "-";
    updateSelectedGatewayDebugPanel(null);
    updateSelectedGatewayMiniTable(null);
    updateRawBeaconDiagnosticsPanel(null);
    updateCompareModePanel(null);
    updateLocalHistorySummaryPanel(null);
    return;
  }

  const marker = tagMarkers.get(normalizedTagMac);
  const d = marker.userData || {};

  const ageMs = Date.now() - (d.lastUpdateTs || 0);
  const staleText = ageMs > TAG_STALE_MS ? " (STALE)" : "";

  tagMacEl.textContent = d.tag_mac ? prettyMac(d.tag_mac) : "-";
  tagFloorEl.textContent = d.floor ?? "-";
  tagXEl.textContent = Number.isFinite(d.x) ? d.x.toFixed(2) : "-";
  tagYEl.textContent = Number.isFinite(d.y) ? d.y.toFixed(2) : "-";
  tagZEl.textContent = Number.isFinite(d.z) ? d.z.toFixed(2) : "-";
  tagStateEl.textContent = `${d.state ?? "-"}${staleText}`;
  tagConfidenceEl.textContent = Number.isFinite(d.confidence) ? d.confidence.toFixed(2) : "-";
  tagAccuracyEl.textContent = Number.isFinite(d.accuracy) ? d.accuracy.toFixed(2) : "-";
  tagGatewayCountEl.textContent = d.gateway_count ?? "-";
  tagDetectedFloorEl.textContent = d.detected_floor ?? "-";
  tagHeldEl.textContent = d.is_held ? "Yes" : "No";
  tagGeometryScoreEl.textContent = Number.isFinite(d.geometry_score) ? d.geometry_score.toFixed(2) : "-";
  tagRawXEl.textContent = Number.isFinite(d.raw_x) ? d.raw_x.toFixed(2) : "-";
  tagRawZEl.textContent = Number.isFinite(d.raw_z) ? d.raw_z.toFixed(2) : "-";
  tagPrevXEl.textContent = Number.isFinite(d.prev_x) ? d.prev_x.toFixed(2) : "-";
  tagPrevZEl.textContent = Number.isFinite(d.prev_z) ? d.prev_z.toFixed(2) : "-";
  tagLastUpdateAgeEl.textContent = `${Math.max(0, Math.floor(ageMs / 1000))}s ago`;

  updateSelectedGatewayDebugPanel(normalizedTagMac);
  updateSelectedGatewayMiniTable(normalizedTagMac);
  updateRawBeaconDiagnosticsPanel(normalizedTagMac);
  updateCompareModePanel(normalizedTagMac);
  updateLocalHistorySummaryPanel(normalizedTagMac);
}

// =========================
// BEACON DATA PIPELINE
// =========================
function addBeaconGatewayTagData(tagMac, gatewayMac, data) {
  const normalizedTagMac = normalizeMac(tagMac);
  const normalizedGatewayMac = normalizeMac(gatewayMac);
  if (!normalizedTagMac || !normalizedGatewayMac) return;

  const key = `${normalizedGatewayMac}_${normalizedTagMac}`;
  beaconGatewayTagMap.set(key, {
    gateway_mac: normalizedGatewayMac,
    tag_mac: normalizedTagMac,
    rssi: data?.rssi ?? data?.rssi_avg ?? null,
    timestamp: data?.timestamp ?? null,
    last_update: Date.now(),
  });
}

function handleIncomingBeaconData(data) {
  if (Array.isArray(data)) {
    data.forEach((item) => {
      if (item?.tag_mac && item?.gateway_mac) {
        addBeaconGatewayTagData(item.tag_mac, item.gateway_mac, item);
      }
    });
  } else if (data?.beacons && Array.isArray(data.beacons)) {
    const gatewayMac = data.gateway_mac || "Unknown";
    data.beacons.forEach((beacon) => {
      if (beacon?.tag_mac) {
        addBeaconGatewayTagData(beacon.tag_mac, gatewayMac, beacon);
      }
    });
  } else if (data?.tag_mac && data?.gateway_mac) {
    addBeaconGatewayTagData(data.tag_mac, data.gateway_mac, data);
  } else if (typeof data === "object" && data && !Array.isArray(data)) {
    Object.keys(data).forEach((key) => {
      if (!key.includes("_")) return;
      const parts = key.split("_");
      if (parts.length !== 2) return;
      addBeaconGatewayTagData(parts[1], parts[0], data[key]);
    });
  }

  if (selectedTagMac) {
    updateRawBeaconDiagnosticsPanel(selectedTagMac);
    updateCompareModePanel(selectedTagMac);
  }
}

function cleanupOldBeaconData(maxAgeMs = CONFIG.BEACON_MAX_AGE_MS) {
  const now = Date.now();
  for (const [key, value] of beaconGatewayTagMap.entries()) {
    if (now - (value.last_update || 0) > maxAgeMs) {
      beaconGatewayTagMap.delete(key);
    }
  }
}

// =========================
// MODEL LOADER
// =========================
const loader = new GLTFLoader();

loader.load(
  "./model/CP3D3.glb",
  (gltf) => {
    const model = gltf.scene;
    scene.add(model);
    modelRoot = model;
    modelRoot.add(tagGroup);
    modelRoot.add(gatewayGroup);
    modelRoot.add(linkGroup);
    modelRoot.add(heatmapGroup);

    clickableMeshes = [];
    modelRoot.traverse((obj) => {
      if (obj.isMesh) {
        clickableMeshes.push(obj);
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });

    console.log("✅ clickable meshes:", clickableMeshes.length);

    if (ENABLE_FLOOR5_HELPER) {
      createFloor5CeilingHelper();
    }

    const boxCam = new THREE.Box3().setFromObject(model);
    const sizeCam = boxCam.getSize(new THREE.Vector3());
    const centerCam = boxCam.getCenter(new THREE.Vector3());
    const maxDim = Math.max(sizeCam.x, sizeCam.y, sizeCam.z);

    const fov = (camera.fov * Math.PI) / 180;
    let dist = (maxDim / 2) / Math.tan(fov / 2);
    dist *= 1.4;

    camera.near = dist / 100;
    camera.far = dist * 100;
    camera.updateProjectionMatrix();

    camera.position.set(centerCam.x + dist, centerCam.y + dist * 0.6, centerCam.z + dist);
    camera.lookAt(centerCam);

    controls.target.copy(centerCam);
    controls.update();

    if (DEBUG_MODE) {
      scene.add(new THREE.Box3Helper(boxCam, 0x00ff00));
    }

    console.log("📦 sizeCam:", sizeCam);
    console.log("✅ Model loaded.");
    if (viewerLoadingEl) viewerLoadingEl.style.display = "none";

    if (showAllFloors) {
      loadAllGateways().catch(console.error);
    } else {
      loadGatewaysForFloor(currentFloor).catch(console.error);
    }
  },
  undefined,
  (error) => {
    console.error("❌ Load error:", error);
    if (viewerLoadingEl) viewerLoadingEl.textContent = "Load model failed";
  }
);

// =========================
// INTERACTION
// =========================
function handleTagSelectionClick(event) {
  if (!renderer || !camera) return;

  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);

  const hits = raycaster.intersectObjects(tagGroup.children, false);
  if (!hits.length) {
    selectedTagMac = null;
    updateSelectedTagPanel(null);

    for (const marker of tagMarkers.values()) {
      updateTagAppearance(marker);
    }

    resetGatewayHighlight();
    clearTagGatewayLinks();
    return;
  }

  const marker = hits[0].object;
  const tagMac = normalizeMac(marker.userData?.tag_mac);
  if (!tagMac) return;

  selectedTagMac = tagMac;
  updateSelectedTagPanel(tagMac);

  for (const tagMarker of tagMarkers.values()) {
    updateTagAppearance(tagMarker);
  }

  updateGatewayHighlightForSelectedTag();
  updateTagGatewayLinks();

  console.log("🎯 selected tag:", tagMac);
}

window.addEventListener("pointerdown", async (event) => {
  if (!placingGatewayMode) {
    handleTagSelectionClick(event);
    return;
  }

  if (!clickableMeshes.length || !modelRoot) return;

  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);

  const hits = raycaster.intersectObjects(clickableMeshes, true);
  if (!hits.length) return;

  const hit = hits[0];
  const hitPoint = hit.point.clone();

  const markerPos = hitPoint.clone();
  if (hit.face) {
    const normalWorld = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    markerPos.addScaledVector(normalWorld, markerRadius);
  }
  clickMarker.position.copy(markerPos);
  clickMarker.visible = true;

  const localScene = hitPoint.clone();
  modelRoot.worldToLocal(localScene);

  const db = localPointToSceneDb(localScene);

  debugLog("🎯 hit:", hit.object.name || hit.object.type);
  debugLog("📍 world:", hitPoint.x, hitPoint.y, hitPoint.z);
  debugLog("📍 localScene:", localScene.x, localScene.y, localScene.z);
  debugLog("✅ DB(scene-native):", db);

  console.log("DB CLICK RESULT:", {
    floor: currentFloor,
    x: db.x,
    y: db.y,
    z: db.z
  });

  const mac_address = (prompt("Gateway MAC (เช่น 9C:8C:D8:... หรือไม่มี : ก็ได้)") || "").trim();
  if (!mac_address) return;

  const name = (prompt("Gateway name (optional)") || "").trim();

  const ok = await saveGatewayToDB({
    mac_address,
    floor: currentFloor,
    x: db.x,
    y: db.y,
    z: db.z,
    name,
  });

  if (ok) {
    if (showAllFloors) {
      await loadAllGateways();
    } else {
      await loadGatewaysForFloor(currentFloor);
    }
    alert("✅ Saved gateway แล้ว");
  }
});

window.addEventListener("keydown", async (e) => {
  const tagName = document.activeElement?.tagName || "";
  const isTyping =
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    document.activeElement?.isContentEditable;

  if (isTyping) return;

  if (e.key === "g" || e.key === "G") {
    e.preventDefault();
    placingGatewayMode = !placingGatewayMode;
    console.log("🧷 placingGatewayMode =", placingGatewayMode);
    alert("placingGatewayMode = " + placingGatewayMode + "\n(กด G เพื่อสลับ)");
    return;
  }

  if (e.key === "e" || e.key === "E") {
    e.preventDefault();
    showTagDebugLabels = !showTagDebugLabels;
    console.log("🏷️ showTagDebugLabels =", showTagDebugLabels);
    updateAllTagDebugLabelsVisibility();
    alert("showTagDebugLabels = " + showTagDebugLabels + "\n(กด E เพื่อสลับ)");
    return;
  }

  if (e.key === "t" || e.key === "T") {
    e.preventDefault();
    setTagTrailsVisible(!showTagTrails);
    return;
  }

  if (e.key === "h" || e.key === "H") {
    e.preventDefault();
    setHeatmapVisible(!showHeatmap);
    return;
  }

  if (e.key === "c" || e.key === "C") {
    e.preventDefault();
    clearHeatmap();
    return;
  }

  if (e.key === "a" || e.key === "A") {
    e.preventDefault();

    showAllFloors = !showAllFloors;
    updateTopbarButtons();

    try {
      if (showAllFloors) {
        await loadAllGateways();
      } else {
        await loadGatewaysForFloor(currentFloor);
      }
    } catch (err) {
      console.error("❌ toggle all floors failed:", err);
    }

    updateTagVisibility();
    updateSystemStats();

    if (selectedTagMac) {
      updateSelectedTagPanel(selectedTagMac);
      updateSelectedGatewayDebugPanel(selectedTagMac);
      updateRawBeaconDiagnosticsPanel(selectedTagMac);
      updateCompareModePanel(selectedTagMac);
      updateLocalHistorySummaryPanel(selectedTagMac);
    }

    console.log("🌐 showAllFloors =", showAllFloors);
    return;
  }

  if (e.key === "ArrowUp") {
    e.preventDefault();
    setFloor(currentFloor + 1);
    console.log("🏢 floor =", currentFloor);
    return;
  }

  if (e.key === "ArrowDown") {
    e.preventDefault();
    setFloor(currentFloor - 1);
    console.log("🏢 floor =", currentFloor);
    return;
  }
});

window.addEventListener("resize", () => {
  const width = viewerEl.clientWidth;
  const height = viewerEl.clientHeight;

  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
});

// =========================
// SOCKET HANDLERS
// =========================
const socket = io(BASE_URL || window.location.origin, {
  transports: ["websocket", "polling"],
});

socket.on("connect", () => {
  console.log("🟢 Socket connected:", socket.id);
  setConnectionStatus("connected");
});

socket.on("disconnect", () => {
  console.log("🔴 Socket disconnected");
  setConnectionStatus("disconnected");
});

socket.on("beacon_data", (data) => {
  handleIncomingBeaconData(data);
});

socket.on("tag_position", (data) => {
  console.log("📡 tag_position:", data);
  upsertTagMarker(data);

  console.log(
    "TAG MARKER COUNT:",
    tagMarkers.size,
    "state:",
    data.state,
    "confidence:",
    data.confidence,
    "held:",
    data.is_held,
    "filtered:",
    [data.x, data.z],
    "raw:",
    [data.raw_x, data.raw_z],
    "prev:",
    [data.prev_x, data.prev_z],
    "gateways:",
    data.selected_gateways
  );

  updateTagVisibility();
});

// =========================
// TIMERS
// =========================
setInterval(() => {
  cleanupOldBeaconData();

  if (selectedTagMac) {
    updateSelectedTagPanel(selectedTagMac);
    updateRawBeaconDiagnosticsPanel(selectedTagMac);
    updateCompareModePanel(selectedTagMac);
    updateLocalHistorySummaryPanel(selectedTagMac);
  }
}, 1000);

// =========================
// RENDER LOOP
// =========================
function animate() {
  requestAnimationFrame(animate);

  controls.update();

  if (showHeatmap && heatmapCellMap.size > 0) {
    updateHeatmapFade();
  }

  const now = Date.now();

  for (const marker of tagMarkers.values()) {
    const target = marker.userData?.targetPosition;
    if (!target) continue;

    const confidence = Math.max(0, Math.min(1, marker.userData?.confidence ?? 0.5));
    const alpha = TAG_BASE_LERP_ALPHA + (TAG_MAX_LERP_ALPHA - TAG_BASE_LERP_ALPHA) * confidence;

    marker.position.lerp(target, alpha);

    const age = now - (marker.userData?.lastUpdateTs || 0);
    if (age > TAG_STALE_MS) {
      marker.userData.state = "stale";
    }

    updateTagAppearance(marker);

    const label = marker.userData?.debugLabel;
    if (label) {
      label.visible = showTagDebugLabels && marker.visible;
    }
  }

  renderer.render(scene, camera);
}

animate();
