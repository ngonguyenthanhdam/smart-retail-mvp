# Thanh toán tại quầy bằng MoMo QR

RetailSense chạy Next.js/React/TypeScript ở cổng 3000, NestJS ở 3001 và FastAPI ở 8000. NestJS dùng Prisma và PostgreSQL. Nhân viên chọn tiền mặt hoặc MoMo QR tại quầy. Với QR, điện thoại chỉ cần ứng dụng MoMo Test. Hóa đơn xuất hiện ngay trong POS sau khi hệ thống xác minh thanh toán và ghi sổ thành công.

## Trạng thái ngày 26/11/2026

**POS chính với tài khoản hiện có.** Mở `Start-SmartRetail.bat` và đăng nhập STAFF tại `http://localhost:3000/sales`. Với cấu hình riêng `backend/.env.momo-sandbox` đã bật `public_sandbox`, chọn sản phẩm, chọn **MoMo QR** rồi nhấn thanh toán. Dùng MoMo Test để quét QR ngay trong popup. Cấu hình khóa riêng và đường IPN của merchant tiếp tục dùng luồng merchant đã chọn.

Đăng nhập, bán tiền mặt và báo cáo mặc định dùng database vận hành. Riêng MoMo Test tính lại giỏ theo mã sản phẩm, giá và hàng khả dụng ở cùng cửa hàng trong `retailsense_momo_sandbox`. Mỗi nhân viên được gắn với một bản ghi thu ngân Sandbox vô hiệu hóa đăng nhập khi tạo giao dịch thử đầu tiên. Hóa đơn thử xuất hiện sau khi Query xác minh thanh toán. Xem lại bằng bộ lọc **MoMo QR** trong lịch sử bán hàng. Nếu dùng Quick Tunnel, launcher chính chỉ chuyển đường IPN qua cổng 3112. Launcher Sandbox độc lập dùng cổng 3111. Máy mới cần chạy setup để chuẩn bị database thử rồi điền cấu hình riêng và bật MoMo một lần.

**Kiểm tra trên POS chính ngày 26/11.** Chrome tại cổng 3000 hiển thị popup QR động 7.500 VNĐ cho một lon FC-01 bằng phiên STAFF hiện có. Create trả mã 0. Query HTTPS thật trả HTTP 200, mã 1000 và khớp đối tác, mã đơn, mã yêu cầu và số tiền. Tại lần kiểm tra này, đơn giữ một lon trong Sandbox và đang chờ điện thoại xác nhận. Database vận hành có 442 hóa đơn, 90 lon FC-01 tại FC-ST01 và 0 dòng thanh toán MoMo cả trước lẫn sau khi tạo QR.

**Dashboard và kiểm thử hồi quy.** Database vận hành thiếu `import_jobs.scope_location_id`. Một kiểm tra chỉ đọc bằng hàm danh sách đã trả đủ 5 địa điểm, với thao tác xóa bị khóa khi thiếu dữ liệu tham chiếu. Trong trình duyệt trên Sandbox mới, ADMIN nhận HTTP 200 cho danh sách 4 cửa hàng và báo cáo đã lọc. STAFF bán một sản phẩm bằng tiền mặt trong Sandbox, hóa đơn và tồn kho khớp sau khi chạy lại setup. Các nhóm hồi quy backend liên quan đạt 65/65 ca, frontend đạt 17/17 unit và 4/4 ca Chrome của checkout. Build, lint, typecheck và Prisma validate đạt. Các ca QR tự động dùng transport thử. Kết quả Create và Query thật được ghi riêng dưới đây. [Kết quả cài đặt và bán hàng](PORTABLE_SETUP_GUIDE.md)

Chạy `Start-SmartRetail-Sandbox.bat` để mở POS tại `http://127.0.0.1:3100`. Backend lắng nghe loopback ở cổng 3101, FastAPI ở 8100. Sandbox đã nhập bộ demo được duyệt với 4 địa điểm, 20 sản phẩm, 3 lô và 441 hóa đơn lịch sử. Tài khoản STAFF dùng mật khẩu riêng của bản cài. Tiền mặt hoạt động độc lập với MoMo. [Hướng dẫn Windows](PORTABLE_SETUP_GUIDE.md)

**Query Sandbox thật lúc 20:26 ngày 26/11/2026 (giờ Việt Nam).** Đơn 7.500 VNĐ `RS-Probe-64b16b69-41bd-4e50-b911-8ca195769caa` trả HTTP 200, `resultCode=1005` và `message="Transaction expired or did not exist."`. Phản hồi khớp partnerCode, orderId và requestId, thiếu amount, chưa có bằng chứng đã thanh toán. Kết quả đã lọc lưu trong `.local/momo-public-sandbox-probe/7500/query-fdfde739-cc64-47d8-adea-c36f61e1d4d7.json`. Bộ khóa người dùng cung cấp khớp bộ ví dụ Node.js dùng cho phép thử. Ảnh QR được dựng lại từ dữ liệu Create đã lưu ngày 25/11. Lần kiểm tra này chỉ gửi Query. Để chạy Create nghiệm thu cần URL IPN phù hợp và để xác nhận đã thanh toán cần biên nhận MoMo Test cùng transId khớp với Query trả 0. [Ví dụ MoMo dùng để đối chiếu](https://github.com/momo-wallet/payment/blob/255f34027f3494c16018babb79dc1fc12dbe8e52/nodejs/MoMo.js) · [Result codes](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/resultcode/)

| Chế độ | Điều kiện và xử lý |
| --- | --- |
| `merchant_sandbox` | Khóa merchant riêng, database Sandbox, IPN HTTPS và Sandbox API V2. IPN đã xác thực hoặc Query đối chiếu thành công có thể xác lập đã thu tiền. Backend từ chối partner ví dụ trong chế độ này. |
| `public_sandbox` | Bật riêng trên máy thử bằng khóa ví dụ chính thức, database Sandbox và backend loopback. IPN hợp lệ đánh thức worker. Để ghi nhận đã trả tiền, Query qua HTTPS phải trả 0, khớp đối tác, đơn, requestId, số tiền và có transId hợp lệ. |

**Luồng quầy.** STAFF chọn giỏ; backend kiểm tra phạm vi, tổng và giữ lô trong transaction. Worker gửi Create bằng ID ổn định. Public Sandbox kiểm tra trực tiếp trường qrCodeUrl theo dữ liệu URI quét đã quan sát, EMV động hoặc URL Sandbox được nhận diện. Popup mã hóa nguyên chuỗi từ nhà cung cấp. Worker Query theo lịch có giới hạn, kể cả sau reload hoặc khởi động lại. Khi đã xác minh, backend ghi hóa đơn và xuất hàng một lần; trình duyệt tải hóa đơn và cho bắt đầu giao dịch mới. Trong giao dịch POS thông thường, nhân viên không nhập số tiền hoặc mã biên nhận bằng tay. [API ví](https://developers.momo.vn/v3/vi/docs/payment/api/wallet/onetime/) · [Query](https://developers.momo.vn/v3/vi/docs/payment/api/payment-api/query/) · [IPN](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/notification/)

**Phạm vi thử nghiệm.** MoMo công bố mã ví dụ dùng Sandbox và nêu yêu cầu xin quyền cho trường QR khi dùng Production. Trên cấu hình thử cục bộ này, tham chiếu email chấp thuận và biên nhận của một đơn trước đây từng là kiểm tra do RetailSense thêm vào. Phiên bản hiện tại chỉ yêu cầu cấu hình kỹ thuật. Một đơn được tạo trong Sandbox chưa chứng minh phạm vi sử dụng thương mại của khóa. [Ví dụ chính thức](https://github.com/momo-wallet/payment) · [API ví](https://developers.momo.vn/v3/vi/docs/payment/api/wallet/onetime/)

**Nghiệm thu POS thật ngày 26/11/2026.** Trên Chrome, STAFF chọn FC-01, chọn MoMo QR rồi nhấn thanh toán. Popup hiển thị QR mới trị giá 7.500 VNĐ cho đơn `48eda192-41bc-4b69-b6f8-e462ebb2cd0b`. Query thật lần đầu trả HTTP 200, mã 1000, khớp partnerCode, orderId, requestId và amount. Tại thời điểm đó hệ thống giữ 1 đơn vị, số hóa đơn là 441, tổng tồn lô là 885 và doanh thu hóa đơn hoàn tất là 956.409.850 VNĐ. Chưa có hóa đơn cho đơn đang chờ. Bước tiếp theo trên điện thoại là quét popup bằng MoMo Test và đối chiếu với Query sau thanh toán.

Các kết quả ngày 25/11 và cấu hình cổng 3001 bên dưới là biên bản lịch sử. Luồng khởi động hiện tại dùng hướng dẫn ở đầu tài liệu này.

### Các tệp chính của lần cập nhật

| Phần | Tệp |
| --- | --- |
| Backend | `backend/src/payments/{momo-config.ts,momo-gateway.ts,momo.service.ts,momo-qr.cjs,momo-callbacks.cjs}`, `backend/src/main.ts`, `backend/src/health/health.controller.ts`, `backend/tsconfig.json` |
| Tương thích danh sách cửa hàng | `backend/src/common/unused-master.ts`, `backend/test/unused-masters.integration.test.cjs` |
| POS và cấu hình frontend | `frontend/src/components/momo-checkout.tsx`, `frontend/src/i18n/payments.ts`, `frontend/next.config.ts`, `frontend/tsconfig.json`, `frontend/eslint.config.mjs` |
| Cài đặt, dữ liệu và launcher | `Setup-SmartRetail.bat`, `setup.ps1`, `Start-SmartRetail-Sandbox.bat`, `start-dev.ps1`, `scripts/{sandbox-environment,setup-sandbox,setup-database,demo-snapshot,start-momo-sandbox}.cjs`, `backend/.env.momo-sandbox.example` |
| Chẩn đoán và kiểm thử | `scripts/momo-sandbox-probe.cjs`, `backend/test/momo.integration.test.cjs`, `backend/test/momo-sandbox-probe.test.cjs` |
| Đóng gói | `.gitignore`, `README.md`, `docs/PORTABLE_SETUP_GUIDE.md`, tài liệu này |

## Nghiệm thu đơn Sandbox 7.500 VNĐ ngày 25/11/2026

| Bước | Bằng chứng |
| --- | --- |
| Đơn cũ 50.000 VNĐ | Create và Query ban đầu xác nhận đơn tồn tại. Query lại trả HTTP 200, mã cuối `1005`, thông báo hết hạn hoặc không tồn tại. Lần đối chiếu bổ sung khớp cả partnerCode, orderId và requestId. MoMo bỏ trường amount. Đó là lý do phép so sánh đủ bốn trường trả false ở lần kiểm tra bổ sung. Lượt 1005 đầu chỉ lưu kết quả tổng hợp. Không có bằng chứng đơn cũ đã trả tiền. |
| Create mới | Đúng một Create V2 `captureWallet` với orderId `RS-Probe-64b16b69-41bd-4e50-b911-8ca195769caa`, requestId `10156f22-ddbb-4491-ace0-5ad72037e86d`. HTTP 200, resultCode 0, khớp đối tác, đơn, yêu cầu và 7.500 VNĐ. |
| QR thực nhận | Trường `qrCodeUrl` chứa 172 byte, bắt đầu bằng `momo://app?action=payWithApp`. Có cờ quét, loại dịch vụ QR và sid chứa đúng đối tác cùng mã đơn. Bộ nhận diện cũ đã hỗ trợ URL HTTPS của Sandbox và EMV có CRC nhưng thiếu định dạng này. Chuỗi gốc của đơn 50.000 VNĐ không còn để kết luận định dạng cũ. |
| Ảnh | `.local/momo-public-sandbox-probe/qr.png`, 480 × 480, lề trắng bốn module. OpenCV giải mã ảnh và đối chiếu bằng đúng 172 byte của trường QR gốc. `7500/qr-validation.json` lưu phiên bản bộ giải mã và hai SHA-256. |
| Query đơn mới | HTTP 200, mã 1000, đúng cả bốn trường đối chiếu. Đang chờ người dùng xác nhận trên MoMo Test. Chưa có biên nhận điện thoại để đối chiếu transId. |
| POS | Backend thường dùng `backend/.env`. Tệp Sandbox riêng trỏ đúng database nhưng đang tắt MoMo, thiếu ba thông tin merchant và URL IPN. Register trả enabled theo cấu hình backend và chỉ STAFF được truy cập. Bộ khóa mẫu chỉ dùng ở công cụ độc lập. Chi phí dịch vụ bổ sung cho phép thử là 0 VNĐ/tháng. |

**Bằng chứng đã lưu.** Bản ghi của đơn 7.500 VNĐ nằm trong `.local/momo-public-sandbox-probe/7500/`, ngoài Git. Lệnh `query` đối soát lại chính đơn này và `query-old` đọc đơn 50.000 VNĐ trước đó. Cả hai đơn đều đã nhận mã cuối 1005. Thực hiện quy trình “Nghiệm thu trên điện thoại” phía dưới với một đơn mới được cho phép.

**Quyền sử dụng.** Repository của MoMo cung cấp ví dụ thực thi trên Sandbox. Tài liệu merchant hướng dẫn lấy khóa Test sau khi đăng ký M4B. Chưa thấy quyền dùng tài khoản ví dụ lâu dài trong POS RetailSense. API ví mô tả `qrCodeUrl` là dữ liệu dùng để tạo QR, và nêu yêu cầu quyền QR riêng ở Production. URI quét trong bảng trên được quan sát trực tiếp ở chính trường đó trong phản hồi Sandbox. Công cụ giữ nguyên trường này. Trong phép thử độc lập, request có redirectUrl của ví dụ và ipnUrl với tên miền dành riêng `.invalid`; toàn bộ xác minh dựa trên Query. Merchant có IPN cần cung cấp endpoint nhận thông báo thực tế. [Ví dụ MoMo](https://github.com/momo-wallet/payment) · [Thanh toán một lần](https://developers.momo.vn/v3/vi/docs/payment/api/wallet/onetime/) · [Query V2](https://developers.momo.vn/v3/vi/docs/payment/api/payment-api/query/) · [Result codes](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/resultcode/) · [IPN](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/notification/) · [MoMo Test](https://developers.momo.vn/v3/vi/docs/payment/onboarding/test-instructions/) · [M4B](https://developers.momo.vn/v3/vi/docs/payment/onboarding/merchant-profile/)

**Chế độ merchant.** Sau khi build backend và cấu hình khóa riêng, dùng `node scripts/start-momo-sandbox.cjs` từ thư mục gốc thay cho lệnh chạy backend thường. Frontend dùng launcher hiện có. Script kiểm tra cấu hình merchant, PostgreSQL localhost, hậu tố database Sandbox và cổng backend trước khi khởi động. Với cấu hình hiện tại, script báo rõ các biến còn thiếu. Chế độ PUBLIC_SANDBOX trong POS chưa được kích hoạt. Backend từ chối mã đối tác ví dụ `MOMO` cho chế độ merchant trước khi có thể nhận IPN.

**Tệp thay đổi cho lần thử này.** Công cụ và launcher ở `scripts/momo-sandbox-probe.cjs`, `scripts/start-momo-sandbox.cjs`. Backend thay đổi `momo-config.ts`, `momo-gateway.ts` để giới hạn khóa mẫu và xử lý phản hồi hết hạn thiếu amount cho đơn đã được Create xác nhận. Kiểm thử ở `backend/test/momo-sandbox-probe.test.cjs`, `backend/test/momo.integration.test.cjs`. Không có migration hoặc giao dịch bán hàng trên database vận hành.

**QA của lần thử 7.500 VNĐ.** Backend và frontend đều đạt build, lint và typecheck. Công cụ đạt 7/7 ca ngoại tuyến. Bộ MoMo và proxy đạt 3/3 ca trên loopback và PostgreSQL `retailsense_test`, với transport MoMo mô phỏng. Các ca này kiểm tra register theo cấu hình, khóa đơn, giữ hàng, hóa đơn, đối soát và kết quả 1005 thiếu hoặc sai số tiền. Frontend đạt 17/17 unit test và 4/4 ca Chrome dành cho checkout, reload và lịch sử. Bằng chứng Sandbox thật gồm phản hồi Create, Query và ảnh giải mã đúng dữ liệu MoMo. Nghiệm thu trên điện thoại cùng biên nhận vẫn đang chờ.

## Lịch sử phép thử khóa mẫu 50.000 VNĐ ngày 25/11/2026

MoMo Sandbox đã chấp nhận bộ khóa đi kèm ví dụ Node.js chính thức cho **một đơn thử 50.000 VNĐ**, từ máy localhost chưa đăng ký M4B cho phép thử này. Lần thử dùng HTTPS, HMAC-SHA256 và endpoint V2 thật. Mã đối tác là `MOMO`. Công cụ đọc hai khóa còn lại vào bộ nhớ từ phiên bản cố định của ví dụ. MoMo mô tả repository là mã ví dụ. Tài liệu onboarding hướng dẫn lấy khóa Test riêng qua M4B sau khi đăng ký. Kết quả dưới đây chỉ chứng minh khả năng chạy ví dụ tại thời điểm thử. [Ví dụ Node.js đã dùng](https://github.com/momo-wallet/payment/blob/255f34027f3494c16018babb79dc1fc12dbe8e52/nodejs/MoMo.js) · [Quy trình tích hợp](https://developers.momo.vn/v3/docs/payment/onboarding/integration-process/) · [Hồ sơ merchant](https://developers.momo.vn/v3/vi/docs/payment/onboarding/merchant-profile/)

| Kiểm tra | Bằng chứng thực tế, giờ Việt Nam |
| --- | --- |
| Create | 17:52, HTTP 200, `resultCode=0`, “Thành công.”. `partnerCode`, `orderId`, `requestId` và 50.000 VNĐ khớp. Chỉ một yêu cầu Create đến Sandbox. |
| Đường dẫn thanh toán | Có `payUrl` HTTPS thuộc `test-payment.momo.vn`. Popup cần dữ liệu do trường `qrCodeUrl` cung cấp. |
| QR động | Có trường `qrCodeUrl` với giá trị công cụ chưa nhận diện. Lượt đầu chỉ lưu kết quả phân loại nên không thể kiểm tra lại chuỗi gốc. Yêu cầu phát lại cùng mã bị chặn ở bước duyệt, trước khi gửi. Chưa xác minh mã có thể quét và chưa có ảnh QR của đơn. |
| Transaction Query | 17:53, HTTP 200, `resultCode=1000`, “Giao dịch đã được khởi tạo, chờ người dùng xác nhận thanh toán.”. Đối tác, đơn, requestId của Query và số tiền khớp. Chưa có bằng chứng về một `transId` đã thanh toán. |
| MoMo Test và POS | Chưa quét bằng điện thoại, chưa xác minh thanh toán thành công. Công cụ độc lập với POS, không có IPN listener và không kết nối database. Không tạo hóa đơn, giữ hàng hoặc trừ tồn. Chi phí dịch vụ phát sinh cho phép thử là 0 VNĐ. |

Mã đơn là `RS-Probe-b307d4dc-5417-4163-a9a0-8c1f7342a2c5`. Create dùng requestId `21d87346-071e-4328-9e5b-afd200b1838b`. Query dùng requestId riêng `da93399d-d9f7-4dd7-9d06-fdbb7b045983`. Bằng chứng cục bộ ở `.local/momo-public-sandbox-probe/`, ngoài Git.

### Nghiệm thu trực tiếp trên POS

1. Mở `Start-SmartRetail-Sandbox.bat`, đăng nhập STAFF, vào **Bán hàng**, chọn sản phẩm, chọn **MoMo QR** rồi nhấn nút thanh toán. Mỗi giỏ được backend tính tổng và tạo mã riêng.
2. Mở **MoMo Test**, quét QR trong popup, đối chiếu số tiền và người nhận, rồi xác nhận bằng số dư thử. [Ứng dụng và hướng dẫn chính thức](https://developers.momo.vn/v3/vi/docs/payment/onboarding/test-instructions/)
3. Giữ popup mở để xem hóa đơn. Backend tự Query và chỉ ghi nhận khi bằng chứng từ MoMo khớp. Đối chiếu transId trên điện thoại với hóa đơn trong **Lịch sử bán hàng**. Nếu trả mã hết hạn, dùng nút tạo mã mới trong popup. [Transaction Query](https://developers.momo.vn/v3/vi/docs/payment/api/payment-api/query/)

## Kích hoạt Sandbox trên Windows

Chạy `Setup-SmartRetail.bat` trên bản cài mới. Mở quầy qua `Start-SmartRetail-Sandbox.bat`. Tài khoản STAFF và mật khẩu được tạo riêng khi nhập demo. Người vận hành chỉ bật thanh toán sau khi kiểm tra điều kiện của từng chế độ. Nếu cần khóa merchant riêng, lấy thông tin Test trong hồ sơ M4B của dự án, xác nhận quyền captureWallet, qrCodeUrl và yêu cầu hostname với MoMo. Cấu hình một lần trên mỗi bản cài. [Hướng dẫn Windows và cấu hình](PORTABLE_SETUP_GUIDE.md) · [Thông tin tích hợp M4B](https://developers.momo.vn/v3/vi/docs/payment/onboarding/merchant-profile/)

## Luồng nghiệp vụ và dữ liệu

| Thời điểm | PostgreSQL và nghiệp vụ |
| --- | --- |
| Thanh toán tiền mặt | API bán hàng hiện có xác thực STAFF/cửa hàng, kiểm tra đơn vị và giá, tính chiết khấu và tổng tiền, kiểm tra tồn khả dụng, ghi hóa đơn và trừ hàng. Hóa đơn mới có phương thức CASH. |
| Chuẩn bị QR | Backend định giá lại bằng cùng hàm bán hàng. `expectedTotal` chỉ phát hiện thay đổi giá. MoMo nhận số VND nguyên từ 1.000 đến 50.000.000. Hệ thống yêu cầu sửa giỏ nếu vượt giới hạn hoặc số tiền lẻ, giữ nguyên quy tắc làm tròn của bán hàng. |
| Giữ hàng | Trong transaction Serializable, lưu snapshot bất biến gồm cửa hàng, người tạo, sản phẩm, số lượng, giá dòng, chiết khấu và tổng. Phân bổ giữ hàng theo lô FEFO/FIFO. Tồn khả dụng của lô bằng tồn thực tế đủ điều kiện trừ tổng đang giữ. Chưa có hóa đơn, doanh thu hay bút toán xuất kho. |
| Tạo mã | Backend gửi Create sau khi giữ hàng đã commit. Mỗi lần thanh toán có orderId riêng và requestId riêng. Chỉ dữ liệu `qrCodeUrl` được mã hóa thành ảnh QR tại chỗ bằng qrcode.react. Create thành công chỉ cho phép hiển thị mã. |
| Bằng chứng đã trả | Public Sandbox yêu cầu Query trực tiếp trả 0, khớp đối tác, orderId, requestId, amount và transId hợp lệ. Merchant Sandbox còn cho phép IPN đã xác thực bằng khóa riêng. Lưu bền vững `paid_at` và `trans_id` trước khi hoàn tất hóa đơn. |
| Ghi sổ | Transaction riêng kiểm tra đủ lượng giữ, giải giữ trong transaction, xuất hàng đủ điều kiện, tạo hóa đơn theo giá đã chốt và liên kết với giao dịch. Hàm đánh giá nhập hàng hiện hữu chạy cùng transaction. Rollback bảo toàn cả hàng giữ và bằng chứng đã trả để worker thử lại. |
| Thất bại hoặc hết hạn | Kết quả cuối đã đối chiếu, ví dụ 1005, mới giải giữ và cho tạo mã mới. Đóng cửa sổ, timeout, tải lại trang, mã kết quả chưa hiểu hoặc không tìm thấy đơn đều tiếp tục đối soát. |

Nguồn cho giới hạn số tiền, loại yêu cầu, dữ liệu QR và ý nghĩa mã kết quả. [Thanh toán thông thường](https://developers.momo.vn/v3/vi/docs/payment/api/wallet/onetime/) · [Danh sách resultCode](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/resultcode/)

### Schema và dữ liệu lịch sử

Migration `20261120010000_momo_checkout` thêm `sales.payment_method` cho phép NULL, bảng `momo_payments` và bảng `payment_reservations`. Các khóa duy nhất bảo vệ orderId, requestId, transId và saleId. Khóa ghép payment/lot bảo vệ dòng giữ hàng. Mỗi nhân viên chỉ mở một giao dịch MoMo đang chờ tại quầy. Những người khác có thể tiếp tục bán lượng hàng còn khả dụng.

Hóa đơn cũ và hóa đơn nhập lịch sử hiển thị **Chưa ghi nhận** cho phương thức chưa biết. Danh sách doanh thu tiếp tục sử dụng hóa đơn đã hoàn tất. Lịch sử hỗ trợ bộ lọc tiền mặt/MoMo, hiển thị phương thức, trạng thái và mã MoMo. Các khoản cần đối soát xuất hiện riêng ngay tại lịch sử trong phạm vi được phép.

Trên máy hiện tại, bản backup riêng ở `.local/backups/retailsense-2026-11-20T09-39-01-101Z.dump` đã qua kiểm tra danh mục bằng pg_restore. Migration được áp dụng thử trên `retailsense_test` trước khi áp dụng vào `retailsense`. Sau migration, truy vấn chỉ đọc đếm được 441 hóa đơn lịch sử, 0 hóa đơn bị gán phương thức và 0 giao dịch MoMo trong database vận hành. Bản sao đầy đủ có dữ liệu tài khoản, được lưu ngoài Git.

### API

| API | Ai sử dụng | Kết quả |
| --- | --- | --- |
| POST /sales | STAFF | Tiền mặt, giữ hợp đồng API và idempotency hiện có. |
| GET /sales, GET /sales/:id | Theo quyền lịch sử hiện có | Thêm paymentMethod và momoPayment.transId. Bộ lọc paymentMethod nhận CASH hoặc MOMO. |
| GET /payments/momo/register | STAFF | Trạng thái cấu hình và giao dịch đang mở của chính nhân viên tại cửa hàng. |
| POST /payments/momo | STAFF | Nhận items gồm productId/quantity, clientRequestId UUID, locationId và các trường kiểm tra giỏ hiện có. Trả trạng thái ban đầu. Cùng UUID và cùng giỏ cho cùng giao dịch. |
| GET /payments/momo/:id | STAFF chủ giao dịch, quản lý đúng cửa hàng, ADMIN | Trạng thái nội bộ, số tiền, dữ liệu QR khi đang chờ, saleId khi ghi sổ xong. |
| GET /payments/momo/review | Theo phạm vi như trên | Các giao dịch cần đối soát, tối đa 100 dòng cũ nhất mỗi lượt xem. Worker xử lý toàn bộ hàng chờ độc lập với giới hạn hiển thị. |
| POST /payments/momo/ipn | Máy chủ MoMo | Kiểm tra HMAC-SHA256 và đối chiếu dữ liệu. Public Sandbox báo worker kiểm tra đơn và trả HTTP 204. Merchant Sandbox có thể ghi nhận kết quả từ IPN hợp lệ. |

### IPN, Query và khôi phục

MoMo ký IPN bằng chuỗi trường theo thứ tự của API ví. Backend so sánh HMAC theo thời gian hằng và đối chiếu partnerCode, orderId, requestId, amount, orderInfo, extraData, orderType, resultCode và transId cho kết quả đã trả. Hợp đồng IPN yêu cầu HTTP 204 trong 15 giây. RetailSense tách việc ghi hóa đơn ra khỏi bước phản hồi này. [IPN](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/notification/) · [Tham số và chữ ký ví](https://developers.momo.vn/v3/vi/docs/payment/api/wallet/onetime/)

Worker trong NestJS kiểm tra PostgreSQL mỗi 3 giây, tối đa 8 giao dịch đến hạn mỗi lượt. Mỗi giao dịch được nhận xử lý bằng cập nhật có điều kiện trong database. Create/Query có timeout 32 giây. Query gửi HMAC, kiểm tra HTTPS tới host Sandbox cố định, rồi đối chiếu partnerCode, orderId, requestId của chính lần Query, amount và transId. Tài liệu Query công bố chữ ký trên **yêu cầu**. IPN luôn phải có chữ ký hợp lệ. Backend kiểm tra trường signature của Create response khi MoMo cung cấp. [Query](https://developers.momo.vn/v3/vi/docs/payment/api/payment-api/query/) · [Ví dụ Node.js của MoMo](https://github.com/momo-wallet/payment/blob/master/nodejs/MoMo.js)

Lịch kiểm tra được lưu trong database với khoảng cách 45 giây, tăng đến 5 phút. Trình duyệt đọc API nội bộ; đóng popup vẫn tiếp tục theo dõi, còn khi trình duyệt đóng hẳn worker tiếp tục chạy. Khi backend dừng, worker tiếp tục từ database khi khởi động lại. Khi Create mất phản hồi và Query cho biết chưa thấy đơn hoặc đơn đang chờ, worker có thể gửi lại đúng requestId, orderId, số tiền và URL ban đầu trong 24 giờ đầu. Không cấp ID mới cho lần truyền lại này. [Idempotency](https://developers.momo.vn/v3/vi/docs/payment/api/result-handling/idempotency/)

### Xử lý sự cố

| Hiện tượng | Cách xử lý |
| --- | --- |
| MoMo QR chưa sẵn sàng | Kiểm tra backend đang dùng tệp cấu hình Sandbox và đúng tên database. Khi chưa có credentials, dùng tiền mặt. |
| Có đơn nhưng thiếu dữ liệu QR | Giữ đơn ở trạng thái đối soát. Kiểm tra quyền Dynamic QR/`qrCodeUrl` và thông tin merchant với MoMo. Chờ kết quả cuối cho mã cũ trước khi tạo mã mới. |
| Tunnel đổi địa chỉ hoặc máy mất Internet | Khởi động lại kết nối và tunnel, cập nhật IPN và allowlist cho đơn mới, rồi khởi động lại backend Sandbox. Query dùng khóa merchant và orderId đã lưu để tìm kết quả đơn cũ. |
| Khách đã trả nhưng chưa thấy hóa đơn | Kiểm tra mục cần đối soát và đối chiếu orderId/transId trong M4B. Worker lưu bằng chứng và thử ghi sổ lại. Nếu toàn bộ hàng giữ đã được giải phóng sau một kết quả cuối mâu thuẫn, hoặc hàng không còn đủ điều kiện xuất, chuyển người quản lý kiểm tra hàng thực tế và liên hệ MoMo. Không thu lần hai. |
| Trạng thái chưa rõ, sai chữ ký/số tiền hoặc timeout | Kiểm tra bộ credentials, orderId, đúng môi trường và đường dẫn. Tiếp tục Query và đối chiếu trên M4B. Chỉ cung cấp mã đơn/mã giao dịch cho hỗ trợ, giữ bí mật Secret Key. |
| HTTPS tạm thời bị MoMo từ chối | Hỏi MoMo phê duyệt hostname tạm thời cho Sandbox hoặc dùng một endpoint HTTPS ổn định đã có sẵn, được chủ sở hữu cho phép, chỉ chuyển tiếp IPN. Khi chưa có phương án miễn phí được chấp thuận, IPN thật vẫn là blocker. |

### Chi phí và Production

Chi phí dịch vụ bổ sung của cấu hình localhost này là **0 VNĐ/tháng**. PostgreSQL, thư viện QR và Quick Tunnel không cần mua gói trong phương án trên. Quick Tunnel tạo hostname ngẫu nhiên, có giới hạn 200 request đồng thời và không cam kết uptime. Máy phải bật và có Internet để nhận IPN/Query. [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Bản này chỉ chấp nhận host và môi trường Sandbox. Để triển khai Production trong tương lai, hoàn tất UAT, xác minh doanh nghiệp/hợp đồng và quyền QR với MoMo, xác nhận biểu phí áp dụng, bố trí IPN HTTPS ổn định được duyệt, credentials và database Production riêng. Sau đó mới mở cấu hình Production trong backend, kiểm thử chữ ký, khả năng khôi phục và chuyển môi trường có kiểm soát. [Điều kiện Production](https://developers.momo.vn/v3/vi/docs/payment/onboarding/merchant-profile/)

## Kiểm thử

- Trong `backend`, chạy `npm.cmd run db:backup` trước migration và `npm.cmd run prisma:migrate:test` với TEST_DATABASE_URL riêng có hậu tố `_test`. Sau đó chạy `npm.cmd test`. Test mới dùng Nest thật, HMAC thật, PostgreSQL thật và chặn đường truyền ra MoMo bằng transport mô phỏng. Test proxy chỉ sử dụng hai cổng loopback tạm. Dùng `npm.cmd run lint` và `npm.cmd run typecheck` cho kiểm tra tĩnh.
- Trong `frontend`, chạy `npm.cmd run build`, `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd test`. Để kiểm tra POS cô lập trên Windows, đặt `$env:PLAYWRIGHT_PORT='3114'`, rồi chạy `npm.cmd run test:browser -- momo.spec.ts`. Browser test dùng mock API RetailSense và kiểm tra popup, khóa giỏ, VI/EN, tải lại, mã mới sau hết hạn, hóa đơn và giỏ trống.
- Khi được phép nghiệm thu trên POS bằng MoMo Test, ghi orderId, transId và số tiền, so sánh tồn và doanh thu trước/sau, kiểm tra lịch sử có đúng một hóa đơn. Đối chiếu biên nhận điện thoại với kết quả Query thật. Với merchant riêng, có thể đối chiếu thêm trong M4B. Đơn đang chờ chưa đóng góp doanh thu.

## Kết quả xác minh ngày 20/11/2026

| Kiểm tra | Kết quả |
| --- | --- |
| Build, lint và typecheck | Đạt ở cả backend và frontend. Prisma validate và kiểm tra tương thích snapshot demo cũng đạt. |
| Toàn bộ backend | 272/272 đạt trong lượt cuối trên `retailsense_test`. Log ở `.local/momo-backend-clean.log`. Một lượt trước bị timeout khi dọn fixture dự báo; fixture của lượt đó đã được dọn theo mã và chủ sở hữu trong database test trước khi chạy lại. |
| Unit test frontend | 17/17 đạt. |
| Playwright riêng cho thanh toán | 3/3 đạt. Bao gồm tiền mặt khi thiếu cấu hình, vòng đời QR và hóa đơn ở VI/EN, khôi phục sau reload, kiểm tra mã ở chiều rộng 390 px, lọc lịch sử và giữ nguyên phân loại hóa đơn cũ. |
| Playwright toàn giao diện | Lượt toàn bộ đạt 161/163. Hai ca VI/EN trong `replenishment-format.spec.ts` so khớp tuyệt đối payload điều chỉnh nhập hàng; màn hình đã gửi thêm `confirmLoss: false` từ phần thay đổi có sẵn trước nhiệm vụ. Log ở `.local/momo-browser-regression.log`. Ca lọc lịch sử thanh toán bổ sung sau lượt này đã đạt trong bộ 3 ca riêng. |
| Kết nối MoMo thực tế | 0 giao dịch. IPN, Create và Query trong kiểm thử dùng phản hồi mô phỏng. Listener IPN đã được kiểm tra trên loopback. QR do MoMo cấp, quét bằng ví Test và IPN qua tunnel công khai chờ credentials cùng quyền của merchant. |

## Tệp của thay đổi này

| Phạm vi | Tệp (tính từ gốc repository) |
| --- | --- |
| Database và tương thích demo hiện có | `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261120010000_momo_checkout/migration.sql`, `datasets/demo/functional-compatibility.json`, `scripts/demo-snapshot.cjs` |
| Kết nối và đối soát | `backend/src/payments/momo-config.ts`, `momo-gateway.ts`, `momo.service.ts`, `momo.controller.ts` trong cùng thư mục, `backend/src/config/environment.ts`, `backend/.env.example` |
| Bán hàng và kho | `backend/src/sales/checkout.ts`, `backend/src/sales/sales.service.ts`, `backend/src/sales/sales.module.ts`, `backend/src/inventory/consume-stock.ts`, `backend/src/inventory/inventory.service.ts` |
| POS, hóa đơn, lịch sử, VI/EN | `frontend/src/components/sale-form.tsx`, `momo-checkout.tsx`, `sale-detail.tsx`, `sales-page.tsx`, `operation-list.tsx` trong cùng thư mục, `frontend/src/lib/operations.ts`, `frontend/src/i18n/payments.ts`, `frontend/src/i18n/messages/errors.ts`, `frontend/package.json`, `frontend/package-lock.json` |
| Tunnel, tài liệu | `scripts/momo-ipn-proxy.cjs`, `.gitignore`, `docs/MOMO_PAYMENT_INTEGRATION.md`; cấu hình riêng ngoài Git trên máy này là `backend/.env.momo-sandbox` |
| Kiểm thử | `backend/test/momo.integration.test.cjs`, `backend/test/momo-proxy.test.cjs`, `backend/test/catalog-fixture.cjs`, `backend/test/inventory.integration.test.cjs`, `frontend/tests/browser/momo.spec.ts`, `frontend/tests/browser/fixtures.ts` |
