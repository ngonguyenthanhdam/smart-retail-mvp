# Cài RetailSense trên máy Windows mới

## Clone, cài đặt và đăng nhập

Dùng `Start-SmartRetail.bat` để đăng nhập bằng tài khoản STAFF hiện có và mở quầy tại `http://localhost:3000/sales`. Để trình diễn trên dữ liệu riêng, dùng launcher Sandbox ở bước 3.

1. Dùng Windows 10/11 x64 Intel/AMD, Git và kết nối Internet cho lượt cài đầu. Clone repository vào một thư mục trên ổ đĩa cục bộ có quyền ghi. Giữ cùng phiên bản source, lockfile, model và snapshot.
2. Chạy `Setup-SmartRetail.bat`. Setup tải Node 22, Python 3.11, PostgreSQL 17 và Mailpit từ các địa chỉ có checksum trong `scripts/windows-tools.json`, cài dependencies theo lockfile, kiểm tra model, tạo cấu hình riêng và build ứng dụng. Có thể cần quyền cài Microsoft Visual C++ Runtime. Theo dõi `.local/setup.log`.
3. Chạy **`Start-SmartRetail-Sandbox.bat`**. Launcher kiểm tra PostgreSQL, chạy giao diện, backend và FastAPI trên loopback rồi mở `http://127.0.0.1:3100`. Backend Sandbox ở cổng 3101 và FastAPI ở 8100. Môi trường thường có launcher riêng `Start-SmartRetail.bat` và dùng các cổng 3000, 3001, 8000.
4. Trên trang đăng nhập Sandbox, dùng **STAFF** trong tệp `.local/sandbox-accounts-*.json` được báo ở lần nhập demo của chính checkout này. Với Sandbox mới, ADMIN là `sandbox-admin`, mật khẩu khởi tạo nằm trong `.local/sandbox-runtime.env`. Khi Sandbox đã có ADMIN trước đó, dùng tài khoản đã có. Thông tin đăng nhập môi trường thường của bản cài mới ở `.local/first-login.txt`.
5. Mở **Bán hàng**, chọn sản phẩm có tồn và số lượng. Xác nhận thanh toán tiền mặt, kiểm tra hóa đơn rồi mở lịch sử bán hàng để tra cứu.

## Dữ liệu và cấu hình dùng chung

**Kết quả trên Windows ngày 26/11/2026.** Bản sao trong thư mục mới trên cùng máy chỉ lấy các file có thể phân phối. Setup cài dependencies, khởi tạo cấu hình độc lập và PostgreSQL trên cổng 5433. Trong quá trình nghiệm thu đã sửa lỗi kế thừa PSModulePath giữa PowerShell 7 và Windows PowerShell, sau đó chạy lại setup thành công. Ba dịch vụ đều qua kiểm tra health. Lần nhập demo có 4 cửa hàng, 20 sản phẩm, 3 lô và 441 hóa đơn. Chrome đăng nhập ADMIN, tải và lọc được cả 4 cửa hàng. STAFF thấy 3 sản phẩm đang bán được, hoàn tất hóa đơn CASH 7.500 VNĐ, xem lại lịch sử trong giao diện VI/EN. Số hóa đơn tăng lên 442 và tổng tồn lô giảm từ 885 còn 884. Chạy lại bước chuẩn bị Sandbox vẫn có 442 hóa đơn. FastAPI trả đủ 30 ngày dự báo từ model đã đóng gói với dữ liệu thử tổng hợp.

Bản kiểm tra này dùng thư mục mới và cụm database riêng trên máy phát triển. Việc clone bản đã push trên một máy vật lý thứ hai còn chờ nghiệm thu.

Setup tạo database Sandbox cùng cụm PostgreSQL địa phương nhưng khác database vận hành. Snapshot có nguồn gốc, checksum, tài khoản ẩn danh và lịch sử demo trong `datasets/demo`. Bản nhập chỉ chạy trên database trống hoặc chỉ có ADMIN khởi tạo. Setup sao lưu Sandbox đã khởi tạo trước khi nhập hoặc áp dụng migration còn thiếu, kiểm tra danh mục archive, rồi kiểm tra lại điều kiện nhập trong transaction. Database đã có dữ liệu nghiệp vụ giữ nguyên danh mục và lịch sử khi chạy lại. Với cụm tự quản lý từ trước, chủ database cần cấp trước database `retailsense_sandbox` (bản cài cũ tiếp tục dùng database demo hiện có) cho tài khoản ứng dụng trên cùng host và port.

## Cập nhật, sao lưu và chẩn đoán

- Trước khi cập nhật, đóng các cửa sổ dịch vụ của checkout, giữ bản sao riêng của file cấu hình, tài khoản demo và database cần bảo toàn. Với môi trường thường dùng lệnh `npm run db:backup` trong backend. Archive của riêng Sandbox có tiền tố `sandbox-` trong `.local/backups`. Để diễn tập phục hồi, dùng `pg_restore --list` và phục hồi archive sang database trống, được chỉ rõ bằng `pg_restore --dbname`; kiểm tra số dòng và đăng nhập trước khi đổi cấu hình sử dụng.
- Làm việc trên cây Git sạch rồi chạy `git pull --ff-only` và chạy lại Setup. Setup giữ file cấu hình và tài khoản đã tạo. Trên máy mới, PostgreSQL của dự án dùng một cổng trống trong 5432–5442. Khi cổng dịch vụ Sandbox đang bị checkout khác sử dụng, đóng đúng launcher đó rồi mở lại.
- Nếu có lỗi database, kiểm tra URI của file Sandbox, trạng thái PostgreSQL, log và migration. Nếu thiếu ảnh/model, chạy `npm run demo:check` trong backend và kiểm tra checkout đã chứa đầy đủ các tệp manifest liệt kê.
- Khi đưa lên GitHub, bao gồm source, các migration, hai lockfile, requirements Python, launcher, scripts, cấu hình mẫu, tài liệu, snapshot, model và assets đã duyệt. Các file mới còn untracked cần được bạn chọn đưa vào commit. Giữ riêng file `.env` thực tế, `.local/`, JWT, mật khẩu, biên nhận, archive PostgreSQL, uploads và logs. Không phân phối node_modules, .venv, bản build hoặc dữ liệu khách hàng thật.

## ZaloPay Sandbox trên website thường

1. Chạy `Setup-SmartRetail.bat`. Trên database đồ án mới chỉ có ADMIN, chạy `Restore-Demo.bat` để lấy tài khoản STAFF, danh mục, giá bán và lô hàng mẫu. Dùng mật khẩu riêng của checkout trong `.local/demo-accounts-*.json`.
2. Trong `backend/.env`, điền `ZALOPAY_APP_ID` và `ZALOPAY_KEY1` theo bộ thông tin tích hợp Sandbox. Đặt `ZALOPAY_SANDBOX_DATABASE=retailsense` nếu đó là database đồ án đã chọn. Giữ file này trên máy chạy backend. [Bộ cấu hình mẫu của ZaloPay](https://github.com/zalopay-samples/quickstart-payment-gateway/blob/main/next.config.js)
3. Chạy `Start-SmartRetail.bat`, đăng nhập bằng STAFF, thêm một sản phẩm còn tồn rồi chọn **ZaloPay Sandbox**. Khi thay đổi cấu hình, đóng và mở lại dịch vụ. Các lần khởi động sau dùng lại cấu hình đã lưu. Có thể chạy `Start-SmartRetail.bat -NoBrowser` để khởi động nền và đọc log trong `.local/launcher-*.log`.
4. Cài ví thử nghiệm trên Android, đăng nhập và chuẩn bị số dư Sandbox. Quét mã trong popup, kiểm tra số tiền rồi xác nhận trong ví. Backend cần Internet để gọi Query Order kể cả khi tab POS đóng. [Ví thử nghiệm Android của ZaloPay](https://docs.zalopay.vn/vi/docs/developer-tools/test-instructions/test-wallets/)

### Nghiệm thu bằng điện thoại

Ghi nhận số hóa đơn, số lượng tồn và doanh thu trước mỗi giao dịch. Dùng hai đơn riêng. Với đơn đầu, xác nhận ngay trong ví. Với đơn thứ hai, quét khi còn đủ thời gian, chờ bộ đếm còn khoảng 5–10 giây mới xác nhận trong ví. Ghi mã đơn, thời điểm ví xác nhận và trạng thái cuối trong lịch sử. Nếu ZaloPay xác nhận đã thu tiền, kể cả khi POS nhận kết quả sau mốc 0:00, mỗi mã phải có đúng một hóa đơn Sandbox và tồn giảm đúng số lượng. Doanh thu thực phải bằng trước thử nghiệm. Nếu ZaloPay xác nhận hết hạn, lịch sử hiển thị **Hết hạn**, lô được nhả và giỏ hàng được giữ. Khi mạng gián đoạn, chờ quầy đối soát đơn cũ trước khi tạo đơn tiếp theo.
