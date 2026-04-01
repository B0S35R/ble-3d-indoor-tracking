"""
Database management สำหรับ BLE Trilateration System
"""

import threading
import sqlite3
import json
import logging
from typing import List, Dict, Optional

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class Database:
    """
    จัดการฐานข้อมูล SQLite สำหรับระบบ BLE Trilateration
    """

    def __init__(self, db_path: str = "ble_trilateration.db"):
        """
        เริ่มต้น Database

        Args:
            db_path: path ของไฟล์ฐานข้อมูล
        """
        self.db_path = db_path
        self._write_lock = threading.Lock()
        self._gateway_cache: Dict[str, Dict] = {}
        self.init_database()
        self.refresh_gateway_cache()
        logger.info("Database initialized at %s", db_path)

    def get_connection(self):
        """สร้าง connection ไปยังฐานข้อมูล"""
        conn = sqlite3.connect(
            self.db_path,
            timeout=10.0,
            check_same_thread=False
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 10000;")
        return conn

    def normalize_mac(self, mac_address: str) -> str:
        """Normalize MAC address -> no colon + uppercase"""
        return str(mac_address).replace(":", "").upper().strip()

    def ensure_column_exists(self, table_name: str, column_name: str, column_def: str) -> None:
        """
        เพิ่มคอลัมน์ให้ตาราง ถ้ายังไม่มี
        ใช้สำหรับ migration ของ DB เก่า
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute(f"PRAGMA table_info({table_name})")
        rows = cursor.fetchall()
        columns = [row["name"] for row in rows]

        if column_name not in columns:
            cursor.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_def}")
            conn.commit()
            logger.info("Added column '%s' to table '%s'", column_name, table_name)

        conn.close()

    def init_database(self):
        """สร้างตารางในฐานข้อมูล + migration สำหรับ schema เก่า"""
        conn = sqlite3.connect(
            self.db_path,
            timeout=10.0,
            check_same_thread=False
        )
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        try:
            cursor.execute("PRAGMA busy_timeout=10000;")

            try:
                cursor.execute("PRAGMA journal_mode=WAL;")
                cursor.execute("PRAGMA synchronous=NORMAL;")
                logger.info("WAL mode enabled")
            except sqlite3.OperationalError as e:
                logger.warning("Could not enable WAL mode at startup: %s", e)

            # ตาราง Gateways
            cursor.execute('''
                CREATE TABLE IF NOT EXISTS gateways (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mac_address TEXT UNIQUE NOT NULL,
                    floor INTEGER NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    z REAL,
                    name TEXT,
                    description TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            ''')

            # ตาราง Position History
            cursor.execute('''
                CREATE TABLE IF NOT EXISTS position_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tag_mac TEXT NOT NULL,
                    floor INTEGER NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    z REAL,
                    confidence REAL,
                    gateway_count INTEGER,
                    rssi_data TEXT,
                    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            ''')

            # ==================== Tracking History Tables ====================

            cursor.execute('''
                CREATE TABLE IF NOT EXISTS latest_tag_state (
                    tag_mac TEXT PRIMARY KEY,
                    x REAL,
                    y REAL,
                    z REAL,
                    floor INTEGER,
                    accuracy REAL,
                    confidence REAL,
                    gateway_count INTEGER,
                    state TEXT,
                    is_held INTEGER DEFAULT 0,
                    geometry_score REAL,
                    last_seen_at TEXT,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )
            ''')

            cursor.execute('''
                CREATE TABLE IF NOT EXISTS tag_floor_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tag_mac TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    from_floor INTEGER,
                    to_floor INTEGER,
                    x REAL,
                    y REAL,
                    z REAL,
                    timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
            ''')

            cursor.execute('''
                CREATE TABLE IF NOT EXISTS tag_floor_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tag_mac TEXT NOT NULL,
                    floor INTEGER NOT NULL,
                    entered_at TEXT NOT NULL,
                    exited_at TEXT,
                    duration_seconds REAL,
                    entry_x REAL,
                    entry_y REAL,
                    entry_z REAL,
                    exit_x REAL,
                    exit_y REAL,
                    exit_z REAL,
                    status TEXT NOT NULL DEFAULT 'open'
                )
            ''')

            # migration ของ position_history เดิม
            self.ensure_column_exists("position_history", "record_reason", "TEXT")
            self.ensure_column_exists("position_history", "accuracy", "REAL")

            # ตาราง Zones (สำหรับการแจ้งเตือน)
            cursor.execute('''
                CREATE TABLE IF NOT EXISTS zones (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    floor INTEGER NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    radius REAL NOT NULL,
                    color TEXT DEFAULT '#3498db',
                    enable_exit_alert INTEGER DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            ''')

            conn.commit()

        finally:
            conn.close()

        # ===== Migration สำหรับ DB เก่า =====
        self.ensure_column_exists("gateways", "z", "REAL")
        self.ensure_column_exists("position_history", "z", "REAL")

        # ===== Index สำหรับ performance =====
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute('CREATE INDEX IF NOT EXISTS idx_gateway_mac ON gateways(mac_address)')
        cursor.execute('CREATE INDEX IF NOT EXISTS idx_gateway_floor ON gateways(floor)')
        cursor.execute('CREATE INDEX IF NOT EXISTS idx_position_tag ON position_history(tag_mac)')
        cursor.execute('CREATE INDEX IF NOT EXISTS idx_position_timestamp ON position_history(timestamp)')
        cursor.execute('CREATE INDEX IF NOT EXISTS idx_position_tag_timestamp ON position_history(tag_mac, timestamp DESC)')
        cursor.execute('CREATE INDEX IF NOT EXISTS idx_position_floor_timestamp ON position_history(floor, timestamp DESC)')

        conn.commit()
        conn.close()

        logger.info("Database tables initialized")

    # ==================== Gateway Management ====================

    def add_gateway(
        self,
        mac_address: str,
        floor: int,
        x: float,
        y: float,
        z: float = None,
        name: str = None,
        description: str = None
    ) -> int:
        """
        เพิ่ม Gateway ใหม่

        Args:
            mac_address: MAC Address ของ Gateway
            floor: ชั้น
            x: พิกัด X
            y: พิกัด Y
            z: พิกัด Z / ความสูง
            name: ชื่อ Gateway (optional)
            description: คำอธิบาย (optional)

        Returns:
            ID ของ Gateway ที่เพิ่ม
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                mac_address = self.normalize_mac(mac_address)

                cursor.execute('''
                    INSERT INTO gateways (mac_address, floor, x, y, z, name, description)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                ''', (mac_address, floor, x, y, z, name, description))

                gateway_id = cursor.lastrowid
                conn.commit()

                logger.info(
                    "Added gateway %s at (x=%.3f, y=%.3f, z=%s) on floor %s",
                    mac_address, x, y, z, floor
                )
                return gateway_id

            except sqlite3.IntegrityError:
                logger.warning("Gateway %s already exists, updating instead", mac_address)

                cursor.execute('''
                    UPDATE gateways
                    SET floor = ?, x = ?, y = ?, z = ?, name = ?, description = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE mac_address = ?
                ''', (floor, x, y, z, name, description, mac_address))
                conn.commit()

                cursor.execute('SELECT id FROM gateways WHERE mac_address = ?', (mac_address,))
                gateway_id = cursor.fetchone()[0]
                return gateway_id

            finally:
                conn.close()

    def get_gateway(self, mac_address: str) -> Optional[Dict]:
        """
        ดึงข้อมูล Gateway จาก MAC Address

        Args:
            mac_address: MAC Address ของ Gateway

        Returns:
            ข้อมูล Gateway หรือ None
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        mac_address = self.normalize_mac(mac_address)

        cursor.execute('SELECT * FROM gateways WHERE mac_address = ?', (mac_address,))
        row = cursor.fetchone()

        conn.close()

        if row:
            return dict(row)
        return None

    def get_gateways_by_floor(self, floor: int) -> List[Dict]:
        """
        ดึงข้อมูล Gateways ทั้งหมดในชั้นที่ระบุ

        Args:
            floor: ชั้น

        Returns:
            รายการ Gateways
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute('SELECT * FROM gateways WHERE floor = ? ORDER BY mac_address', (floor,))
        rows = cursor.fetchall()

        conn.close()

        return [dict(row) for row in rows]

    def get_all_gateways(self) -> List[Dict]:
        """
        ดึงข้อมูล Gateways ทั้งหมด

        Returns:
            รายการ Gateways ทั้งหมด
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute('SELECT * FROM gateways ORDER BY floor, mac_address')
        rows = cursor.fetchall()

        conn.close()

        return [dict(row) for row in rows]

    def update_gateway(
        self,
        mac_address: str,
        floor: int = None,
        x: float = None,
        y: float = None,
        z: float = None,
        name: str = None,
        description: str = None
    ) -> bool:
        """
        อัปเดตข้อมูล Gateway

        Args:
            mac_address: MAC Address ของ Gateway
            floor: ชั้น (optional)
            x: พิกัด X (optional)
            y: พิกัด Y (optional)
            z: พิกัด Z / ความสูง (optional)
            name: ชื่อ (optional)
            description: คำอธิบาย (optional)

        Returns:
            True หากอัปเดตสำเร็จ
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            mac_address = self.normalize_mac(mac_address)

            # สร้าง SQL query แบบ dynamic
            updates = []
            params = []

            if floor is not None:
                updates.append("floor = ?")
                params.append(floor)
            if x is not None:
                updates.append("x = ?")
                params.append(x)
            if y is not None:
                updates.append("y = ?")
                params.append(y)
            if z is not None:
                updates.append("z = ?")
                params.append(z)
            if name is not None:
                updates.append("name = ?")
                params.append(name)
            if description is not None:
                updates.append("description = ?")
                params.append(description)

            if not updates:
                conn.close()
                return False

            updates.append("updated_at = CURRENT_TIMESTAMP")
            params.append(mac_address)

            query = f"UPDATE gateways SET {', '.join(updates)} WHERE mac_address = ?"
            cursor.execute(query, params)

            success = cursor.rowcount > 0
            conn.commit()
            conn.close()

            if success:
                logger.info("Updated gateway %s", mac_address)

            return success

    def delete_gateway(self, mac_address: str) -> bool:
        """
        ลบ Gateway

        Args:
            mac_address: MAC Address ของ Gateway

        Returns:
            True หากลบสำเร็จ
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            mac_address = self.normalize_mac(mac_address)

            cursor.execute('DELETE FROM gateways WHERE mac_address = ?', (mac_address,))

            success = cursor.rowcount > 0
            conn.commit()
            conn.close()

            if success:
                logger.info("Deleted gateway %s", mac_address)

            return success

    def get_gateway_count(self) -> int:
        """
        นับจำนวน Gateways ทั้งหมด

        Returns:
            จำนวน Gateways
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute('SELECT COUNT(*) FROM gateways')
        count = cursor.fetchone()[0]

        conn.close()

        return count

    def refresh_gateway_cache(self) -> None:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            cursor.execute('SELECT * FROM gateways')
            rows = cursor.fetchall()
            self._gateway_cache = {
                self.normalize_mac(row["mac_address"]): dict(row)
                for row in rows
            }
        finally:
            conn.close()

    def get_gateway_cached(self, mac_address: str) -> Optional[Dict]:
        mac_address = self.normalize_mac(mac_address)
        return self._gateway_cache.get(mac_address)

    # ==================== Position History ====================

    def add_position(
        self,
        tag_mac: str,
        floor: int,
        x: float,
        y: float,
        z: float,
        confidence: float = 0.0,
        gateway_count: int = 0,
        rssi_data: Optional[Dict] = None,
        accuracy: Optional[float] = None,
        record_reason: Optional[str] = None,
    ) -> int:
        """
        บันทึกตำแหน่งย้อนหลังของ tag
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                tag_mac = self.normalize_mac(tag_mac)
                rssi_json = json.dumps(rssi_data) if rssi_data else None

                cursor.execute('''
                    INSERT INTO position_history
                    (tag_mac, floor, x, y, z, confidence, gateway_count, rssi_data, accuracy, record_reason)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''', (
                    tag_mac,
                    floor,
                    x,
                    y,
                    z,
                    confidence,
                    gateway_count,
                    rssi_json,
                    accuracy,
                    record_reason
                ))

                position_id = cursor.lastrowid
                conn.commit()
                return position_id
            finally:
                conn.close()

    def get_recent_positions(self, tag_mac: str, limit: int = 100) -> List[Dict]:
        """
        ดึงตำแหน่งล่าสุดของ Tag
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)

            cursor.execute('''
                SELECT * FROM position_history
                WHERE tag_mac = ?
                ORDER BY timestamp DESC
                LIMIT ?
            ''', (tag_mac, limit))

            rows = cursor.fetchall()

            positions = []
            for row in rows:
                pos = dict(row)
                if pos["rssi_data"]:
                    pos["rssi_data"] = json.loads(pos["rssi_data"])
                positions.append(pos)

            return positions
        finally:
            conn.close()

    def get_recent_positions_filtered(
        self,
        tag_mac: str,
        limit: int = 100,
        start: Optional[str] = None,
        end: Optional[str] = None,
    ) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)

            query = '''
                SELECT * FROM position_history
                WHERE tag_mac = ?
            '''
            params = [tag_mac]

            if start:
                query += " AND timestamp >= ?"
                params.append(start)

            if end:
                query += " AND timestamp <= ?"
                params.append(end)

            query += " ORDER BY timestamp DESC, id DESC LIMIT ?"
            params.append(limit)

            cursor.execute(query, params)
            rows = cursor.fetchall()

            positions = []
            for row in rows:
                pos = dict(row)
                if pos["rssi_data"]:
                    pos["rssi_data"] = json.loads(pos["rssi_data"])
                positions.append(pos)

            return positions
        finally:
            conn.close()


    def get_tag_floor_events_filtered(
        self,
        tag_mac: str,
        limit: int = 100,
        start: Optional[str] = None,
        end: Optional[str] = None,
    ) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)

            query = '''
                SELECT *
                FROM tag_floor_events
                WHERE tag_mac = ?
            '''
            params = [tag_mac]

            if start:
                query += " AND timestamp >= ?"
                params.append(start)

            if end:
                query += " AND timestamp <= ?"
                params.append(end)

            query += " ORDER BY timestamp DESC, id DESC LIMIT ?"
            params.append(limit)

            cursor.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]
        finally:
            conn.close()


    def get_tag_floor_sessions_filtered(
        self,
        tag_mac: str,
        limit: int = 100,
        start: Optional[str] = None,
        end: Optional[str] = None,
    ) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)

            query = '''
                SELECT *
                FROM tag_floor_sessions
                WHERE tag_mac = ?
            '''
            params = [tag_mac]

            if start:
                query += " AND entered_at >= ?"
                params.append(start)

            if end:
                query += " AND entered_at <= ?"
                params.append(end)

            query += " ORDER BY entered_at DESC, id DESC LIMIT ?"
            params.append(limit)

            cursor.execute(query, params)
            return [dict(row) for row in cursor.fetchall()]
        finally:
            conn.close()    

    def get_latest_position(self, tag_mac: str) -> Optional[Dict]:
        """
        ดึงตำแหน่งล่าสุดของ tag
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)

            cursor.execute('''
                SELECT * FROM position_history
                WHERE tag_mac = ?
                ORDER BY timestamp DESC, id DESC
                LIMIT 1
            ''', (tag_mac,))

            row = cursor.fetchone()
            if not row:
                return None

            pos = dict(row)
            if pos["rssi_data"]:
                pos["rssi_data"] = json.loads(pos["rssi_data"])

            return pos
        finally:
            conn.close()

    def clear_old_positions(self, days: int = 7) -> int:
        """
        ลบตำแหน่งเก่าที่เกินกำหนด

        Args:
            days: จำนวนวันที่เก็บไว้

        Returns:
            จำนวน records ที่ลบ
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            cursor.execute('''
                DELETE FROM position_history
                WHERE timestamp < datetime('now', '-' || ? || ' days')
            ''', (days,))

            deleted_count = cursor.rowcount
            conn.commit()
            conn.close()

            logger.info("Deleted %s old position records", deleted_count)

            return deleted_count
        
    # ==================== Latest Tag State ====================

    def upsert_latest_tag_state(
        self,
        tag_mac: str,
        x: float,
        y: float,
        z: float,
        floor: int,
        accuracy: Optional[float],
        confidence: float,
        gateway_count: int,
        state: str,
        is_held: bool,
        geometry_score: float,
        last_seen_at: Optional[str] = None,
    ) -> None:
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                tag_mac = self.normalize_mac(tag_mac)
                last_seen_value = last_seen_at or None

                cursor.execute('''
                    INSERT INTO latest_tag_state
                    (
                        tag_mac, x, y, z, floor, accuracy, confidence,
                        gateway_count, state, is_held, geometry_score,
                        last_seen_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
                    ON CONFLICT(tag_mac) DO UPDATE SET
                        x = excluded.x,
                        y = excluded.y,
                        z = excluded.z,
                        floor = excluded.floor,
                        accuracy = excluded.accuracy,
                        confidence = excluded.confidence,
                        gateway_count = excluded.gateway_count,
                        state = excluded.state,
                        is_held = excluded.is_held,
                        geometry_score = excluded.geometry_score,
                        last_seen_at = COALESCE(excluded.last_seen_at, CURRENT_TIMESTAMP),
                        updated_at = CURRENT_TIMESTAMP
                ''', (
                    tag_mac,
                    x,
                    y,
                    z,
                    floor,
                    accuracy,
                    confidence,
                    gateway_count,
                    state,
                    1 if is_held else 0,
                    geometry_score,
                    last_seen_value,
                ))

                conn.commit()
            finally:
                conn.close()


    def get_latest_tags(self, floor: Optional[int] = None) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            if floor is None:
                cursor.execute('''
                    SELECT *
                    FROM latest_tag_state
                    ORDER BY updated_at DESC
                ''')
            else:
                cursor.execute('''
                    SELECT *
                    FROM latest_tag_state
                    WHERE floor = ?
                    ORDER BY updated_at DESC
                ''', (floor,))

            return [dict(row) for row in cursor.fetchall()]
        finally:
            conn.close()


    def get_latest_tag_state(self, tag_mac: str) -> Optional[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)
            cursor.execute('''
                SELECT *
                FROM latest_tag_state
                WHERE tag_mac = ?
                LIMIT 1
            ''', (tag_mac,))
            row = cursor.fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


    # ==================== Floor Events ====================

    def add_floor_event(
        self,
        tag_mac: str,
        event_type: str,
        from_floor: Optional[int],
        to_floor: Optional[int],
        x: Optional[float],
        y: Optional[float],
        z: Optional[float],
    ) -> int:
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                tag_mac = self.normalize_mac(tag_mac)

                cursor.execute('''
                    INSERT INTO tag_floor_events
                    (tag_mac, event_type, from_floor, to_floor, x, y, z)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                ''', (tag_mac, event_type, from_floor, to_floor, x, y, z))

                event_id = cursor.lastrowid
                conn.commit()
                return event_id
            finally:
                conn.close()


    def get_tag_floor_events(self, tag_mac: str, limit: int = 100) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)
            cursor.execute('''
                SELECT *
                FROM tag_floor_events
                WHERE tag_mac = ?
                ORDER BY timestamp DESC, id DESC
                LIMIT ?
            ''', (tag_mac, limit))
            return [dict(row) for row in cursor.fetchall()]
        finally:
            conn.close()


    # ==================== Floor Sessions ====================

    def get_open_floor_session(self, tag_mac: str) -> Optional[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)
            cursor.execute('''
                SELECT *
                FROM tag_floor_sessions
                WHERE tag_mac = ? AND status = 'open'
                ORDER BY entered_at DESC, id DESC
                LIMIT 1
            ''', (tag_mac,))
            row = cursor.fetchone()
            return dict(row) if row else None
        finally:
            conn.close()


    def open_floor_session(
        self,
        tag_mac: str,
        floor: int,
        entry_x: Optional[float],
        entry_y: Optional[float],
        entry_z: Optional[float],
    ) -> int:
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                tag_mac = self.normalize_mac(tag_mac)

                cursor.execute('''
                    INSERT INTO tag_floor_sessions
                    (tag_mac, floor, entered_at, entry_x, entry_y, entry_z, status)
                    VALUES (?, ?, CURRENT_TIMESTAMP, ?, ?, ?, 'open')
                ''', (tag_mac, floor, entry_x, entry_y, entry_z))

                session_id = cursor.lastrowid
                conn.commit()
                return session_id
            finally:
                conn.close()


    def close_floor_session(
        self,
        tag_mac: str,
        exit_x: Optional[float],
        exit_y: Optional[float],
        exit_z: Optional[float],
    ) -> bool:
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            try:
                tag_mac = self.normalize_mac(tag_mac)

                cursor.execute('''
                    SELECT id, entered_at
                    FROM tag_floor_sessions
                    WHERE tag_mac = ? AND status = 'open'
                    ORDER BY entered_at DESC, id DESC
                    LIMIT 1
                ''', (tag_mac,))
                row = cursor.fetchone()

                if not row:
                    return False

                session_id = row["id"]

                cursor.execute('''
                    UPDATE tag_floor_sessions
                    SET
                        exited_at = CURRENT_TIMESTAMP,
                        duration_seconds = (
                            strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', entered_at)
                        ),
                        exit_x = ?,
                        exit_y = ?,
                        exit_z = ?,
                        status = 'closed'
                    WHERE id = ?
                ''', (exit_x, exit_y, exit_z, session_id))

                conn.commit()
                return True
            finally:
                conn.close()


    def get_tag_floor_sessions(self, tag_mac: str, limit: int = 100) -> List[Dict]:
        conn = self.get_connection()
        cursor = conn.cursor()

        try:
            tag_mac = self.normalize_mac(tag_mac)
            cursor.execute('''
                SELECT *
                FROM tag_floor_sessions
                WHERE tag_mac = ?
                ORDER BY entered_at DESC, id DESC
                LIMIT ?
            ''', (tag_mac, limit))
            return [dict(row) for row in cursor.fetchall()]
        finally:
            conn.close()    

    # ==================== Zone Management ====================

    def add_zone(
        self,
        name: str,
        floor: int,
        x: float,
        y: float,
        radius: float,
        color: str = '#3498db',
        enable_exit_alert: bool = False
    ) -> int:
        """
        เพิ่มโซน

        Args:
            name: ชื่อโซน
            floor: ชั้น
            x: พิกัด X (ศูนย์กลาง)
            y: พิกัด Y (ศูนย์กลาง)
            radius: รัศมี
            color: สี (hex)
            enable_exit_alert: เปิดการแจ้งเตือนเมื่อออกจากโซน

        Returns:
            ID ของโซน
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            cursor.execute('''
                INSERT INTO zones (name, floor, x, y, radius, color, enable_exit_alert)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            ''', (name, floor, x, y, radius, color, 1 if enable_exit_alert else 0))

            zone_id = cursor.lastrowid
            conn.commit()
            conn.close()

            logger.info("Added zone '%s' at (%s, %s) on floor %s", name, x, y, floor)

            return zone_id

    def get_zones_by_floor(self, floor: int) -> List[Dict]:
        """
        ดึงโซนทั้งหมดในชั้นที่ระบุ

        Args:
            floor: ชั้น

        Returns:
            รายการโซน
        """
        conn = self.get_connection()
        cursor = conn.cursor()

        cursor.execute('SELECT * FROM zones WHERE floor = ? ORDER BY name', (floor,))
        rows = cursor.fetchall()

        conn.close()

        return [dict(row) for row in rows]

    def delete_zone(self, zone_id: int) -> bool:
        """
        ลบโซน

        Args:
            zone_id: ID ของโซน

        Returns:
            True หากลบสำเร็จ
        """
        with self._write_lock:
            conn = self.get_connection()
            cursor = conn.cursor()

            cursor.execute('DELETE FROM zones WHERE id = ?', (zone_id,))

            success = cursor.rowcount > 0
            conn.commit()
            conn.close()

            if success:
                logger.info("Deleted zone %s", zone_id)

            return success


# สร้าง instance สำหรับใช้งาน
def get_database(db_path: str = "ble_trilateration.db") -> Database:
    """
    สร้าง Database instance

    Args:
        db_path: path ของไฟล์ฐานข้อมูล

    Returns:
        Database instance
    """
    return Database(db_path)


# For testing
if __name__ == "__main__":
    db = get_database("test.db")

    print("Testing Database...")
    print("=" * 60)

    # ทดสอบเพิ่ม Gateway
    print("\n1. Adding gateways...")
    gateway_id1 = db.add_gateway("9C:8C:D8:C7:E0:16", 5, 10.5, 20.3, 15.2, "Gateway-1")
    gateway_id2 = db.add_gateway("343A20CBA796", 5, 15.2, 25.8, 15.2, "Gateway-2")
    print(f"Added gateways: {gateway_id1}, {gateway_id2}")

    # ทดสอบดึงข้อมูล Gateway
    print("\n2. Getting gateways...")
    gateways = db.get_gateways_by_floor(5)
    print(f"Found {len(gateways)} gateways on floor 5")
    for gw in gateways:
        print(f"  {gw['mac_address']}: ({gw['x']}, {gw['y']}, {gw.get('z')})")

    # ทดสอบบันทึกตำแหน่ง
    print("\n3. Adding position...")
    position_id = db.add_position(
        "C4D36AD87176",
        5,
        12.3,
        22.5,
        15.0,
        confidence=0.85,
        gateway_count=3
    )
    print(f"Added position: {position_id}")

    # ทดสอบดึงตำแหน่ง
    print("\n4. Getting positions...")
    positions = db.get_recent_positions("C4D36AD87176", limit=10)
    print(f"Found {len(positions)} positions")
    for pos in positions:
        print(f"  ({pos['x']}, {pos['y']}, {pos.get('z')}) floor={pos['floor']}")

    # ทดสอบนับ Gateway
    print(f"\n5. Total gateways: {db.get_gateway_count()}")

    print("\nTest complete!")

    import os
    os.remove("test.db")
