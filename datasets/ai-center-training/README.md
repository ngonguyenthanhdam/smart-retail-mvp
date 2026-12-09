# Bộ CSV huấn luyện cho Trung tâm AI

Dữ liệu **mô phỏng** (cột `source = SYNTHETIC`), được dựng theo đúng danh mục đang có trong hệ thống: mã cửa hàng `CH001`–`CH003`, SKU `SP000001`–`SP000040`, đúng đơn vị cơ sở của từng sản phẩm và đúng các cặp cửa hàng × sản phẩm đã gán. Vì vậy chọn được chế độ **Dữ liệu trong hệ thống**, và biểu đồ kết quả hiển thị tên sản phẩm thật. Nhãn mô phỏng giữ dataset này ngoài bước kích hoạt model vận hành; dữ liệu nghiệp vụ trong PostgreSQL không bị ghi hay thay đổi.

File UTF-8 có BOM, dấu phẩy phân cách, ngày `YYYY-MM-DD`, dấu chấm thập phân. Tên cột đúng chuẩn nên không cần sửa ánh xạ. Đã chạy qua hàm kiểm tra CSV của backend: 12/12 file **VALID, 0 lỗi**.

## Chọn bộ nào

| Thư mục | Ai dùng | Dòng bán/ngày | Cửa hàng | Sản phẩm | Chuỗi |
| --- | --- | ---: | ---: | ---: | ---: |
| `admin-3-cua-hang/` | ADMIN | 40.896 | 3 | 40 | 96 |
| `manager-CH001/` | Quản lý RetailSense Quận 1 | 14.484 | 1 | 34 | 34 |
| `manager-CH002/` | Quản lý RetailSense Quận 7 | 13.632 | 1 | 32 | 32 |
| `manager-CH003/` | Quản lý RetailSense Thủ Đức | 12.780 | 1 | 30 | 30 |

Mỗi thư mục có 3 file, chọn **cả 3 cùng lúc**:

- `01-sales-history.csv`: lượng bán mỗi ngày theo cửa hàng × sản phẩm, đơn vị cơ sở.
- `02-product-catalog.csv`: danh mục sản phẩm của bộ đó.
- `03-opening-inventory.csv`: tồn đầu kỳ ngày 01/10/2025, có mã lô (chỉ để đối chiếu).

Mọi chuỗi đủ **426 ngày liên tục, 01/10/2025 → 30/11/2026**, không có ngày bị bỏ trống. Chạy được cả **Thử nghiệm · 30 ngày** và chế độ **124 ngày** (cần tối thiểu 308 ngày).

Quản lý cửa hàng chỉ dùng được bộ của cửa hàng mình: bộ của cửa hàng khác sẽ bị từ chối vì ngoài phạm vi.

## Các bước upload

1. Mở [Trung tâm AI](http://localhost:3000/ai-center). Nếu tab **Dữ liệu huấn luyện** đang ẩn, bấm liên tục 10 lần vào tab **Trợ lý kinh doanh** để hiện (bấm 10 lần nữa để ẩn).
2. Vào **Dữ liệu huấn luyện** → **Nhập CSV**. Đặt tên, ví dụ `RetailSense 3 cửa hàng · 10/2025–11/2026`; nguồn **Tải lên nhiều tệp CSV**.
3. Ở câu hỏi mã cửa hàng/sản phẩm, chọn **Dữ liệu trong hệ thống**, tích **Dữ liệu mẫu hoặc mô phỏng**, rồi bấm **Tạo bộ dữ liệu**. ADMIN có thể giữ phạm vi **Tất cả cửa hàng được phép**.
4. Bấm **Chọn một hoặc nhiều tệp CSV**, giữ Ctrl chọn cả 3 file trong thư mục đã chọn.
5. Chờ kiểm tra xong. Với bộ ADMIN, kết quả mong đợi: 40.896 dòng bán, 3 cửa hàng, 40 sản phẩm, 96 chuỗi, 0 ngày chưa biết, 1.032 ngày bán bằng 0, 0 lỗi. Bấm **Xác nhận sử dụng dữ liệu**.
6. Trong **Huấn luyện & kết quả**, chọn chế độ đánh giá rồi **Bắt đầu huấn luyện**.

Số ngày bán bằng 0 theo từng bộ: CH001 517, CH002 280, CH003 235. Phần lớn là các mặt hàng bán chậm (tôm thẻ, bột giặt, bánh quy bơ), những ngày mùng 1–2 Tết, và vài đợt hết hàng 2–3 ngày của hàng tươi.

Nếu lỡ chọn **Dữ liệu ngoài hệ thống**, file vẫn hợp lệ, chỉ là mã được giữ nguyên thay vì liên kết với cửa hàng/sản phẩm trong hệ thống.

## Mẫu hình có trong dữ liệu

Dữ liệu có cấu trúc để phần phân tích và mô hình có cái để học:

- **Tính cách cửa hàng.** Quận 1 (văn phòng, khách du lịch): đồ uống, bánh mì, mì cao ngày thường, giảm mạnh Chủ nhật. Quận 7 (khu gia đình): thịt, rau, hàng gia dụng tăng mạnh cuối tuần. Thủ Đức (sinh viên): mì ăn liền, đồ uống, đồ ăn vặt nhiều; giảm khoảng 20% vào tháng 6–8 khi sinh viên nghỉ hè.
- **Tết Bính Ngọ (mùng 1 = 17/02/2026).** Hai tuần trước Tết, quà biếu (gạo ST25, cà phê, bánh quy bơ) tăng tới khoảng 2,6 lần; trái cây, dầu ăn, đồ uống cũng tăng. 30 Tết đóng cửa sớm; mùng 1–3 bán rất ít rồi phục hồi dần.
- **Mùa vụ.** Đồ uống cao điểm mùa nóng tháng 3–5. Trái cây và đồ đông lạnh tăng dịp cuối năm. Lễ 30/4–1/5, 2/9, Tết Dương lịch: Quận 7 đông hơn, Quận 1 và Thủ Đức vắng hơn.
- **Chu kỳ lương.** Ngày 1–5 hằng tháng mua nhiều hơn, cuối tháng giảm nhẹ.
- **Khuyến mãi toàn chuỗi.** Mỗi sản phẩm có 2–4 đợt khuyến mãi 7 ngày, lượng bán tăng khoảng 45%.
- **Tăng trưởng.** Quận 1 +5%/năm, Quận 7 +8%/năm, Thủ Đức +14%/năm.
- **Nhiễu thực tế.** Biến động ngẫu nhiên theo ngày, có yếu tố chung theo cửa hàng (thời tiết, lượng khách), nên các sản phẩm trong cùng cửa hàng tương quan với nhau. Hàng cân ký (KG) có 2 chữ số thập phân.

## Tạo lại

Dữ liệu được sinh có định với seed cố định:

```
python scripts/generate-ai-training-dataset.py
```

Nếu danh mục cửa hàng/sản phẩm hoặc việc gán sản phẩm cho cửa hàng thay đổi, cập nhật `PRODUCTS` / `ASSIGNED` trong script rồi chạy lại.

Kết quả huấn luyện trên dữ liệu này chỉ chứng minh pipeline chạy đúng: **Synthetic/demo backtest — not evidence of real-world forecasting accuracy.**
