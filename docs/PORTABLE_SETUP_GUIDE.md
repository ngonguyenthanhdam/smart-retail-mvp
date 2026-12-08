# Cài RetailSense trên máy Windows mới

## Cài nhanh (khuyến nghị)

1. Clone repository vào một thư mục trên ổ đĩa cục bộ: `git clone https://github.com/ngonguyenthanhdam/smart-retail-mvp.git`.
2. Chạy `RetailSense.bat` → **1** (hoặc `Setup-SmartRetail.bat`). Setup tự tải Node 22, Python 3.11, PostgreSQL 17 bản portable và Mailpit, cài dependency theo lockfile, áp dụng toàn bộ Prisma migration, tạo `backend/.env` từ `.env.example` (mật khẩu database, JWT và ADMIN đầu tiên sinh ngẫu nhiên) và build ứng dụng. Thông tin ADMIN nằm trong `.local/first-login.txt`.
3. Mở `backend/.env`, điền `GEMINI_API_KEY` (trợ lý AI). Nếu cần truy cập từ Internet, điền thêm `NGROK_DOMAIN` (xem [Mở trang khách hàng ra Internet bằng ngrok](#mở-trang-khách-hàng-ra-internet-bằng-ngrok)).
4. Chạy `RetailSense.bat` → **6** (hoặc `Reset-Presentation-Data.bat`) để tạo bộ dữ liệu thuyết trình: 3 cửa hàng, khoảng 40 sản phẩm, 6 tháng lịch sử.
5. Chạy `RetailSense.bat` → **2** (hoặc `Start-SmartRetail.bat`) và mở `http://localhost:3000`.

`RetailSense.bat` → **7** kiểm tra môi trường mà không thay đổi gì: dependency, PostgreSQL, `GEMINI_API_KEY`, ngrok và authtoken.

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

Ghi nhận số hóa đơn, số lượng tồn và doanh thu trước mỗi giao dịch. Dùng hai đơn riêng. Với đơn đầu, xác nhận ngay trong ví. Với đơn thứ hai, quét khi còn đủ thời gian, chờ bộ đếm còn khoảng 5–10 giây mới xác nhận trong ví. Ghi mã đơn, thời điểm ví xác nhận và trạng thái cuối trong lịch sử. Nếu ZaloPay xác nhận đã thu tiền, kể cả khi POS nhận kết quả sau mốc 0:00, mỗi mã phải có đúng một hóa đơn Sandbox và tồn giảm đúng số lượng. Doanh thu nghiệp vụ tăng đúng bằng số tiền đã xác minh, tính một lần; dữ liệu dùng cho dự báo không đổi. Nếu ZaloPay xác nhận hết hạn, lịch sử hiển thị **Hết hạn**, lô được nhả và giỏ hàng được giữ. Khi mạng gián đoạn, chờ quầy đối soát đơn cũ trước khi tạo đơn tiếp theo.


## Mở trang khách hàng ra Internet bằng ngrok

Máy đang chạy RetailSense đóng vai trò máy chủ. Người bên ngoài mở một URL HTTPS cố định của ngrok, xem sản phẩm, đăng ký/đăng nhập tài khoản khách hàng, đặt hàng (COD hoặc ZaloPay Sandbox) và dùng trợ lý AI. Mọi đơn hàng được lưu vào database chính `retailsense` trên máy này. Admin, Store Manager và Staff tiếp tục làm việc trên `http://localhost:3000` của chính máy đó và thấy ngay đơn khách vừa đặt.

| Thành phần | Chạy ở đâu | Có lộ ra Internet không |
| --- | --- | --- |
| Storefront (bản build chỉ dành cho khách) | `http://127.0.0.1:3200` (`STOREFRONT_PORT`) | **Có**, qua ngrok. Chỉ có `/shop`, `/account`, `/login`, `/register`, `/forgot-password`, `/reset-password` và các API của khách |
| Back office (Admin/Manager/Staff) | `http://localhost:3000` | Không |
| Backend NestJS | `127.0.0.1:3001`, database chính | Không. Chỉ nhận request từ Storefront (proxy `/api` cùng origin) và từ back office trên máy |
| PostgreSQL, FastAPI, Ollama, Mailpit | loopback | Không |

Lớp bảo vệ:

- `frontend/src/proxy.ts` (chỉ bật trong bản build Storefront) chuyển mọi trang nội bộ về `/shop` và chỉ chuyển tiếp danh sách API của khách hàng (`frontend/src/lib/storefront-routes.ts`). Các API khác trả 404.
- Mỗi request đi qua Storefront mang header `x-retailsense-channel: storefront` do server ghi đè. Backend (`backend/src/auth/storefront-channel.ts`) từ chối đăng nhập và phiên của ADMIN, STORE_MANAGER, STAFF trên kênh này (mã lỗi `STOREFRONT_CUSTOMER_ONLY`). Xác thực và phân quyền theo vai trò vẫn giữ nguyên.
- Backend chỉ nghe `127.0.0.1`, cookie đăng nhập bật Secure và CORS chỉ thêm đúng một origin HTTPS của ngrok (`PUBLIC_ORIGIN`). Các giá trị này do launcher đặt cho tiến trình, không ghi vào `backend/.env`.
- ZaloPay Sandbox do backend gọi ra Internet và tự đối soát bằng Query Order, không cần webhook.

### Cấu hình một lần

1. Cài ngrok từ Microsoft Store (hoặc `winget install ngrok -s msstore`).
2. Dán authtoken ([lấy token](https://dashboard.ngrok.com/get-started/your-authtoken)) vào `NGROK_AUTHTOKEN` trong `backend/.env`. Đây là cách chắc chắn nhất, kể cả với ngrok bản Microsoft Store: bản này có thể không đọc file cấu hình do `ngrok config add-authtoken` tạo ra. Script truyền token qua biến môi trường, không đưa lên dòng lệnh.
3. Trong `backend/.env`, điền `NGROK_DOMAIN` bằng static domain miễn phí của bạn ([dashboard.ngrok.com/domains](https://dashboard.ngrok.com/domains)), chỉ ghi hostname, ví dụ `ten-cua-ban.ngrok-free.dev`. Để trống thì mỗi lần mở sẽ có URL ngẫu nhiên.
4. Điền `GEMINI_API_KEY` nếu muốn trợ lý AI hoạt động.

`backend/.env` bị `.gitignore` chặn. Không đưa authtoken, mật khẩu hay API key vào file được commit. `node scripts/check-public-package.cjs` báo lỗi nếu phát hiện các giá trị đó.

### Mở và đóng truy cập công khai

1. Nếu `Start-SmartRetail.bat` đang chạy, đóng cửa sổ **Smart Retail - Backend** (Ctrl+C). Backend phải khởi động lại với cấu hình công khai.
2. Chạy `RetailSense.bat` → chọn **3** (hoặc `Open-PublicDemo.bat`), gõ `PUBLIC`. Script mở ngrok tới `127.0.0.1:3200`, ghi origin vào `.local/public-demo.env`, khởi động PostgreSQL, ML, Backend, back office và Storefront. Lần đầu mỗi phiên cần vài phút để build Storefront.
3. Khi xong, màn hình in `PUBLIC STOREFRONT URL: https://<domain>/shop`. Gửi URL đó cho khách. Lần truy cập đầu, gói ngrok miễn phí hiện một trang cảnh báo; bấm **Visit Site** để vào.
4. Kiểm tra trạng thái: `RetailSense.bat` → **5**.
5. Đóng truy cập: `RetailSense.bat` → **4** (hoặc `Close-PublicDemo.bat`). Sau đó đóng các cửa sổ Backend và Public Storefront. Chạy lại `Start-SmartRetail.bat` để trở về chế độ chỉ dùng trên máy.

Lưu ý: máy và mạng phải bật suốt thời gian demo. Tài khoản ngrok miễn phí chỉ cho một phiên agent cùng lúc. Nếu báo lỗi, script in các dòng cuối của `.local/public-demo/ngrok.log`. `Start-SmartRetail.bat -Public` khởi động các dịch vụ ở chế độ công khai khi tunnel đã được mở bằng `Open-PublicDemo.bat -NoStart`.

## Phương án B: máy chủ luôn bật

Phương án B cần khi website phải chạy cả lúc máy cá nhân tắt. Đây là đề xuất chưa triển khai và chưa phát sinh chi phí. Giá dưới đây tra ngày 03/12/2026, có thể đổi; kiểm tra lại trên trang chính thức trước khi thuê.

| Tiêu chí | A. ngrok trên máy cá nhân | B1. VM Linux 4 vCPU/8 GB (ví dụ Hetzner CX33/CAX21) | B2. Render (web + Postgres) | Render Free |
| --- | --- | --- | --- | --- |
| Chi phí | 0 | khoảng 6–8 €/tháng + IPv4, backup, egress | Free web không đủ; 2c-8g khoảng 135 USD/tháng, Postgres trả phí, disk 0,25 USD/GB | 0 |
| Uptime | chỉ khi máy và mạng bật, không SLA | 24/7 | 24/7 với gói trả phí | ngủ sau 15 phút, khởi động lại khoảng 1 phút |
| RAM/CPU | máy của bạn | 8 GB đủ cho Node, Next, uvicorn, PostgreSQL và Qwen 4B Q4 chạy CPU, nhưng chat chậm | phải tách dịch vụ; RAM 8 GB trở lên đắt | 512 MB, 0,1 CPU: không chạy nổi Next + Nest + FastAPI + Ollama |
| Đĩa bền | ổ máy | 80 GB + volume | disk trả phí | không có disk bền; Postgres 1 GB, hết hạn sau 30 ngày |
| AI (Ollama, training) | giữ nguyên | giữ nguyên (loopback) | Ollama loopback và subprocess training khó tương thích | không |
| ZaloPay Sandbox | Query Order chạy được khi backend bật | chạy được | chạy được nếu backend không ngủ | poll đối soát dừng khi ngủ |
| Công sức | thấp (đã có launcher) | trung bình: cần bản cài Linux (launcher hiện chỉ cho Windows), TLS/reverse proxy, backup off-host | cao: tách dịch vụ, cấu hình mạng riêng | không phù hợp |
| Mobile | HTTPS cùng origin | HTTPS cùng origin | HTTPS | — |

Số đo tham khảo trên môi trường QA Linux (không có Ollama): backend khoảng 250 MB, Next khoảng 170 MB, uvicorn khoảng 220 MB, PostgreSQL vài chục MB khi rảnh. Lớp model Qwen chiếm 2.497.280.480 byte trên đĩa; RAM khi suy luận, thời gian nạp model và độ trễ chat phải đo trên máy thật trước khi chọn cấu hình VM. Oracle Always Free từng cho 4 OCPU/24 GB Ampere, nhưng có nguồn báo đã giảm còn 2 OCPU/12 GB từ 15/06/2026 và hay thiếu dung lượng; không coi là nguồn ổn định.

## Checklist checkout sạch

1. Clone đúng commit đã nghiệm thu vào thư mục mới, nên có khoảng trắng trong đường dẫn. Không chép `.local/`, `.env` hay database từ máy cũ.
2. Chạy `Setup-SmartRetail.bat`. Kiểm tra `.local/setup.log` có: dependencies theo hai lockfile, `pip check`, "Model artifacts loaded", migrations, ADMIN khởi tạo, Sandbox nhập 4 cửa hàng/20 sản phẩm/441 hóa đơn, build frontend.
3. Chạy lại `Setup-SmartRetail.bat` lần hai: Sandbox báo "Existing sandbox data preserved", không nhập đè.
4. Trong `backend`: `npm run demo:check`, `node ../scripts/check-public-package.cjs`, `npm test`. Trong `frontend`: `npm test`, `npm run build`. Trong `ml-service`: `.venv\Scripts\python.exe -m unittest discover -s tests -v`.
5. `Start-SmartRetail.bat`, `Start-SmartRetail-Sandbox.bat` lần lượt, rồi `Open-PublicDemo.bat` khi đã cấu hình ngrok. Tải lên một ảnh sản phẩm, khởi động lại, kiểm tra ảnh còn.
6. Chỉ ghi "máy thứ hai đạt" khi các bước trên chạy trên một máy vật lý khác.

Nếu setup bị ngắt giữa chừng, chạy lại `Setup-SmartRetail.bat`. Bản nhập demo nằm trong một transaction nên không để lại dữ liệu nửa chừng; setup sao lưu Sandbox đã khởi tạo trước khi nhập lại. Nếu Prisma báo migration lỗi (P3009) sau khi bị ngắt trong lúc áp dụng migration, chạy `npx prisma migrate resolve --rolled-back <tên migration>` trong `backend` rồi chạy lại setup.
