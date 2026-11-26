# Nhập CSV vào RetailSense

## Chuẩn bị và thứ tự nhập

Dùng một tệp cho mỗi loại dữ liệu. Các mẫu bên dưới chỉ chứa tiêu đề. Có thể tải cùng bộ cột ở **Nhập dữ liệu → chọn loại → Mẫu CSV**. Mỗi mã phân biệt chữ hoa và chữ thường. Giữ số 0 đầu SKU, mã vạch và mã chứng từ bằng cách định dạng cột dưới dạng văn bản trong bảng tính.

| Thứ tự | Mẫu | Cột bắt buộc | Khóa và điều kiện |
| --- | --- | --- | --- |
| 1 | [Cửa hàng](csv-templates/stores.csv) | `store_code, name` | Mã cửa hàng duy nhất. Cửa hàng mới có loại STORE. Mã đã thuộc kho trung tâm hoặc cửa hàng đã lưu trữ bị chặn. |
| 2 | [Sản phẩm](csv-templates/products.csv) | `sku, name, base_unit_code, purchase_unit_code` | Tạo đơn vị trong trang Đơn vị tính trước. SKU và mã vạch phải duy nhất. Hai đơn vị khác nhau cần hệ số quy đổi rõ ràng. |
| 3 | [Sản phẩm theo cửa hàng](csv-templates/store_products.csv) | `store_code, product_sku, selling_price` | Một cặp cửa hàng và SKU trên mỗi dòng. Cả hai phải hoạt động. Giá bán dương. |
| 4 | [Tồn kho đầu kỳ](csv-templates/opening_inventory.csv) | `store_code, product_sku, lot_number, quantity_on_hand, unit_cost, received_date` | Một dòng cho mỗi lô. Chỉ nhận cặp cửa hàng và sản phẩm chưa từng có lô, kể cả lô số dư bằng 0. |
| 5 | [Lịch sử bán hàng](csv-templates/historical_sales.csv) | `sale_reference, store_code, sale_date, product_sku, quantity, unit_price, cost_of_goods_sold` | Hệ thống dùng mã hóa đơn duy nhất toàn hệ thống. Nhiều dòng cùng mã thuộc cùng hóa đơn. |
| 6 | [Phiếu nhập hàng](csv-templates/purchase_orders.csv) | `purchase_reference, location_code, ordered_at, status, product_sku, purchase_quantity, unit_cost` | Mã phiếu duy nhất toàn hệ thống. Chọn **lịch sử** hoặc **tạo phiếu nháp hôm nay** trước khi kiểm tra. |
| 7 | [Chi phí](csv-templates/costs.csv) | `expense_type, amount, expense_date` | Nên cung cấp `expense_reference` duy nhất toàn hệ thống. Quản lý phải điền `location_code` của cửa hàng phụ trách. |

Nhập và xác nhận từng loại phụ thuộc theo thứ tự trên. Khi chọn nhiều tệp cùng lúc, hệ thống kiểm tra từng tệp với dữ liệu đã có tại thời điểm kiểm tra. Bấm **Kiểm tra lại** sau khi bổ sung bản ghi mà tệp cần tham chiếu.

## Từ xem trước đến xác nhận

1. Chọn loại dữ liệu rồi chọn tệp. Với tiêu đề tùy chỉnh, bấm **Xem dữ liệu và ghép cột**. Kiểm tra số dòng và năm dòng mẫu trước khi ghép. Ghép mỗi trường đích một lần. Dấu sao thể hiện trường bắt buộc. Chọn **Bỏ qua cột** cho từng cột thừa.
2. Với danh mục, chọn cách xử lý mã đã tồn tại. Với phiếu nhập, kiểm tra chế độ lịch sử hoặc phiếu nháp. Tùy chọn tự nhận diện dùng tiêu đề chuẩn, chế độ chỉ tạo mới và chế độ lịch sử.
3. Bấm **Kiểm tra và xem trước**. Hệ thống đọc toàn bộ tệp và chỉ lưu lần kiểm tra vào lịch sử. Đối chiếu số dòng lỗi, trùng, xung đột, số bản ghi dự kiến và tối đa 20 dòng đã ánh xạ. Tải báo cáo lỗi để sửa theo số dòng trong tệp.
4. **Nhập các dòng hợp lệ** là bước xác nhận ghi dữ liệu. Các số tạo mới/cập nhật đếm bản ghi nghiệp vụ, ví dụ một hóa đơn có ba dòng được tính là một hóa đơn mới. Dòng bỏ qua không tính vào số dòng đã ghi.
5. Nếu yêu cầu bị ngắt, mở lịch sử trước khi thử lại. Bản xem trước tồn tại 30 phút trong bộ nhớ máy chủ. Khi hết hạn hoặc máy chủ khởi động lại, tải lại tệp. Khi dữ liệu thay đổi sau bước xem trước, kiểm tra lại để lấy kết quả và mã xác nhận mới.

## Định dạng và đơn vị

- CSV UTF-8 có hoặc không có BOM. Dùng một dấu phân cách cho tiêu đề và toàn bộ tệp, gồm dấu phẩy, chấm phẩy hoặc tab. Dùng ngoặc kép cho ô chứa dấu phân cách hoặc xuống dòng. XLSX hỗ trợ một trang tính và giá trị trực tiếp.
- Mỗi tệp tối đa 2 MiB, 1.000 dòng dữ liệu và 20 cột. Mỗi chứng từ tối đa 100 dòng. Chia tệp ở ranh giới chứng từ và giữ toàn bộ lô của cùng một số dư đầu kỳ trong một tệp. Có thể chọn tối đa 20 tệp.
- Tiền dùng dấu chấm thập phân, tối đa hai chữ số. Số lượng và hệ số quy đổi có tối đa bốn chữ số thập phân. Bỏ ký hiệu tiền tệ và dấu phân nhóm hàng nghìn. Dùng `true` hoặc `false` cho cột trạng thái.
- Ngày dùng `YYYY-MM-DD`. Thời điểm giao dịch chấp nhận ISO 8601 có múi giờ. Ngày không kèm giờ của chứng từ được hiểu là đầu ngày tại Việt Nam. Dữ liệu lịch sử phải có ngày đã qua hoặc thời điểm đã xảy ra.
- Dùng đúng **mã** đơn vị đang lưu trong hệ thống. Ví dụ đơn vị hiển thị là “hộp”, cần tra mã tại trang Đơn vị tính. Đơn vị chỉ cho phép số nguyên sẽ từ chối số lẻ. `unit_code` của tồn đầu kỳ, nếu cung cấp, phải trùng đơn vị cơ sở.
- Không yêu cầu nhóm hàng. Tệp sản phẩm cũ có `category_code` chỉ được dùng mã có sẵn. Giá bán và giá vốn tham khảo của sản phẩm mới có thể để trống. Sản phẩm mới chỉ được phân phối qua cấu hình tương ứng. Khi tạo cửa hàng, cấu hình “tất cả cửa hàng” hiện có vẫn áp dụng.

## Dữ liệu trùng và xung đột

**Chỉ thêm mới** báo lỗi nếu khóa đã tồn tại. **Bỏ qua** giữ bản ghi hiện có. **Cập nhật** dùng cho cửa hàng, sản phẩm và sản phẩm theo cửa hàng, sau khi xác nhận. Ô tùy chọn bỏ trống giữ giá trị đang có. Cập nhật sản phẩm bằng CSV không chuyển đơn vị, hệ số, cơ chế theo dõi hạn hoặc trạng thái của sản phẩm đã có. Sử dụng màn hình nghiệp vụ khi cần xác nhận giá bán dưới giá vốn hoặc ngừng bán khi còn tồn. Mã trùng trong cùng một tệp danh mục cần được xử lý tại nguồn.

Hóa đơn và phiếu nhập trùng mã bị từ chối, kể cả khi đổi tên tệp hoặc sửa số tiền. Nếu phần mềm nguồn đánh số riêng theo cửa hàng, chuẩn bị mã tích hợp ổn định, duy nhất và giữ bảng đối chiếu của doanh nghiệp. Chi phí trùng tham chiếu bị từ chối. Khi thiếu tham chiếu, hệ thống đối chiếu cửa hàng, loại, ngày, số tiền và ghi chú. Các khoản giống nhau cần có mã phân biệt đáng tin cậy. Các khoản cũ chưa có mã có thể cần đối chiếu thủ công. Mã băm của nội dung tệp bổ sung một lớp chống nhập lại.

## Lịch sử, tồn đầu kỳ và nghiệp vụ hiện tại

**Lịch sử bán hàng.** Lặp lại cùng cửa hàng, ngày giờ, phương thức thanh toán và chiết khấu hóa đơn trên các dòng. Chiết khấu chỉ trừ một lần. `cost_of_goods_sold` là tổng giá vốn lịch sử **cả dòng**. `total_amount` nếu có là tổng cuối hóa đơn và phải khớp phép tính. Chỉ điền `CASH` hoặc `MOMO` khi chứng từ nguồn đã được đối soát. Để trống nếu chưa biết. Giá vốn thiếu khiến cả hóa đơn bị từ chối. Import không liên hệ MoMo, tạo mã thanh toán hoặc trừ tồn. Bán hàng hiện tại cần nhân viên thực hiện ở quầy để kiểm tra giá, thanh toán và xuất đúng lô.

**Lịch sử nhập hàng.** Chỉ nhận `RECEIVED` hoặc `CANCELLED`. Phiếu đã nhận cần `received_at` và `base_quantity` thực tế theo từng dòng. `unit_cost` là giá trên đơn vị nhập. Phiếu hủy phải để trống thời điểm nhận. Cả hai trạng thái giữ nguyên tồn kho. Một dòng lỗi làm cả chứng từ bị từ chối.

**Phiếu nhập hiện tại.** Chọn loại Phiếu nhập hàng và chế độ **Tạo phiếu nháp hôm nay**. Các dòng phải mang trạng thái `DRAFT`, cùng mã phiếu, cửa hàng và thời điểm đặt trong ngày hiện tại. Để trống thời điểm nhận. Luồng tạo nháp sử dụng đơn vị, hệ số và quy tắc giá vốn hiện hành. Nếu cung cấp số lượng cơ sở thì số này phải khớp phép quy đổi. Sau khi xác nhận CSV, tìm mã phiếu ở trang Nhập hàng. Chỉ thao tác nhận phiếu mới tạo lô và tăng tồn.

**Tồn đầu kỳ.** Dùng số dư thực tế theo lô tại mốc chuyển hệ thống. Ghi ngày nhận gốc, giá vốn trên đơn vị cơ sở và thời điểm chốt số dư thực tế vào `balance_at` (ISO có múi giờ). Các lô của cùng cặp phải có chung mốc chốt. Hệ thống chặn chứng từ lịch sử sau mốc này, đồng thời chặn nhập số dư cũ hơn chứng từ đã ghi nhận. Với tệp cũ thiếu hẳn cột `balance_at`, chỉ xác nhận khi số dư đã được đối chiếu tại thời điểm tải tệp. Nếu nguồn là số dư quá khứ, thêm cột và cung cấp mốc thực tế. Sản phẩm theo dõi hạn cần có ngày hết hạn hợp lệ. Lô hết hạn vẫn là tồn vật lý và bị loại khỏi lượng có thể bán. Lỗi một lô chặn toàn bộ số dư của cặp cửa hàng và SKU trong tệp. Nếu đã có lô hoặc chưa xác định được số dư tại mốc chuyển đổi, dừng và đối chiếu. CSV không hỗ trợ điều chỉnh kiểm kê đè lên số dư hiện có.

**Chi phí.** Các loại được nhận gồm `RENT, SALARY, ELECTRICITY, WATER, TRANSPORT, MARKETING, OTHER`. Chỉ quản trị viên có thể để trống địa điểm cho chi phí toàn hệ thống. Quản lý chỉ thấy các lần nhập chi phí của mình trong phạm vi cửa hàng đang phụ trách. Nhân viên bán hàng không có quyền nhập CSV.

## Kiểm tra kết quả

Đối chiếu mã cửa hàng, SKU, giá và phân phối trên các trang quản lý. Kiểm tra từng lô ở Tồn kho, tổng hóa đơn ở Lịch sử bán hàng, trạng thái phiếu ở Nhập hàng và số tiền ở Chi phí. Chọn đúng cửa hàng và khoảng ngày trên Dashboard. Forecasting tiếp tục áp dụng điều kiện hiện có về lịch sử và độ phủ. Thao tác nhập CSV không tự xác nhận độ phủ, huấn luyện mô hình hoặc điền doanh số cho ngày thiếu dữ liệu.

**Nhập một phần** nghĩa là chỉ các đơn vị nghiệp vụ hợp lệ được ghi. Dùng báo cáo lỗi để tạo tệp đã sửa gồm các dòng bị từ chối, kèm đủ mọi dòng của chứng từ hoặc cặp số dư liên quan. Khi transaction gặp lỗi lúc ghi, toàn bộ thay đổi nghiệp vụ trong tệp được hoàn tác. Hệ thống không hỗ trợ nhập mật khẩu, thông tin xác thực thanh toán, bán hàng trực tiếp từ CSV hoặc ghi đè giao dịch hoàn tất.
