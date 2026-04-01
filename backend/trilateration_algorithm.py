"""
BLE Trilateration Algorithm
อัลกอริทึมสำหรับคำนวณตำแหน่งด้วยเทคนิค trilateration จากสัญญาณ BLE
"""

import numpy as np
import math
import logging
from typing import List, Tuple, Optional

logger = logging.getLogger(__name__)


class TrilaterationCalculator:
    """
    คลาสสำหรับคำนวณตำแหน่งด้วยเทคนิค trilateration จากข้อมูล BLE beacons

    หมายเหตุ:
    - ในเวอร์ชันนี้ solver ทำงานบนระนาบ 2D
    - ค่าพิกัด (x, y) ใน solver หมายถึง "พิกัดบนระนาบพื้น"
    - ถ้าในระบบหลักของคุณ DB เก็บ (scene_x, scene_z) เป็น (x, y)
      ก็สามารถใช้ solver นี้ได้ตรง ๆ
    - Temporal smoothing / Kalman ให้ทำใน app_integrated.py เท่านั้น
    """

    def __init__(
        self,
        measured_power: float = -45,
        n_factor: float = 2.2,
        min_distance: float = 0.5,
        max_distance: float = 12.0
    ):
        """
        Args:
            measured_power: ค่า RSSI ที่ระยะ 1 เมตร
            n_factor: ค่าคงที่สิ่งแวดล้อม
            min_distance: ระยะต่ำสุดที่ยอมรับได้
            max_distance: ระยะสูงสุดที่ยอมรับได้
        """
        self.measured_power = measured_power
        self.n_factor = n_factor
        self.min_distance = min_distance
        self.max_distance = max_distance

    # ==================== Basic Utils ====================

    def rssi_to_distance(self, rssi: float) -> float:
        """
        แปลงค่า RSSI เป็นระยะทาง
        """
        if rssi == 0:
            return -1.0

        ratio = (self.measured_power - rssi) / (10.0 * self.n_factor)
        distance = math.pow(10, ratio)

        # กันค่าหลุดมากเกินจริง
        distance = max(self.min_distance, min(distance, self.max_distance))
        return distance

    def is_position_in_bounds(
        self,
        position: Tuple[float, float],
        bounds: Optional[Tuple[float, float, float, float]]
    ) -> bool:
        """
        ตรวจว่าตำแหน่งอยู่ใน bounds หรือไม่
        bounds = (min_x, max_x, min_y, max_y)
        """
        if bounds is None:
            return True

        x, y = position
        min_x, max_x, min_y, max_y = bounds
        return min_x <= x <= max_x and min_y <= y <= max_y

    def triangle_area(
        self,
        p1: Tuple[float, float],
        p2: Tuple[float, float],
        p3: Tuple[float, float]
    ) -> float:
        """
        พื้นที่สามเหลี่ยมของ 3 จุด เพื่อเช็คว่า anchors กระจายตัวดีหรือไม่
        """
        x1, y1 = p1
        x2, y2 = p2
        x3, y3 = p3
        return abs(x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2)) / 2.0

    def geometry_score(
        self,
        beacons: List[Tuple[float, float, float]]
    ) -> float:
        """
        คืน geometry score จากพื้นที่สามเหลี่ยมที่ดีที่สุด
        ของทุกชุด 3 beacon
        """
        if len(beacons) < 3:
            return 0.0

        best = 0.0
        points = [(b[0], b[1]) for b in beacons]
        n = len(points)

        for i in range(n):
            for j in range(i + 1, n):
                for k in range(j + 1, n):
                    area = self.triangle_area(points[i], points[j], points[k])
                    if area > best:
                        best = area

        return float(best)

    def remove_distance_outliers(
        self,
        beacons: List[Tuple[float, float, float]]
    ) -> List[Tuple[float, float, float]]:
        """
        ตัด beacon ที่ distance หลุดจากกลุ่มมากเกินไป
        ใช้วิธี median-based filtering
        """
        if len(beacons) <= 3:
            return beacons

        distances = np.array([b[2] for b in beacons], dtype=float)
        median_distance = float(np.median(distances))

        # อนุญาต range กว้างพอสมควรสำหรับ BLE
        filtered = []
        for beacon in beacons:
            d = beacon[2]
            if 0.4 * median_distance <= d <= 2.2 * median_distance:
                filtered.append(beacon)

        # ต้องเหลืออย่างน้อย 3
        return filtered if len(filtered) >= 3 else beacons

    def build_beacons_from_rssi(
        self,
        beacon_positions: List[Tuple[float, float]],
        rssi_values: List[float]
    ) -> List[Tuple[float, float, float]]:
        """
        แปลง (x, y) + RSSI -> (x, y, distance)
        """
        beacons = []
        for (x, y), rssi in zip(beacon_positions, rssi_values):
            distance = self.rssi_to_distance(rssi)
            if distance > 0:
                beacons.append((float(x), float(y), float(distance)))
        return beacons

    # ==================== Solvers ====================

    def trilaterate_2d(
        self,
        beacons: List[Tuple[float, float, float]]
    ) -> Optional[Tuple[float, float]]:
        """
        คำนวณตำแหน่งในระนาบ 2D ด้วย geometric trilateration
        ใช้ 3 beacons
        """
        if len(beacons) < 3:
            raise ValueError("ต้องมี beacon อย่างน้อย 3 ตัวสำหรับ trilateration")

        (x1, y1, r1), (x2, y2, r2), (x3, y3, r3) = beacons[:3]

        A = 2 * (x2 - x1)
        B = 2 * (y2 - y1)
        C = r1**2 - r2**2 - x1**2 + x2**2 - y1**2 + y2**2
        D = 2 * (x3 - x2)
        E = 2 * (y3 - y2)
        F = r2**2 - r3**2 - x2**2 + x3**2 - y2**2 + y3**2

        denominator = A * E - B * D
        if abs(denominator) < 1e-10:
            return None

        x = (C * E - F * B) / denominator
        y = (A * F - D * C) / denominator
        return float(x), float(y)

    def trilaterate_least_squares(
        self,
        beacons: List[Tuple[float, float, float]]
    ) -> Optional[Tuple[float, float]]:
        """
        คำนวณตำแหน่งด้วย least squares
        """
        if len(beacons) < 3:
            raise ValueError("ต้องมี beacon อย่างน้อย 3 ตัวสำหรับ trilateration")

        n = len(beacons)
        A = np.zeros((n - 1, 2), dtype=float)
        b = np.zeros(n - 1, dtype=float)

        x1, y1, r1 = beacons[0]

        for i in range(1, n):
            xi, yi, ri = beacons[i]
            A[i - 1, 0] = 2 * (xi - x1)
            A[i - 1, 1] = 2 * (yi - y1)
            b[i - 1] = r1**2 - ri**2 - x1**2 + xi**2 - y1**2 + yi**2

        try:
            position = np.linalg.lstsq(A, b, rcond=None)[0]
            return float(position[0]), float(position[1])
        except np.linalg.LinAlgError:
            return None

    def trilaterate_weighted_least_squares(
        self,
        beacons: List[Tuple[float, float, float]]
    ) -> Optional[Tuple[float, float]]:
        """
        Weighted least squares
        ให้ beacon ใกล้มีน้ำหนักมากกว่า beacon ไกล
        และใช้วิธีที่ robust กว่า inv() ตรง ๆ
        """
        if len(beacons) < 3:
            raise ValueError("ต้องมี beacon อย่างน้อย 3 ตัวสำหรับ trilateration")

        n = len(beacons)
        A = np.zeros((n - 1, 2), dtype=float)
        b = np.zeros(n - 1, dtype=float)
        W = np.zeros((n - 1, n - 1), dtype=float)

        x1, y1, r1 = beacons[0]

        for i in range(1, n):
            xi, yi, ri = beacons[i]
            A[i - 1, 0] = 2 * (xi - x1)
            A[i - 1, 1] = 2 * (yi - y1)
            b[i - 1] = r1**2 - ri**2 - x1**2 + xi**2 - y1**2 + yi**2

            weight = 1.0 / max(ri**2, 1e-6)
            W[i - 1, i - 1] = weight

        try:
            sqrt_w = np.sqrt(np.diag(W))
            Aw = A * sqrt_w[:, np.newaxis]
            bw = b * sqrt_w

            position, _, _, _ = np.linalg.lstsq(Aw, bw, rcond=None)
            return float(position[0]), float(position[1])
        except np.linalg.LinAlgError:
            return self.trilaterate_least_squares(beacons)

    # ==================== Quality Checks ====================

    def is_geometry_good(
        self,
        beacons: List[Tuple[float, float, float]],
        min_triangle_area: float = 1.0
    ) -> bool:
        """
        เช็ค geometry จากชุดที่ดีที่สุด ไม่ใช่แค่ 3 ตัวแรก
        """
        return self.geometry_score(beacons) >= min_triangle_area

    def is_position_reasonable(
        self,
        position: Tuple[float, float],
        beacons: List[Tuple[float, float, float]],
        max_rmse: float = 8.0
    ) -> bool:
        """
        เช็คว่าตำแหน่งที่ solve ได้สมเหตุสมผลหรือไม่
        """
        if position is None:
            return False

        error = self.calculate_error(position, beacons)
        return error <= max_rmse

    # ==================== Main API ====================

    def calculate_position_from_rssi(
        self,
        beacon_positions: List[Tuple[float, float]],
        rssi_values: List[float],
        bounds: Optional[Tuple[float, float, float, float]] = None,
        fallback_position: Optional[Tuple[float, float]] = None
    ) -> Optional[Tuple[float, float]]:
        """
        คำนวณตำแหน่งจากค่า RSSI ของ beacons

        Flow:
        1) RSSI -> distance
        2) sort by nearest distance
        3) ใช้ top-N
        4) optional outlier removal
        5) solve ด้วย least squares
        6) RMSE check
        7) bounds check
        8) return raw solved position

        หมายเหตุ:
        - เวอร์ชันนี้ "ไม่ทำ Kalman smoothing" ใน solver แล้ว
        - smoothing ให้ทำที่ app_integrated.py เท่านั้น
        """
        if len(beacon_positions) != len(rssi_values):
            raise ValueError("จำนวน beacon positions และ RSSI values ต้องเท่ากัน")

        beacons = self.build_beacons_from_rssi(beacon_positions, rssi_values)
        logger.debug("[TRI] build_beacons_from_rssi: %s", beacons)

        if len(beacons) < 3:
            logger.debug("[TRI] rejected: not enough valid beacons after distance conversion")
            return None

        # เรียงตาม distance จากใกล้ไปไกล
        beacons.sort(key=lambda item: item[2])
        logger.debug("[TRI] sorted beacons: %s", beacons)

        # ใช้ไม่เกิน 5 ตัวที่ใกล้สุด
        beacons = beacons[:5]
        logger.debug("[TRI] top beacons: %s", beacons)

        # geometry check (ยังไม่ใช้ reject โดยตรง แต่เก็บ log ไว้)
        geometry_ok = self.is_geometry_good(beacons[:3])
        logger.debug("[TRI] geometry_ok: %s", geometry_ok)

        # ถ้าต้องการเปิด outlier removal ภายหลัง ค่อย uncomment ส่วนนี้
        filtered_beacons = self.remove_distance_outliers(beacons)
        logger.debug("[TRI] filtered_beacons: %s", filtered_beacons)
        if len(filtered_beacons) >= 3:
            beacons = filtered_beacons

        # ตอนนี้ใช้ least squares เป็น solver หลัก
        raw_position = self.trilaterate_least_squares(beacons)
        logger.debug("[TRI] solver used: least_squares")
        logger.debug("[TRI] raw_position: %s", raw_position)

        if raw_position is None:
            logger.debug("[TRI] rejected: raw_position is None, fallback_position=%s", fallback_position)
            return fallback_position

        rmse = self.calculate_error(raw_position, beacons)
        reasonable = self.is_position_reasonable(raw_position, beacons)
        in_bounds = self.is_position_in_bounds(raw_position, bounds)

        logger.debug("[TRI] rmse: %s", rmse)
        logger.debug("[TRI] reasonable: %s", reasonable)
        logger.debug("[TRI] bounds: %s", bounds)
        logger.debug("[TRI] in_bounds: %s", in_bounds)
        logger.debug("[TRI] fallback_position: %s", fallback_position)

        # ถ้าความคลาดเคลื่อนสูงเกิน
        if not reasonable:
            logger.debug("[TRI] rejected: position not reasonable")
            if fallback_position is not None:
                return fallback_position
            logger.debug("[TRI] no fallback_position, using raw_position for bootstrap")
            return raw_position

        # ถ้าอยู่นอก bounds
        if not in_bounds:
            logger.debug("[TRI] rejected: out of bounds")
            if fallback_position is not None:
                return fallback_position
            logger.debug("[TRI] no fallback_position, using raw_position for bootstrap")
            return raw_position

        # ✅ สำคัญ: return raw_position เท่านั้น
        # smoothing จะไปทำต่อที่ app_integrated.py
        return raw_position

    def calculate_error(
        self,
        position: Tuple[float, float],
        beacons: List[Tuple[float, float, float]]
    ) -> float:
        """
        คำนวณค่าความผิดพลาดของตำแหน่งที่คำนวณได้ (RMSE)
        """
        x, y = position
        errors = []

        for bx, by, expected_distance in beacons:
            calculated_distance = math.sqrt((x - bx)**2 + (y - by)**2)
            error = abs(calculated_distance - expected_distance)
            errors.append(error**2)

        rmse = math.sqrt(sum(errors) / len(errors))
        return float(rmse)


def example_usage():
    logging.basicConfig(level=logging.DEBUG)

    trilateration = TrilaterationCalculator(measured_power=-45, n_factor=3.0)

    beacon_positions = [
        (0.0, 0.0),
        (10.0, 0.0),
        (5.0, 8.66),
        (7.0, 4.0),
    ]

    rssi_values = [-75, -80, -78, -77]

    position = trilateration.calculate_position_from_rssi(
        beacon_positions,
        rssi_values,
        bounds=(0.0, 12.0, 0.0, 10.0),
        fallback_position=(5.0, 4.0)
    )

    if position:
        x, y = position
        print(f"ตำแหน่งที่คำนวณได้: ({x:.2f}, {y:.2f}) เมตร")

        distances = [trilateration.rssi_to_distance(rssi) for rssi in rssi_values]
        print(f"ระยะทางจาก RSSI: {[f'{d:.2f}' for d in distances]} เมตร")
    else:
        print("ไม่สามารถคำนวณตำแหน่งได้")


if __name__ == "__main__":
    example_usage()