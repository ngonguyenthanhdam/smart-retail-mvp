# 01 – System Test Plan

**Dự án:** Smart Retail MVP – RetailSense (`smart-retail-mvp`)
**Ngày thực hiện:** 05/12/2026
**Phiên bản kiểm thử:** working tree hiện tại (HEAD `f6b7b17` + 117 file thay đổi chưa commit của bạn, gồm Khuyến mãi cửa hàng, SĐT khách hàng, best-sellers, danh mục 2 cấp…)
**Người thực hiện:** Claude (QA / Full-stack / BA / DB / Security)

---

## 1. Mục tiêu

Kiểm thử toàn hệ thống theo MASTER PROMPT: chức năng, nghiệp vụ, liên kết module, phân quyền, toàn vẹn dữ liệu, giao diện/responsive, bảo mật, hiệu năng mức MVP, khả năng phục hồi; sửa lỗi đã xác minh trong phạm vi an toàn; kiểm thử lại và hồi quy; đánh giá mức sẵn sàng.

## 2. Kiến trúc thực tế (xác minh từ source)

| Thành phần | Thực tế | Ghi chú |
|---|---|---|
| Frontend | Next.js 16.3.6, React 19.3, TypeScript 5.9, Tailwind CSS 4.3, lucide-react, qrcode.react | Port 3000 (Sandbox 3100); `NEXT_PUBLIC_API_URL` → backend |
| Backend | NestJS 12, Node.js 22, REST, cookie JWT (HS256, 8h, HttpOnly, SameSite=Lax) | Port 3001 (Sandbox 3101); kiểm tra Origin cho mọi request ghi (CSRF) |
| Database | PostgreSQL + Prisma 7.10 (driver adapter `@prisma/adapter-pg`, client generate vào `backend/generated`) | 31 migration; view `v_inventory_balance`; nhiều CHECK constraint |
| ML service | Python FastAPI (`ml-service/app.py`): `/health`, `/model-info`, `/predict`; model `m5-quantity-v2` (RollingMean28), LightGBM cho huấn luyện | Port 8000 (Sandbox 8100) |
| AI | Gemini API (Flash/Flash-Lite, quota nội bộ RPM/RPD) cho Trung tâm AI và Trợ lý mua sắm; Ollama là provider thay thế | Customer AI trả lời câu hỏi dữ liệu trực tiếp từ backend, chỉ gọi Gemini cho câu tự do |
| Thanh toán | Tiền mặt + ZaloPay **Sandbox** (QR động 5 phút, worker đối soát 2 giây qua API `query`), chỉ bật khi DB trùng `ZALOPAY_SANDBOX_DATABASE` và không phải production | MoMo đã gỡ – không còn ở POS/đơn khách (đã kiểm tra: UI-05, ORD-10) |
| Tác vụ nền | Đối soát ZaloPay (2s), hết hạn giữ hàng đơn khách (60s), basis đề xuất tháng khi khởi động | Restart-safe (REC-05) |
| Khởi động | `Start-SmartRetail.bat` → `start-dev.ps1` (kiểm tra health, khóa dịch vụ, không migrate/seed/reset); Sandbox/PublicDemo dùng DB riêng | Review tĩnh |

## 3. Môi trường kiểm thử và bảo vệ dữ liệu

**Database chính của bạn không bị đọc/ghi.** Mọi kiểm thử thay đổi dữ liệu chạy trong một môi trường QA tách biệt:

| Hạng mục | Môi trường QA |
|---|---|
| Source | Bản sao chính xác working tree của bạn lúc 09:04 (117 file chưa commit), không gồm `node_modules`, `.env`, `.local`, ảnh upload |
| Phụ thuộc | `npm ci` từ `package-lock.json` (Linux), Python venv từ `requirements-training.txt` |
| Database | PostgreSQL 16 riêng: `retailsense_qa` (ứng dụng) + `retailsense_qa_test` (bộ test có sẵn, tên kết thúc `_test`) |
| Dữ liệu | Snapshot demo ẩn danh `datasets/demo/snapshot.json` (4 cửa hàng, 20 sản phẩm, 441 hóa đơn/3.287 dòng, 5 lần dự báo, 66 đề xuất) khôi phục bằng chính script `demo-snapshot.cjs`; dữ liệu kiểm thử có tiền tố `QA`/`qa_` |
| Bí mật | `.env` QA riêng (JWT secret mới); không sao chép GEMINI key, mật khẩu DB hay tài khoản của bạn |
| ZaloPay | Không gọi Sandbox thật (host không truy cập được từ môi trường QA). Dùng **mock gateway chỉ cho test** (`evidence/qa-harness/zalopay-mock.cjs`, nạp bằng `--require`), mô phỏng: chờ thanh toán, đã thanh toán, sai số tiền, thất bại, lỗi mạng, khởi động lại. Không có mock trong source dự án |
| Gemini | Không gọi Gemini thật trong môi trường QA; bộ test có sẵn dùng mock loopback (`GEMINI_API_BASE`, chỉ hiệu lực khi `NODE_ENV=test`) |
| Instance của bạn | Chỉ truy cập **đọc** `http://localhost:3000` bằng trình duyệt tích hợp. Chiều 05/12 đã chạy `Start-SmartRetail.bat` trên máy bạn và backend trả `/health` = ok. Tuy vậy, trình duyệt tích hợp chặn request từ trang 3000 sang cổng 3001 (`ERR_BLOCKED_BY_CLIENT`), nên giao diện thật chưa dùng được và chỉ kiểm chứng được trạng thái lỗi kết nối (REC-07). **Đính chính báo cáo buổi sáng:** câu “backend/ML không chạy” chưa được xác minh, vì lỗi lúc đó có thể do trình duyệt chặn chứ không phải do dịch vụ tắt |

Hạn chế môi trường: host tải Prisma engine (`binaries.prisma.sh`) bị chặn, nên không chạy được `prisma generate/validate/migrate` trong môi trường QA. Thay thế: dùng `backend/generated` đã generate trên máy bạn (sau lần sửa schema cuối) và áp SQL của 31 migration theo đúng thứ tự (kèm bảng `_prisma_migrations`, checksum SHA-256). Bộ 389 test backend (374 cũ + 15 mới của các bản sửa) chạy xanh trên schema này.

## 4. Phạm vi và cách tiếp cận

| Phase | Nội dung | Kỹ thuật |
|---|---|---|
| 01 Audit & baseline | Git status, kiến trúc, 119 endpoint, 28 trang, chạy toàn bộ kiểm tra có sẵn trước khi sửa | lint, typecheck, build, node --test, pytest, Playwright |
| 02 Môi trường an toàn | DB QA + test riêng, snapshot demo, tài khoản QA cho 4 vai trò + khách | Script khôi phục của dự án |
| 03 Auth & RBAC | Đăng nhập/đăng xuất, token hỏng/hết hạn/alg none, đăng ký, quên mật khẩu, ma trận 35 endpoint × 5 phiên, URL trực tiếp, IDOR, store scope | API + trình duyệt |
| 04–07 Chức năng theo vai trò | ADMIN, STORE_MANAGER, STAFF (POS, ZaloPay, đơn), CUSTOMER (shop, giỏ, checkout, đơn, AI) | API + UI flow |
| 08 E2E | 11 workflow của prompt (bảng ánh xạ ở `05-final-system-acceptance.md`) | API + DB đối chiếu |
| 09 Nghiệp vụ | Đối chiếu Dashboard với SQL, công thức lãi gộp/lợi nhuận, tồn kho = nhập − bán, đề xuất tháng/ngưỡng (các test case của prompt), ví dụ 15.000 + 7.500 + 7.500 | SQL ground truth + unit check trên rule đã build |
| 10–11 AI & Forecast | Customer AI (dữ liệu, ngân sách, phân quyền, prompt injection), Admin AI khi không có provider, ML service (validation, output, lỗi), forecast run | API |
| 12 API & DB | Status code, validation, NaN/Infinity/overflow/chuỗi dài/enum sai, 8 bất biến dữ liệu bằng SQL | API + SQL |
| 13 Bảo mật | CSRF/Origin, CORS, JWT, cookie, SQLi, path traversal, upload (SVG/magic bytes/kích thước), mass assignment, lộ lỗi, secrets trong repo, rate limit | API + quét repo |
| 14 UI/Responsive | 205 lượt tải trang × 8 kích thước × 5 vai trò, tràn ngang, lỗi JS, che khuất phần tử, VI/EN | Playwright + Chrome |
| 15 Hiệu năng & đồng thời | Thời gian đáp ứng 15 endpoint, tải trang; nhận hàng ×3, bán đồng thời, duyệt đề xuất ×2, bàn giao ×3, hai khách tranh hàng cuối, hủy phiếu ×2 | Promise.all song song |
| 16 Phục hồi | ML tắt, DB tắt, backend restart giữa lúc QR đang chờ, phiên sau restart, frontend mất backend | Fault injection |
| 17–18 Sửa lỗi & hồi quy | Sửa tối thiểu, test tái hiện trước khi sửa, chạy lại toàn bộ trên môi trường QA **khôi phục mới hoàn toàn** | |
| 20 Khởi động | Review `Start-SmartRetail.bat`/`start-dev.ps1`, `.env` mẫu, lockfile, model, clean install trên Linux; chạy thật `Start-SmartRetail.bat` trên máy bạn (chiều 05/12) | Tĩnh + clean install + chạy launcher |

## 5. Tiêu chí

- **Vào:** source đọc được, baseline đã ghi nhận, môi trường QA tách biệt sẵn sàng.
- **PASS:** đã thực thi và kết quả khớp mong đợi (không đánh PASS chỉ vì đọc code).
- **Ra / nghiệm thu:** theo mục XXV của prompt – xem `05-final-system-acceptance.md`.
- **Phân loại lỗi:** P0–P3 như prompt; mọi lỗi có Bug ID, nguyên nhân gốc, file, cách sửa, rủi ro hồi quy, kết quả kiểm thử lại (`04-bug-report-and-fixes.md`).

## 6. Nguyên tắc đã tuân thủ

Không reset/seed đè DB của bạn; không xóa migration; không đổi port, kiến trúc, công nghệ, model AI; không đưa MoMo trở lại; không dùng ZaloPay Production/tiền thật; không gọi Gemini hàng loạt; không commit/push Git; không ghi secrets vào tài liệu. Chỉ 5 file được ghi vào thư mục dự án (4 file sửa + 1 test mới), sau khi xác minh bằng SHA-256 rằng bản trên máy bạn chưa đổi so với bản đã kiểm thử.

## 7. Tài liệu

1. `01-system-test-plan.md` – tài liệu này
2. `02-feature-and-permission-matrix.md` – 30 nhóm chức năng, ma trận quyền UI/API, 119 endpoint
3. `03-test-cases-and-results.md` – 417 test case QA + bộ test có sẵn, theo module/vai trò, hiệu năng, responsive
4. `04-bug-report-and-fixes.md` – lỗi, quan sát, file đã sửa
5. `05-final-system-acceptance.md` – nghiệm thu, blocker, việc bạn cần làm
6. `evidence/` – kết quả JSON, ma trận RBAC, số đo hiệu năng, ảnh chụp, patch, bộ script QA (`qa-harness/`, mật khẩu lấy từ biến môi trường)

Lưu ý: `.gitignore` đang bỏ qua `docs/*` (trừ vài file), nên `docs/testing/` sẽ **không** được Git theo dõi trừ khi bạn thêm ngoại lệ `!/docs/testing/`.
