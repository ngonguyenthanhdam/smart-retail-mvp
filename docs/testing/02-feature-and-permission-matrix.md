# 02 – Feature Inventory & Permission Matrix

_RetailSense / smart-retail-mvp – lập từ source code hiện tại (working tree 2026-12-05) và đối chiếu bằng kiểm thử thực tế._

## 1. Feature Inventory

Tổng số chức năng đã xác định: **30** nhóm chức năng (bao phủ 120 API endpoint và 28 trang frontend).

| ID | Module | Trang / route | API | Vai trò | Điều kiện nghiệp vụ | Bảng dữ liệu | Kết quả mong đợi | Test case |
|---|---|---|---|---|---|---|---|---|
| F-01 | Xác thực | /login | POST /auth/login, GET /auth/me, POST /auth/logout | Mọi người dùng | Tài khoản active, chưa xóa; nhân sự phải có cửa hàng STORE | users, roles | Cookie HttpOnly SameSite=Lax, JWT 8h; sai thông tin → 401 chung | AUTH-01…17, UI-01…03, UI-12, UI-30…32 |
| F-02 | Đăng ký khách hàng | /register | POST /auth/register | Khách vãng lai | Email duy nhất (không phân biệt hoa thường), SĐT VN, mật khẩu 8–72 byte; server tự gán CUSTOMER | users | 201 CUSTOMER, không có cửa hàng; không nhận trường role | REG-01…10 |
| F-03 | Quên/đặt lại mật khẩu | /forgot-password, /reset-password | POST /auth/forgot-password, /auth/reset-password | Khách vãng lai | Token 30 phút, dùng 1 lần; phản hồi giống nhau dù email có tồn tại | users | Email chỉ gửi cho tài khoản có thật; token dùng lại bị từ chối | PWD-01…06 |
| F-04 | Hồ sơ khách hàng | Dialog hồ sơ (Shop) | PATCH /auth/me | CUSTOMER | Chỉ đổi họ tên, SĐT | users | Không cho đổi role/email/store | REG-10 |
| F-05 | Dashboard | /dashboard | GET /reports/dashboard | ADMIN (mọi cửa hàng), STORE_MANAGER (cửa hàng của mình) | Hóa đơn COMPLETED hợp lệ; ví Sandbox chỉ tính khi PAID đã xác minh; ≤366 ngày; lọc ngày/cửa hàng/phương thức | sales, sale_items, payments, expenses, inventory_lots, store_products | KPI = SQL = tổng biểu đồ = so sánh cửa hàng; lọc phương thức ẩn lợi nhuận vận hành | DASH-01…08, BIZ-01…03, PERF-01…03 |
| F-06 | Cửa hàng | /stores | GET/POST/PATCH/DELETE /locations | ADMIN | Mã duy nhất; chỉ tạo loại STORE; xóa cứng khi chưa có lịch sử, xóa mềm khi có; chặn khi còn nhân sự/tồn/đơn mở/phiếu nháp | locations | Không mất lịch sử doanh thu/chi phí | LOC-01…10 |
| F-07 | Nhân sự | /users | GET/POST/PATCH/DELETE /users | ADMIN | ADMIN không gán cửa hàng; MANAGER/STAFF gán cửa hàng active (được tạo chưa gán nhưng không đăng nhập được); không tự khóa/xóa; không xóa ADMIN cuối | users, roles | Xóa mềm khi có lịch sử, hóa đơn giữ người tạo | USR-01…12, AUTH-10, AUTH-11 |
| F-08 | Sản phẩm (danh mục toàn hệ thống) | /products | GET/POST/PATCH/DELETE /products, POST /products/:id/image, GET /products/category-options | ADMIN ghi; MANAGER/STAFF xem | SKU tự sinh SP######; 1 đơn vị, tỷ lệ 1; mặc định active, min 5/safety 10; 0 ≤ min < safety nguyên; giá dưới vốn cần xác nhận; ảnh PNG/JPEG/WebP ≤5MB | products, store_products, categories | Không trường hạn dùng; khóa đơn vị/tỷ lệ khi có lịch sử | PROD-01…17, IMG-01…04 |
| F-09 | Sản phẩm theo cửa hàng | /products/store-settings | GET/POST/PATCH/DELETE /store-products, POST /store-products/batch | ADMIN gán/ngừng; MANAGER sửa giá & ngưỡng cửa hàng mình; STAFF xem | Giá > 0; ngưỡng hợp lệ; ngừng KD khi còn tồn cần xác nhận; xóa khi chưa có lịch sử | store_products | Giá mỗi cửa hàng độc lập | SP-01…11, SCOPE-13…15, LOCK-02 |
| F-10 | Đơn vị tính | /products/units | GET/POST/PATCH/DELETE /units | ADMIN | Mã duy nhất (khớp chính xác); xóa khi chưa dùng | units | Đơn vị đang dùng không xóa được; quy đổi của sản phẩm cũ được giữ | UNIT-01…05, UNIT-02b, LEG-01…05 |
| F-11 | Tồn kho | /inventory | GET /inventory, GET /inventory/:loc/:product/lots | ADMIN, STORE_MANAGER, STAFF (theo cửa hàng) | Tồn thực tế, khả dụng (trừ giữ hàng), ngưỡng, giá | inventory_lots, payment_reservations, customer_order_holds, v_inventory_balance | Không tồn âm; giữ hàng không trừ tồn thực tế | INV-01, INV-02, DB-01, DB-05 |
| F-12 | Nhập hàng | /purchases | GET/POST/PATCH/DELETE /purchases, POST :id/receive, :id/cancel, :id/adjust | ADMIN, STORE_MANAGER | Nháp sửa/xóa được; nhận hàng 1 lần; hủy/điều chỉnh phiếu đã nhận cần lý do + idempotency key + revision; từ chối khi hàng đã bán | purchase_orders, purchase_order_items, inventory_lots | Tồn tăng đúng 1 lần; đảo đúng 1 lần; không sửa giá vốn sau khi đã bán | PUR-01…14, ADJ-01…05, LEG-05 |
| F-13 | POS bán hàng tiền mặt | /sales | POST /sales | STAFF (cửa hàng của mình) | Giá do server tính (kể cả khuyến mãi); expectedTotal phải khớp; STAFF không giảm giá tay; idempotent theo clientRequestId | sales, sale_items, inventory_lots | 1 hóa đơn/lần thanh toán; tồn giảm đúng; không bán vượt tồn | POS-01…19, UI-04…06 |
| F-14 | POS ZaloPay Sandbox | /sales (popup) | POST /payments/zalopay, GET :id, POST :id/cancel, GET /payments/zalopay/register | STAFF | QR động 5 phút, giữ hàng; worker đối soát 2s qua API query; chỉ tạo hóa đơn khi PAID đúng số tiền; khóa quầy khi còn giao dịch mở | payments, payment_reservations, sales | Không ghi nhận trùng; hết hạn/hủy → giải phóng hàng | ZP-01…15, REC-05, UI-07…08, BIZ-01 |
| F-15 | Sổ giao dịch ZaloPay | /sales/history (tab ví) | GET /payments/zalopay/history; POST /payments/zalopay/:id/resolve (ADMIN, STORE_MANAGER) | ADMIN, STORE_MANAGER, STAFF (STAFF: của mình) | Lọc server-side theo trạng thái, ngày VN, cửa hàng, tìm theo mã; phân trang cursor | payments | Thấy cả giao dịch chưa thành công; quản lý/admin “Hủy và trả hàng” giao dịch Cần đối soát chưa có hóa đơn, bắt buộc lý do (BUG-PAY-01) | ZP-16, ZP-17, SCOPE-06, FIX-UI-07…14 |
| F-16 | Lịch sử bán hàng | /sales/history | GET /sales, GET /sales/:id | ADMIN, STORE_MANAGER, STAFF | Mã ngắn HD####, STT, lọc ngày/cửa hàng/phương thức/trạng thái; STAFF không thấy giá vốn | sales, sale_items | Phân trang không trùng; tìm mã ngắn chính xác | HIS-01…05, SCOPE-11…12, UI-09 |
| F-17 | Chi phí | /expenses | GET/POST/PATCH/DELETE /expenses | ADMIN, STORE_MANAGER | Loại chi phí cố định; số tiền ≥0; ngày hợp lệ; xóa = hủy (void) giữ lịch sử; không còn Archive | expenses | Dashboard cập nhật theo tạo/sửa/hủy | EXP-01…09, SCOPE-16 |
| F-18 | Đơn khách hàng (cửa hàng) | /orders | GET /orders, GET /orders/:id, PATCH /orders/:id/status | STAFF/MANAGER (cửa hàng mình: mọi bước); ADMIN (xem, hủy, ghi chú) | Bảng chuyển trạng thái CONFIRM/READY/DISPATCH/DELIVERY_FAILED/HANDOVER/CANCEL/NOTE; khóa phiên bản; tiền mặt phải đúng số; ví phải PAID | customer_orders, customer_order_events, customer_order_holds, sales, payments | 1 hóa đơn/đơn tại thời điểm giao; tách trạng thái thanh toán và giao hàng | ORD-14…25, ORD-28…37, UI-27, LOCK-01/01b |
| F-19 | Cửa hàng trực tuyến | /shop | GET /shop/stores, /shop/products, /shop/categories, /shop/images/:file | Mọi người (không cần đăng nhập) | Chỉ cửa hàng active; giá hiệu lực của cửa hàng; số lượng khả dụng; không lộ giá vốn | store_products, store_promotions | Giá đúng từng cửa hàng | SHOP-01…03, PROMO-03, UI-20 |
| F-20 | Giỏ hàng & Checkout | /shop/checkout | POST /orders | CUSTOMER | Giỏ theo tài khoản+cửa hàng ở trình duyệt; server định giá lại, expectedTotal phát hiện đổi giá; giữ hàng 24h (tiền mặt) / 20 phút (ví) | customer_orders, customer_order_items, customer_order_holds | Không tin giá/tổng từ client; không đơn trống | ORD-01…11, ORD-40…41, UI-21…24, UI-36 |
| F-21 | Đơn của tôi | /account/orders, /account/orders/[id] | GET /orders, GET /orders/:id, POST :id/cancel, POST :id/payments, POST :id/payments/:pid/cancel | CUSTOMER (chỉ đơn của mình) | Hủy khi chưa giao/chưa trả; đã trả → yêu cầu hủy; ví 1 QR mở; hết hạn giữ → không thanh toán | customer_orders, payments | Không xem đơn người khác | ORD-12…13, ORD-26…27, ORD-29…39, UI-25 |
| F-22 | Khuyến mãi cửa hàng | /promotions | GET/POST/PATCH/DELETE /promotions, POST :id/end, GET /promotions/options | Chỉ STORE_MANAGER (cửa hàng mình) | Giá KM nguyên, thấp hơn giá bán; không chồng thời gian; ≤366 ngày; dưới vốn cần xác nhận; một quy tắc giá cho shop/POS/ví/AI | store_promotions | Chỉ áp dụng cửa hàng đó | PROMO-01…08, RBAC-18, RBAC-32 |
| F-23 | Đề xuất nhập hàng | /replenishment | GET /replenishment, GET :id, POST generate, POST :id/decision, POST :id/purchase, POST history/hide | ADMIN, STORE_MANAGER | Ngưỡng: C ≤ min → max(0, safety − C − I); tháng: S ≥ R → S+10, ngược lại max(0, S−10); kết hợp bằng max, trừ hàng đang về 1 lần; duyệt tạo 1 phiếu nháp | replenishment_recommendations, replenishment_monthly_bases, purchase_orders | Không đề xuất trùng/nhập thừa | REPL-01…05, MON-01…09, THR-01…07, BIZ-05 |
| F-24 | Cảnh báo tồn kho | /alerts | GET /alerts, POST /alerts/evaluate | ADMIN, STORE_MANAGER | Đánh giá theo tồn hiện tại | inventory_alerts | Theo cửa hàng | ALR-01, SCOPE-10 |
| F-25 | Dự báo bán hàng | /forecasts | GET/POST /forecasts/runs, GET /forecasts/runs/:id, GET /forecasts/data, /data/model, POST /data/coverage, GET /data/export | ADMIN tạo; MANAGER xem cửa hàng mình | Gọi ML service; lỗi ML → run FAILED có errorCode; không giá trị âm | forecast_runs, demand_forecasts | Kết quả lưu, xem lại được | FC-01…05, REC-01…02, ML-01…09, UI-35 |
| F-26 | Trung tâm AI (trợ lý kinh doanh, dữ liệu huấn luyện, model) | /ai-center | /ai-center/* (config, datasets, training, models, chat, audit) | ADMIN, STORE_MANAGER | Gemini/Ollama; không tự huấn luyện khi mở tab; giới hạn tần suất | ai_* tables | Lỗi provider báo rõ, không 500 | AI-01…02, RBAC-15, UI-33/34 (+ bộ test có sẵn ai-*.test) |
| F-27 | Trợ lý mua sắm (Customer AI) | /shop (nút Trợ lý mua sắm) | GET /shop/assistant/status, POST /shop/assistant/messages, POST /shop/assistant/reset | CUSTOMER | Câu hỏi dữ liệu chính xác trả lời từ backend (không gọi Gemini); từ chối dữ liệu nội bộ; chỉ đơn của chính khách; giới hạn tần suất | store_products, customer_orders | Không bịa sản phẩm/giá; giỏ ≤ ngân sách | CAI-01…08 |
| F-28 | Đa ngôn ngữ VI/EN | Mọi trang | — | Mọi vai trò | Đổi ngôn ngữ không đổi URL, không mất dữ liệu nhập | — | Nhãn dịch đúng | UI-10 (+ i18n.spec.ts trong bộ browser có sẵn) |
| F-29 | Tác vụ nền | — | Worker ZaloPay (2s), quét hết hạn giữ hàng (60s), basis tháng khi khởi động | Hệ thống | Khởi động lại an toàn | payments, customer_orders, replenishment_monthly_bases | Không xử lý trùng | ZP-05…15, REC-05, ORD-38…39 |
| F-30 | Health & khởi động | — | GET /health (backend), GET /health, /predict, /model-info (ML) | Public | Launcher kiểm tra health trước khi báo sẵn sàng | — | 200 ok | REC-01…06, ML-01…09 |

## 2. Ma trận quyền giao diện (frontend `canAccessSection` + kiểm tra truy cập trực tiếp URL)

| Trang | ADMIN | STORE_MANAGER | STAFF | CUSTOMER | Chưa đăng nhập |
|---|---|---|---|---|---|
| /dashboard | ✔ | ✔ (cửa hàng mình) | ✘ → /sales | ✘ → /shop | ✘ → /login |
| /stores | ✔ | ✘ → /dashboard | ✘ | ✘ | ✘ → /login |
| /users | ✔ | ✘ → /dashboard | ✘ → /sales | ✘ → /shop | ✘ → /login |
| /products, /products/units, /products/store-settings | ✔ (units: ✔) | ✔ (giá & ngưỡng cửa hàng mình) | ✔ (xem) | ✘ | ✘ |
| /inventory | ✔ | ✔ | ✔ | ✘ | ✘ |
| /purchases | ✔ | ✔ | ✘ → /sales | ✘ | ✘ |
| /sales (POS) | ✘ → /sales/history | ✘ → /sales/history | ✔ | ✘ → /shop | ✘ → /login |
| /sales/history | ✔ | ✔ | ✔ | ✘ | ✘ |
| /orders | ✔ (xem/hủy/ghi chú) | ✔ | ✔ | ✘ | ✘ |
| /promotions | ✘ → /dashboard | ✔ | ✘ | ✘ | ✘ |
| /expenses | ✔ | ✔ | ✘ → /sales | ✘ | ✘ |
| /forecasts, /ai-center, /replenishment, /alerts | ✔ | ✔ | ✘ | ✘ | ✘ |
| /shop, /shop/checkout | ✔ (xem shop) | ✔ (xem shop) | ✔ (xem shop) | ✔ (đặt hàng) | /shop ✔; checkout → /login |
| /account/orders | — | — | — | ✔ | ✘ → /login |

Bằng chứng: quét trình duyệt 205 lượt tải trang + 14 lần truy cập URL trái quyền (xem `03-test-cases-and-results.md` mục UI).

## 3. Ma trận quyền API – đo thực tế (HTTP status theo vai trò)

Gọi trực tiếp API trên môi trường QA với 5 phiên: chưa đăng nhập, ADMIN, STORE_MANAGER, STAFF, CUSTOMER. 401/403 = bị từ chối; 400/404 = được qua lớp phân quyền và bị validation/không tìm thấy.

| Method | Endpoint | ANON | ADMIN | STORE_MANAGER | STAFF | CUSTOMER | Kết luận |
|---|---|---|---|---|---|---|---|
| GET | `/reports/dashboard` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/locations` | 401 | 200 | 403 | 403 | 403 | PASS |
| GET | `/users` | 401 | 200 | 403 | 403 | 403 | PASS |
| GET | `/units` | 401 | 200 | 403 | 403 | 403 | PASS |
| GET | `/products` | 401 | 200 | 200 | 200 | 403 | PASS |
| GET | `/store-products` | 401 | 200 | 200 | 200 | 403 | PASS |
| GET | `/inventory` | 401 | 200 | 200 | 200 | 403 | PASS |
| GET | `/purchases` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/sales` | 401 | 200 | 200 | 200 | 403 | PASS |
| GET | `/expenses` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/replenishment` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/alerts` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/forecasts/runs` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/forecasts/data` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/ai-center/config` | 401 | 200 | 200 | 403 | 403 | PASS |
| GET | `/payments/zalopay/history` | 401 | 200 | 200 | 200 | 403 | PASS |
| GET | `/payments/zalopay/register` | 401 | 403 | 403 | 200 | 403 | PASS |
| GET | `/promotions` | 401 | 403 | 200 | 403 | 403 | PASS |
| GET | `/orders` | 401 | 200 | 200 | 200 | 200 | PASS |
| GET | `/shop/stores` | 200 | 200 | 200 | 200 | 200 | PASS |
| GET | `/shop/products` | 400 | 400 | 400 | 400 | 400 | PASS |
| GET | `/shop/assistant/status` | 401 | 403 | 403 | 403 | 200 | PASS |
| POST | `/sales` | 401 | 403 | 403 | 400 | 403 | PASS |
| POST | `/users` | 401 | 400 | 403 | 403 | 403 | PASS |
| POST | `/locations` | 401 | 400 | 403 | 403 | 403 | PASS |
| POST | `/units` | 401 | 400 | 403 | 403 | 403 | PASS |
| POST | `/expenses` | 401 | 400 | 400 | 403 | 403 | PASS |
| POST | `/purchases` | 401 | 400 | 400 | 403 | 403 | PASS |
| POST | `/orders` | 401 | 403 | 403 | 403 | 400 | PASS |
| POST | `/forecasts/runs` | 401 | 400 | 403 | 403 | 403 | PASS |
| POST | `/store-products` | 401 | 400 | 403 | 403 | 403 | PASS |
| POST | `/promotions` | 401 | 403 | 400 | 403 | 403 | PASS |
| DELETE | `/products/00000000-0000-4000-8000-000000000000` | 401 | 404 | 403 | 403 | 403 | PASS |
| DELETE | `/users/00000000-0000-4000-8000-000000000000` | 401 | 404 | 403 | 403 | 403 | PASS |
| PATCH | `/orders/00000000-0000-4000-8000-000000000000/status` | 401 | 400 | 400 | 400 | 403 | PASS |

## 4. Phạm vi cửa hàng (Store Scope)

- `resolveLocationScope`: ADMIN chọn tự do; STORE_MANAGER/STAFF bị ghim vào cửa hàng được phân công; truyền `locationId` cửa hàng khác → **403**; đọc bản ghi cửa hàng khác theo ID → **404** (không lộ sự tồn tại).
- Đã kiểm thử 16 trường hợp vượt phạm vi (SCOPE-01…16) và IDOR khách hàng/thu ngân (ORD-12, ORD-13, ORD-15, ZP-12): tất cả bị chặn.

## 5. Danh sách API endpoint (tự trích từ controllers)

Tổng: **120** endpoint (ngoài ra ML service: `GET /health`, `GET /model-info`, `POST /predict`).

| Method | Path | Vai trò được phép | File |
|---|---|---|---|
| GET | `/ai-center/config` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/datasets` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/datasets/:id` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/files` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/files/:fileId/mapping` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/files/:fileId/replacement` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| DELETE | `/ai-center/datasets/:id/files/:fileId` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/validate` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/external-source` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/datasets/:id/publish` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| DELETE | `/ai-center/datasets/:id` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/training` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/training` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/training/:id` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/training/:id/cancel` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/models` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/models/activate` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/chat/status` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/chat/sessions` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/chat/sessions` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/chat/sessions/:id` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| POST | `/ai-center/chat/sessions/:id/messages` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/ai-center/audit` | ADMIN, STORE_MANAGER (AiGuard; giới hạn 30 lệnh ghi/phút/người, 3 đồng thời) | `ai-center/ai-center.controller.ts` |
| GET | `/alerts` | ADMIN, STORE_MANAGER | `alerts/alerts.controller.ts` |
| POST | `/alerts/evaluate` | ADMIN, STORE_MANAGER | `alerts/alerts.controller.ts` |
| POST | `/auth/forgot-password` | PUBLIC | `auth/auth.controller.ts` |
| POST | `/auth/reset-password` | PUBLIC | `auth/auth.controller.ts` |
| POST | `/auth/login` | PUBLIC | `auth/auth.controller.ts` |
| POST | `/auth/logout` | PUBLIC | `auth/auth.controller.ts` |
| POST | `/auth/register` | PUBLIC | `auth/auth.controller.ts` |
| GET | `/auth/me` | ALL ROLES | `auth/auth.controller.ts` |
| PATCH | `/auth/me` | CUSTOMER | `auth/auth.controller.ts` |
| GET | `/shop/assistant/status` | CUSTOMER | `customer-assistant/customer-assistant.controller.ts` |
| POST | `/shop/assistant/messages` | CUSTOMER | `customer-assistant/customer-assistant.controller.ts` |
| POST | `/shop/assistant/reset` | CUSTOMER | `customer-assistant/customer-assistant.controller.ts` |
| GET | `/expenses` | ADMIN, STORE_MANAGER | `expenses/expenses.controller.ts` |
| GET | `/expenses/:id` | ADMIN, STORE_MANAGER | `expenses/expenses.controller.ts` |
| POST | `/expenses` | ADMIN, STORE_MANAGER | `expenses/expenses.controller.ts` |
| PATCH | `/expenses/:id` | ADMIN, STORE_MANAGER | `expenses/expenses.controller.ts` |
| DELETE | `/expenses/:id` | ADMIN, STORE_MANAGER | `expenses/expenses.controller.ts` |
| GET | `/forecasts/data` | ADMIN, STORE_MANAGER | `forecasts/forecast-data.controller.ts` |
| GET | `/forecasts/data/model` | ADMIN, STORE_MANAGER | `forecasts/forecast-data.controller.ts` |
| POST | `/forecasts/data/coverage` | ADMIN | `forecasts/forecast-data.controller.ts` |
| GET | `/forecasts/data/export` | ADMIN | `forecasts/forecast-data.controller.ts` |
| GET | `/forecasts/runs` | ADMIN, STORE_MANAGER | `forecasts/forecasts.controller.ts` |
| GET | `/forecasts/runs/:id` | ADMIN, STORE_MANAGER | `forecasts/forecasts.controller.ts` |
| POST | `/forecasts/runs` | ADMIN | `forecasts/forecasts.controller.ts` |
| GET | `/health` | PUBLIC | `health/health.controller.ts` |
| GET | `/inventory` | ADMIN, STORE_MANAGER, STAFF | `inventory/inventory.controller.ts` |
| GET | `/inventory/:locationId/:productId/lots` | ADMIN, STORE_MANAGER, STAFF | `inventory/inventory.controller.ts` |
| GET | `/locations` | ADMIN | `locations/locations.controller.ts` |
| GET | `/locations/:id` | ADMIN, STORE_MANAGER, STAFF | `locations/locations.controller.ts` |
| DELETE | `/locations/:id` | ADMIN | `locations/locations.controller.ts` |
| POST | `/locations` | ADMIN | `locations/locations.controller.ts` |
| PATCH | `/locations/:id` | ADMIN | `locations/locations.controller.ts` |
| GET | `/shop/stores` | PUBLIC | `orders/orders.controller.ts` |
| GET | `/shop/products` | PUBLIC | `orders/orders.controller.ts` |
| GET | `/shop/categories` | PUBLIC | `orders/orders.controller.ts` |
| GET | `/shop/images/:filename` | PUBLIC | `orders/orders.controller.ts` |
| POST | `/orders` | CUSTOMER | `orders/orders.controller.ts` |
| GET | `/orders` | CUSTOMER, ADMIN, STORE_MANAGER, STAFF | `orders/orders.controller.ts` |
| GET | `/orders/:id` | CUSTOMER, ADMIN, STORE_MANAGER, STAFF | `orders/orders.controller.ts` |
| POST | `/orders/:id/cancel` | CUSTOMER | `orders/orders.controller.ts` |
| POST | `/orders/:id/payments` | CUSTOMER | `orders/orders.controller.ts` |
| POST | `/orders/:id/payments/:paymentId/cancel` | CUSTOMER | `orders/orders.controller.ts` |
| PATCH | `/orders/:id/status` | ADMIN, STORE_MANAGER, STAFF | `orders/orders.controller.ts` |
| GET | `/payments/zalopay/register` | STAFF | `payments/zalopay.controller.ts` |
| GET | `/payments/zalopay/history` | ADMIN, STORE_MANAGER, STAFF | `payments/zalopay.controller.ts` |
| POST | `/payments/zalopay` | STAFF | `payments/zalopay.controller.ts` |
| GET | `/payments/zalopay/:id` | STAFF | `payments/zalopay.controller.ts` |
| POST | `/payments/zalopay/:id/cancel` | STAFF | `payments/zalopay.controller.ts` |
| POST | `/payments/zalopay/:id/resolve` | ADMIN, STORE_MANAGER | `payments/zalopay.controller.ts` |
| GET | `/products/images/:filename` | ADMIN, STORE_MANAGER, STAFF | `products/products.controller.ts` |
| GET | `/products` | ADMIN, STORE_MANAGER, STAFF | `products/products.controller.ts` |
| GET | `/products/category-options` | ADMIN, STORE_MANAGER, STAFF | `products/products.controller.ts` |
| GET | `/products/:id` | ADMIN, STORE_MANAGER, STAFF | `products/products.controller.ts` |
| GET | `/products/:id/price-reference` | ADMIN, STORE_MANAGER | `products/products.controller.ts` |
| DELETE | `/products/:id` | ADMIN | `products/products.controller.ts` |
| POST | `/products` | ADMIN | `products/products.controller.ts` |
| PATCH | `/products/:id` | ADMIN | `products/products.controller.ts` |
| POST | `/products/:id/image` | ADMIN | `products/products.controller.ts` |
| GET | `/promotions` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| GET | `/promotions/options` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| POST | `/promotions` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| PATCH | `/promotions/:id` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| POST | `/promotions/:id/end` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| DELETE | `/promotions/:id` | STORE_MANAGER | `promotions/promotions.controller.ts` |
| GET | `/purchases` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| GET | `/purchases/:id` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| POST | `/purchases` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| PATCH | `/purchases/:id` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| POST | `/purchases/:id/cancel` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| DELETE | `/purchases/:id` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| POST | `/purchases/:id/adjust` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| POST | `/purchases/:id/receive` | ADMIN, STORE_MANAGER | `purchases/purchases.controller.ts` |
| GET | `/replenishment` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| GET | `/replenishment/:id` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| POST | `/replenishment/generate` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| POST | `/replenishment/history/hide` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| POST | `/replenishment/:id/decision` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| POST | `/replenishment/:id/purchase` | ADMIN, STORE_MANAGER | `replenishment/replenishment.controller.ts` |
| GET | `/reports/dashboard` | ADMIN, STORE_MANAGER | `reports/reports.controller.ts` |
| POST | `/sales` | STAFF | `sales/sales.controller.ts` |
| GET | `/sales` | ADMIN, STORE_MANAGER, STAFF | `sales/sales.controller.ts` |
| GET | `/sales/:id` | ADMIN, STORE_MANAGER, STAFF | `sales/sales.controller.ts` |
| GET | `/store-products` | ADMIN, STORE_MANAGER, STAFF | `store-products/store-products.controller.ts` |
| POST | `/store-products` | ADMIN | `store-products/store-products.controller.ts` |
| POST | `/store-products/batch` | ADMIN | `store-products/store-products.controller.ts` |
| DELETE | `/store-products/:id` | ADMIN | `store-products/store-products.controller.ts` |
| PATCH | `/store-products/:id` | ADMIN, STORE_MANAGER | `store-products/store-products.controller.ts` |
| DELETE | `/units/:id` | ADMIN | `units/units.controller.ts` |
| GET | `/units` | ADMIN | `units/units.controller.ts` |
| POST | `/units` | ADMIN | `units/units.controller.ts` |
| PATCH | `/units/:id` | ADMIN | `units/units.controller.ts` |
| GET | `/users` | ADMIN | `users/users.controller.ts` |
| GET | `/users/:id` | ADMIN | `users/users.controller.ts` |
| DELETE | `/users/:id` | ADMIN | `users/users.controller.ts` |
| POST | `/users` | ADMIN | `users/users.controller.ts` |
| PATCH | `/users/:id` | ADMIN | `users/users.controller.ts` |
