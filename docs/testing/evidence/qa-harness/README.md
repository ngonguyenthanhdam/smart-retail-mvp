# QA harness (05/12/2026)

Script kiểm thử dùng cho môi trường QA tách biệt. **Không chạy trên database chính** (script tạo tài khoản, đơn, phiếu nhập, giao dịch thử).

1. Tạo PostgreSQL riêng và hai database `retailsense_qa`, `retailsense_qa_test`; chạy `apply-migrations.sh <db>` (hoặc `prisma migrate deploy` nếu máy tải được Prisma engine).
2. `backend/.env` của bản sao: `DATABASE_URL`/`TEST_DATABASE_URL` trỏ vào hai database trên, `JWT_SECRET` riêng, `INITIAL_ADMIN_*` (username `qa.admin`), `ZALOPAY_SANDBOX_DATABASE=retailsense_qa`.
3. Khôi phục snapshot demo vào `retailsense_qa`, build backend, chạy backend với mock ZaloPay: `node --require ./zalopay-mock.cjs dist/src/main.js` (mock chỉ dùng cho test, ghi log vào `~/qa/zp-calls.log`; trạng thái giả lập đọc từ `~/qa/zp-state.json`).
4. Đặt biến môi trường `QA_ADMIN_PASSWORD`, `QA_PASSWORD`, `JWT_SECRET` (giống `.env` QA), rồi chạy lần lượt `00-setup.cjs` … `08-reconcile.cjs` (`QA_OUT=<file>.json` để lưu kết quả). `regress.sh` là kịch bản chạy lại toàn bộ.
5. Kiểm thử giao diện: `ui/*.py` (Playwright Python + Chrome), frontend chạy ở `http://localhost:3000`.

## Bổ sung tối 05/12 (kiểm thử lại các bản sửa)

- `regress-all.sh`: chạy `regress.sh` rồi 09/10/11/11b. Cần `export QA_PASSWORD=… QA_ADMIN_PASSWORD=…` trước (không lưu mật khẩu trong file).
- `ui/fix_flow.py` (FIX-UI-01…13: khóa đăng nhập, “Hủy và trả hàng”), `ui/fix_pos_review.py` (FIX-UI-14), `ui/fix_users_nostore.py` (FIX-UI-15). Cần một payment `REVIEW_REQUIRED` mẫu trong DB QA (chèn trực tiếp, xem `04-bug-report-and-fixes.md`).
- Các kịch bản 01/02/05/07 được cập nhật kỳ vọng theo quy tắc mới đã chốt (SEC-09, AUTH-13, PWD-05, REC-03, SEC-04, UNIT-02); SEC-09 dùng tên đăng nhập không tồn tại để không khóa tài khoản QA dùng ở các kịch bản sau.
