import type { DictionaryShape } from '../types';
export const vi = {
  'ai-center': {
    label: 'Trung tâm AI',
    description: 'Dữ liệu, huấn luyện và trợ lý kinh doanh.',
  },
  dashboard: {
    label: 'Tổng quan',
    description: 'Theo dõi doanh thu, chi phí và tồn kho.',
  },
  stores: {
    label: 'Cửa hàng và kho',
    description: 'Quản lý địa điểm kinh doanh.',
  },
  users: {
    label: 'Nhân sự',
    description: 'Tài khoản và quyền truy cập.',
  },
  products: {
    label: 'Sản phẩm',
    description: 'Danh mục hàng hóa.',
  },
  inventory: {
    label: 'Tồn kho',
    description: 'Số lượng và hạn dùng.',
  },
  purchases: {
    label: 'Nhập hàng',
    description: 'Phiếu nhập và nhận hàng.',
  },
  sales: {
    label: 'Bán hàng',
    description: 'Tạo và tra cứu hóa đơn.',
  },
  orders: {
    label: 'Đơn khách hàng',
    description: 'Đơn đặt qua web: nhận tại cửa hàng hoặc giao tận nơi.',
  },
  promotions: {
    label: 'Giảm giá',
    description: 'Chương trình giảm giá theo sản phẩm của cửa hàng bạn quản lý.',
  },
  expenses: {
    label: 'Chi phí',
    description: 'Chi phí vận hành.',
  },
  forecasts: {
    label: 'Dự báo bán hàng',
    description: 'Dự kiến nhu cầu trong các tháng tới.',
  },
  replenishment: {
    label: 'Đề xuất nhập hàng',
    description: 'Chuẩn bị hàng theo nhu cầu.',
  },
  alerts: {
    label: 'Cảnh báo tồn kho',
    description: 'Những sản phẩm cần chú ý.',
  },
} as const;
export const en = {
  'ai-center': {
    label: 'AI Center',
    description: 'Data, model training and business assistant.',
  },
  dashboard: {
    label: 'Dashboard',
    description: 'A shared view of your stores, stock, and performance.',
  },
  stores: {
    label: 'Stores & warehouse',
    description: 'One place for your central warehouse and store locations.',
  },
  users: {
    label: 'Staff',
    description: 'Manage accounts and store access.',
  },
  products: {
    label: 'Products',
    description: 'A consistent product catalog for every store.',
  },
  inventory: {
    label: 'Inventory',
    description: 'Track stock by location, product, and lot.',
  },
  purchases: {
    label: 'Purchases',
    description: 'Follow incoming stock from purchase draft to receipt.',
  },
  sales: {
    label: 'Sales',
    description: 'Record store sales and review transaction history.',
  },
  orders: {
    label: 'Customer orders',
    description: 'Web orders for pickup or home delivery.',
  },
  promotions: {
    label: 'Promotions',
    description: 'Product sale prices at the store you manage.',
  },
  expenses: {
    label: 'Expenses',
    description: 'Keep operating expenses organized across the business.',
  },
  forecasts: {
    label: 'Sales forecasts',
    description: 'Plan ahead with demand forecasts for each store and product.',
  },
  replenishment: {
    label: 'Replenishment',
    description: 'Review stock recommendations and plan the next purchase.',
  },
  alerts: {
    label: 'Inventory alerts',
    description: 'Keep inventory risks visible across your stores.',
  },
} satisfies DictionaryShape<typeof vi>;
