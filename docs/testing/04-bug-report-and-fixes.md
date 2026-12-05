# 04 – Bug Report & Fixes

_05/12/2026 – mọi lỗi được tái hiện trên môi trường QA tách biệt trước khi sửa; mọi bản sửa được kiểm thử lại và chạy hồi quy toàn bộ trên môi trường QA khôi phục mới._

## 1. Tổng hợp

| | Số lượng |
|---|---:|
| Lỗi phát hiện (P0–P3) | 7 |
| — P0 Critical | 0 |
| — P1 High | 0 |
| — P2 Medium | 6 |
| — P3 Low | 1 |
| Đã sửa và kiểm thử lại | 7 (4 buổi sáng + 3 theo quyết định của bạn chiều 05/12) |
| Còn mở | 0 |
| Quan sát (P3/thông tin) | 10 – đã xử lý 8 (OBS-02…05, 07, 08 phần code, 09, 11); OBS-06, OBS-10 không cần sửa |

Không phát hiện lỗi sai doanh thu, sai thanh toán, tồn âm, hóa đơn trùng hay truy cập dữ liệu trái phép.

## 2. Lỗi đã sửa

### BUG-AI-01 – Trợ lý mua sắm hiểu sai câu hỏi “Tôi có những đơn nào đang giao?” (P2, đã sửa)

| Mục | Nội dung |
|---|---|
| Module / vai trò | Customer AI – CUSTOMER |
| Tái hiện | Đăng nhập khách → Trợ lý mua sắm → hỏi “Tôi có những đơn nào đang giao?” (câu có trong checklist 12.3) |
| Mong đợi | Liệt kê đơn của chính khách (intent ORDER) |
| Thực tế | `intent=PRODUCT`, trả lời “Mình chưa tìm thấy sản phẩm này…” |
| Nguyên nhân gốc | Regex `ORDER` trong `backend/src/customer-assistant/customer-intent.ts` (`read()`) chỉ nhận “đơn hàng / đơn của tôi / giai đoạn…”, không có “những đơn / đơn nào / đang giao / đã giao chưa / out for delivery” |
| Sửa | Bổ sung các cụm trên vào regex `ORDER` (1 dòng). Không đổi luồng, không đổi dữ liệu, không gọi thêm Gemini |
| Test | Mới: `backend/test/customer-intent.test.cjs` – 14 câu trong checklist (ORDER/HELP/PRODUCT/BASKET/INTERNAL). Test **fail trước khi sửa**, pass sau khi sửa. `customer-assistant.integration.test.cjs` 8/8. Thực tế: câu hỏi trả về “Bạn đang có 2 đơn đang xử lý: DH… – Chờ cửa hàng xác nhận…” |
| Rủi ro hồi quy | Câu hỏi sản phẩm chứa “đơn …” bị hiểu là đơn hàng. Đã kiểm “Giao hàng mất bao lâu?” vẫn là HELP, câu hỏi giá/ngân sách/nội bộ giữ nguyên intent |

### BUG-UI-01 – Nút “Xác nhận đặt hàng” bị nút nổi “Trợ lý mua sắm” che trên điện thoại (P2 – Responsive, đã sửa)

| Mục | Nội dung |
|---|---|
| Module / vai trò | Checkout – CUSTOMER, 360–768 px |
| Tái hiện | Đăng nhập khách trên điện thoại (390×844) → thêm sản phẩm → `/shop/checkout` → cuộn xuống cuối |
| Mong đợi | Nút đặt hàng hiển thị và bấm được |
| Thực tế | Nút nổi (fixed, bottom-right) đè lên nút chính ngay cả khi cuộn hết trang: nút 767–811 px, launcher 784–828 px; Playwright báo “shop-assistant-launcher intercepts pointer events”. Ảnh: `evidence/BUG-UI-01-checkout-390-before.png` |
| Nguyên nhân gốc | `.shop-main` chỉ có padding 16 px, không chừa chỗ cho launcher cố định (`frontend/src/app/shop.css`) |
| Sửa | Thêm 1 quy tắc CSS: khi có launcher (`.shop-main:has(~ .shop-assistant-launcher)`, tức chỉ với khách đã đăng nhập) thì `padding-bottom` = chiều cao chạm + 3 khoảng cách. Không đổi thiết kế, màu, vị trí launcher |
| Test lại | 360/390/430/768 px: cuộn hết trang, nút không còn bị che (`elementFromPoint`), ảnh `…-after.png`; UI-22…24 đặt hàng qua UI thành công; quét responsive 205 lượt: 0 tràn ngang; bộ browser có sẵn 187/187 |
| Rủi ro hồi quy | Thêm khoảng trắng cuối trang khách (≈ 92 px). Trình duyệt không hỗ trợ `:has()` giữ nguyên hành vi cũ |

### BUG-TST-01 – Bộ test backend đỏ trên database sạch: fixture vi phạm `payments_check` (P2 – test suite, đã sửa)

| Mục | Nội dung |
|---|---|
| Tái hiện | `npm test` trên DB test mới → `zalopay-history.integration.test.cjs` lỗi `23514 payments_check` |
| Nguyên nhân gốc | File test (chưa commit) chèn trực tiếp một payment `PAID` cho cửa hàng B **không có** `sale_id`/`customer_order_id`; ràng buộc DB yêu cầu payment PAID phải gắn hóa đơn hoặc đơn hàng. Đây là lỗi dữ liệu test, ứng dụng đúng |
| Sửa | Tạo hóa đơn ZALOPAY cho cửa hàng B và gắn `saleId` vào payment (giữ nguyên mọi assertion) |
| Test lại | File 7/7; toàn bộ backend 374/374 (baseline 364/367) |
| Rủi ro | Không (chỉ test) |

### BUG-SEC-03 – API lộ header `X-Powered-By: Express` (P3, đã sửa)

| Mục | Nội dung |
|---|---|
| Thực tế | Mọi response backend có `X-Powered-By: Express` (frontend đã tắt bằng `poweredByHeader: false`) |
| Sửa | `backend/src/config/configure-app.ts`: `app.getHttpAdapter().getInstance().disable('x-powered-by')` |
| Test lại | SEC-04 PASS (header không còn), toàn bộ suite backend xanh; `configureApp` cũng được dùng trong test fixture nên hành vi test giống production |

## 3. Lỗi sửa theo quyết định của bạn (chiều 05/12/2026)

### BUG-SEC-01 – Không giới hạn số lần đăng nhập sai (P2, đã sửa)

| Mục | Nội dung |
|---|---|
| Tái hiện (trước) | 12 lần sai mật khẩu liên tiếp → 12 × 401, không khóa (SEC-09 FAIL) |
| Quy tắc bạn chốt | Sai 5 lần → cảnh báo + thông báo, khóa **tên tài khoản đó** 5 phút; nhập tên tài khoản khác vẫn đăng nhập bình thường; chưa hết 5 phút mà nhập lại tên đó thì không cho nhập |
| Sửa – backend | Mới `backend/src/auth/login-lockout.ts` (bộ đếm trong bộ nhớ theo tên đăng nhập). `AuthService.login`: mỗi lần sai mật khẩu trả 401 kèm `remainingAttempts`; lần sai thứ 5 → **429** `code: LOGIN_LOCKED`, `retryAfterSeconds`; trong 5 phút khóa, kể cả mật khẩu đúng cũng bị từ chối và không cấp cookie. Đăng nhập đúng xóa bộ đếm. Username và email của cùng một tài khoản dùng chung bộ đếm (không lách được bằng cách đổi sang email). Tên không tồn tại cũng bị đếm/khóa y hệt → không lộ tài khoản có tồn tại hay không |
| Sửa – giao diện | `login-form.tsx`, `lib/auth.ts`, `i18n/messages/auth.ts` (VI/EN): sau lần sai hiện “Cảnh báo: bạn còn N lần thử…”; khi bị khóa hiện “Tài khoản này đã bị tạm khóa… thử lại sau 4:59” đếm ngược từng giây, ô mật khẩu và nút Đăng nhập bị vô hiệu khi ô tên đăng nhập là tên đang bị khóa (không phân biệt hoa thường); đổi sang tên khác thì nhập lại được ngay |
| Test | Mới `test/login-lockout.test.cjs` (2), thêm 2 test tích hợp trong `auth.integration.test.cjs` (khóa sau 5 lần, đúng mật khẩu vẫn 429 bằng username lẫn email, tài khoản khác 200, tên không tồn tại cùng quy tắc, đăng nhập đúng reset bộ đếm). UI: FIX-UI-01…06 PASS. SEC-09 PASS |
| Giới hạn | Bộ đếm nằm trong bộ nhớ của 1 tiến trình backend: khởi động lại backend sẽ mở khóa; chạy nhiều instance thì mỗi instance đếm riêng (đủ cho MVP 1 máy chủ) |

### BUG-SEC-02 – Phiên không bị thu hồi sau đăng xuất / đổi mật khẩu (P2, đã sửa, không đổi schema)

| Mục | Nội dung |
|---|---|
| Tái hiện (trước) | Cookie cũ sau `POST /auth/logout` vẫn `/auth/me` 200 (AUTH-13); sau đặt lại mật khẩu phiên cũ vẫn 200 (PWD-05 FAIL) |
| Cách sửa (đơn giản, không migration) | JWT thêm 2 claim: `pwd` = 16 ký tự đầu SHA-256 của **bcrypt hash** (không phải mật khẩu) và `jti` ngẫu nhiên. `AuthGuard` → `AuthService.sessionUser`: so `pwd` với hash hiện tại trong DB → đổi/đặt lại mật khẩu (kể cả admin đổi) làm mọi phiên cũ hết hiệu lực. Đăng xuất đưa token vào danh sách thu hồi trong bộ nhớ đến khi token hết hạn |
| Test | 2 test tích hợp mới (token sau đăng xuất 401; đổi mật khẩu → phiên cũ 401, đăng nhập mật khẩu mới 200). Test cũ kiểm tra tập claim JWT được cập nhật thêm `jti`, `pwd` và kiểm tra `pwd` không chứa hash. AUTH-13, PWD-05 PASS |
| Ảnh hưởng | Token phát hành trước bản sửa (không có `pwd`) bị từ chối → người dùng đăng nhập lại một lần. Danh sách thu hồi khi đăng xuất mất khi khởi động lại backend (khi đó token đã đăng xuất sẽ còn hiệu lực tới hết hạn 8 giờ – giới hạn đã biết); thu hồi do đổi mật khẩu thì không phụ thuộc bộ nhớ |

### BUG-PAY-01 – Giao dịch ZaloPay POS “Cần đối soát” không có cách xử lý (P2, đã sửa – phương án (b) tối giản)

| Mục | Nội dung |
|---|---|
| Tái hiện (trước) | Payment POS `REVIEW_REQUIRED` không hóa đơn → quầy bị khóa (`OPEN_PAYMENT`), hàng bị giữ, chỉ sửa được bằng SQL |
| Sửa – backend | `POST /payments/zalopay/:id/resolve` (chỉ **ADMIN** và **STORE_MANAGER** của chính cửa hàng; STAFF 403; cửa hàng khác 404). Bắt buộc `reason` 5–300 ký tự. Chỉ áp dụng payment POS (`customerOrderId = null`) đang `REVIEW_REQUIRED` và **chưa có hóa đơn**; cập nhật có điều kiện trong giao dịch serializable (tránh tranh chấp với worker). Kết quả: trạng thái `CANCELLED`, xóa `payment_reservations` (hàng về kho, quầy mở lại), lưu `resolution {reason, người xử lý, thời điểm, paid}` vào `snapshot` – **không đổi schema**. Giữ nguyên `paidAt`/`transId` làm bằng chứng. Worker không xử lý lại vì `CANCELLED` không còn là trạng thái mở |
| Sửa – giao diện | Sổ “Giao dịch ZaloPay Sandbox”: quản lý/admin thấy nút “Hủy và trả hàng” trong Chi tiết của dòng cần đối soát → hộp thoại bắt nhập lý do, cảnh báo hoàn tiền cho khách ngoài hệ thống; sau khi xác nhận dòng chuyển “Đã hủy”, chi tiết hiện lý do · người xử lý · thời gian · “Đã nhận tiền · hoàn tiền ngoài hệ thống”. Popup POS của thu ngân hiện “Giao dịch cần quản lý cửa hàng đối soát…” thay vì đồng hồ đếm ngược |
| Test | Mới `test/zalopay-review.integration.test.cjs` (3 nhóm: quyền + lý do bắt buộc; giải phóng hàng + lưu lý do + không đóng 2 lần; chỉ REVIEW_REQUIRED, đúng phạm vi cửa hàng). UI: FIX-UI-07…14 PASS (ảnh `evidence/fix_resolve_*.png`, `fix_pos_review.png`) |
| Lưu ý nghiệp vụ | Hoàn tiền thực tế cho khách làm ngoài RetailSense (ZaloPay Merchant). Không có thao tác “ghi nhận theo số tiền thực nhận” (phương án b đầy đủ) để tránh phức tạp |

## 4. Quan sát – trạng thái xử lý

| ID | Mức | Nội dung | Xử lý |
|---|---|---|---|
| OBS-07 | P3 | Customer AI (không Gemini): “nước khoáng” liệt kê cả nước rửa chén/nước cam; thay thế “Bánh mì” bằng nước khoáng; “Còn cái nào rẻ hơn không?” mất ngữ cảnh | **Đã sửa (ưu tiên).** Nguyên nhân: “khoáng” bỏ dấu thành “khoang” trùng từ dừng “khoảng” nên bị xóa; thay thế dùng nhóm gom chung FC-GOODS. Sửa `customer-intent.ts` (chỉ bỏ “khoảng” khi không đứng sau “nước”, nhận “rẻ hơn” làm câu nối tiếp, câu thay thế chung không dùng lại sản phẩm trước), `basket-rules.ts` (`similarProducts`: cùng nhóm lá > cùng nhóm cha > trùng từ tên, bỏ qua nhóm chiếm > 40 % danh mục, không trộn đồ tẩy rửa với thực phẩm), `customer-assistant.service.ts`. Kết quả: “Nước khoáng giá bao nhiêu?” → chỉ nước khoáng; “Còn cái nào rẻ hơn không?” → “…đã là sản phẩm cùng loại có giá thấp nhất đang còn hàng”; câu thay thế chung → “Hiện chưa có sản phẩm cùng loại còn hàng để thay thế Bánh mì, Chuối, Cà chua” (đúng dữ liệu QA: rau, trái cây, bánh mì đều hết). 4 test mới trong `customer-intent.test.cjs` |
| OBS-08 | Info | Giỏ theo ngân sách cần nhóm DM | **Đã cải thiện code:** khi sản phẩm không có mã nhóm DM, `fits()` dùng từ trong tên; trong mỗi vai trò ưu tiên mặt hàng điển hình (bữa sáng chọn sữa thay vì nước khoáng). **Bạn nên chạy một lần trên DB thật:** `cd backend` → `npm run catalog:categories -- --apply` |
| OBS-02 | P3 | Popup POS hiện 5:01 | **Đã sửa:** giới hạn hiển thị ≤ 5:00 (`zalopay-checkout.tsx`) |
| OBS-03 | P3 | `QA-HOP` và `qa-hop` cùng tồn tại | **Đã sửa (cách an toàn hơn đề xuất):** không đổi chữ khi lưu (dữ liệu và test hiện có dùng mã chữ thường) mà **từ chối mã trùng khác hoa/thường** cho đơn vị tính và cửa hàng/kho → 409 “mã đã được dùng”; đổi hoa/thường mã của chính bản ghi vẫn được. Dữ liệu cũ giữ nguyên. Test thêm trong `units`/`locations` |
| OBS-04 | Info | STAFF/MANAGER chưa gán cửa hàng không đăng nhập được | **Đã sửa:** form Nhân sự hiện cảnh báo màu cam “tài khoản… chưa gán cửa hàng sẽ không đăng nhập được…” (VI/EN) |
| OBS-05 | P3 | DB ngừng → 500 | **Đã sửa:** `common/database-unavailable.filter.ts` (APP_FILTER) → **503** `DATABASE_UNAVAILABLE`, `Retry-After: 10`, không lộ chi tiết; lỗi khác giữ xử lý mặc định. REC-03/04 PASS, test đơn vị mới |
| OBS-09 | P3 | API thiếu header bảo mật | **Đã sửa:** `configure-app.ts` thêm `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (API chỉ trả JSON/tệp/ảnh nên không ảnh hưởng giao diện). SEC-04 PASS |
| OBS-11 | Info | `.gitignore` bỏ qua `docs/testing/` | **Đã sửa:** thêm `!/docs/testing/`. Đã kiểm tra thư mục không chứa mật khẩu/secret (harness đọc mật khẩu từ biến môi trường) |
| OBS-06 | Info | Console 401 `/auth/me` khi chưa đăng nhập | Không sửa – trình duyệt tự ghi khi kiểm tra phiên, đúng hành vi |
| OBS-10 | Info | Đề xuất ngưỡng khi tồn = 0 | Không sửa – đúng thiết kế |

Ghi chú: quan sát OBS-01 (token còn hiệu lực sau đăng xuất) đã được gộp vào BUG-SEC-02 và đã sửa.

Vấn đề môi trường (không phải lỗi dự án): trình duyệt tích hợp của Claude chặn request từ `localhost:3000` sang `localhost:3001` (`ERR_BLOCKED_BY_CLIENT`). Buổi sáng mình đã ghi nhầm là “backend/ML không chạy”; chiều 05/12 đã chạy `Start-SmartRetail.bat` và backend trả `/health` = ok; host Prisma engine bị chặn trong môi trường QA; lỗi “QR treo” trong một lần chạy là do mock sinh trùng `zp_trans_id` sau restart (đã sửa mock, không liên quan ứng dụng – unique `(provider, trans_id)` hoạt động đúng).

## 5. Files Changed

| File | Mục đích | Lỗi | Module | Test xác minh |
|---|---|---|---|---|
| `backend/src/customer-assistant/customer-intent.ts` | Mở rộng regex intent ORDER | BUG-AI-01 | Customer AI | `customer-intent.test.cjs`, `customer-assistant.integration.test.cjs`, CAI-01…08 |
| `backend/test/customer-intent.test.cjs` (mới) | Test hồi quy 14 câu hỏi checklist | BUG-AI-01 | Customer AI | chính nó (fail → pass) |
| `frontend/src/app/shop.css` | Chừa chỗ cho nút Trợ lý mua sắm | BUG-UI-01 | Shop/Checkout | UI-20…27, kiểm tra che khuất 4 kích thước, responsive 205 lượt, browser suite 187 |
| `backend/test/zalopay-history.integration.test.cjs` | Fixture PAID có hóa đơn | BUG-TST-01 | Test ZaloPay ledger | 7/7, suite 374/374 |
| `backend/src/config/configure-app.ts` | Tắt `X-Powered-By`; thêm 4 header bảo mật | BUG-SEC-03, OBS-09 | Bootstrap | SEC-04, `auth.integration` |
| `backend/src/auth/login-lockout.ts` (mới) | Bộ đếm/khóa 5 lần sai – 5 phút | BUG-SEC-01 | Auth | `login-lockout.test.cjs`, `auth.integration`, SEC-09, FIX-UI-01…06 |
| `backend/src/auth/auth.service.ts` | Khóa đăng nhập; claim `pwd`/`jti`; `sessionUser`; `revoke` | BUG-SEC-01, BUG-SEC-02 | Auth | `auth.integration`, `password-reset.integration`, AUTH-13, PWD-05 |
| `backend/src/auth/auth.guard.ts` | Kiểm phiên bằng `sessionUser` | BUG-SEC-02 | Auth | như trên |
| `backend/src/auth/auth.controller.ts` | Đăng xuất thu hồi token | BUG-SEC-02 | Auth | như trên |
| `backend/src/payments/payment-ledger.ts`, `zalopay.service.ts`, `zalopay.controller.ts` | `POST /payments/zalopay/:id/resolve`; trả `paid`, `resolution` | BUG-PAY-01 | ZaloPay | `zalopay-review.integration.test.cjs` (mới), `zalopay-history`, FIX-UI-07…14 |
| `backend/src/customer-assistant/customer-intent.ts`, `basket-rules.ts`, `customer-assistant.service.ts` | Khoáng/khoảng, “rẻ hơn”, thay thế cùng loại, giỏ theo vai trò | OBS-07, OBS-08 | Customer AI | `customer-intent.test.cjs` (+4), `customer-assistant.integration`, `ai-gemini` |
| `backend/src/units/units.service.ts`, `backend/src/locations/locations.service.ts` | Từ chối mã trùng khác hoa/thường | OBS-03 | Danh mục | `units`, `locations` integration |
| `backend/src/common/database-unavailable.filter.ts` (mới), `backend/src/app.module.ts` | DB ngừng → 503 | OBS-05 | Hạ tầng | `database-errors.test.cjs`, REC-03/04 |
| `backend/test/*` | Test mới/cập nhật: `login-lockout`, `zalopay-review` (mới); `auth`, `customer-intent`, `units`, `locations`, `database-errors` | – | Test | suite 389/389 |
| `frontend/src/components/login-form.tsx`, `frontend/src/lib/auth.ts`, `frontend/src/i18n/messages/auth.ts` | Cảnh báo số lần còn lại, khóa + đếm ngược | BUG-SEC-01 | Đăng nhập | FIX-UI-01…06 |
| `frontend/src/components/zalopay-checkout.tsx`, `frontend/src/i18n/payments.ts` | Nút “Hủy và trả hàng”, hộp thoại lý do, thông báo POS; đếm ngược ≤ 5:00 | BUG-PAY-01, OBS-02 | ZaloPay | FIX-UI-07…14 |
| `frontend/src/components/users-page.tsx`, `frontend/src/i18n/messages/users.ts`, `frontend/src/app/globals.css` | Cảnh báo tài khoản chưa gán cửa hàng | OBS-04 | Nhân sự | kiểm tra UI |
| `.gitignore` | Cho Git theo dõi `docs/testing/` | OBS-11 | Repo | – |

Patch đầy đủ (sáng + chiều): `evidence/qa-fixes-2026-12-05.patch`. Không đổi schema/migration, không thêm dependency; không file nào khác trong dự án bị thay đổi; không commit/push.

Sau khi nhận bản sửa: build lại backend và frontend rồi khởi động lại (hoặc chạy lại `Start-SmartRetail.bat`). Mọi người dùng sẽ phải đăng nhập lại một lần (token cũ không có claim `pwd`). Chạy thêm `npm run catalog:categories -- --apply` trong `backend` nếu DB thật còn dùng nhóm FC-GOODS (OBS-08).
