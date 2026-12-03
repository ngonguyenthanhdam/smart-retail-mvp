export type OperationRowMeta = { index: number; rowNumber: number; page: number; pageSize: number };

/**
 * Số thứ tự hiển thị (STT): (trang − 1) × kích thước trang + vị trí trong trang + 1.
 * Dùng page/pageSize do server trả về, không dùng hằng số phía client.
 * STT chỉ là vị trí trong kết quả lọc hiện tại, không phải mã chứng từ.
 */
export function operationRowMeta(page: number, pageSize: number, index: number): OperationRowMeta {
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || !Number.isInteger(index) || index < 0)
    throw new RangeError('Invalid pagination metadata.');
  return { index, page, pageSize, rowNumber: (page - 1) * pageSize + index + 1 };
}

/** Tổng số trang từ total/pageSize server trả về; tối thiểu 1. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}
