# 05 – Final System Acceptance

**RetailSense – Smart Retail MVP · 05/12/2026 (cập nhật tối 05/12 sau khi sửa theo quyết định của bạn)**

## 1. Kết luận

**ĐẠT CÓ ĐIỀU KIỆN – không còn lỗi mở; chỉ còn các hạng mục cần môi trường thật của bạn (mục 5).**

- Toàn bộ chức năng hiện có đã được rà soát và có trạng thái kiểm thử: 30 nhóm chức năng, 119 endpoint, 28 trang.
- Toàn bộ quy trình nghiệp vụ chính chạy đúng trên dữ liệu thật của môi trường QA:
  - bán tiền mặt;
  - ZaloPay Sandbox (qua mock cổng);
  - nhập hàng;
  - đơn khách nhận tại cửa hàng và giao tận nơi;
  - đề xuất nhập hàng;
  - chi phí;
  - Dashboard.
- Không có lỗi P0/P1.
- Kết quả kiểm thử (hồi quy cuối trên môi trường QA khôi phục mới, sau tất cả bản sửa):
  - 417 test case QA: **417 PASS, 0 FAIL** (gồm FIX-UI-01…15 kiểm thử lại giao diện của các bản sửa);
  - bộ test tự động: 389 test backend (374 cũ + 15 mới), 32 unit frontend, 187 test trình duyệt – tất cả xanh; lint/typecheck/build FE + BE đạt; 43 pytest (kết quả lần chạy trước – không có thay đổi nào trong ML service);
  - responsive: 205 lượt tải, 0 tràn ngang, 0 lỗi 5xx.
- Đã sửa thêm theo quyết định của bạn:
  - BUG-SEC-01: sai mật khẩu 5 lần → cảnh báo + khóa tên tài khoản đó 5 phút; tài khoản khác không bị ảnh hưởng;
  - BUG-SEC-02: đăng xuất thu hồi token; đổi/đặt lại mật khẩu làm mọi phiên cũ hết hiệu lực (không đổi schema);
  - BUG-PAY-01: quản lý/admin “Hủy và trả hàng” giao dịch POS cần đối soát, bắt buộc lý do;
  - OBS-07 (ưu tiên), OBS-02, 03, 04, 05, 08, 09, 11.
- `Start-SmartRetail.bat` đã chạy thành công trên máy bạn (chiều 05/12).
- Lý do vẫn là “có điều kiện”: còn 5 hạng mục BLOCKED cần môi trường thật của bạn (quét QR ZaloPay Sandbox, Gemini thật cho Admin AI và Customer AI, giao diện trên instance của bạn, Prisma CLI).

## 2. Tiêu chí nghiệm thu (mục XXV)

| Tiêu chí | Kết quả | Bằng chứng |
|---|---|---|
| Toàn bộ chức năng có trạng thái kiểm thử rõ ràng | ✅ | `02-…matrix.md` (F-01…F-30), `03-…results.md` |
| Quy trình nghiệp vụ chính hoạt động đúng | ✅ | Mục 3 (WF01–WF11) |
| ADMIN đúng quyền | ✅ | RBAC-01…35, ORD-16/17, quét UI |
| STORE_MANAGER đúng phạm vi | ✅ | SCOPE-01…16, DASH-08, PROMO-*, REPL-02 |
| STAFF đúng quyền | ✅ | RBAC, SCOPE-14/15, ZP-12, UI-03 |
| CUSTOMER đúng quyền | ✅ | ORD-12…15, REG-02/10, CAI-03…06, HIS-02 |
| Không có lỗi P0 chưa xử lý | ✅ | Không phát hiện P0 |
| Không có lỗi P1 chưa xử lý | ✅ | Không phát hiện P1 |
| Không có lỗi hồi quy nghiêm trọng | ✅ | Hồi quy trên môi trường khôi phục mới + toàn bộ bộ test có sẵn |
| Không sai lệch tồn kho | ✅ | INV-02 (nhập − bán = tồn), DB-01/05, PUR-08/12/13, POS-04/18, ZP-06, ORD-22/40 |
| Không ghi nhận doanh thu hai lần | ✅ | DASH-01/02/06/07, ZP-07, ORD-22/35, BIZ-01 |
| Không tạo hóa đơn trùng | ✅ | POS-02, ZP-08, ORD-22, DB-02/07/08, REC-05 |
| Không truy cập dữ liệu trái phép | ✅ | Toàn bộ test IDOR/scope PASS; khóa đăng nhập (SEC-09) và thu hồi phiên (AUTH-13, PWD-05) đã sửa |
| Không mất dữ liệu | ✅ | LOC-08/09, USR-08/09, EXP-03, PROD-15/16 (xóa mềm giữ lịch sử) |
| Thanh toán tiền mặt hoạt động | ✅ | POS-01…19, UI-04…06, ORD-21/22/25 |
| ZaloPay Sandbox kiểm thử với bằng chứng phù hợp | ⚠️ Một phần | Toàn bộ trạng thái được kiểm thử bằng mock cổng chỉ dùng cho test: tạo QR, chờ, trả tiền, sai số tiền, thất bại, hủy, hết hạn, trả sát hạn, lỗi mạng, restart. **Chưa quét QR thật** (BLOCKED – LIVE-01) |
| AI Admin hoạt động | ⚠️ BLOCKED | Chỉ kiểm thử được xử lý lỗi provider (AI-01/02) và các test Gemini giả lập có sẵn. Chưa đánh giá câu trả lời Gemini thật (LIVE-02) |
| AI Customer hoạt động theo phạm vi đã triển khai | ✅ (nhánh backend) / ⚠️ (nhánh Gemini) | CAI-01…09; đã sửa BUG-AI-01 |
| Forecasting hoạt động | ✅ | FC-01…05, ML-01…09, REC-01/02 |
| Đề xuất nhập hàng đúng quy tắc | ✅ | MON-01…09 (đủ 7 ca của prompt + bán > nhập + không nhập), THR-01…07 (đủ 6 ca), REPL-01…05, BIZ-05 |
| Đặt hàng và giao hàng hoạt động | ✅ | ORD-01…41, WF07-01/02, UI-20…27 |
| Website sử dụng được trên điện thoại | ✅ (sau sửa BUG-UI-01) | 205 lượt tải ở 8 kích thước, 0 tràn ngang; checkout 360–768 px đã hết bị che |
| Build và test kỹ thuật bắt buộc đạt | ✅ (*) | lint/typecheck/build FE+BE, 389 + 32 + 187 + 43 test xanh. (*) `prisma validate/migrate` không chạy được trong môi trường QA (LIVE-06) |

## 3. End-to-end workflows

| Workflow | Kết quả | Test |
|---|---|---|
| WF01 Tạo sản phẩm → phân bổ → phiếu nhập → nhận hàng → bán → hóa đơn → tồn → Dashboard | ✅ | PROD-09/10, PUR-01…08, POS-01…04, DASH-01 |
| WF02 Bán tiền mặt | ✅ | POS-01…04, DASH-01, HIS-01, UI-04…06/09 |
| WF03 Bán ZaloPay (chống trùng, chống doanh thu đôi) | ✅ (mock) | ZP-01…08, BIZ-01, UI-07/08, REC-05 |
| WF04 ZaloPay thất bại / hết hạn / hủy | ✅ (mock) | ZP-09…15, BIZ-01 (thất bại không tính) |
| WF05 Khách nhận tại cửa hàng | ✅ | ORD-01…23, UI-20…27 |
| WF06 Giao hàng, trả tiền khi nhận (kể cả giao thất bại rồi giao lại) | ✅ | ORD-24/25 |
| WF07 Giao hàng, ZaloPay (tách trạng thái thanh toán và trạng thái đơn) | ✅ (mock) | WF07-01/02, ORD-29…37 |
| WF08 Tồn thấp → đề xuất → duyệt → phiếu nhập → nhận → cập nhật | ✅ | REPL-01…05 |
| WF09 Chi phí → Dashboard (tạo/sửa/hủy) | ✅ | EXP-01…03 |
| WF10 Xóa dữ liệu có lịch sử | ✅ | LOC-08/09, USR-08/09, PROD-15/16, PUR-10/11 |
| WF11 Nhiều cửa hàng (tồn, giá, doanh thu, đề xuất, đơn) | ✅ | SP-01, SHOP-02, PROMO-03, BIZ-03…05, SCOPE-*, ORD-15 |

Ví dụ trong prompt: 15.000 tiền mặt + 7.500 ZaloPay + 7.500 ZaloPay. Kết quả: Dashboard tăng đúng **30.000 VND**, 3 hóa đơn; giao dịch ví thất bại không được tính (BIZ-01). Giá vốn +20.000, lãi gộp +10.000 (BIZ-02).

## 4. Đối chiếu nghiệp vụ (mục 24.4)

| Hạng mục | Kết quả |
|---|---|
| Doanh thu | KPI API = SQL = tổng biểu đồ = tổng so sánh cửa hàng (956.409.850 VND, giai đoạn 29/06–16/10/2026); chỉ hóa đơn COMPLETED hợp lệ, ví chỉ tính khi PAID đã xác minh |
| Giá vốn / Lãi gộp / Lợi nhuận | Lãi gộp = doanh thu − giá vốn; lợi nhuận vận hành = lãi gộp − chi phí; lọc theo phương thức thanh toán thì ẩn lợi nhuận vận hành (đúng thiết kế); lợi nhuận âm được chấp nhận (test có sẵn) |
| Chi phí | Tạo/sửa/hủy phản ánh đúng; hủy giữ bản ghi; không còn chức năng Archive |
| Tồn kho | Nhập (đã trừ đảo) − bán = tồn cho mọi cặp cửa hàng/sản phẩm QA; không tồn âm; giữ hàng không vượt lô; giữ hàng không trừ tồn thực tế |
| Thanh toán | Không tạo hóa đơn khi chưa xác minh; sai số tiền → REVIEW_REQUIRED, quản lý/admin đóng bằng “Hủy và trả hàng” (hàng về kho, lưu lý do, giữ bằng chứng tiền đã nhận); lỗi mạng giữ nguyên trạng thái; trả sát hạn vẫn ghi nhận |
| Hóa đơn | 1 hóa đơn / checkout / đơn; tổng = Σ dòng − giảm giá |
| Đơn khách | Giá do server tính; đổi giá → khách phải xác nhận lại; thanh toán ≠ giao hàng; đã trả tiền mà hủy → REFUND_REQUIRED |
| Đề xuất nhập | Đúng hai công thức đã chốt, kết hợp bằng max, trừ hàng đang về một lần, duyệt song song chỉ tạo một phiếu |
| Forecasting | ML trả đủ ngày, không âm, validation chặt; ML tắt → lần chạy FAILED kèm mã lỗi, không treo |
| AI | Customer AI không lộ doanh thu/giá vốn/nhân sự/đơn người khác, kể cả khi bị prompt injection; giỏ hàng luôn ≤ ngân sách. Admin AI với Gemini thật: chưa kiểm thử được |

## 5. Blockers – việc bạn cần làm (tối thiểu)

| # | Hạng mục | Đã kiểm thử được | Thao tác của bạn |
|---|---|---|---|
| 1 | Quét QR ZaloPay Sandbox thật (POS và đơn khách) | Toàn bộ state machine bằng mock | Chạy `Start-SmartRetail-Sandbox.bat` → đăng nhập STAFF → bán 1 sản phẩm bằng ZaloPay → quét bằng app ZaloPay Sandbox (Android). Kiểm tra: popup chuyển sang hóa đơn HD…, Dashboard +đúng số tiền, sổ giao dịch có `transId` |
| 2 | Gemini thật – Admin AI và Customer AI câu hỏi tự do | Xử lý lỗi, mock, nhánh backend | Hỏi 9 câu mục 12.2 trong Trung tâm AI và so với Dashboard, hoặc để mình làm khi đã có cách 3 |
| 3 | Giao diện trên instance của bạn | Launcher chạy được (backend `/health` ok); trạng thái lỗi kết nối hiển thị đúng | Trình duyệt tích hợp của Claude chặn request từ cổng 3000 sang 3001. Chọn một trong hai: **(a)** mở Chrome và đăng nhập extension Claude in Chrome (cùng tài khoản claude.ai) – mình kiểm tra trực tiếp `localhost:3000`; **(b)** tự chạy `Start-SmartRetail-Demo.bat` (bản build dùng chung một nguồn ở cổng 3100, database Sandbox, chỉ máy local) – trình duyệt tích hợp dùng được bản này |
| 4 | Prisma CLI | Clean install Linux, 389 test trên schema migration (không có migration mới) | Chạy `npm run prisma:validate` và `npm test` trong `backend/` (cần `TEST_DATABASE_URL`) trên máy bạn |

## 6. Khuyến nghị trước khi demo/bảo vệ

1. Build lại và khởi động lại backend + frontend (hoặc chạy lại `Start-SmartRetail.bat`) để áp dụng các bản sửa. Mọi người dùng sẽ phải đăng nhập lại một lần.
2. Chạy `npm run catalog:categories -- --apply` (dry-run trước) trong `backend/` nếu DB chính còn nhóm `FC-GOODS`, để Trợ lý mua sắm gợi ý giỏ hàng và sản phẩm thay thế đúng loại (OBS-08).
3. Khóa đăng nhập và danh sách token đã đăng xuất nằm trong bộ nhớ của một tiến trình backend: khởi động lại backend sẽ mở khóa. Nếu sau này chạy nhiều instance, nên chuyển sang lưu chung (Redis/DB).
4. Giao dịch đã đóng bằng “Hủy và trả hàng” mà ZaloPay đã thu tiền: hoàn tiền cho khách ngoài hệ thống (ZaloPay Merchant).
5. `.gitignore` đã cho Git theo dõi `docs/testing/`; mình không commit/push – bạn tự commit khi muốn nộp.
