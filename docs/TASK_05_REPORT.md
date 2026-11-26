# RetailSense · Báo cáo Task 05

## Phạm vi đã triển khai

Trang Nhập dữ liệu hỗ trợ bảy loại CSV gồm sản phẩm, cửa hàng, sản phẩm theo cửa hàng, tồn kho đầu kỳ, lịch sử bán hàng, phiếu nhập hàng và chi phí. Quy trình có xem dữ liệu nguồn, ánh xạ cột, kiểm tra toàn tệp, xác nhận, báo cáo lỗi CSV và lịch sử lần nhập. Mẫu tải xuống chỉ chứa tiêu đề. [Hướng dẫn và bộ mẫu CSV](CSV_IMPORT_GUIDE.md)

Phiếu nhập có hai chế độ. Chứng từ lịch sử lưu vào bảng giao dịch và giữ nguyên số dư. Chế độ hiện tại tạo phiếu nháp trong ngày qua cùng hàm chuẩn bị, tính chi phí và lưu phiếu của trang Nhập hàng. Việc nhận phiếu diễn ra qua thao tác nghiệp vụ hiện có. Quản lý cửa hàng được nhập chi phí trong phạm vi phân công. Các loại khác dành cho quản trị viên.

## API và PostgreSQL

| Giao diện | Thay đổi |
| --- | --- |
| `POST /imports/inspect` | Mới. Nhận tệp và loại dữ liệu, trả về tiêu đề, số dòng, mẫu và ánh xạ gợi ý. Bước này không tạo job hay ghi bản ghi nghiệp vụ. |
| `POST /imports/preview` | Mở rộng multipart với `mapping` là mảng trường đích theo thứ tự cột, `duplicateMode` và `purchaseMode`. Lưu trạng thái chờ và lỗi. |
| `GET /imports/templates` | Trả mẫu theo quyền, gồm các cột chuẩn và bắt buộc. |
| Lịch sử, chi tiết, kiểm tra lại, xác nhận và hủy | Lọc theo tài khoản và cửa hàng khi người dùng là quản lý. Lúc xác nhận, backend kiểm tra lại quyền, mốc thời gian, dữ liệu, phiên bản xem trước và kết quả dự kiến trong transaction. |
| Migration `20261124010000_csv_imports` | Mở rộng ràng buộc loại import. Thêm kết quả và phạm vi cửa hàng của job, cùng mã tham chiếu chi phí tùy chọn có chỉ mục duy nhất. |
| Migration `20261124010100_opening_balance_time` | Bổ sung mốc chốt tồn tùy chọn cho lô. Lô cũ giữ nguyên dữ liệu. |

Hai migration đã được áp dụng trên `retailsense_test`. Database vận hành cần được triển khai migration cùng phiên bản ứng dụng. Quá trình kiểm thử không import, seed hoặc migrate database vận hành.

## Kiểm thử

| Phần kiểm tra | Kết quả và phạm vi |
| --- | --- |
| Backend với PostgreSQL độc lập | 34/34 bài đạt. Gồm bảy loại dữ liệu, mã trùng, quyền quản lý, đổi cửa hàng trước xác nhận, tệp tiếng Việt, mốc chốt theo hai thứ tự nhập, chứng từ nhiều dòng, gửi lại đồng thời, rollback và tệp đủ 1.000 dòng. |
| Tồn kho và giao dịch | Kiểm tra số lượng lô trước và sau nhập lịch sử. Phiếu nháp chỉ tăng tồn sau khi nhận, yêu cầu nhận lần hai bị từ chối. Hóa đơn thiếu thông tin thanh toán giữ giá trị trống. Hóa đơn có phương thức MoMo do nguồn cung cấp không sinh giao dịch MoMo. |
| Dashboard và Forecasting | Kiểm tra doanh thu, giá vốn và lượng bán theo ngày từ cùng một hóa đơn nhập. Khi chưa xác nhận độ phủ lịch sử, chuỗi vẫn chưa đủ điều kiện dự báo. |
| Frontend | 17/17 bài unit đạt. Hai kịch bản Playwright đạt với VI ở 390 px và EN ở 1440 px, gồm ánh xạ cột, chiều rộng trang, tải báo cáo lỗi an toàn công thức, kết quả một phần và nút xác nhận. |
| Chrome → NestJS → PostgreSQL | 1/1 bài đạt. Chrome tải CSV tiếng Việt có BOM và dấu chấm phẩy, ghép tiêu đề tùy chỉnh rồi gọi API thật. Truy vấn trực tiếp xác nhận cửa hàng chưa tồn tại ở bước xem trước và xuất hiện đúng tên, đúng loại STORE sau khi xác nhận. |
| Công cụ | Build, lint và typecheck của frontend và backend đạt. Kiểm tra checksum, schema và migration của snapshot demo đạt. |

Các giới hạn có chủ ý gồm tối đa 2 MiB và 1.000 dòng mỗi tệp, 100 dòng mỗi chứng từ, bản xem trước 30 phút. Hết hạn hoặc khởi động lại máy chủ yêu cầu tải lại tệp. Các bài kiểm thử chạy cục bộ, chưa đo thông lượng trên hạ tầng sản xuất.

CSV không thực hiện thanh toán tại quầy, điều chỉnh kiểm kê đè lên lô hiện có, nhập tài khoản/mật khẩu hoặc ghi đè lịch sử. Chưa có mã tham chiếu ổn định cho chi phí cũ có thể cần đối chiếu thủ công. Những bản ghi lịch sử thiếu dữ liệu bắt buộc như giá vốn dòng bán, hoặc phát sinh sau mốc chốt tồn đã biết, cần được sửa hoặc đối chiếu tại nguồn.

## Tệp triển khai

Các đường dẫn dưới đây tính từ thư mục gốc dự án. Danh sách chỉ ghi các tệp có chỉnh sửa cho Task 05.

| Khu vực | Tệp |
| --- | --- |
| Backend, thư mục `backend/src/imports/` | `import-file.ts`, `import-validation.ts`, `import-plan.ts`, `document-import.ts`, `store-import.ts`, `product-import.ts`, `inventory-import.ts`, `sale-import.ts`, `purchase-import.ts`, `expense-import.ts`, `imports.controller.ts`, `imports.service.ts`, `imports.module.ts` |
| Tái sử dụng luồng phiếu nháp | `backend/src/purchases/purchases.service.ts` |
| PostgreSQL | `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261124010000_csv_imports/migration.sql`, `backend/prisma/migrations/20261124010100_opening_balance_time/migration.sql` |
| Frontend | `frontend/src/components/imports-page.tsx`, `frontend/src/lib/navigation.ts`, `frontend/src/app/retail-system.css` |
| VI/EN | `frontend/src/i18n/messages/importCopy.ts`, `frontend/src/i18n/screens/imports_page.ts`, `frontend/src/i18n/import-validation.ts` |
| Tests, thư mục `backend/test/` | `catalog-fixture.cjs`, `imports.advanced.test.cjs`, `imports-browser.cjs`, `imports.infrastructure.test.cjs`, `imports.inventory.test.cjs`, `imports.sales.test.cjs`, `imports.purchases.test.cjs` |
| Tests trình duyệt | `frontend/tests/browser/csv-import.spec.ts`, `frontend/tests/browser/fixtures.ts` |
| Tương thích snapshot | `scripts/demo-snapshot.cjs`, `datasets/demo/functional-compatibility.json` |
| Hướng dẫn và báo cáo | `.gitignore`, `docs/CSV_IMPORT_GUIDE.md`, `docs/TASK_05_REPORT.md` |
| Mẫu trong `docs/csv-templates/` | `products.csv`, `stores.csv`, `store_products.csv`, `opening_inventory.csv`, `historical_sales.csv`, `purchase_orders.csv`, `costs.csv` |
