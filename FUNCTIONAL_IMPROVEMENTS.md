# RetailSense — Báo cáo nâng cấp chức năng

Ngày triển khai: 15/11/2026; hoàn tất audit/migration ứng dụng: 16/11/2026 (Asia/Saigon). Baseline: `7d7332d`. Working tree sạch trước khi triển khai. Chưa commit hoặc push.

## Phạm vi đã triển khai

| Nhóm yêu cầu | Kết quả trong source |
| --- | --- |
| Đề xuất đúng cửa hàng | Backend chỉ xét sản phẩm, cửa hàng và phân phối đang hoạt động. Giá bán lấy theo cửa hàng; giá nhập tham khảo ưu tiên lịch sử nhận hàng tại cửa hàng, rồi toàn hệ thống. Hiển thị nguồn, đơn vị, tổng dự kiến và chênh lệch gộp. |
| Vòng đời đề xuất | Chấp nhận/điều chỉnh số lượng dương tạo DRAFT và lưu quyết định trong cùng transaction. Không tăng tồn kho. Nhận hàng mới tạo lô. Quyết định đã xử lý chuyển vào lịch sử; điều chỉnh về 0 vẫn được giữ nhưng không tạo phiếu rỗng. |
| Tái đánh giá tồn kho | Bán hàng, nhận hàng, nhập tồn đầu kỳ và thay đổi/hủy phiếu nháp đánh giá lại nhu cầu trong transaction. Có thể phát sinh chu kỳ mới cùng ngày. Tính cả lượng chờ nhận; tái sử dụng đề xuất đang chờ; khóa duy nhất chống trùng và transaction Serializable. |
| Kiểm soát giá | Cảnh báo ngay trong form sản phẩm, giá cửa hàng, đề xuất và phiếu nhập. Giá mua được quy đổi về đơn vị cơ sở. Backend trả `LOSS_CONFIRMATION_REQUIRED` trước khi ghi; chỉ tiếp tục khi người dùng xác nhận. Kiểm tra lại khi nhận hàng. |
| Quản lý dữ liệu | Tái sử dụng ngừng hoạt động sản phẩm/danh mục/cửa hàng/tài khoản và hủy phiếu nháp. Bổ sung xóa đơn vị chưa được sử dụng; lưu trữ chi phí; ẩn lịch sử đề xuất từng mục/chọn nhiều/toàn phạm vi. Không xóa phiếu, tồn kho hoặc số liệu kế toán liên quan. |
| Phân quyền tài khoản | Manager/Staff có 0 hoặc 1 cửa hàng. Frontend vẫn dùng single-select; backend từ chối mảng/nhiều cửa hàng và truy cập khác phạm vi. Không mở quyền xóa cho Staff. |
| Chatbot và phiên UI | Nguồn có sẵn mở mặc định. Không thay đổi retrieval/model/câu trả lời. Session state phân biệt tài khoản, role, cửa hàng, route và form; dọn khi đăng xuất, đăng nhập tài khoản và lưu/hủy form. |

Giá chưa biết được biểu diễn bằng `costPending`, tổng phiếu `null` và nhãn chưa xác nhận. Không được nhận hàng cho đến khi nhập giá thực tế. Giá 0 bên trong dòng nháp là giá trị lưu trữ tạm đi kèm cờ này, không được trình bày là giá vốn đã xác nhận.

Đánh giá theo tồn kho dùng ngưỡng tối thiểu và safety stock hiện có. Khi tồn bán được <= ngưỡng dương, lượng cần bù là `max(0, minStock + safetyStock - stock - incomingDrafts)`. Nếu vừa đúng ngưỡng và chưa có lượng bù, một đơn vị nhập giúp vượt ngưỡng; không thay đổi cấu hình. Nguồn `STOCK_THRESHOLD` được ghi rõ, không tuyên bố chạy mô hình mới. Đề xuất dự báo đang chờ giữ nhu cầu dự báo đã lưu, cập nhật lại phần tồn/chờ nhận.

## Kiến trúc đã kiểm tra và tái sử dụng

- Frontend Next.js 16 / React 19; backend NestJS 12, Prisma 7 / PostgreSQL; ML service FastAPI.
- Lifecycle phiếu nhập DRAFT → RECEIVED/CANCELLED, quy đổi đơn vị sản phẩm, transaction và phân quyền hiện hữu.
- `store_products`, giá bán từng cửa hàng, dữ liệu giá mua/nhận hàng và lô tồn kho có sẵn.
- `AdminDialog`, form-error, button/card/table CSS, các component danh sách và từ điển Việt/Anh hiện có.
- Một trường `users.location_id` nullable đã đủ giới hạn tối đa một cửa hàng; không thêm bảng gán hoặc sửa Authentication.
- Không sửa CSS, design token, sidebar/header, thuật toán ML, công thức KPI hoặc dữ liệu lịch sử bán hàng.

## API / service / component

- `GET /products/:id/price-reference?locationId=...`: giá cửa hàng, giá mua chuẩn hóa và nguồn tham khảo; Admin/Manager theo scope.
- `GET /replenishment?view=pending|history|all`: mặc định chỉ nhu cầu đang chờ có số lượng dương; lịch sử không gồm mục đã ẩn.
- `POST /replenishment/:id/decision`: nhận thêm `unitCost` tùy chọn, `confirmLoss`; tự tạo và liên kết phiếu DRAFT. Gọi lại cùng quyết định không tạo phiếu trùng.
- `POST /replenishment/history/hide`: `{ids}` hoặc `{all:true, expectedCount}`. Backend kiểm tra phạm vi và số lượng trước khi ẩn.
- `DELETE /units/:id`: Admin, chỉ đơn vị chưa được sản phẩm tham chiếu.
- `POST /expenses/:id/archive`: Admin/Manager trong phạm vi hiện có; chỉ ẩn danh sách, vẫn giữ báo cáo kế toán.
- API ghi giá sản phẩm, giá cửa hàng, tạo/sửa/nhận phiếu nhập dùng `confirmLoss` boolean. Xác nhận chỉ tồn tại trong thao tác hiện tại.
- Helper backend `price-risk.ts`, `evaluate-stock.ts`, `current-recommendation.ts`; UI `PriceWarning`, `useLossConfirmation`, `RecordAction`, `useSessionState`, `useFormDraft` và từ điển `functional.ts`.
- Link từ đề xuất mở đúng phiếu qua `/purchases?open=<id>`.

## Quy tắc giữ dữ liệu

| Loại dữ liệu | Hành động |
| --- | --- |
| Sản phẩm / danh mục / cửa hàng / nhân sự-tài khoản | Tái sử dụng deactivate; giữ tham chiếu và lịch sử. |
| Đơn vị tính | Xóa vật lý nếu không được sản phẩm sử dụng; backend giải thích khi bị chặn. |
| Tồn kho / lô / hóa đơn hoàn tất / phiếu đã nhận | Giữ nguyên; bổ sung lời giải thích thay vì xóa trực tiếp. |
| Phiếu nhập nháp | Hủy bằng lifecycle có sẵn; không xóa vật lý. |
| Chi phí | `archivedAt` chỉ ảnh hưởng danh sách quản lý; số tiền tiếp tục vào báo cáo. |
| Lịch sử đề xuất | `hiddenAt`; vẫn giữ quyết định, liên kết phiếu và chống tái sinh bản ghi cũ. |

## Session state

Lưu `sessionStorage` với prefix `retailsense:ui:v1:`. Có bộ lọc Dashboard và khoảng ngày, tìm kiếm/phân trang các trang quản lý, loại hiển thị catalog, cửa hàng cấu hình, tab đề xuất/bán hàng và loại/phân trang nhập dữ liệu. Không thêm sorting vào màn hình chưa có sorting.

Nháp an toàn áp dụng cho sản phẩm, giá cửa hàng, phiếu nhập và chi phí. Không lưu mật khẩu, token, API key, file nhị phân, xác nhận hủy/xóa/bán lỗ hoặc tự động submit. Form tài khoản không lưu nháp thông tin cá nhân/đăng nhập. Dữ liệu nghiệp vụ chỉ lưu qua API hiện có; kết thúc phiên UI không đụng Database.

Tab/phiên mới thông thường dùng mặc định. Chế độ trình duyệt khôi phục phiên đặc biệt có thể giữ sessionStorage; không bảo đảm xóa trong mọi chế độ session restore. Storage bị chặn/hết dung lượng không làm form ngừng hoạt động.

## Migration và tình trạng database

Migration `20261115010000_replenishment_cycles`:

- Cho phép đề xuất không gắn forecast; thay UNIQUE một forecast/một đề xuất bằng index để hỗ trợ nhiều chu kỳ.
- Thêm `source`, `pending_key`, `evaluation_key`, `created_at`, `hidden_at`; UNIQUE cho khóa pending/event, CHECK pending key chỉ ở trạng thái chờ.
- Thêm `purchase_order_items.cost_pending` mặc định false và `expenses.archived_at` nullable.
- Không xóa dòng, reset, seed lại hoặc sửa lịch sử giao dịch. Với pending trùng cũ, chỉ chu kỳ mới nhất được hiển thị và được quyết định; API trả 409 nếu cố quyết định bản đã bị thay thế. Thứ tự dùng created_at, ngày tạo forecast và ID để xử lý các dòng legacy cùng thời điểm migration. Chu kỳ đã xử lý/ẩn vẫn tham gia xác định bản mới nhất, nên không làm bản pending cũ sống lại. Các bản ghi cũ được giữ nguyên để truy vết.

Gói demo giữ nguyên `snapshot.json` và `manifest.json`. Loader kiểm tra compatibility hash chính xác, thêm các default đã duyệt trong bộ nhớ; exporter hỗ trợ các cột mới để không làm mất trạng thái chưa xác nhận/lưu trữ. Không chạy export hay restore trên database ứng dụng.

**Đã áp dụng migration trên database ứng dụng `retailsense` ngày 16/11/2026.** PostgreSQL hiện có đã khởi động thành công; Prisma báo đủ 19 migration và schema up to date. Không cần sửa cấu hình kết nối hoặc tạo lại database ứng dụng.

Audit dữ liệu thực trước migration:

- 4 tài khoản: 1 Admin không gán cửa hàng, 2 Manager và 1 Staff đều có một location_id. Không có cấu trúc gán nhiều cửa hàng cho một tài khoản.
- 31 cặp sản phẩm–cửa hàng có 2 pending cũ; 8 pending không còn phù hợp với phân phối đang hoạt động. Đã bổ sung xử lý legacy trong service, không xóa hoặc ghi lại các dòng này.
- 441 sales, 3.287 sale_items, 4 purchase_orders, 4 inventory_lots, 66 replenishment_recommendations.

Backup riêng: `.local/backups/retailsense-2026-11-15T18-16-32-647Z.dump`, kèm thư mục `retailsense-2026-11-15T18-16-32-647Z-files` (tên timestamp UTC; giờ địa phương là 16/11). Đã kiểm tra archive, khôi phục vào database độc lập `retailsense_backup_20261116_test`, chạy thử migration trên bản khôi phục rồi mới áp dụng vào ứng dụng.

Đối chiếu count và fingerprint của **tất cả cột dữ liệu cũ trong 26 bảng, 4.271 bản ghi** đều khớp: bản backup khôi phục, sau migration thử, sau migration ứng dụng, và sau khởi động backend/frontend. Cột mới được thêm theo default của migration; bảng theo dõi `_prisma_migrations` được cập nhật đúng dự kiến.

Smoke check service với PostgreSQL bắt buộc READ ONLY trên database ứng dụng: 27 đề xuất cần xử lý, 2 lịch sử; không cặp hiển thị trùng, không phân phối hiển thị sai; giá bán đúng cửa hàng; manager đang hoạt động chỉ thấy cửa hàng của mình. Không tạo phiếu hoặc giao dịch thử trên database ứng dụng.

Backend `http://127.0.0.1:3001/health` và frontend `http://127.0.0.1:3000/login` trả HTTP 200. Các tiến trình ứng dụng được khởi động ẩn, không mở cửa sổ console mới.

Migration đã chạy thành công trên PostgreSQL thử nghiệm riêng: loopback port 55432, database `retailsense_functional_test`. Các bài test được chặn dùng database ứng dụng bởi `test-database.cjs`; browser dùng API mocks.

Quy trình an toàn đã thực hiện (cũng dùng cho các lần triển khai tiếp theo):

1. Chạy `node scripts/audit-functional-data.cjs` từ thư mục repository; xem counts, assignment columns, pending trùng/không hợp lệ. Script dùng transaction READ ONLY và không xuất thông tin đăng nhập.
2. Chạy script có sẵn `npm run db:backup` trong `backend`. Script tạo archive riêng trong `.local/backups`, kiểm tra archive bằng `pg_restore --list` và sao lưu tệp liên quan. Chỉ tiếp tục khi thành công.
3. Chạy `npm run prisma:migrate` trong `backend`, sau đó build/restart backend và frontend theo quy trình hiện có. Không dùng reset/seed.
4. Chạy audit lại, đối chiếu số lượng sales, sale_items, purchases, lots và recommendations với trước migration; thử trên tài khoản/cửa hàng kiểm tra được phép.

Không còn bước migration bị chặn. Không cần quyết định thêm về dữ liệu: các bản ghi legacy được bảo toàn, việc chống đề xuất trùng áp dụng trong service.

## Kiểm thử

| Kiểm tra đã chạy | Kết quả |
| --- | --- |
| Backend build, lint; Prisma validate | Đạt. |
| Migration trên database thử nghiệm độc lập | Toàn bộ 19 migration áp dụng thành công, gồm migration mới. |
| Backend regression toàn bộ | **269/269 đạt trong một lượt ngày 16/11/2026**, không fail/skip, khoảng 220 giây. Bao gồm rollback, concurrent decisions, legacy duplicates và toàn bộ hồi quy hiện hữu. |
| Integration mới `functional-improvement.integration.test.cjs` | 10 ca nghiệp vụ và suite cha đạt (11/11); bao gồm dữ liệu legacy có pending trùng và không tái sinh bản cũ sau khi ẩn lịch sử. |
| Frontend lint, typecheck và production build | Đạt; Next.js tạo 24 trang/routes. |
| Frontend unit tests | 17/17 đạt. |
| Playwright chức năng mới + purchase-defaults + product-upgrade | 19 kịch bản đã đạt qua lượt chính và chạy lại phạm vi lỗi. Lượt đầu 17/19; hai test mới cần sửa tên nút/phạm vi route mock; sau sửa, cảnh báo mua hàng và lịch sử/deep-link đều đạt. |
| Git diff check | Đạt; không thay đổi CSS, ML service, snapshot.json hoặc manifest.json. |
| Backup / migration ứng dụng | Khôi phục backup và thử migration trên bản khôi phục thành công. Migration ứng dụng thành công; fingerprints toàn bộ cột cũ của 26 bảng/4.271 bản ghi vẫn khớp. |
| Smoke check ứng dụng thực | READ ONLY: 27 pending, 2 lịch sử, không trùng cặp hoặc sai phân phối hiển thị; phạm vi manager đạt. HTTP backend/frontend 200. |

Log mới nhất: `.local/functional-backend-20261116.log`, `.local/functional-legacy-retry.log`, `.local/functional-pre-migration-audit.log`; fingerprint baseline: `.local/functional-data-before-20261116.json`. Log frontend từ lượt trước: `.local/functional-browser-tests.log`, `.local/functional-browser-retry.log`, `.local/functional-browser-history.log`. Tất cả nằm ngoài Git. Lỗi fixture và lỗi khóa file Windows ở các lượt đầu đã được kiểm chứng lại; lượt backend cuối không còn lỗi và không sửa ML để né lỗi.

Cluster thử nghiệm port 55432 được dừng sau kiểm thử; bản backup và bản khôi phục vẫn nằm riêng trong `.local`. PostgreSQL ứng dụng, backend và frontend được giữ chạy để sử dụng.

Các ca kiểm thử mới bao gồm: assignment hợp lệ; tạo phiếu nguyên tử và rollback; không tăng tồn khi chấp nhận; nhận hàng/bán tiếp cùng ngày; incoming drafts; concurrent generation và decisions; local/system/unknown cost; chuyển đổi đơn vị và xác nhận; giữ kế toán/stock khi ẩn; RBAC/scope; 0/1 store; session navigation/reload/tab mới/logout/đổi account; khôi phục/hủy nháp; nguồn chatbot có/không có dữ liệu.

Giữ hành vi Authentication hiện có: tài khoản Manager/Staff chưa gán cửa hàng được tạo/lưu, nhưng đăng nhập hiện vẫn bị từ chối cho đến khi được gán cửa hàng hợp lệ. Không tự cấp quyền toàn hệ thống.

## Danh sách file thay đổi

Danh sách ở phần tiếp theo được lấy từ working tree sau triển khai; không gồm file build, database thử nghiệm, log hoặc tệp tạm trong `.local`.

- `FUNCTIONAL_IMPROVEMENTS.md`
- `backend/prisma/migrations/20261115010000_replenishment_cycles/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/src/ai-center/business-tools.ts`
- `backend/src/common/price-risk.ts`
- `backend/src/expenses/expenses.controller.ts`
- `backend/src/expenses/expenses.service.ts`
- `backend/src/imports/imports.service.ts`
- `backend/src/products/product.dto.ts`
- `backend/src/products/products.controller.ts`
- `backend/src/products/products.service.ts`
- `backend/src/purchases/purchases.service.ts`
- `backend/src/replenishment/evaluate-stock.ts`
- `backend/src/replenishment/current-recommendation.ts`
- `backend/src/replenishment/replenishment.controller.ts`
- `backend/src/replenishment/replenishment.service.ts`
- `backend/src/sales/sales.service.ts`
- `backend/src/store-products/assignment.ts`
- `backend/src/store-products/store-products.service.ts`
- `backend/src/units/units.controller.ts`
- `backend/src/units/units.service.ts`
- `backend/src/users/users.service.ts`
- `backend/test/decision.integration.test.cjs`
- `backend/test/functional-improvement.integration.test.cjs`
- `backend/test/units.integration.test.cjs`
- `backend/test/users.integration.test.cjs`
- `datasets/demo/functional-compatibility.json`
- `frontend/src/components/ai-center/chat-panel.tsx`
- `frontend/src/components/auth-boundary.tsx`
- `frontend/src/components/auth-provider.tsx`
- `frontend/src/components/categories-page.tsx`
- `frontend/src/components/dashboard-page.tsx`
- `frontend/src/components/decision-list.tsx`
- `frontend/src/components/expense-form.tsx`
- `frontend/src/components/expenses-page.tsx`
- `frontend/src/components/forecasts-page.tsx`
- `frontend/src/components/imports-page.tsx`
- `frontend/src/components/inventory-page.tsx`
- `frontend/src/components/locations-page.tsx`
- `frontend/src/components/operation-list.tsx`
- `frontend/src/components/price-warning.tsx`
- `frontend/src/components/product-form.tsx`
- `frontend/src/components/products-page.tsx`
- `frontend/src/components/purchase-form.tsx`
- `frontend/src/components/purchases-page.tsx`
- `frontend/src/components/record-action.tsx`
- `frontend/src/components/replenishment-page.tsx`
- `frontend/src/components/sales-page.tsx`
- `frontend/src/components/store-product-form.tsx`
- `frontend/src/components/store-products-page.tsx`
- `frontend/src/components/units-page.tsx`
- `frontend/src/components/users-page.tsx`
- `frontend/src/i18n/functional.ts`
- `frontend/src/i18n/messages/users.ts`
- `frontend/src/lib/decision.ts`
- `frontend/src/lib/operations.ts`
- `frontend/src/lib/price-risk.ts`
- `frontend/src/lib/session-storage.ts`
- `frontend/src/lib/use-session-state.ts`
- `frontend/tests/browser/functional-improvement.spec.ts`
- `frontend/tests/functional-state.test.cjs`
- `scripts/audit-functional-data.cjs`
- `scripts/demo-snapshot.cjs`
