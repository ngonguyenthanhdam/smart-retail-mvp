export type Kind = 'SALES' | 'PRODUCTS' | 'INVENTORY';
export type Config = {
  stores: { id: string; code: string; name: string }[];
  fields: Record<Kind, { required: string[]; optional: string[] }>;
};
export type Issue = {
  code: string;
  file: string;
  row: number;
  column: string;
  reason: string;
  fix: string;
};
export type DatasetFile = {
  id: string;
  name: string;
  status: string;
  kind: Kind | null;
  bytes: number;
  rows: number;
  mapping: Record<string, string>;
  profile: {
    columns: string[];
    ignoredColumns: string[];
    sample: { row: number; values: Record<string, string> }[];
    issueCount: number;
  };
  issues: Issue[];
};
export type Summary = {
  valid: boolean;
  issueCount: number;
  issues: Issue[];
  rows: number;
  salesRows: number;
  stores: number;
  products: number;
  series: number;
  start: string;
  end: string;
  zeroDays: number;
  missingDays: number;
  synthetic: boolean;
  transformations: string[];
  fingerprint: string;
  units: string[];
  minimumTrainingDays: number;
  pairs: {
    store: string;
    product: string;
    days: number;
    start: string;
    end: string;
    missing: number;
  }[];
};
export type Dataset = {
  id: string;
  name: string;
  status: string;
  sourceKind: string;
  external: boolean;
  synthetic: boolean;
  locationId: string | null;
  revision: number;
  summary: Summary | null;
  createdAt: string;
  expiresAt: string;
  files?: DatasetFile[];
};
export type Metrics = {
  MAE?: number;
  RMSE?: number;
  WAPE?: number | null;
  bias?: number | null;
  mae?: number;
  rmse?: number;
  wape?: number | null;
  forecast_bias?: number | null;
  [key: string]: unknown;
};
export type ModelMeta = {
  model_version: string;
  algorithm: string;
  activation_eligible?: boolean;
  contains_synthetic?: boolean;
  features?: string[];
  created_at?: string;
  training?: { start_date: string; end_date: string; rows: number; pairs: number };
  limitations?: string[];
};
export type TrainingResult = {
  metadata: ModelMeta;
  evaluation: {
    protocol: {
      validation_origin: string;
      test_origin: string;
      test_end: string;
      horizons: number[];
      split_rows?: Record<string, number>;
    };
    selection: { algorithm: string; scores: Record<string, number> };
    validation: Record<string, Record<string, Record<string, unknown>>>;
    test: Record<string, Record<string, Record<string, unknown>>>;
    diagnostics?: Record<
      string,
      {
        samples: {
          store_id: string;
          product_id: string;
          date: string;
          actual: number;
          predicted: number;
          unit: string;
        }[];
        by_unit_error: Record<
          string,
          { quantiles: number[]; distribution?: { counts: number[]; edges: number[] } }
        >;
        by_series?: Record<string, unknown>[];
      }
    >;
    feature_importance?: Record<string, number> | null;
  };
  eda: {
    feature_diagnostics?: FeatureDiagnostics;
    rows: number;
    pairs: number;
    start: string;
    end: string;
    missing_values: number;
    duplicates: number;
    zero_days: number;
    by_unit: Record<
      string,
      {
        rows: number;
        zero_days: number;
        outliers_retained: number;
        distribution: { counts: number[]; edges: number[] };
        daily: { date: string; quantity: number }[];
      }
    >;
  };
};
export type Job = {
  id: string;
  datasetId: string;
  modelVersion: string;
  status: string;
  error?: string;
  createdAt: string;
  config: { evaluationDays: number; algorithms: string[] };
  progress?: { stage: string; events: { stage: string; at: string; [key: string]: unknown }[] };
  result?: TrainingResult;
};
export type Models = {
  active: ModelMeta;
  candidates: {
    id: string;
    version: string;
    state: string;
    metadata?: ModelMeta;
    createdAt: string;
  }[];
  deployments: {
    id: string;
    modelVersion: string;
    previousVersion: string;
    status: string;
    reason: string;
    createdAt: string;
  }[];
};
export type FeatureDiagnostics = {
  train_end: string;
  by_unit: Record<
    string,
    {
      labels: string[];
      rows: number;
      eligible_rows: number;
      correlation: (number | null)[][];
      missing: { from: string; to: string; rows: number; percent: number[] }[];
    }
  >;
};
export type Source = {
  tool: string;
  scope: string;
  from?: string;
  to?: string;
  asOf: string;
  kind: string;
  label: string;
  rows: Record<string, unknown>[];
  note?: string;
  shown?: { rows: number; total: number };
  availability?: {
    state: 'AVAILABLE' | 'ZERO' | 'NO_RECORDS' | 'NOT_ALLOWED' | 'SOURCE_ERROR';
    records: number;
    firstDate: string | null;
    lastDate: string | null;
    message: string;
  };
};
export type ChatSession = {
  id: string;
  title: string;
  locationId: string | null;
  messages?: { id: string; role: string; content: string; sources?: Source[]; createdAt: string }[];
};
