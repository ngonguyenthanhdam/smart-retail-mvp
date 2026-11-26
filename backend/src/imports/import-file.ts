import { BadRequestException } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { Workbook } from 'exceljs';
import { unzipSync } from 'fflate';

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 1000;
export const importTypes = ['PRODUCT', 'SALE', 'INVENTORY', 'PURCHASE', 'EXPENSE', 'STORE', 'STORE_PRODUCT'] as const;
export type ImportType = (typeof importTypes)[number];
export type SourceRow = { row: number; values: Record<string, string>; error?: string };
export const duplicateModes = ['CREATE', 'SKIP', 'UPDATE'] as const;
export type DuplicateMode = (typeof duplicateModes)[number];
export type SourceFile = { uploadedAt?: Date; purchaseMode?: 'HISTORICAL' | 'CURRENT_DRAFT'; duplicateMode?: DuplicateMode; columns: string[]; rows: SourceRow[]; importType?: ImportType };
export type RowError = { row: number; error: string; kind?: 'DUPLICATE' | 'CONFLICT' };
export const templates: Record<
  ImportType,
  { columns: string[]; required: string[]; instructions: string }
> = {
  STORE: {
    columns: ['store_code', 'name', 'address', 'district', 'city'],
    required: ['store_code', 'name'],
    instructions: 'Store codes are unique. New stores are active STORE locations.',
  },
  STORE_PRODUCT: {
    columns: ['store_code', 'product_sku', 'selling_price', 'min_stock_level', 'safety_stock', 'is_active'],
    required: ['store_code', 'product_sku', 'selling_price'],
    instructions: 'Use an active store and product. Each store/SKU pair must be unique in the file.',
  },
  PRODUCT: {
    columns: [
      'sku',
      'barcode',
      'name',
      'base_unit_code',
      'purchase_unit_code',
      'purchase_to_base_ratio',
      'default_cost',
      'default_selling_price',
      'default_min_stock_level',
      'default_safety_stock',
      'track_expiry',
      'shelf_life_days',
      'is_active',
    ],
    required: ['sku', 'name', 'base_unit_code', 'purchase_unit_code'],
    instructions:
      'Match by SKU. Different purchase and base units require an explicit ratio. Blank optional fields preserve existing values on update. Booleans: true/false.',
  },
  SALE: {
    columns: [
      'sale_reference',
      'store_code',
      'sale_date',
      'product_sku',
      'quantity',
      'unit_price',
      'discount_amount',
      'total_amount',
      'payment_method',
      'cost_of_goods_sold',
    ],
    required: [
      'sale_reference',
      'store_code',
      'sale_date',
      'product_sku',
      'quantity',
      'unit_price',
      'cost_of_goods_sold',
    ],
    instructions:
      'Historical completed sales only; no stock deduction. COGS is the total for each line. Repeat the same invoice discount on every line; applied once. Dates: YYYY-MM-DD or ISO timestamp with timezone. One invalid line rejects its entire invoice.',
  },
  INVENTORY: {
    columns: [
      'store_code',
      'product_sku',
      'lot_number',
      'quantity_on_hand',
      'unit_code',
      'balance_at',
      'unit_cost',
      'received_date',
      'expiry_date',
    ],
    required: [
      'store_code',
      'product_sku',
      'lot_number',
      'quantity_on_hand',
      'unit_cost',
      'received_date',
    ],
    instructions:
      'Opening stock in base units. Reject Store × Product pairs with existing lots, even zero-quantity lots. No overwrites. Multiple distinct new lots are allowed. Tracked products require expiry_date. Supply balance_at as an ISO timestamp with timezone. Legacy headers without balance_at declare a balance current at upload.',
  },
  PURCHASE: {
    columns: [
      'purchase_reference',
      'location_code',
      'ordered_at',
      'received_at',
      'status',
      'product_sku',
      'purchase_quantity',
      'base_quantity',
      'unit_cost',
      'lot_number',
      'expiry_date',
    ],
    required: [
      'purchase_reference',
      'location_code',
      'ordered_at',
      'status',
      'product_sku',
      'purchase_quantity',
      'unit_cost',
    ],
    instructions:
      'Historical mode accepts RECEIVED/CANCELLED without moving stock. CURRENT_DRAFT accepts today’s DRAFT orders, which can subsequently be received in Purchases. RECEIVED requires source base_quantity and received_at. CANCELLED may omit base_quantity (current ratio used for the cancelled line only). Cost is per purchase unit. One invalid line rejects the entire order.',
  },
  EXPENSE: {
    columns: ['expense_reference', 'expense_type', 'amount', 'expense_date', 'location_code', 'description'],
    required: ['expense_type', 'amount', 'expense_date'],
    instructions:
      'Types: RENT, SALARY, ELECTRICITY, WATER, TRANSPORT, MARKETING, OTHER. A stable expense_reference is recommended. Administrators may leave location_code blank for company-wide expenses. Managers must specify their own store. Amount must be nonnegative. Date: YYYY-MM-DD.',
  },
};

// Earlier product files may contain a category reference that is absent from new templates.
function supportsColumn(type: ImportType, column: string) {
  return templates[type].columns.includes(column) || (type === 'PRODUCT' && column === 'category_code');
}

export function detectImportType(columns: string[]): ImportType {
  const matches = importTypes.filter(
    (type) =>
      templates[type].required.every((c) => columns.includes(c)) &&
      columns.every((c) => supportsColumn(type, c)),
  );
  if (matches.length !== 1) {
    if (
      ['date', 'store_id', 'product_id', 'unit_code'].filter((c) => columns.includes(c)).length >= 3
    ) {
      throw new BadRequestException(
        'Tệp này dùng định dạng dataset AI Center. Hãy upload tại AI Center; trang Nhập dữ liệu dùng mẫu nghiệp vụ trong datasets/chatbot-business.',
      );
    }
    throw new BadRequestException(
      'Không nhận diện được loại dữ liệu từ tiêu đề. Chọn loại dữ liệu và đối chiếu các cột với mẫu tương ứng.',
    );
  }
  return matches[0]!;
}
// Preflight before allocating cell arrays. Quoted newlines and escaped quotes are legal.
function csvDelimiter(text: string) {
  let quoted = false;
  let delimiter = '';
  let inHeader = true;
  let columns = 1;
  let nonblank = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && (ch === '\r' || ch === '\n')) {
      if (nonblank) inHeader = false;
      columns = 1;
      nonblank = false;
      continue;
    } else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) {
      if (inHeader && delimiter && delimiter !== ch) throw new BadRequestException('Ambiguous CSV delimiter.');
      if (inHeader) delimiter = ch;
      if (ch === delimiter && ++columns > 20) throw new BadRequestException('Use at most 20 columns.');
    }
    nonblank = true;
  }
  return delimiter || ',';
}

export async function inspectImportFile(name: string, buffer: Buffer) {
  if (!buffer.length || buffer.length > MAX_BYTES)
    throw new BadRequestException('Choose a nonempty CSV/XLSX file no larger than 2 MB.');
  const records: { row: number; cells: string[]; error?: string }[] = [];
  try {
    if (/\.csv$/i.test(name)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (text.includes('\0')) throw new BadRequestException('CSV contains an invalid null character.');
      const parsed = parse(text, {
        delimiter: csvDelimiter(text),
        to: MAX_ROWS + 2,
        bom: true,
        skip_empty_lines: true,
        relax_column_count: true,
        info: true,
        max_record_size: 65536,
      }) as unknown as { record: string[]; info: { lines: number } }[];
      for (const entry of parsed)
        records.push({ row: entry.info.lines, cells: entry.record.map((cell) => cell.trim()) });
    } else if (/\.xlsx$/i.test(name)) {
      let expanded = 0;
      let entries = 0;
      unzipSync(buffer, {
        filter: (entry) => {
          expanded += entry.originalSize;
          if (++entries > 250 || expanded > 20 * 1024 * 1024)
            throw new Error('Workbook is too large when expanded.');
          return false;
        },
      });
      const book = new Workbook();
      await book.xlsx.load(buffer as unknown as Parameters<typeof book.xlsx.load>[0]);
      if (book.worksheets.length !== 1)
        throw new BadRequestException('Use exactly one worksheet per import file.');
      const sheet = book.worksheets[0]!;
      if (sheet.rowCount > MAX_ROWS + 1 || sheet.columnCount > 20)
        throw new BadRequestException('Use at most 1,000 data rows and 20 columns.');
      sheet.eachRow((row, number) => {
        const cells: string[] = [];
        let error: string | undefined;
        for (let i = 1; i <= sheet.columnCount; i++) {
          const value = row.getCell(i).value;
          if (value instanceof Date) cells.push(value.toISOString().replace(/T00:00:00\.000Z$/, ''));
          else if (value == null) cells.push('');
          else if (['string', 'number', 'boolean'].includes(typeof value))
            cells.push(String(value).trim());
          else {
            cells.push('');
            error = 'Use literal cells; formulas, links and rich text are not supported.';
          }
        }
        if (error || cells.some(Boolean)) records.push({ row: number, cells, error });
      });
    } else throw new BadRequestException('Only .csv and .xlsx files are supported.');
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(
      'File cannot be read. Use a valid UTF-8 CSV or a small, unencrypted XLSX workbook.',
    );
  }
  const header = records.shift();
  if (!header || header.error || !records.length || records.length > MAX_ROWS)
    throw new BadRequestException('Provide a header and between 1 and 1,000 data rows.');
  const headers = header.cells;
  if (headers.length > 20 || headers.some(h => !h || h.length > 150) || new Set(headers).size !== headers.length)
    throw new BadRequestException('Provide at most 20 unique, nonempty column headers.');
  return { headers, records };
}

export function suggestMapping(headers: string[], type: ImportType) {
  const aliases: Record<string, string> = {
    product_name: 'name', store_name: 'name', ma_san_pham: type === 'PRODUCT' ? 'sku' : 'product_sku',
    ten_san_pham: 'name', ten_cua_hang: 'name', ma_cua_hang: 'store_code', so_luong: 'quantity',
  };
  return headers.map(header => {
    const key = header.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').trim().replace(/[\s-]+/g, '_');
    if (supportsColumn(type, key)) return key;
    let target = aliases[key] ?? key;
    if (target === 'sku' && type !== 'PRODUCT') target = 'product_sku';
    if (target === 'store_code' && ['PURCHASE', 'EXPENSE'].includes(type)) target = 'location_code';
    if (target === 'quantity' && type === 'INVENTORY') target = 'quantity_on_hand';
    if (target === 'quantity' && type === 'PURCHASE') target = 'purchase_quantity';
    return supportsColumn(type, target) ? target : '';
  });
}

export async function readImportFile(name: string, buffer: Buffer, type?: ImportType, mapping?: unknown): Promise<SourceFile> {
  const { headers, records } = await inspectImportFile(name, buffer);
  const resolvedType = type ?? detectImportType(headers);
  if (mapping !== undefined && (!Array.isArray(mapping) || mapping.length !== headers.length ||
      mapping.some(c => typeof c !== 'string'))) throw new BadRequestException('Invalid column mapping.');
  const mapped: string[] = Array.isArray(mapping) ? mapping : headers;
  const columns = mapped.filter(Boolean);
  const definition = templates[resolvedType];
  if (
    new Set(columns).size !== columns.length ||
    columns.some((c) => !supportsColumn(resolvedType, c)) ||
    definition.required.some((c) => !columns.includes(c))
  ) {
    throw new BadRequestException(
      'Headers must be unique supported column names and include every required column. Download the template.',
    );
  }
  return {
    importType: resolvedType,
    columns,
    rows: records.map(({ row, cells, error }) => ({
      row,
      values: Object.fromEntries(mapped.flatMap((column, i) => column ? [[column, cells[i] ?? '']] : [])),
      ...(error || cells.length !== headers.length
        ? { error: error ?? 'Column count does not match the header.' }
        : {}),
    })),
  };
}
