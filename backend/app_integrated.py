"""
Integrated Flask + WebSocket Server
รัน Flask Backend และ WebSocket Server พร้อมกัน
"""

from flask import Flask, request, jsonify, send_from_directory
from flask_socketio import SocketIO, emit
from flask_cors import CORS
import logging
import os
import threading
import asyncio
import time
from collections import deque, defaultdict
from typing import Dict, List, Optional, Tuple, Any

# Import modules
from database import get_database
from websocket_server import BLEWebSocketServer
from trilateration_algorithm import TrilaterationCalculator
#from kalman_filter import KalmanFilter
from auth import AuthManager


# ==================== Configuration ====================

RSSI_WINDOW_SIZE = 7          # Moving average size ต่อ tag ต่อ gateway
RSSI_MARGIN_DB = 6            # floor switch threshold
STABLE_COUNT_REQUIRED = 3     # ต้องชนะต่อเนื่องกี่รอบก่อนย้ายชั้น

RSSI_SPIKE_THRESHOLD_DB = 15.0      # ถ้า RSSI ต่างจาก median เกินนี้ ให้ถือว่า spike
MIN_GEOMETRY_SCORE = 6.0            # พื้นที่สามเหลี่ยมขั้นต่ำแบบคร่าว ๆ
MAX_SELECTED_GATEWAYS = 4           # ใช้ top N หลังคัด quality
MAX_ACCEPTABLE_ACCURACY = 100.0      # กัน solver หลุดหนัก

TARGET_TAGS = {
    "907BC69298E4",
    "C4D36AD87AD8",
    "907BC6921E58",
}

MANUAL_POSITION_TAG = "MANUAL_TEST"
LIVE_TRACKING_TAG = "LIVE_TRACKING"

# scene-native floor render heights (Y axis in Three.js / scene)
FLOOR_RENDER_Y_MAP = {
    1: 47.5,
    2: 70.0,
    3: 88.0,
    4: 106.0,
    5: 123.0,
    6: 30.0,
}

TAG_RENDER_Y_OFFSET = 0.0


# ==================== Runtime State ====================

# Moving smoothing ต่อ Gateway
rssi_buffers = defaultdict(
    lambda: defaultdict(lambda: deque(maxlen=RSSI_WINDOW_SIZE))
)

# Floor stability state
tag_floor_state = defaultdict(lambda: {
    "current_floor": None,
    "history": deque(maxlen=5),
    "candidate_floor": None,
    "candidate_count": 0,
})

# Lightweight Kalman per tag
tag_kalman_state = defaultdict(lambda: {
    "initialized": False,
    "x": 0.0,
    "y": 0.0,
    "vx": 0.0,
    "vy": 0.0,
})

tracking_active = False
tracking_thread = None

JITTER_IGNORE_DISTANCE = 1.0
FORCE_SAVE_DISTANCE = 5.0
IDLE_HEARTBEAT_SEC = 5.0
MOVING_HEARTBEAT_SEC = 3.0
LOST_TIMEOUT_SEC = 20.0

tag_runtime_state = defaultdict(lambda: {
    "last_state": "init",
    "last_confidence": 0.0,
    "last_geometry_score": 0.0,
    "last_accuracy": None,
    "last_is_held": False,

    "last_seen_at": 0.0,
    "last_saved_at": 0.0,
    "last_saved_x": None,
    "last_saved_y": None,
    "last_saved_z": None,
    "last_saved_floor": None,

    "current_session_floor": None,
    "current_session_id": None,
    "is_lost": False,
})

# ==================== Floor Bounds ====================

# ปรับตามขนาดแปลนจริงของแต่ละชั้น
# format: floor -> (min_x, max_x, min_y, max_y)
FLOOR_BOUNDS = {
    2: None,
    3: (0.0, 80.0, 0.0, 45.0),
    4: (0.0, 80.0, 0.0, 45.0),
    5: (0.0, 80.0, 0.0, 45.0),
}

# ถ้ากระโดดเกินค่านี้ใน 1 รอบ ให้ถือว่าไม่น่าเชื่อ
MAX_POSITION_JUMP_METERS = 8.0

# ==================== Last Valid Position ====================

# เก็บตำแหน่งล่าสุดที่ valid ของแต่ละ tag
last_valid_positions: Dict[str, Tuple[float, float]] = {}

# ==================== Logging ====================

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)


# ==================== Flask / SocketIO ====================

app = Flask(__name__)
app.config["SECRET_KEY"] = "ble-trilateration-secret-key"
CORS(app)

socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")


# ==================== Core Services ====================

db_path = os.path.join(os.path.dirname(__file__), "ble_trilateration.db")
db = get_database(db_path)
db.refresh_gateway_cache()
logger.info("Database initialized at: %s", os.path.abspath(db_path))

auth_manager = AuthManager()

ws_server = BLEWebSocketServer(
    host="0.0.0.0",
    port=8012,
    secret_key="ble-kku-secret-key-2025"
)

trilateration = TrilaterationCalculator()
#kalman_filter = KalmanFilter()


# ==================== Helpers ====================

def distance_2d(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
    dx = p1[0] - p2[0]
    dy = p1[1] - p2[1]
    return (dx * dx + dy * dy) ** 0.5


def normalize_mac(mac: str) -> str:
    """Normalize MAC address -> no colon + uppercase"""
    return str(mac).replace(":", "").upper().strip()


def get_floor_z(floor: int) -> float:
    """
    ค่าความสูงกลางของแต่ละชั้น (เมตร)
    ใช้ชั่วคราวสำหรับ tag / visualization
    จนกว่าจะมี 3D trilateration จริง
    """
    return float(FLOOR_RENDER_Y_MAP.get(floor, 0.0))


def get_tag_y(floor: int, measured_y: Optional[float] = None) -> float:
    """
    scene-native Y ของ tag
    ตอนนี้ยังใช้ความสูงประจำชั้นไปก่อน
    ถ้ามี measured_y จริงในอนาคตค่อยสลับมาใช้
    """
    if measured_y is not None:
        return float(measured_y)
    return float(FLOOR_RENDER_Y_MAP.get(floor, 1.0) + TAG_RENDER_Y_OFFSET)


def get_gateway_z(gateway: Dict[str, Any]) -> float:
    """
    คืนค่า z ของ gateway จาก DB เป็นหลัก
    ถ้าไม่มีจริงค่อย fallback จาก floor
    """
    z = gateway.get("z")
    if z is None:
        return float(get_floor_z(gateway.get("floor", 0)))
    return float(z)


def parse_json_body() -> Dict[str, Any]:
    """อ่าน JSON body แบบปลอดภัย"""
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def to_int(value: Any, field_name: str) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid integer for field '{field_name}'")


def to_float(value: Any, field_name: str) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid number for field '{field_name}'")

def safe_float(value: Any, default: Optional[float] = None) -> Optional[float]:
    """
    แปลงค่าเป็น float แบบปลอดภัย
    คืน default ถ้าแปลงไม่ได้
    """
    try:
        return float(value)
    except (TypeError, ValueError):
        return default
    
def get_date_range_params() -> Tuple[Optional[str], Optional[str]]:
    """
    รับ start/end จาก query string แล้ว normalize ให้ใช้กับ SQLite ได้
    รองรับรูปแบบ YYYY-MM-DD
    """
    start = request.args.get("start", type=str)
    end = request.args.get("end", type=str)

    if start:
        start = f"{start} 00:00:00"

    if end:
        end = f"{end} 23:59:59"

    return start, end

def ensure_gateway_api_model(gateway: Dict[str, Any]) -> Dict[str, Any]:
    """
    ทำให้ gateway ที่ส่งออก API มี z เสมอ
    """
    gw = dict(gateway)
    gw["z"] = get_gateway_z(gw)
    return gw


def smooth_rssi(tag_mac: str, gateway_mac: str, rssi: float) -> Tuple[float, float, float]:
    """
    Robust smoothing per tag per gateway
    return: (smoothed_rssi, median_rssi, variance)
    """
    buf = rssi_buffers[tag_mac][gateway_mac]
    buf.append(float(rssi))

    values = list(buf)
    values_sorted = sorted(values)

    n = len(values_sorted)
    median = values_sorted[n // 2]

    if n >= 5:
        trimmed = values_sorted[1:-1]
    else:
        trimmed = values_sorted

    smoothed = sum(trimmed) / len(trimmed)

    mean = sum(values) / len(values)
    variance = sum((v - mean) ** 2 for v in values) / len(values)

    return smoothed, median, variance

def is_rssi_spike(tag_mac: str, gateway_mac: str, rssi: float) -> bool:
    """
    ตรวจว่า RSSI ใหม่กระโดดจากค่ากลางเดิมแรงเกินไปหรือไม่
    """
    buf = rssi_buffers[tag_mac][gateway_mac]
    if len(buf) < 3:
        return False

    values = sorted(buf)
    median = values[len(values) // 2]
    return abs(float(rssi) - median) > RSSI_SPIKE_THRESHOLD_DB

def triangle_area(
    a: Tuple[float, float],
    b: Tuple[float, float],
    c: Tuple[float, float]
) -> float:
    return abs(
        a[0] * (b[1] - c[1]) +
        b[0] * (c[1] - a[1]) +
        c[0] * (a[1] - b[1])
    ) / 2.0

def geometry_score(anchors: List[Tuple[float, float]]) -> float:
    """
    วัดความกระจายของ anchors แบบง่าย
    ใช้พื้นที่สามเหลี่ยมที่ดีที่สุดจากชุด anchor ที่มี
    """
    if len(anchors) < 3:
        return 0.0

    best = 0.0
    n = len(anchors)

    for i in range(n):
        for j in range(i + 1, n):
            for k in range(j + 1, n):
                area = triangle_area(anchors[i], anchors[j], anchors[k])
                if area > best:
                    best = area

    return best

def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))

def calculate_confidence(
    gateway_count: int,
    accuracy: float,
    geom_score: float,
    is_held: bool
) -> float:
    gateway_score = clamp(gateway_count / 4.0, 0.0, 1.0)
    accuracy_score = clamp(1.0 - (accuracy / 12.0), 0.0, 1.0)
    geom_norm = clamp(geom_score / 20.0, 0.0, 1.0)
    hold_penalty = 0.25 if is_held else 0.0

    confidence = (
        0.35 * gateway_score +
        0.40 * accuracy_score +
        0.25 * geom_norm
    ) - hold_penalty

    return clamp(confidence, 0.0, 1.0)

def decide_tag_state(confidence: float, is_held: bool) -> str:
    if is_held:
        return "held"
    if confidence >= 0.75:
        return "tracked"
    if confidence >= 0.40:
        return "low_confidence"
    return "unstable"


def kalman_filter_position(tag_mac: str, measurement: Tuple[float, float]) -> Tuple[float, float]:
    """
    Lightweight Kalman per tag
    measurement = (x, y)
    """
    state = tag_kalman_state[tag_mac]
    mx, my = measurement

    # first-time init
    if not state["initialized"]:
        state["x"] = mx
        state["y"] = my
        state["vx"] = 0.0
        state["vy"] = 0.0
        state["initialized"] = True
        return mx, my

    # parameters
    alpha = 0.72  # position smoothing
    beta = 0.10   # velocity smoothing

    # prediction
    pred_x = state["x"] + state["vx"]
    pred_y = state["y"] + state["vy"]

    # update
    new_x = pred_x + alpha * (mx - pred_x)
    new_y = pred_y + alpha * (my - pred_y)

    new_vx = state["vx"] + beta * (mx - pred_x)
    new_vy = state["vy"] + beta * (my - pred_y)

    # save state
    state["x"] = new_x
    state["y"] = new_y
    state["vx"] = new_vx
    state["vy"] = new_vy

    return new_x, new_y


def detect_floor(gateway_tag_data: Dict[str, float]) -> Optional[int]:
    """
    Detect floor using RSSI clustering
    """
    floor_rssi_map: Dict[int, List[float]] = {}

    for gateway_mac, rssi in gateway_tag_data.items():
        gateway = db.get_gateway_cached(gateway_mac)
        if not gateway:
            continue

        floor = gateway["floor"]
        floor_rssi_map.setdefault(floor, []).append(rssi)

    if not floor_rssi_map:
        return None

    floor_scores = {}
    for floor, rssi_list in floor_rssi_map.items():
        top_rssi = sorted(rssi_list, reverse=True)[:3]
        avg_rssi = sum(top_rssi) / len(top_rssi)
        floor_scores[floor] = avg_rssi

    return max(floor_scores, key=floor_scores.get)


def detect_floor_stable(tag_mac: str, gateway_tag_data: Dict[str, float]) -> Optional[int]:
    """
    Anti-jump floor detection
    """
    floor_rssi_map: Dict[int, List[float]] = {}

    for gateway_mac, rssi in gateway_tag_data.items():
        gateway = db.get_gateway_cached(gateway_mac)
        if not gateway:
            continue

        floor = gateway["floor"]
        floor_rssi_map.setdefault(floor, []).append(float(rssi))

    if not floor_rssi_map:
        return None

    floor_best: Dict[int, float] = {}
    for floor, rssi_list in floor_rssi_map.items():
        top_values = sorted(rssi_list, reverse=True)[:2]
        floor_best[floor] = sum(top_values) / len(top_values)

    state = tag_floor_state[tag_mac]

    # strongest floor this round
    new_floor = max(floor_best, key=floor_best.get)
    new_rssi = floor_best[new_floor]

    # voting window
    state["history"].append(new_floor)
    vote_floor = max(
        set(state["history"]),
        key=lambda f: state["history"].count(f)
    )

    current_floor = state["current_floor"]

    # first time
    if current_floor is None:
        state["current_floor"] = vote_floor
        return vote_floor

    current_rssi = floor_best.get(current_floor, -999)
    rssi_ok = (new_rssi - current_rssi) >= RSSI_MARGIN_DB

    # still on same floor
    if vote_floor == current_floor:
        state["candidate_floor"] = None
        state["candidate_count"] = 0
        return current_floor

    # not strong enough yet
    if not rssi_ok:
        return current_floor

    # require consecutive wins
    if state["candidate_floor"] != vote_floor:
        state["candidate_floor"] = vote_floor
        state["candidate_count"] = 1
        return current_floor

    state["candidate_count"] += 1

    if state["candidate_count"] >= STABLE_COUNT_REQUIRED:
        state["current_floor"] = vote_floor
        state["candidate_floor"] = None
        state["candidate_count"] = 0
        return vote_floor

    return current_floor

def solve_position_from_anchors_and_distances(
    anchors: List[Tuple[float, float]],
    distances: List[float],
    bounds: Optional[Tuple[float, float, float, float]] = None,
    fallback_position: Optional[Tuple[float, float]] = None
) -> Optional[Tuple[float, float]]:
    """
    แปลง anchors + distances -> beacons แล้ว solve ตำแหน่ง 2D
    """
    if len(anchors) != len(distances):
        raise ValueError("anchors and distances length mismatch")

    if len(anchors) < 3:
        return None

    beacons = [
        (float(x), float(y), float(d))
        for (x, y), d in zip(anchors, distances)
    ]

    # เรียงตามระยะใกล้ -> ไกล
    beacons.sort(key=lambda item: item[2])

    # ใช้ไม่เกิน 5 ตัว
    beacons = beacons[:5]

    position = trilateration.trilaterate_least_squares(beacons)
    if position is None:
        return fallback_position

    if bounds is not None and not trilateration.is_position_in_bounds(position, bounds):
        return fallback_position if fallback_position is not None else position

    return position


def distance_xz(ax: float, az: float, bx: float, bz: float) -> float:
    dx = ax - bx
    dz = az - bz
    return (dx * dx + dz * dz) ** 0.5


def should_record_tracking(runtime: Dict[str, Any], x: float, y: float, z: float, floor: int, now_ts: float) -> Tuple[bool, str]:
    """
    ตัดสินใจว่าควร save history หรือไม่
    """
    if runtime["last_saved_at"] <= 0:
        return True, "first_seen"

    last_x = runtime["last_saved_x"]
    last_z = runtime["last_saved_z"]
    last_floor = runtime["last_saved_floor"]

    if last_x is None or last_z is None:
        return True, "first_seen"

    if floor != last_floor:
        return True, "floor_changed"

    dist = distance_xz(x, z, last_x, last_z)
    elapsed = now_ts - runtime["last_saved_at"]

    is_moving = dist >= JITTER_IGNORE_DISTANCE
    heartbeat_sec = MOVING_HEARTBEAT_SEC if is_moving else IDLE_HEARTBEAT_SEC

    if dist >= FORCE_SAVE_DISTANCE:
        return True, "moved_far"

    if dist < JITTER_IGNORE_DISTANCE and elapsed < heartbeat_sec:
        return False, "small_jitter"

    if elapsed >= heartbeat_sec:
        return True, "heartbeat"

    return False, "skip"


def handle_tag_found(tag_mac: str, floor: int, x: float, y: float, z: float) -> None:
    runtime = tag_runtime_state[tag_mac]
    if runtime["is_lost"]:
        db.add_floor_event(
            tag_mac=tag_mac,
            event_type="tag_found",
            from_floor=runtime["last_saved_floor"],
            to_floor=floor,
            x=x, y=y, z=z
        )
        db.open_floor_session(tag_mac, floor, x, y, z)
        runtime["current_session_floor"] = floor
        runtime["is_lost"] = False


def handle_floor_change(tag_mac: str, prev_floor: Optional[int], new_floor: int, x: float, y: float, z: float) -> None:
    runtime = tag_runtime_state[tag_mac]

    if prev_floor is not None and prev_floor != new_floor:
        db.close_floor_session(tag_mac, x, y, z)
        db.add_floor_event(
            tag_mac=tag_mac,
            event_type="floor_change",
            from_floor=prev_floor,
            to_floor=new_floor,
            x=x, y=y, z=z
        )
        db.open_floor_session(tag_mac, new_floor, x, y, z)
        runtime["current_session_floor"] = new_floor
        return

    if runtime["current_session_floor"] is None:
        db.open_floor_session(tag_mac, new_floor, x, y, z)
        runtime["current_session_floor"] = new_floor


def check_and_mark_tag_lost(now_ts: float) -> None:
    for tag_mac, runtime in tag_runtime_state.items():
        last_seen_at = runtime.get("last_seen_at", 0.0)
        if last_seen_at <= 0:
            continue

        if runtime.get("is_lost"):
            continue

        if now_ts - last_seen_at > LOST_TIMEOUT_SEC:
            db.add_floor_event(
                tag_mac=tag_mac,
                event_type="tag_lost",
                from_floor=runtime.get("last_saved_floor"),
                to_floor=None,
                x=runtime.get("last_saved_x"),
                y=runtime.get("last_saved_y"),
                z=runtime.get("last_saved_z"),
            )
            db.close_floor_session(
                tag_mac,
                runtime.get("last_saved_x"),
                runtime.get("last_saved_y"),
                runtime.get("last_saved_z"),
            )
            runtime["is_lost"] = True
            runtime["current_session_floor"] = None

# ==================== Tag Position Pipeline ====================

def calculate_tag_positions(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """
    คำนวณตำแหน่งหลาย tag พร้อมกัน
    """
    try:
        tag_gateway_map: Dict[str, Dict[str, float]] = {}

        if isinstance(data, dict):
            for key, value in data.items():
                if "_" not in str(key):
                    continue

                parts = str(key).split("_")
                if len(parts) < 2:
                    continue

                gateway_mac = normalize_mac(parts[0])
                tag_mac_raw = "_".join(parts[1:])
                tag_mac = normalize_mac(tag_mac_raw)

                if TARGET_TAGS and tag_mac not in TARGET_TAGS:
                    continue

                if not isinstance(value, dict) or "rssi" not in value:
                    continue

                rssi = safe_float(value.get("rssi"), None)
                if rssi is None:
                    logger.warning(
                        "Skipping invalid RSSI from gateway=%s tag=%s raw_value=%s",
                        gateway_mac, tag_mac, value.get("rssi")
                    )
                    continue

                tag_gateway_map.setdefault(tag_mac, {})
                tag_gateway_map[tag_mac][gateway_mac] = rssi

        logger.info("calculate_tag_positions: incoming_tags=%s", list(tag_gateway_map.keys()))

        results = []
        tag_debug_summary = []

        for tag_mac, gateway_tag_data in tag_gateway_map.items():
            logger.info("----- TAG START: %s -----", tag_mac)
            logger.info("TAG %s raw gateway count=%d", tag_mac, len(gateway_tag_data))
            logger.info("TAG %s raw gateway RSSI=%s", tag_mac, gateway_tag_data)

            if len(gateway_tag_data) < 3:
                logger.warning("TAG %s skipped: not enough raw gateways (%d)", tag_mac, len(gateway_tag_data))
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "not_enough_raw_gateways",
                    "raw_gateway_count": len(gateway_tag_data)
                })
                continue

            detected_floor = detect_floor_stable(tag_mac, gateway_tag_data)
            logger.info("TAG %s detected_floor=%s", tag_mac, detected_floor)

            if detected_floor is None:
                logger.warning("TAG %s skipped: detected_floor is None", tag_mac)
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "detected_floor_none"
                })
                continue

            gateway_candidates: List[Tuple[float, float, float, str, float]] = []
            # (score, x, z, gateway_mac, smooth_rssi)

            for gateway_mac, raw_rssi in gateway_tag_data.items():
                gateway = db.get_gateway_cached(gateway_mac)

                if not gateway:
                    logger.warning("TAG %s gateway %s skipped: not found in DB", tag_mac, gateway_mac)
                    continue

                # บังคับแปลง type ให้แน่ใจก่อนใช้
                raw_rssi_f = safe_float(raw_rssi, None)
                gw_x = safe_float(gateway.get("x"), None)
                gw_y = safe_float(gateway.get("y"), None)
                gw_z = safe_float(gateway.get("z"), None)

                if raw_rssi_f is None:
                    logger.warning(
                        "TAG %s gateway %s skipped: invalid raw_rssi=%s",
                        tag_mac, gateway_mac, raw_rssi
                    )
                    continue

                if gw_x is None or gw_y is None:
                    logger.warning(
                        "TAG %s gateway %s skipped: invalid gateway coordinates x=%s y=%s z=%s",
                        tag_mac, gateway_mac, gateway.get("x"), gateway.get("y"), gateway.get("z")
                    )
                    continue

                if gw_z is None:
                    gw_z = get_gateway_z(gateway)

                if gateway["floor"] != detected_floor:
                    logger.info(
                        "TAG %s gateway %s skipped: floor mismatch gateway_floor=%s detected_floor=%s",
                        tag_mac, gateway_mac, gateway["floor"], detected_floor
                    )
                    continue

                if is_rssi_spike(tag_mac, gateway_mac, raw_rssi_f):
                    logger.warning(
                        "TAG %s gateway %s spike rejected raw_rssi=%.2f",
                        tag_mac, gateway_mac, raw_rssi_f
                    )
                    continue

                smooth_value, median_value, variance = smooth_rssi(tag_mac, gateway_mac, raw_rssi_f)

                # score = RSSI ที่ดี + variance ต่ำ
                quality_score = smooth_value - (variance * 0.35)

                gateway_candidates.append((
                    float(quality_score),
                    float(gw_x),
                    float(gw_z),
                    gateway_mac,
                    float(smooth_value)
                ))

                logger.info(
                    "TAG %s candidate gateway=%s raw_rssi=%.2f median=%.2f smooth=%.2f variance=%.2f score=%.2f pos=(x=%.2f, z=%.2f, y=%.2f)",
                    tag_mac,
                    gateway_mac,
                    raw_rssi_f,
                    float(median_value),
                    float(smooth_value),
                    float(variance),
                    float(quality_score),
                    float(gw_x),
                    float(gw_z),
                    float(gw_y)
                )

            if len(gateway_candidates) < 3:
                logger.warning(
                    "TAG %s skipped: not enough floor-matched gateways after filtering (%d)",
                    tag_mac, len(gateway_candidates)
                )
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "not_enough_floor_matched_gateways",
                    "floor": detected_floor,
                    "gateway_candidates": len(gateway_candidates)
                })
                continue

            gateway_candidates.sort(key=lambda item: item[0], reverse=True)
            gateway_candidates = gateway_candidates[:MAX_SELECTED_GATEWAYS]

            beacon_positions = [(x, z) for score, x, z, gateway_mac, smooth_rssi in gateway_candidates]
            rssi_values = [smooth_rssi for score, x, z, gateway_mac, smooth_rssi in gateway_candidates]

            logger.info(
                "TAG %s selected gateways=%s",
                tag_mac,
                [
                    {
                        "gateway_mac": gateway_mac,
                        "score": round(score, 2),
                        "smooth_rssi": round(smooth_rssi, 2),
                        "x": round(x, 2),
                        "z": round(z, 2),
                    }
                    for score, x, z, gateway_mac, smooth_rssi in gateway_candidates
                ]
            )

            if len(beacon_positions) < 3:
                logger.warning(
                    "TAG %s skipped: not enough beacon_positions after top-N selection (%d)",
                    tag_mac, len(beacon_positions)
                )
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "not_enough_beacon_positions",
                    "beacon_positions": len(beacon_positions)
                })
                continue

            geom_score = geometry_score(beacon_positions)
            logger.info("TAG %s geometry_score=%.3f", tag_mac, geom_score)

            prev_position = last_valid_positions.get(tag_mac)

            if geom_score < MIN_GEOMETRY_SCORE:
                logger.warning(
                    "TAG %s poor geometry: score=%.3f threshold=%.3f fallback=%s",
                    tag_mac, geom_score, MIN_GEOMETRY_SCORE, prev_position
                )
                if prev_position is None:
                    continue

            # 🚨 clear corrupted previous position
            if prev_position is not None:
                px, pz = prev_position
                if abs(px) > 300 or abs(pz) > 300:
                    logger.warning(
                        "TAG %s prev_position invalid, clearing fallback=%s",
                        tag_mac,
                        prev_position
                    )
                    prev_position = None
                    last_valid_positions.pop(tag_mac, None)
                    tag_kalman_state.pop(tag_mac, None)

            floor_bounds = FLOOR_BOUNDS.get(detected_floor)

            logger.info("TAG %s prev_position=%s floor_bounds=%s", tag_mac, prev_position, floor_bounds)

            position = trilateration.calculate_position_from_rssi(
                beacon_positions,
                rssi_values,
                bounds=floor_bounds,
                fallback_position=prev_position
            )

            logger.info("TAG %s solver_output position=%s", tag_mac, position)

            if not position:
                logger.warning("TAG %s skipped: solver returned None", tag_mac)
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "solver_returned_none"
                })
                continue

            raw_x, raw_z = position

            is_held = False

            if prev_position is not None:
                jump_distance = distance_2d((raw_x, raw_z), prev_position)
                logger.info(
                    "TAG %s jump_check prev=(%.2f, %.2f) new=(%.2f, %.2f) jump=%.2f threshold=%.2f",
                    tag_mac,
                    prev_position[0], prev_position[1],
                    raw_x, raw_z,
                    jump_distance,
                    MAX_POSITION_JUMP_METERS
                )

                if jump_distance > MAX_POSITION_JUMP_METERS:
                    logger.warning(
                        "TAG %s jump rejected -> hold previous: prev=(%.2f, %.2f), new=(%.2f, %.2f), jump=%.2f m",
                        tag_mac,
                        prev_position[0], prev_position[1],
                        raw_x, raw_z,
                        jump_distance
                    )
                    raw_x, raw_z = prev_position
                    is_held = True

            last_valid_positions[tag_mac] = (raw_x, raw_z)

            filtered_x, filtered_z = kalman_filter_position(tag_mac, (raw_x, raw_z))

            distances = [trilateration.rssi_to_distance(rssi) for rssi in rssi_values]
            beacons_with_distance = [
                (pos[0], pos[1], dist)
                for pos, dist in zip(beacon_positions, distances)
            ]

            accuracy = trilateration.calculate_error(
                (filtered_x, filtered_z),
                beacons_with_distance
            )

            # 🚨 Reject absurd solutions
            if accuracy > MAX_ACCEPTABLE_ACCURACY:
                logger.warning(
                    "TAG %s rejected: absurd accuracy %.2f position=(%.2f, %.2f)",
                    tag_mac, accuracy, filtered_x, filtered_z
                )
                tag_debug_summary.append({
                    "tag_mac": tag_mac,
                    "status": "skip",
                    "reason": "absurd_accuracy",
                    "accuracy": round(accuracy, 2)
                })
                continue

            tag_y = get_tag_y(detected_floor)

            confidence = calculate_confidence(
                gateway_count=len(beacon_positions),
                accuracy=accuracy,
                geom_score=geom_score,
                is_held=is_held
            )
            state_name = decide_tag_state(confidence, is_held)

            tag_runtime_state[tag_mac]["last_state"] = state_name
            tag_runtime_state[tag_mac]["last_confidence"] = confidence
            tag_runtime_state[tag_mac]["last_geometry_score"] = geom_score
            tag_runtime_state[tag_mac]["last_accuracy"] = accuracy
            tag_runtime_state[tag_mac]["last_is_held"] = is_held

            logger.info(
                "TAG %s render floor=%s tag_y=%.2f raw_position=(%.2f, %.2f)",
                tag_mac, detected_floor, tag_y, filtered_x, filtered_z
            )

            result = {
                "tag_mac": tag_mac,
                "x": round(filtered_x, 2),   # scene X
                "y": round(tag_y, 2),        # scene Y
                "z": round(filtered_z, 2),   # scene Z
                "floor": detected_floor,
                "accuracy": round(accuracy, 2),
                "gateway_count": len(beacon_positions),
                "confidence": round(confidence, 3),
                "state": state_name,
                "is_held": is_held,
                "geometry_score": round(geom_score, 3),
                "timestamp": time.time(),

                # debug เพิ่ม
                "raw_x": round(raw_x, 2),
                "raw_z": round(raw_z, 2),
                "prev_x": round(prev_position[0], 2) if prev_position is not None else None,
                "prev_z": round(prev_position[1], 2) if prev_position is not None else None,
                "detected_floor": detected_floor,
                "selected_gateways": [gateway_mac for score, x, z, gateway_mac, smooth_rssi in gateway_candidates],
                "selected_gateway_debug": [
                    {
                        "gateway_mac": gateway_mac,
                        "score": round(score, 2),
                        "smooth_rssi": round(smooth_rssi, 2),
                        "x": round(x, 2),
                        "z": round(z, 2),
                    }
                    for score, x, z, gateway_mac, smooth_rssi in gateway_candidates
                ],
                "raw_rssi_map": {
                    gateway_mac: gateway_tag_data.get(gateway_mac)
                    for score, x, z, gateway_mac, smooth_rssi in gateway_candidates
                }
            }

            now_ts = time.time()
            runtime = tag_runtime_state[tag_mac]
            runtime["last_seen_at"] = now_ts

            # update latest state ทุกครั้งที่ result valid
            db.upsert_latest_tag_state(
                tag_mac=tag_mac,
                x=filtered_x,
                y=tag_y,
                z=filtered_z,
                floor=detected_floor,
                accuracy=accuracy,
                confidence=confidence,
                gateway_count=len(beacon_positions),
                state=state_name,
                is_held=is_held,
                geometry_score=geom_score,
                last_seen_at=time.strftime("%Y-%m-%d %H:%M:%S"),
            )

            # ถ้า tag เคย lost แล้วกลับมาเจอ
            handle_tag_found(
                tag_mac=tag_mac,
                floor=detected_floor,
                x=filtered_x,
                y=tag_y,
                z=filtered_z,
            )

            # ถ้า floor เปลี่ยน หรือยังไม่มี session ให้จัดการ session
            prev_saved_floor = runtime.get("last_saved_floor")
            handle_floor_change(
                tag_mac=tag_mac,
                prev_floor=prev_saved_floor,
                new_floor=detected_floor,
                x=filtered_x,
                y=tag_y,
                z=filtered_z,
            )

            # ตัดสินใจว่าจะ save tracking history หรือไม่
            should_save, record_reason = should_record_tracking(
                runtime=runtime,
                x=filtered_x,
                y=tag_y,
                z=filtered_z,
                floor=detected_floor,
                now_ts=now_ts,
            )

            if should_save:
                db.add_position(
                    tag_mac=tag_mac,
                    floor=detected_floor,
                    x=filtered_x,
                    y=tag_y,
                    z=filtered_z,
                    confidence=confidence,
                    gateway_count=len(beacon_positions),
                    rssi_data=gateway_tag_data,
                    accuracy=accuracy,
                    record_reason=record_reason,
                )

                runtime["last_saved_at"] = now_ts
                runtime["last_saved_x"] = filtered_x
                runtime["last_saved_y"] = tag_y
                runtime["last_saved_z"] = filtered_z
                runtime["last_saved_floor"] = detected_floor
                runtime["is_lost"] = False

            logger.info("TAG %s final_result=%s", tag_mac, result)
            logger.info(
                "TAG %s result floor=%s raw=(%.2f, %.2f) filtered=(%.2f, %.2f) prev=%s held=%s acc=%.2f conf=%.2f gateways=%s",
                tag_mac,
                detected_floor,
                raw_x, raw_z,
                filtered_x, filtered_z,
                prev_position,
                is_held,
                accuracy,
                confidence,
                [gateway_mac for score, x, z, gateway_mac, smooth_rssi in gateway_candidates]
            )
            logger.info("----- TAG END: %s -----", tag_mac)

            tag_debug_summary.append({
                "tag_mac": tag_mac,
                "status": "ok",
                "reason": "position_emitted",
                "floor": detected_floor,
                "gateway_count": len(beacon_positions),
                "accuracy": round(accuracy, 2),
                "state": state_name
            })
            results.append(result)

        logger.info("calculate_tag_positions: total_results=%d", len(results))
        logger.info("calculate_tag_positions summary: %s", tag_debug_summary)

        # ตรวจ lost หลังจบรอบประมวลผลทุกครั้ง
        check_and_mark_tag_lost(time.time())
        return results

    except Exception as e:
        logger.error("Error calculating tag positions: %s", e, exc_info=True)
        return []


def on_beacon_data(data: Dict[str, Any]) -> None:
    """
    Callback ที่ถูกเรียกเมื่อได้รับข้อมูล beacon จาก EazyTrax
    ส่งข้อมูลไปยัง frontend ผ่าน SocketIO
    พร้อมคำนวณตำแหน่ง tag ด้วย trilateration
    """
    try:
        logger.debug("Incoming beacon keys: %s", list(data.keys())[:5])

        # ส่งข้อมูล beacon ดิบไปยัง frontend
        socketio.emit("beacon_data", data)

        # คำนวณตำแหน่ง tag
        positions = calculate_tag_positions(data)

        if not positions:
            logger.info("Cannot calculate tag position yet (need 3+ usable gateways)")
            return

        for position in positions:
            socketio.emit("tag_position", position)
            logger.info("TAG POSITION CALCULATED: %s", position)

    except Exception as e:
        logger.error("Error in beacon data callback: %s", e, exc_info=True)


ws_server.on_data_callback = on_beacon_data

# ==================== Static Files ====================

@app.route("/")
def index():
    """Serve frontend"""
    frontend_path = os.path.join(os.path.dirname(__file__), "..", "frontend")
    return send_from_directory(frontend_path, "index.html")


@app.route("/<path:filename>")
def serve_static(filename):
    """Serve static files"""
    frontend_path = os.path.join(os.path.dirname(__file__), "..", "frontend")
    return send_from_directory(frontend_path, filename)


# ==================== Authentication API ====================

@app.route("/api/auth/login", methods=["POST"])
def login():
    """Login endpoint"""
    try:
        data = parse_json_body()
        username = data.get("username")
        password = data.get("password")

        if not username or not password:
            return jsonify({
                "success": False,
                "error": "Username and password are required"
            }), 400

        if auth_manager.verify_credentials(username, password):
            token = auth_manager.generate_token(username)
            payload = auth_manager.verify_token(token)
            expires_at = payload.get("exp") if payload else None

            return jsonify({
                "success": True,
                "token": token,
                "username": username,
                "expires_at": expires_at
            })

        return jsonify({
            "success": False,
            "error": "Invalid username or password"
        }), 401

    except Exception as e:
        logger.error("Error during login: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/auth/verify", methods=["POST"])
def verify_token():
    """Verify JWT token"""
    try:
        auth_header = request.headers.get("Authorization")

        if not auth_header or not auth_header.startswith("Bearer "):
            return jsonify({
                "success": False,
                "error": "No token provided"
            }), 401

        token = auth_header.split(" ")[1]
        payload = auth_manager.verify_token(token)

        if payload:
            return jsonify({
                "success": True,
                "username": payload["username"]
            })

        return jsonify({
            "success": False,
            "error": "Invalid or expired token"
        }), 401

    except Exception as e:
        logger.error("Error verifying token: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# ==================== Gateway API ====================

@app.route("/api/gateways", methods=["GET"])
def get_gateways():
    """ดึงรายการ Gateways ทั้งหมด"""
    try:
        floor = request.args.get("floor", type=int)

        if floor is not None:
            gateways = db.get_gateways_by_floor(floor)
        else:
            gateways = db.get_all_gateways()

        gateways = [ensure_gateway_api_model(gw) for gw in gateways]

        return jsonify({
            "success": True,
            "gateways": gateways,
            "count": len(gateways)
        })

    except Exception as e:
        logger.error("Error getting gateways: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/gateways", methods=["POST"])
def add_gateway():
    """เพิ่ม Gateway ใหม่"""
    try:
        data = parse_json_body()

        required_fields = ["mac_address", "floor", "x", "y"]
        for field in required_fields:
            if field not in data:
                return jsonify({
                    "success": False,
                    "error": f"Missing required field: {field}"
                }), 400

        normalized_mac = normalize_mac(data["mac_address"])
        floor = to_int(data["floor"], "floor")
        x = to_float(data["x"], "x")
        y = to_float(data["y"], "y")
        z = to_float(data.get("z", get_floor_z(floor)), "z")

        if z < -10 or z > 300:
            logger.warning(
                "Gateway %s received unusual z value: %.3f on floor %s",
                normalized_mac, z, floor
            )

        logger.info(
            "Add/update gateway request: mac=%s floor=%s x=%.3f y=%.3f z=%.3f name=%s",
            normalized_mac, floor, x, y, z, data.get("name", "")
        )

        gateway_id = db.add_gateway(
            mac_address=normalized_mac,
            floor=floor,
            x=x,
            y=y,
            z=z,
            name=data.get("name", ""),
            description=data.get("description", "")
        )

        gateway = db.get_gateway(normalized_mac)
        gateway_model = ensure_gateway_api_model(gateway) if gateway else None

        return jsonify({
            "success": True,
            "message": "Gateway added successfully",
            "gateway_id": gateway_id,
            "gateway": gateway_model
        })

    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400

    except Exception as e:
        logger.error("Error adding gateway: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500

# ==================== Tag API ====================

@app.route("/api/tags/latest", methods=["GET"])
def api_get_latest_tags():
    try:
        floor = request.args.get("floor", type=int)
        tags = db.get_latest_tags(floor=floor)
        return jsonify({
            "success": True,
            "tags": tags
        })
    except Exception as e:
        logger.exception("api_get_latest_tags failed")
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route("/api/tag/<tag_mac>/history", methods=["GET"])
def api_get_tag_history(tag_mac):
    try:
        limit = request.args.get("limit", default=200, type=int)
        start, end = get_date_range_params()

        history = db.get_recent_positions_filtered(
            tag_mac=tag_mac,
            limit=limit,
            start=start,
            end=end,
        )

        return jsonify({
            "success": True,
            "tag_mac": tag_mac,
            "history": history
        })
    except Exception as e:
        logger.exception("api_get_tag_history failed")
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route("/api/tag/<tag_mac>/floor-events", methods=["GET"])
def api_get_tag_floor_events(tag_mac):
    try:
        limit = request.args.get("limit", default=100, type=int)
        start, end = get_date_range_params()

        events = db.get_tag_floor_events_filtered(
            tag_mac=tag_mac,
            limit=limit,
            start=start,
            end=end,
        )

        return jsonify({
            "success": True,
            "tag_mac": tag_mac,
            "events": events
        })
    except Exception as e:
        logger.exception("api_get_tag_floor_events failed")
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500

    
@app.route("/api/tag/<tag_mac>/floor-sessions", methods=["GET"])
def api_get_tag_floor_sessions(tag_mac):
    try:
        limit = request.args.get("limit", default=100, type=int)
        start, end = get_date_range_params()

        sessions = db.get_tag_floor_sessions_filtered(
            tag_mac=tag_mac,
            limit=limit,
            start=start,
            end=end,
        )

        return jsonify({
            "success": True,
            "tag_mac": tag_mac,
            "sessions": sessions
        })
    except Exception as e:
        logger.exception("api_get_tag_floor_sessions failed")
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500

# ==================== BLE Data Receiver API ====================

@app.route("/api/receiver/test", methods=["GET"])
def test_receiver():
    """ทดสอบ BLE Data Receiver"""
    try:
        latest_data = ws_server.get_latest_data()
        statistics = ws_server.get_statistics()

        combined_data = [
            {
                "gateway_mac": data["gateway_mac"],
                "rssi": data["rssi"],
                "distance": data["distance"],
                "count": 1
            }
            for data in latest_data.values()
        ]

        return jsonify({
            "success": True,
            "gateway_count": len(combined_data),
            "data": combined_data[:10],
            "target_visible": len(combined_data) > 0,
            "statistics": statistics
        })

    except Exception as e:
        logger.error("Error testing receiver: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/receiver/rssi", methods=["GET"])
def get_rssi_data():
    """ดึงข้อมูล RSSI จาก Receiver"""
    try:
        latest_data = ws_server.get_latest_data()

        rssi_data = {
            gw_mac: data["rssi"]
            for gw_mac, data in latest_data.items()
        }

        return jsonify({
            "success": True,
            "rssi_data": rssi_data,
            "gateway_count": len(rssi_data),
            "target_visible": len(rssi_data) > 0
        })

    except Exception as e:
        logger.error("Error getting RSSI data: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# ==================== Positioning API ====================

@app.route("/api/position/calculate", methods=["POST"])
def calculate_position():
    """คำนวณตำแหน่งจากข้อมูล RSSI"""
    try:
        data = parse_json_body()
        floor = to_int(data.get("floor", 5), "floor")

        latest_data = ws_server.get_latest_data()
        combined_data = list(latest_data.values())

        if len(combined_data) < 3:
            return jsonify({
                "success": False,
                "error": f"Not enough gateways (found {len(combined_data)}, need at least 3)"
            }), 400

        registered_gateways = db.get_gateways_by_floor(floor)

        if len(registered_gateways) < 3:
            return jsonify({
                "success": False,
                "error": f"Not enough registered gateways on floor {floor} (found {len(registered_gateways)}, need at least 3)"
            }), 400

        gateway_positions = {
            gw["mac_address"]: (gw["x"], gw["z"])
            for gw in registered_gateways
        }

        anchors = []
        distances = []

        for item in combined_data:
            gateway_mac = item["gateway_mac"]
            distance = item["distance"]

            if gateway_mac in gateway_positions:
                x, y = gateway_positions[gateway_mac]
                anchors.append((x, y))
                distances.append(distance)

        if len(anchors) < 3:
            return jsonify({
                "success": False,
                "error": f"Not enough matching gateways (found {len(anchors)}, need at least 3)"
            }), 400

        floor_bounds = FLOOR_BOUNDS.get(floor)

        position = solve_position_from_anchors_and_distances(
            anchors,
            distances,
            bounds=floor_bounds,
            fallback_position=None
        )
        if position is None:
            return jsonify({
                "success": False,
                "error": "Failed to calculate position (trilateration failed)"
            }), 500

        raw_x, raw_z = position
        filtered_x, filtered_z = kalman_filter_position(MANUAL_POSITION_TAG, (raw_x, raw_z))

        confidence = min(len(anchors) / 10.0, 1.0)
        position_y = get_tag_y(floor)

        db.add_position(
            tag_mac=MANUAL_POSITION_TAG,
            floor=floor,
            x=filtered_x,
            y=position_y,
            z=filtered_z,
            confidence=confidence,
            gateway_count=len(anchors)
        )

        return jsonify({
            "success": True,
            "position": {
                "floor": floor,
                "x": round(filtered_x, 2),
                "y": round(position_y, 2),
                "z": round(filtered_z, 2),
                "raw_x": round(raw_x, 2),
                "raw_y": round(position_y, 2),
                "raw_z": round(raw_z, 2)
            },
            "gateway_count": len(anchors),
            "confidence": confidence
        })

    except ValueError as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 400

    except Exception as e:
        logger.error("Error calculating position: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# ==================== WebSocket Events (Frontend) ====================

@socketio.on("connect")
def handle_connect():
    """Handle client connection"""
    logger.info("Frontend client connected: %s", request.sid)
    emit("connected", {"message": "Connected to server"})


@socketio.on("disconnect")
def handle_disconnect():
    """Handle client disconnection"""
    logger.info("Frontend client disconnected: %s", request.sid)


@socketio.on("start_tracking")
def handle_start_tracking(data):
    """เริ่มติดตามตำแหน่ง"""
    global tracking_active, tracking_thread

    data = data or {}
    floor = data.get("floor", 5)
    interval = data.get("interval", 2)

    try:
        floor = int(floor)
        interval = float(interval)
    except (TypeError, ValueError):
        emit("tracking_status", {
            "status": "error",
            "error": "Invalid floor or interval"
        })
        return

    if tracking_active:
        emit("tracking_status", {"status": "already_running"})
        return

    tracking_active = True

    def tracking_loop():
        """Loop สำหรับติดตามตำแหน่ง"""
        global tracking_active

        logger.info("Started tracking on floor %s", floor)

        while tracking_active:
            try:
                latest_data = ws_server.get_latest_data()
                combined_data = list(latest_data.values())

                if len(combined_data) < 3:
                    socketio.emit("tracking_error", {
                        "error": f"Not enough gateways (found {len(combined_data)})"
                    })
                    time.sleep(interval)
                    continue

                registered_gateways = db.get_gateways_by_floor(floor)
                gateway_positions = {
                    gw["mac_address"]: (gw["x"], gw["z"])
                    for gw in registered_gateways
                }

                anchors = []
                distances = []

                for item in combined_data:
                    gateway_mac = item["gateway_mac"]
                    distance = item["distance"]

                    if gateway_mac in gateway_positions:
                        x, y = gateway_positions[gateway_mac]
                        anchors.append((x, y))
                        distances.append(distance)

                if len(anchors) < 3:
                    socketio.emit("tracking_error", {
                        "error": f"Not enough matching gateways (found {len(anchors)})"
                    })
                    time.sleep(interval)
                    continue

                floor_bounds = FLOOR_BOUNDS.get(floor)
                prev_position = last_valid_positions.get(LIVE_TRACKING_TAG)

                position = solve_position_from_anchors_and_distances(
                    anchors,
                    distances,
                    bounds=floor_bounds,
                    fallback_position=prev_position
                )

                if position:
                    raw_x, raw_z = position
                    last_valid_positions[LIVE_TRACKING_TAG] = (raw_x, raw_z)
                    filtered_x, filtered_z = kalman_filter_position(LIVE_TRACKING_TAG, (raw_x, raw_z))

                    confidence = min(len(anchors) / 10.0, 1.0)
                    position_y = get_tag_y(floor)

                    db.add_position(
                        tag_mac=LIVE_TRACKING_TAG,
                        floor=floor,
                        x=filtered_x,
                        y=position_y,
                        z=filtered_z,
                        confidence=confidence,
                        gateway_count=len(anchors)
                    )

                    socketio.emit("position_update", {
                        "floor": floor,
                        "x": round(filtered_x, 2),
                        "y": round(position_y, 2),
                        "z": round(filtered_z, 2),
                        "gateway_count": len(anchors),
                        "gateways": combined_data
                    })

                time.sleep(interval)

            except Exception as e:
                logger.error("Error in tracking loop: %s", e, exc_info=True)
                socketio.emit("tracking_error", {"error": str(e)})
                time.sleep(interval)

        logger.info("Tracking stopped")

    tracking_thread = threading.Thread(target=tracking_loop, daemon=True)
    tracking_thread.start()

    emit("tracking_status", {"status": "started"})


@socketio.on("stop_tracking")
def handle_stop_tracking():
    """หยุดติดตามตำแหน่ง"""
    global tracking_active

    tracking_active = False
    emit("tracking_status", {"status": "stopped"})


# ==================== WebSocket Server Thread ====================

def run_websocket_server():
    """
    รัน WebSocket Server ใน thread แยก
    """
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    try:
        loop.run_until_complete(ws_server.start())
    except Exception as e:
        logger.error("WebSocket server error: %s", e, exc_info=True)


# ==================== Main ====================

if __name__ == "__main__":
    logger.info("Starting Integrated BLE Trilateration Server...")
    last_valid_positions.pop("C4D36AD87AD8", None)
    tag_kalman_state.pop("C4D36AD87AD8", None)
    #trilateration.kalman_filter = None
    logger.info("Cleared cached position states")
    logger.info("Database: %s", db.db_path)
    logger.info("Gateways registered: %s", db.get_gateway_count())

    token = ws_server.generate_jwt_token(client_id="eazytrax")

    logger.info("=" * 60)
    logger.info("WebSocket Configuration for EazyTrax")
    logger.info("=" * 60)
    logger.info("URL: ws://YOUR_IP_ADDRESS:8012/ws")
    logger.info("JWT Token: %s", token)
    logger.info("=" * 60)

    ws_thread = threading.Thread(target=run_websocket_server, daemon=True)
    ws_thread.start()
    logger.info("WebSocket Server started on port 8012")

    logger.info("Starting Flask Server on port 5000")
    socketio.run(
        app,
        host="0.0.0.0",
        port=5000,
        debug=False,
        allow_unsafe_werkzeug=True
    )
