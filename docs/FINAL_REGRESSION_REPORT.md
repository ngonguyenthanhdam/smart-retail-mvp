# RetailSense — Nghiệm thu bán hàng và thanh toán

## Prompt 06 — public demo, clone sạch và hồi quy tổng (03/12/2026)

Môi trường: container Linux QA (Node 22.23.5, Python 3.11, PostgreSQL 17.11), bản sao đúng working tree của checkout `c19ff54` + thay đổi P01–P06 chưa commit. Không phải máy Windows, không phải điện thoại thật; launcher `.ps1` chỉ được kiểm tra cú pháp và chạy logic tương đương. Tunnel Cloudflare thật và API ZaloPay Sandbox thật không truy cập được từ môi trường này.

| Hạng mục | Trước P06 | Sau P06 |
| --- | --- | --- |
| Backend `npm test` (DB `_test` mới) | 318 test: 311 đạt, 7 lỗi (fixture thiếu role trên DB mới) | 330/330 đạt |
| Frontend `npm test` | 26/26 | 29/29 |
| Playwright | 173/173 | 173/173 |
| ML `unittest` | 43 OK | 43 OK |
| Lint/typecheck/build backend, frontend; `prisma validate`; `demo:check` | đạt | đạt |
| HTTPS cùng origin (TLS cục bộ giả lập tunnel, viewport điện thoại) | trình duyệt gọi `http://localhost:3001`, bị chặn, không đăng nhập được | 19/19 kiểm tra đạt; mọi request chỉ tới một origin HTTPS |
| Ma trận responsive bản demo 360–1440 × VI/EN | — | 312 phép đo, 0 tràn ngang |
| Checkout sạch (HEAD và gói candidate) | — | `check-public-package` PASS (530 / 572 tệp), setup Sandbox chạy lại không nhập đè, ngắt giữa chừng rồi chạy lại vẫn đủ 441 hóa đơn |

Kiểm tra trên bản demo qua HTTPS: cookie `retailsense_access` HttpOnly + Secure + SameSite=Lax; POST từ origin lạ và `X-Forwarded-Host` giả đều bị 403; preflight không trả `Access-Control-Allow-Origin` cho site lạ; upload 12 MB hai file qua proxy không bị cắt; chat khi không có Ollama trả lỗi LLM rõ ràng trong 0,03 giây; khách đăng ký, đặt đơn COD nhận tại cửa hàng, nhân viên bàn giao, khách thấy mã HD; khách khác không mở được đơn; POS tiền mặt tạo đúng một hóa đơn; backend, FastAPI và PostgreSQL chỉ nghe trên 127.0.0.1. Đóng tunnel thì `http://127.0.0.1:3100` vẫn đăng nhập được; khởi động lại backend giữ phiên, ảnh upload và chu kỳ đề xuất tháng (0 bản ghi mới).

Chưa kiểm chứng: Quick Tunnel thật từ thiết bị khác mạng, QR và Query Order với ZaloPay Sandbox thật, Ollama/Qwen thật (RAM, độ trễ), `Setup-SmartRetail.bat` và các launcher trên Windows, máy vật lý thứ hai.

## ZaloPay Sandbox ngày 28/11/2026

Bản ứng dụng `5b697b8` đã chạy bằng `Start-SmartRetail.bat`. Chrome mở được POS, chuyển qua đăng nhập khi chưa xác thực. API quầy ZaloPay trả HTTP 401 cho phiên chưa đăng nhập. Hai đường dẫn MoMo cũ cho register và IPN trả HTTP 404.

| Ca kiểm tra | Môi trường và kết quả |
| --- | --- |
| Tạo QR và hủy | Chrome, PostgreSQL demo và ZaloPay Sandbox thật. Quầy giữ một đơn vị hàng cho đơn 7.500 ₫. Đóng popup có xác nhận. Sau khi mở lại và chọn Hủy, lịch sử báo Đã hủy, hết giữ hàng, giỏ còn nguyên, số hóa đơn và doanh thu giữ nguyên. |
| Mất mạng, reload, hết hạn | Ngắt mạng trong Chrome lúc đang chờ. Sau khi nối mạng và reload, mã đơn giữ nguyên. Bộ đếm giảm và giao dịch chuyển sang Hết hạn sau 5 phút. Database giữ nguyên 441 hóa đơn, tổng tồn 885, doanh thu 958.509.850 ₫. |
| Tiền mặt | Bán một đơn vị giá 7.500 ₫ trên cùng bản demo. Số hóa đơn tăng một, tồn giảm một và doanh thu tăng 7.500 ₫. |
| Xác nhận thành công sát hạn | Kiểm thử tích hợp dùng Query Order mô phỏng trả kết quả thành công sau hạn cục bộ. Xử lý lặp vẫn chỉ trừ tồn một lần, hóa đơn có cờ Sandbox, doanh thu báo cáo giữ nguyên. Chrome đã kiểm tra màn hình tự mở hóa đơn sau khi đóng popup. |
| Android | Hai lần xác nhận bằng ví Sandbox trên điện thoại, gồm thanh toán ngay và thanh toán sát hạn, dành cho người vận hành thực hiện sau. [Các bước và tiêu chí nghiệm thu](PORTABLE_SETUP_GUIDE.md#nghiệm-thu-bằng-điện-thoại) |

**Hồi quy tự động.** 277 kiểm thử backend, 17 kiểm thử đơn vị frontend, 168 kiểm thử trình duyệt và 43 kiểm thử ML đạt. Bộ backend dùng PostgreSQL QA riêng. Các bài Playwright hồi quy dùng API fixture. Phiên POS nghiệm thu hủy và hết hạn dùng API ZaloPay thật.

**Đóng gói và cấu hình.** Git chỉ chứa các mẫu `.env.example`. Đã quét các file ứng viên và đối chiếu 41 file JavaScript, CSS và tài nguyên khác trong build frontend với khóa ký và JWT secret của máy nghiệm thu. Các chỗ còn nhắc MoMo thuộc migration, tương thích dữ liệu bán cũ, nhập/lọc phương thức lịch sử, tên database demo của máy cài cũ, tài liệu và kiểm thử.

**Cài từ checkout mới.** Đã clone commit local vào thư mục trống trên cùng máy Windows. Setup tải và kiểm tra các runtime, cài phụ thuộc từ lockfile, tạo PostgreSQL riêng trên cổng 5433, áp dụng 25 migration và build ứng dụng. Restore Demo xác minh 17 bảng nghiệp vụ. Sau một lần điền cấu hình trong backend/.env, Chrome đăng nhập bằng STAFF mới, tạo QR 7.500 ₫ từ Sandbox thật và hủy đơn thành công. Hai dịch vụ web của checkout kiểm thử dùng cổng riêng để website thường tiếp tục phục vụ tại localhost:3000.

## Báo cáo Task 01–05 ngày 25/11/2026

**Kết luận ngày 25/11/2026.** Báo cáo này ghi nhận phiên bản trước khi gỡ cổng MoMo. Phiên bản được kiểm tra ngày đó đạt **509/509 bài kiểm thử** trên môi trường QA. Có một lỗi hồi quy giữa lịch sử nhập CSV và điều kiện xóa cửa hàng. Bản sửa đã vượt qua ca tái hiện và toàn bộ bộ kiểm thử backend. Dữ liệu của 29 bảng ứng dụng trùng khớp trước và sau QA.

**Điều kiện cho buổi bảo vệ.** Có thể trình bày trên môi trường đã triển khai đủ 23 migration. Database ứng dụng tại máy này mới có 21. Cần sao lưu theo quy trình triển khai, áp dụng hai migration của Task 05 và kiểm tra lại trang Cửa hàng cùng luồng xem trước CSV trên đúng môi trường trình bày. Việc ghi dữ liệu và triển khai migration lên database ứng dụng nằm ngoài lần nghiệm thu này. Với cấu hình MoMo hiện tại, thanh toán trực tiếp đã được kiểm chứng bằng tiền mặt trên database QA. Phần MoMo có bằng chứng từ cổng thanh toán mô phỏng.

## 1. Kết quả thực thi

| Bộ kiểm thử | Đã chạy | Đạt | Trượt cuối cùng | Bằng chứng cục bộ trong `.test-artifacts/task06/` |
| --- | ---: | ---: | ---: | --- |
| Backend Node, API NestJS, tích hợp PostgreSQL và hồi quy liên module | 276 | 276 | 0 | `backend-private.log` |
| Frontend unit, định dạng, khóa dịch và trạng thái phiên | 17 | 17 | 0 | `frontend-unit.log` |
| Playwright với frontend đã build và API được điều khiển bằng fixture | 170 | 170 | 0 | `browser.log` |
| Python, FastAPI và mô hình dự báo | 43 | 43 | 0 | `ml-host.log` |
| Chrome → NestJS → PostgreSQL, nhập tệp cửa hàng | 1 | 1 | 0 | `browser-to-database.log` |
| NestJS → Ollama cục bộ, chatbot và nguồn theo cửa hàng | 1 | 1 | 0 | `live-chat.log` |
| Nâng schema có dữ liệu QA từ migration 21 lên 23 | 1 | 1 | 0 | `legacy-upgrade.log` |
| **Tổng** | **509** | **509** | **0** | Mỗi bộ chỉ tính lượt kết luận. |

Build production, lint và typecheck của frontend lẫn backend đều đạt. Bước sinh trang của Next.js hoàn tất với 23/23 mục. Prisma validate, triển khai toàn bộ migration lên database trống, kiểm tra checksum snapshot demo và `git diff --check` đều đạt. Đây là các bước xác minh bổ sung, không cộng vào 509 bài. Git có cảnh báo chuyển CRLF sang LF ở một số tệp đã sửa từ trước.

**Chưa xác minh bên ngoài môi trường QA.** Hai luồng đầu cuối chưa chạy với dịch vụ bên ngoài là thanh toán qua MoMo Sandbox và nhận email đặt lại mật khẩu ở hộp thư thật. Phần ứng dụng của cả hai đã được kiểm thử. Đăng ký tài khoản công khai không áp dụng vì thiết kế hiện tại giao quyền tạo tài khoản cho ADMIN. Phạm vi trình duyệt là Chromium và các kích thước trong mục 3. Chưa nghiệm thu Safari, Firefox, thiết bị vật lý hoặc tải sản xuất.

## 2. Lỗi, nguyên nhân và cách xử lý

| Loại | Phát hiện | Kết quả |
| --- | --- | --- |
| A · Hồi quy Task 04–05 | Quản lý hủy lần nhập chi phí rồi chuyển sang cửa hàng khác. Khi lần nhập là tham chiếu cuối cùng, danh sách trả `canDelete=true` cho cửa hàng cũ. Khóa ngoại vẫn bảo vệ lịch sử nhưng giao diện đưa ra một thao tác chắc chắn thất bại. | Bổ sung `import_jobs.scope_location_id` vào phép kiểm tra tham chiếu dùng chung giữa danh sách và API xóa. Ca mới thất bại trên bản cũ, đạt trên bản sửa. Kiểm tra cả `canDelete=false`, HTTP 409 khi yêu cầu xóa trực tiếp và ID cửa hàng ban đầu trong lịch sử nhập. |
| B · Lỗi cũ | Trong phạm vi đã chạy, chưa xác nhận lỗi nghiệp vụ nào có thể quy về trước Task 01. | Các thay đổi chưa commit về MoMo và cải tiến chức năng cũ được ghi riêng ở mục 7. |
| C · Cấu hình ngoài ứng dụng | MoMo đang tắt và thiếu bộ khóa Sandbox trong cấu hình cục bộ. | Đã xác minh trạng thái tắt, cổng mô phỏng, chữ ký và hạch toán. Chưa gọi cổng thật hoặc thực hiện chuyển tiền. |
| D · Môi trường nghiệm thu | Lượt backend ban đầu trên database test dùng chung có sẵn tài khoản quản trị, khác điều kiện bắt đầu của các test bootstrap và quản trị viên cuối cùng. Ca huấn luyện bị timeout ở lượt chạy đồng thời. Lượt Python đầu bị giới hạn socket/tệp tạm trong sandbox. | Lượt backend đầu có 250/256 đạt theo TAP, gồm cả ca hồi quy A và các mục cha báo lỗi. Chạy lại toàn bộ bản sửa trên cụm PostgreSQL mới và chạy Python với loopback, tệp tạm hoạt động. Kết quả cuối lần lượt 276/276 và 43/43. |
| D · Triển khai | Database ứng dụng còn thiếu hai migration mà mã hiện tại sử dụng. Ví dụ, truy vấn điều kiện xóa cửa hàng cần cột `import_jobs.scope_location_id`. | Đã diễn tập nâng cấp có dữ liệu trên PostgreSQL riêng. Đây vẫn là điều kiện chặn việc trình bày bản mới trên database ứng dụng hiện tại. |

Driver `pg` phát cảnh báo deprecation khi có truy vấn cùng lúc trên một client trong một số bài tích hợp. Cảnh báo không làm hỏng bài kiểm thử với phiên bản đang dùng. Đợt này không nâng phiên bản driver hoặc sửa kỳ vọng test cũ. Bằng chứng lượt lỗi ban đầu nằm ở `backend-tests.log`, `reproduce-store-eligibility.log` và `ml-unit.log`.

## 3. Xác thực, phân quyền, CRUD và giao diện

| Phạm vi | Điều đã xác minh |
| --- | --- |
| Đăng nhập và phiên | Đăng nhập, `/auth/me`, đăng xuất, phiên hết hiệu lực, mật khẩu sai, tài khoản bị vô hiệu và API cần xác thực. API quên/đổi mật khẩu trả thông báo chung, kiểm tra token hết hạn hoặc đã sử dụng, xử lý hai yêu cầu đồng thời. Test bắt nội dung thư qua mail transport mô phỏng. |
| ADMIN | Form tạo và sửa hiện “Toàn hệ thống” / “System-wide” ở trường chỉ đọc. Chuyển sang ADMIN xóa lựa chọn cửa hàng trong form. Dữ liệu quyền không cần một bản ghi cửa hàng giả. Backend bảo vệ tài khoản quản trị cuối cùng và các thao tác quản trị. |
| STORE_MANAGER và STAFF | Mỗi người có tối đa một `users.location_id`. Bộ chọn chỉ hiển thị cửa hàng hợp lệ và lựa chọn “Chưa gán cửa hàng”. “Toàn hệ thống” chỉ dành cho ADMIN. API kiểm tra gán sai, nhiều giá trị, tham chiếu ngoài phạm vi và việc chuyển cửa hàng. Bán hàng, báo cáo, chi phí, import và chatbot áp dụng quyền theo nghiệp vụ. “12345678” chỉ là gợi ý trong form tạo, giá trị mật khẩu ban đầu vẫn trống. |
| Cửa hàng | Tạo, tìm, sửa, ngừng hoạt động, kích hoạt lại, xóa khi chưa được dùng. Form không có bộ chọn loại và backend chỉ tạo STORE. Kho trung tâm cũ vẫn đọc/sửa được. Kiểm tra cả trường hợp còn nhân sự, chứng từ hoặc lần nhập theo phạm vi tham chiếu. |
| Sản phẩm | Kiểm tra tạo/sửa, ngừng bán/xóa theo điều kiện, tìm kiếm, lọc, đơn vị, tải và hiển thị ảnh, phân phối theo cửa hàng hoặc toàn bộ, giá bán riêng, tồn tối thiểu và tồn an toàn. Giao diện đã bỏ Nhóm hàng. `products.category_id` cho phép trống và vẫn giữ liên kết cũ. |
| CRUD và chi phí | ADMIN chỉ xóa được dữ liệu danh mục chưa có tham chiếu, Manager/Staff bị chặn ở API. Sửa khoản chi và đổi loại/ngày/số tiền cập nhật báo cáo. Khoản lưu trữ vẫn được tính. Khoản hủy giữ số tiền, liên kết và lịch sử nhưng được loại khỏi chỉ tiêu chi phí. Có kiểm thử đối chiếu audit và Dashboard. |
| Giao diện hai ngôn ngữ | Sidebar, Header, Dashboard, Cửa hàng, Nhân sự, Sản phẩm, đơn vị, cấu hình theo cửa hàng, tồn kho, nhập hàng, bán hàng và lịch sử, chi phí, nhập dữ liệu, dự báo, đề xuất bổ sung, cảnh báo, AI Center và các màn hình xác thực/404. Kiểm tra khóa và tham số nội suy VI/EN, dialog, nút, bảng, lỗi API, trạng thái tải/trống và thử lại. |
| Điều hướng và hiển thị | Quản trị viên và quản lý bấm “Xem lịch sử bán hàng” / “View sales history” từ Dashboard. Liên kết đi qua `/sales`, kết thúc ở `/sales/history` và hiện đúng tiêu đề. Kiểm tra tràn ngang của trang và dialog ở 375, 768, 1280, 1440 px cùng luồng CSV tiếng Việt ở 390 px. Bộ lọc Dashboard tồn tại sau điều hướng và reload trong cùng tab. Tab mới và đổi tài khoản dùng trạng thái riêng. |

## 4. Bán hàng, thanh toán và nhập CSV

Bộ API đối chiếu tổng hóa đơn và chiết khấu, quyền giảm giá, giá vốn theo dòng và tiền mặt. Khi hai người cùng mua phần tồn cuối, chỉ một lần bán hoàn thành. Gửi lại cùng yêu cầu thanh toán không nhân đôi hóa đơn. Các ca FEFO/FIFO kiểm tra thứ tự lô, hạn dùng, lượng bán được và số tồn còn lại. Nhận phiếu nhập hai lần chỉ tạo lô ở lần đầu. Lịch sử bán hàng và Dashboard đọc lại giá và giá vốn đã ghi ở thời điểm giao dịch.

**MoMo.** Trình duyệt kiểm tra ẩn/hiện phương thức theo cấu hình, QR mô phỏng, trạng thái chờ, hết hạn, thử lại và hóa đơn đã thanh toán. Bộ tích hợp dùng PostgreSQL thật và transport mô phỏng để kiểm tra chữ ký IPN, số tiền, Transaction Query, giữ/nhả hàng và xử lý thông báo lặp. Ở ca có 2 đơn vị tồn, tạo yêu cầu giữ 1 đơn vị, tồn vật lý vẫn là 2. Sau xác nhận thành công, tồn vật lý còn 1, số lượng giữ về 0 và chỉ có một hóa đơn. Phương thức tiền mặt hoạt động khi MoMo tắt.

| Loại CSV | Đối chiếu sau xác nhận trên dữ liệu QA |
| --- | --- |
| Sản phẩm | Kiểm tra SKU, đơn vị, giá mặc định, phần hợp lệ của tệp, xử lý trùng, giao dịch rollback và xác nhận đồng thời. |
| Cửa hàng | Preview chưa tạo cửa hàng. Chrome xác nhận tệp UTF-8 BOM dùng dấu chấm phẩy và tiêu đề tự ánh xạ. PostgreSQL có đúng tên và loại STORE. Có kiểm tra bỏ qua hoặc cập nhật mã trùng. |
| Sản phẩm theo cửa hàng | Kiểm tra cửa hàng/SKU tồn tại, số bản ghi phân phối, ngưỡng tồn theo cửa hàng và dữ liệu tham chiếu sai. |
| Tồn đầu kỳ | Kiểm tra số lượng, đơn vị, lô, hạn dùng, mốc chốt và xung đột khi cặp cửa hàng/sản phẩm đã có tồn hoặc hai yêu cầu nhập đồng thời. |
| Lịch sử bán hàng | Hóa đơn mẫu cho doanh thu 25, giá vốn 3, lượng bán theo ngày 1. Tồn giữ ở 4. Hóa đơn lịch sử mang phương thức MoMo không phát sinh giao dịch cổng thanh toán. Chuỗi thiếu xác nhận độ phủ chưa được đưa vào tập đủ điều kiện dự báo. |
| Nhập hàng | Chứng từ lịch sử giữ tồn. Phiếu nháp hiện tại giữ tồn ở 4. Sau nhận phiếu, tồn lên 6. Lần nhận lặp trả 409. |
| Chi phí | Kiểm tra ngày, loại, số tiền, mã tham chiếu trùng, phạm vi công ty/cửa hàng, lịch sử theo người nhập. Manager chỉ nhập theo cửa hàng phụ trách. Chuyển cửa hàng sau preview chặn xác nhận cũ. |

Mẫu tải xuống của cả bảy loại khớp tiêu đề API. Có ca tệp đủ 1.000 dòng, ánh xạ sai, hủy, xem lại lỗi và xác nhận lại. Luồng xuyên từ trình duyệt xuống database được chạy cho loại **Cửa hàng**. Sáu loại còn lại được xác minh qua API và PostgreSQL. Các con số trong phần này là dữ liệu kiểm thử độc lập.

## 5. Forecasting, AI Center và chatbot

- FastAPI trả lời `GET /health`, `GET /model-info` và `POST /predict`. Đã kiểm tra đầu vào thiếu/sai, ngày tương lai, số âm, dự báo 30 và 90 ngày, tính lặp lại và 30 ngày đầu khớp nhau giữa hai kết quả. Kịch bản dự báo tổng hợp giữ nhãn `SYNTHETIC_DEMO`.
- Backend kiểm tra độ phủ dữ liệu lịch sử, phạm vi cửa hàng, dữ liệu KPI và chuỗi theo ngày. AI Center kiểm tra ánh xạ bộ dữ liệu, trạng thái, số liệu đánh giá và rollback trong môi trường QA. Các bài kiểm tra vòng đời huấn luyện dùng dữ liệu và thư mục tạm. Dấu SHA-256 của toàn bộ 33 tệp mô hình ghi nhận lúc đầu giữ nguyên.
- Một yêu cầu đã xác thực đi qua NestJS đến mô hình `qwen3:4b-instruct-2507-q4_K_M` trên Ollama cục bộ. Phản hồi có nội dung và nguồn `getSalesSummary` của cửa hàng được phân công. Dữ liệu nguồn chứa doanh thu mẫu 100 của cửa hàng A, không chứa 900 của cửa hàng B. Playwright kiểm tra nguồn hiển thị và không tạo danh sách nguồn rỗng khi hội thoại không có nguồn.
- Kết quả chức năng không đo độ chính xác dự báo doanh thu thực tế hoặc chất lượng tất cả câu trả lời tự do. Lượt nghiệm thu chatbot dùng nhà cung cấp cục bộ, không gọi Gemini.

## 6. PostgreSQL và bảo toàn dữ liệu

Lượt tích hợp sau sửa chạy trên cụm riêng với database `retailsense_task06_test`. Prisma triển khai thành công cả 23 migration. Cuối lượt chạy, 27 bảng dữ liệu ngoài `roles` và `_prisma_migrations` đều có 0 dòng trong cụm QA này. Hai cụm tạm dùng cho kiểm thử và diễn tập migration đã được dừng.

Database ứng dụng và database test dùng chung được đối chiếu bằng giao dịch `REPEATABLE READ READ ONLY`. Với mỗi bảng, phép kiểm tra đếm dòng và tính dấu vân tay trên nội dung mọi dòng, độc lập thứ tự. Hai đối chiếu tổng hợp trước/sau đều khớp.

| Đối tượng | Trước | Sau |
| --- | --- | --- |
| Database ứng dụng, 29 bảng | `e8e648000e0218042f74689a31895d76418ad5098d807f5ebabef4fee5e71918` | Trùng |
| Database test dùng chung, 29 bảng | `25f29659998d5509144310ad06043d8cf75ba465f6411710f05018884bd5fa9a` | Trùng |
| Dữ liệu ứng dụng đối chiếu | 442 hóa đơn, 3.288 dòng bán, 4 phiếu nhập, 4 lô tồn, 1 kho trung tâm và 20 sản phẩm đang liên kết Category | Trùng cả số lượng và dấu vân tay |

Trên database ứng dụng, cả 52 khóa ngoại đã được xác thực. Truy vấn kiểm tra trả 0 trường hợp sai tổng bán/nhập, dòng bán mồ côi, hóa đơn trùng/rỗng, âm tồn, giữ quá tồn hoặc nhân sự được gán sai loại địa điểm. Database ứng dụng có 0 giao dịch MoMo nên tính toàn vẹn của giao dịch MoMo có dữ liệu được xác minh riêng trên QA. Database test đã áp dụng đủ migration có 53 khóa ngoại.

**Hai migration đang chờ trên database ứng dụng**

1. `20261124010000_csv_imports` mở rộng các loại CSV, bổ sung số đếm và cửa hàng của lần nhập, khóa ngoại giữ lịch sử và mã tham chiếu chi phí có chỉ mục duy nhất.
2. `20261124010100_opening_balance_time` bổ sung mốc tồn đầu kỳ cho lô cũ và mới.

Diễn tập đã dựng schema 21 migration trên PostgreSQL độc lập, thêm bản ghi QA đại diện cho kho trung tâm, sản phẩm, lô có số lượng lẻ, khoản chi và lần nhập cũ, sau đó áp dụng nguyên văn hai migration. Kiểm tra so sánh toàn bộ giá trị cột cũ và số dòng của năm bảng, đồng thời xác minh cột mới nhận NULL cho dữ liệu cũ. Task 06 không thêm migration, không ghi nghiệp vụ, seed, phục hồi hoặc reset database ứng dụng. Đã xác minh gói snapshot demo hiện có. Không tạo bản sao lưu mới của dữ liệu vận hành trong đợt QA.

## 7. Đối chiếu Git và tệp chỉnh sửa

Mốc commit tham chiếu là `7d7332de1758cd796e69c3b9f24584aba5ecb5e3` trên nhánh `smart-retail-mvp`. Khi bắt đầu Task 06, HEAD trùng ref `origin/smart-retail-mvp` cục bộ, index trống nhưng working tree đã có nhiều thay đổi. Không có mốc Git riêng đánh dấu chính xác trạng thái ngay trước Task 01 trong bằng chứng hiện có. Đã đối chiếu diff với commit và ghi SHA-256 của từng tệp đầu vào để tách thay đổi của đợt QA. Phụ lục liệt kê toàn bộ tập tệp quan sát được, kể cả các tài liệu Task 03/04 bị ignore.

| Nhóm | Căn cứ xác định phạm vi |
| --- | --- |
| Task 01 | Nội dung VI/EN, nhãn, điều hướng thực tế, kiểm thử i18n và Dashboard. Các tệp giao diện dùng chung có thể chứa chỉnh sửa của nhiều task. |
| Task 02 | Form Cửa hàng/Nhân sự, bộ kiểm tra API và bài kiểm thử locations, users, store-staff. |
| Task 03 | Đã đối chiếu tab/route/controller/service Nhóm hàng bị xóa và các phần dùng Category còn lại với `docs/TASK_03_PRODUCT_GROUPS.md`. |
| Task 04 | Các thao tác sửa, lưu trữ, hủy và xóa đủ điều kiện, audit và migration `20261123010000_expense_void`. Chi tiết trong `docs/TASK_04_RECORD_MANAGEMENT.md`. |
| Task 05 | API nhập tệp, migration, giao diện, mẫu và test được liệt kê theo tệp trong `docs/TASK_05_REPORT.md`. |
| Công việc có sẵn ngoài phạm vi sửa của Task 06 | Migration chu kỳ bổ sung hàng và MoMo ngày 15/11 và 20/11, `backend/src/payments/`, proxy IPN, thành phần QR, cảnh báo giá và lưu trạng thái phiên. `FUNCTIONAL_IMPROVEMENTS.md` ghi nhận các phần này. Diff so với HEAD có cả những thay đổi đó. Không đủ căn cứ quy toàn bộ diff cho Task 01–05. |

**Bốn tệp bàn giao của Task 06**

| Tệp | Thay đổi |
| --- | --- |
| `backend/src/common/unused-master.ts` | Bổ sung tham chiếu từ cửa hàng đến lần nhập CSV để xác định đúng điều kiện xóa. |
| `backend/test/unused-masters.integration.test.cjs` | Thêm ca tích hợp kiểm tra cửa hàng sau khi quản lý chuyển nơi phụ trách. |
| `.gitignore` | Cho phép Git nhận riêng báo cáo nghiệm thu trong thư mục tài liệu. |
| `docs/FINAL_REGRESSION_REPORT.md` | Báo cáo này và danh mục tệp tại đầu đợt QA. |

Các script đối soát, nhật ký, dữ liệu cụm tạm và ảnh Playwright của Task 06 nằm trong vùng kết quả cục bộ bị Git bỏ qua. Ba kịch bản Chrome chạy tay từ các đợt UI trước (`ai-browser.cjs`, `ai-redesign-browser.cjs`, `center-imports-browser.cjs`) không được tính là đã chạy trong đợt này. Có thể tra `database-before.json`, `database-after.json`, `before.json` và `private-after.json` để đối chiếu chi tiết. Toàn bộ thay đổi trước đó của người dùng được bảo toàn. Không commit, push hay reset Git.

## Phụ lục — Danh mục tệp tại thời điểm nhận Task 06

197 đường dẫn tương đối từ gốc dự án, gồm 138 tệp tracked đã sửa, 6 tracked đã xóa, 51 tệp chưa được theo dõi và 2 báo cáo task đang bị ignore. Danh sách này mô tả hiện trạng Git và tài liệu đầu vào tại thời điểm chụp. Nhật ký, môi trường chứa khóa, dữ liệu cục bộ và các sản phẩm build bị ignore nằm ngoài danh mục source.

### Tracked — modified (138)

```text
.gitignore
README.md
backend/.env.example
backend/prisma/schema.prisma
backend/src/ai-center/ai-center.controller.ts
backend/src/ai-center/ai-core.ts
backend/src/ai-center/business-tools.ts
backend/src/app.module.ts
backend/src/config/environment.ts
backend/src/expenses/expenses.controller.ts
backend/src/expenses/expenses.service.ts
backend/src/imports/document-import.ts
backend/src/imports/expense-import.ts
backend/src/imports/import-file.ts
backend/src/imports/import-plan.ts
backend/src/imports/import-validation.ts
backend/src/imports/imports.controller.ts
backend/src/imports/imports.module.ts
backend/src/imports/imports.service.ts
backend/src/imports/inventory-import.ts
backend/src/imports/product-import.ts
backend/src/imports/purchase-import.ts
backend/src/imports/sale-import.ts
backend/src/inventory/consume-stock.ts
backend/src/inventory/inventory.service.ts
backend/src/locations/location.dto.ts
backend/src/locations/locations.controller.ts
backend/src/locations/locations.service.ts
backend/src/products/product.dto.ts
backend/src/products/products.controller.ts
backend/src/products/products.service.ts
backend/src/purchases/purchases.service.ts
backend/src/replenishment/replenishment.controller.ts
backend/src/replenishment/replenishment.service.ts
backend/src/reports/reports.service.ts
backend/src/sales/sales.module.ts
backend/src/sales/sales.service.ts
backend/src/store-products/assignment.ts
backend/src/store-products/store-products.service.ts
backend/src/units/units.controller.ts
backend/src/units/units.service.ts
backend/src/users/users.controller.ts
backend/src/users/users.service.ts
backend/test/catalog-fixture.cjs
backend/test/center-imports-browser.cjs
backend/test/decision.integration.test.cjs
backend/test/expenses.integration.test.cjs
backend/test/imports.infrastructure.test.cjs
backend/test/imports.inventory.test.cjs
backend/test/imports.products.test.cjs
backend/test/imports.purchases.test.cjs
backend/test/imports.sales.test.cjs
backend/test/inventory.integration.test.cjs
backend/test/locations.integration.test.cjs
backend/test/products.integration.test.cjs
backend/test/retail-operations.integration.test.cjs
backend/test/units.integration.test.cjs
backend/test/users.integration.test.cjs
datasets/README.md
datasets/chatbot-business/01-products.csv
frontend/I18N.md
frontend/package-lock.json
frontend/package.json
frontend/src/app/ai-center/page.tsx
frontend/src/app/globals.css
frontend/src/app/retail-system.css
frontend/src/app/workspace-design.css
frontend/src/components/ai-center/ai-center-page.tsx
frontend/src/components/ai-center/chat-panel.tsx
frontend/src/components/ai-center/data-panel.tsx
frontend/src/components/app-shell.tsx
frontend/src/components/auth-boundary.tsx
frontend/src/components/auth-provider.tsx
frontend/src/components/catalog-cards.tsx
frontend/src/components/catalog-nav.tsx
frontend/src/components/dashboard-page.tsx
frontend/src/components/decision-list.tsx
frontend/src/components/expense-form.tsx
frontend/src/components/expenses-page.tsx
frontend/src/components/forecast-data-panel.tsx
frontend/src/components/forecasts-page.tsx
frontend/src/components/imports-page.tsx
frontend/src/components/inventory-page.tsx
frontend/src/components/locations-page.tsx
frontend/src/components/operation-list.tsx
frontend/src/components/product-form.tsx
frontend/src/components/product-image.tsx
frontend/src/components/products-page.tsx
frontend/src/components/purchase-form.tsx
frontend/src/components/purchases-page.tsx
frontend/src/components/replenishment-page.tsx
frontend/src/components/sale-detail.tsx
frontend/src/components/sale-form.tsx
frontend/src/components/sales-page.tsx
frontend/src/components/store-product-form.tsx
frontend/src/components/store-products-page.tsx
frontend/src/components/units-page.tsx
frontend/src/components/users-page.tsx
frontend/src/i18n/dashboard.ts
frontend/src/i18n/dynamic.ts
frontend/src/i18n/feedback.tsx
frontend/src/i18n/messages/auth.ts
frontend/src/i18n/messages/catalog.ts
frontend/src/i18n/messages/errors.ts
frontend/src/i18n/messages/forecastCopy.ts
frontend/src/i18n/messages/importCopy.ts
frontend/src/i18n/messages/inventory.ts
frontend/src/i18n/messages/locations.ts
frontend/src/i18n/messages/operations.ts
frontend/src/i18n/messages/placeholder.ts
frontend/src/i18n/messages/sections.ts
frontend/src/i18n/messages/shell.ts
frontend/src/i18n/messages/users.ts
frontend/src/i18n/provider.tsx
frontend/src/i18n/screens/ai_center_page.ts
frontend/src/i18n/screens/catalog_cards.ts
frontend/src/i18n/screens/data_panel.ts
frontend/src/i18n/screens/forecast_data_panel.ts
frontend/src/i18n/screens/imports_page.ts
frontend/src/i18n/screens/result_dashboard.ts
frontend/src/i18n/screens/sale_form.ts
frontend/src/i18n/screens/sales_page.ts
frontend/src/i18n/screens/training_panel.ts
frontend/src/lib/catalog.ts
frontend/src/lib/decision.ts
frontend/src/lib/locations.ts
frontend/src/lib/navigation.ts
frontend/src/lib/operations.ts
frontend/src/lib/users.ts
frontend/tests/browser/catalog-ui.spec.ts
frontend/tests/browser/dashboard-ui.spec.ts
frontend/tests/browser/fixtures.ts
frontend/tests/browser/i18n.spec.ts
frontend/tests/browser/product-upgrade.spec.ts
frontend/tests/browser/purchase-defaults.spec.ts
frontend/tests/browser/replenishment-format.spec.ts
frontend/tests/i18n.test.cjs
scripts/demo-snapshot.cjs
```

### Tracked — deleted (6)

```text
backend/src/categories/categories.controller.ts
backend/src/categories/categories.module.ts
backend/src/categories/categories.service.ts
backend/test/categories.integration.test.cjs
frontend/src/app/products/categories/page.tsx
frontend/src/components/categories-page.tsx
```

### Untracked (51)

```text
FUNCTIONAL_IMPROVEMENTS.md
backend/prisma/migrations/20261115010000_replenishment_cycles/migration.sql
backend/prisma/migrations/20261120010000_momo_checkout/migration.sql
backend/prisma/migrations/20261123010000_expense_void/migration.sql
backend/prisma/migrations/20261124010000_csv_imports/migration.sql
backend/prisma/migrations/20261124010100_opening_balance_time/migration.sql
backend/src/common/audit.ts
backend/src/common/price-risk.ts
backend/src/common/unused-master.ts
backend/src/imports/store-import.ts
backend/src/replenishment/current-recommendation.ts
backend/src/replenishment/evaluate-stock.ts
backend/src/sales/checkout.ts
backend/test/functional-improvement.integration.test.cjs
backend/test/imports-browser.cjs
backend/test/imports.advanced.test.cjs
backend/test/unused-masters.integration.test.cjs
datasets/demo/functional-compatibility.json
docs/CSV_IMPORT_GUIDE.md
docs/TASK_05_REPORT.md
docs/csv-templates/costs.csv
docs/csv-templates/historical_sales.csv
docs/csv-templates/opening_inventory.csv
docs/csv-templates/products.csv
docs/csv-templates/purchase_orders.csv
docs/csv-templates/store_products.csv
docs/csv-templates/stores.csv
frontend/src/components/price-warning.tsx
frontend/src/components/record-action.tsx
frontend/src/i18n/functional.ts
frontend/src/i18n/import-validation.ts
frontend/src/i18n/payments.ts
frontend/src/lib/price-risk.ts
frontend/src/lib/session-storage.ts
frontend/src/lib/use-session-state.ts
frontend/tests/browser/csv-import.spec.ts
frontend/tests/browser/expense-management.spec.ts
frontend/tests/browser/functional-improvement.spec.ts
frontend/tests/browser/store-staff.spec.ts
frontend/tests/functional-state.test.cjs
scripts/audit-functional-data.cjs
```

### Ignored (2)

```text
docs/TASK_03_PRODUCT_GROUPS.md
docs/TASK_04_RECORD_MANAGEMENT.md
```
