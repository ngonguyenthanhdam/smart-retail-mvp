"""Generate the AI Center training CSV set in datasets/ai-center-training/.

Synthetic daily sales history for the real store codes (CH001-CH003), product SKUs
(SP000001-SP000040) and base units of the RetailSense catalog, one row per assigned
store x product x day. Every row is labelled source=SYNTHETIC: the AI Center keeps it
out of model activation. Deterministic (fixed seed); rerun to rebuild identical files.

    python scripts/generate-ai-training-dataset.py
"""
import csv
import math
import random
from datetime import date, timedelta
from pathlib import Path

SEED = 20261209
START, END = date(2025, 10, 1), date(2026, 11, 30)
OUT = Path(__file__).resolve().parent.parent / "datasets" / "ai-center-training"
SOURCE = "SYNTHETIC"

STORES = {
    "CH001": "RetailSense Quận 1",
    "CH002": "RetailSense Quận 7",
    "CH003": "RetailSense Thủ Đức",
}
# sku suffix: (name, base unit, baseline units/day, demand group)
PRODUCTS = {
    1: ("Nước khoáng có ga 330 ml", "LON", 14, "drink"),
    2: ("Nước cam có ga 330 ml", "LON", 12, "drink"),
    3: ("Sữa tươi 250 ml", "HOP", 22, "dairy"),
    4: ("Gạo túi 1 kg", "TUI", 6, "staple"),
    5: ("Mì ăn liền", "GOI", 35, "instant"),
    6: ("Bánh mì sandwich", "CAI", 14, "bakery"),
    7: ("Chuối", "KG", 9.5, "fruit"),
    8: ("Cà chua", "KG", 7, "produce"),
    9: ("Cà rốt", "KG", 5, "produce"),
    10: ("Trứng gà hộp 10 quả", "HOP", 10, "protein"),
    11: ("Đậu phộng rang hộp 200 g", "HOP", 4, "snack"),
    12: ("Khoai tây", "KG", 5.5, "produce"),
    13: ("Cá basa phi lê", "KG", 3.2, "protein"),
    14: ("Thịt gà phi lê", "KG", 6, "protein"),
    15: ("Sữa chua hộp", "HOP", 24, "dairy"),
    16: ("Dầu ăn 1 lít", "CHAI", 4, "staple"),
    17: ("Nước rửa chén 750 ml", "CHAI", 3, "household"),
    18: ("Táo", "KG", 4.5, "fruit"),
    19: ("Cà phê gói 250 g", "GOI", 2.5, "gift"),
    20: ("Khăn giấy hộp", "HOP", 5, "household"),
    21: ("Nước suối 500 ml", "CHAI", 30, "drink"),
    22: ("Trà xanh đóng chai 455 ml", "CHAI", 20, "drink"),
    23: ("Nước tăng lực 250 ml", "LON", 15, "drink"),
    24: ("Sữa tươi tiệt trùng 1 lít", "HOP", 6, "dairy"),
    25: ("Sữa đậu nành 200 ml", "HOP", 14, "dairy"),
    26: ("Mì ly hải sản", "LY", 16, "instant"),
    27: ("Phở bò ăn liền", "GOI", 9, "instant"),
    28: ("Gạo ST25 túi 5 kg", "TUI", 2.2, "gift"),
    29: ("Bánh quy bơ hộp 300 g", "HOP", 2, "gift"),
    30: ("Bánh bông lan cuộn", "CAI", 10, "bakery"),
    31: ("Cá ngừ đóng hộp 140 g", "HOP", 3.5, "staple"),
    32: ("Pate gan heo hộp 150 g", "HOP", 3, "staple"),
    33: ("Xúc xích heo 175 g", "GOI", 7, "snack"),
    34: ("Bò viên đông lạnh 500 g", "GOI", 3, "frozen"),
    35: ("Tôm thẻ đông lạnh 500 g", "GOI", 1.6, "frozen"),
    36: ("Trứng vịt vỉ 10 quả", "VI", 3, "protein"),
    37: ("Tỏi Lý Sơn 200 g", "GOI", 2.5, "produce"),
    38: ("Hành tím túi 300 g", "TUI", 3.5, "produce"),
    39: ("Cam sành", "KG", 6, "fruit"),
    40: ("Bột giặt 3 kg", "TUI", 1.4, "household"),
}
# Store x product assignments as configured in the system (Cửa hàng và kho).
ASSIGNED = {
    "CH001": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
              26, 27, 28, 29, 32, 33, 34, 35, 36, 39, 40],
    "CH002": [1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 27,
              28, 29, 30, 31, 33, 35, 36, 37, 38, 40],
    "CH003": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 20, 21, 22, 23, 25, 26, 28,
              30, 31, 32, 33, 37, 38, 39],
}
# Store character: Q1 = offices/tourists, Q7 = families, Thủ Đức = students.
STORE_MIX = {
    "CH001": {"drink": 1.35, "bakery": 1.3, "instant": 1.0, "snack": 1.1, "gift": 1.25,
              "produce": 0.8, "protein": 0.85, "staple": 0.8, "household": 0.8, "frozen": 0.9},
    "CH002": {"drink": 0.9, "produce": 1.3, "protein": 1.3, "staple": 1.2, "household": 1.35,
              "dairy": 1.2, "fruit": 1.25, "frozen": 1.3, "gift": 1.1},
    "CH003": {"instant": 1.55, "drink": 1.1, "snack": 1.25, "protein": 0.8, "gift": 0.75,
              "household": 0.85, "fruit": 0.85, "bakery": 1.1},
}
GROWTH = {"CH001": 0.05, "CH002": 0.08, "CH003": 0.14}  # per year
WEEK_OFFICE = [1.08, 1.06, 1.05, 1.07, 1.12, 0.9, 0.72]
WEEK_FAMILY = [0.9, 0.88, 0.92, 0.95, 1.05, 1.22, 1.28]
WEEK_STUDENT = [1.02, 1.01, 1.0, 1.02, 1.05, 0.98, 0.92]
MONTH = {  # month -> factor, per group
    "drink": [0.85, 0.9, 1.1, 1.28, 1.3, 1.15, 1.1, 1.08, 1.0, 0.95, 0.9, 0.88],
    "fruit": [1.15, 1.1, 1.0, 0.95, 1.05, 1.05, 1.0, 0.95, 1.0, 1.0, 1.0, 1.05],
    "instant": [1.05, 1.0, 1.0, 0.98, 0.95, 0.95, 1.0, 1.05, 1.05, 1.08, 1.08, 1.05],
    "frozen": [1.15, 1.0, 0.95, 0.95, 0.95, 1.0, 1.0, 1.0, 1.0, 1.0, 1.02, 1.12],
}
TET = date(2026, 2, 17)  # Mùng 1 Tết Bính Ngọ
HOLIDAYS = {date(2026, 1, 1), date(2026, 4, 30), date(2026, 5, 1), date(2026, 9, 2)}


def tet_factor(day, group):
    d = (day - TET).days
    if -14 <= d <= -2:  # shopping before Tết, peaking on 28-29 Tết
        ramp = (d + 15) / 13
        boost = {"gift": 2.6, "fruit": 1.9, "staple": 1.6, "drink": 1.5, "snack": 1.6,
                 "protein": 1.45, "produce": 1.35, "frozen": 1.5}.get(group, 1.2)
        return 1 + (boost - 1) * ramp
    if d == -1:  # 30 Tết, closes early
        return 0.75
    return {0: 0.15, 1: 0.25, 2: 0.4, 3: 0.65, 4: 0.82, 5: 0.92}.get(d, 1.0)


def summer_student_dip(store, group, day):
    if store == "CH003" and day.month in (6, 7, 8) and group in ("instant", "snack", "drink", "bakery"):
        return 0.8
    return 1.0


def calendar_factor(store, group, day):
    f = 1.0
    if day in HOLIDAYS:
        f *= 1.25 if store == "CH002" else 0.8 if store == "CH001" else 0.75
    if date(2025, 12, 22) <= day <= date(2025, 12, 31) and group in ("drink", "snack", "gift", "bakery"):
        f *= 1.18
    if day.day <= 5:
        f *= 1.06  # salary days
    elif day.day >= 26:
        f *= 0.96
    return f


def week_profile(store, group):
    if store == "CH001" and group in ("drink", "bakery", "instant", "snack"):
        return WEEK_OFFICE
    if store == "CH003" and group in ("drink", "bakery", "instant", "snack"):
        return WEEK_STUDENT
    if store == "CH002":
        return [w ** 1.25 for w in WEEK_FAMILY]
    return WEEK_FAMILY


def gamma_poisson(rng, mean, shape):
    if mean <= 0:
        return 0
    lam = rng.gammavariate(shape, mean / shape)
    # Knuth for small lambda, normal approximation for large
    if lam < 30:
        limit, k, p = math.exp(-lam), 0, 1.0
        while True:
            p *= rng.random()
            if p <= limit:
                return k
            k += 1
    return max(0, round(rng.gauss(lam, math.sqrt(lam))))


def promotions(rng):
    """Chain-wide 7-day promotions: {sku: set(days)}."""
    total = (END - START).days + 1
    promo = {}
    for sku in PRODUCTS:
        days = set()
        for _ in range(rng.randint(2, 4)):
            start = START + timedelta(days=rng.randint(0, total - 8))
            days.update(start + timedelta(days=i) for i in range(7))
        promo[sku] = days
    return promo


def main():
    rng = random.Random(SEED)
    promo = promotions(rng)
    days = [START + timedelta(days=i) for i in range((END - START).days + 1)]
    # Shared daily store shock (weather, traffic) so products in a store move together.
    shock = {s: {d: math.exp(rng.gauss(0, 0.05)) for d in days} for s in STORES}
    sales = []
    for store in STORES:
        for sku in ASSIGNED[store]:
            name, unit, base, group = PRODUCTS[sku]
            pid = f"SP{sku:06d}"
            level = base * STORE_MIX[store].get(group, 1.0) * rng.uniform(0.85, 1.15)
            week = week_profile(store, group)
            # A rare 2-3 day stock-out for fresh items (real zero sales days).
            outs = set()
            if group in ("produce", "protein", "fruit", "bakery") and rng.random() < 0.35:
                s0 = START + timedelta(days=rng.randint(20, len(days) - 5))
                outs = {s0 + timedelta(days=i) for i in range(rng.randint(2, 3))}
            for day in days:
                years = (day - START).days / 365
                mean = (
                    level
                    * (1 + GROWTH[store]) ** years
                    * week[day.weekday()]
                    * MONTH.get(group, [1] * 12)[day.month - 1]
                    * tet_factor(day, group)
                    * summer_student_dip(store, group, day)
                    * calendar_factor(store, group, day)
                    * (1.45 if day in promo[sku] else 1.0)
                    * shock[store][day]
                )
                if day in outs:
                    qty = "0"
                elif unit == "KG":
                    # Sum of weighed purchases: continuous, 2 decimals, occasionally 0.
                    value = max(0.0, rng.gauss(mean, 0.15 * mean + 0.1))
                    qty = f"{value:.2f}" if value >= 0.05 else "0"
                else:
                    qty = str(gamma_poisson(rng, mean, 30.0))
                sales.append((day.isoformat(), store, pid, qty, unit, SOURCE))
    write_sets(sales, rng)


def write(path, header, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(header)
        w.writerows(rows)


def opening(store, sku, rng):
    name, unit, base, group = PRODUCTS[sku]
    qty = base * STORE_MIX[store].get(group, 1.0) * rng.uniform(6, 10)
    value = f"{qty:.2f}" if unit == "KG" else str(max(6, round(qty)))
    lot = f"LOT-{store}-SP{sku:06d}-251001"
    return (START.isoformat(), store, f"SP{sku:06d}", value, unit, lot, SOURCE)


def write_sets(sales, rng):
    sales_header = ["date", "store_id", "product_id", "quantity", "unit_code", "source"]
    catalog_header = ["product_id", "name", "unit_code", "source"]
    inv_header = ["date", "store_id", "product_id", "quantity", "unit_code", "lot_number", "source"]
    inventory = {s: [opening(s, sku, rng) for sku in ASSIGNED[s]] for s in STORES}
    sets = {"admin-3-cua-hang": list(STORES)} | {f"manager-{s}": [s] for s in STORES}
    for folder, stores in sets.items():
        skus = sorted({sku for s in stores for sku in ASSIGNED[s]})
        write(OUT / folder / "01-sales-history.csv", sales_header,
              [r for r in sales if r[1] in stores])
        write(OUT / folder / "02-product-catalog.csv", catalog_header,
              [(f"SP{k:06d}", PRODUCTS[k][0], PRODUCTS[k][1], SOURCE) for k in skus])
        write(OUT / folder / "03-opening-inventory.csv", inv_header,
              [r for s in stores for r in inventory[s]])


if __name__ == "__main__":
    main()
