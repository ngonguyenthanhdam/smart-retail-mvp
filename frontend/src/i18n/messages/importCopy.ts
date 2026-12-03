import type { DictionaryShape } from '../types';
// Business Data Import was retired. Only the provenance labels shown on historical
// sales and purchases remain.
export const vi = {
  origin: {
    live: 'Giao dịch tại cửa hàng',
    historical: 'Nhập từ lịch sử',
  },
} as const;
export const en = {
  origin: {
    live: 'Live transaction',
    historical: 'Historical import',
  },
} satisfies DictionaryShape<typeof vi>;
