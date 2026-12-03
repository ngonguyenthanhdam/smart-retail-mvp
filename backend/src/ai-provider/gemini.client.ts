import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiQuota, quotaLimits, untilPacificMidnight, type Audience, type QuotaReason } from './ai-quota';

export type GeminiPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
};
export type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };
export type GeminiFunction = { name: string; description: string; parameters?: Record<string, unknown> };
export type GeminiRequest = {
  audience: Audience;
  userId: string;
  system: string;
  contents: GeminiContent[];
  functions?: GeminiFunction[];
  /** OpenAPI-subset schema: the answer is then a JSON object of that shape. */
  json?: Record<string, unknown>;
  maxOutputTokens?: number;
  temperature?: number;
};
export type GeminiResult = {
  model: string;
  text: string;
  /** Model parts as returned (kept for multi-turn function calling: thought signatures must go back unchanged). */
  parts: GeminiPart[];
  calls: { name: string; args: Record<string, unknown> }[];
  truncated: boolean;
  latencyMs: number;
};
export type UnavailableReason =
  | 'NOT_CONFIGURED' | 'KEY_INVALID' | 'QUOTA' | 'LOCAL_LIMIT' | 'OFFLINE' | 'TIMEOUT' | 'BUSY' | 'NO_MODEL' | 'BAD_RESPONSE' | 'BLOCKED';

/** Gemini could not answer now. Callers switch to the backend-only answers; nothing is retried in a loop. */
export class AiUnavailable extends Error {
  constructor(
    readonly reason: UnavailableReason,
    message: string,
    readonly detail?: QuotaReason,
    readonly retryAt?: number,
  ) {
    super(message);
    this.name = 'AiUnavailable';
  }
}

const API = 'https://generativelanguage.googleapis.com/v1beta';
/**
 * Flash / Flash-Lite only (Free Tier, fast). The first one this key can use is chosen; a model that is
 * overloaded (503) or unusable for this key (404, no Free Tier quota) is skipped for a while.
 */
export const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash',
  'gemini-flash-latest',
];
const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{2,80}$/;

type ApiError = { status?: string; message?: string; details?: Record<string, unknown>[] };

@Injectable()
export class GeminiClient {
  private readonly logger = new Logger('Gemini');
  readonly quota: AiQuota;
  private listed: { at: number; names: string[] } | null = null;
  private keyProblem: { at: number; message: string } | null = null;
  private blocked: { until: number; reason: UnavailableReason; message: string } | null = null;
  private unusable = new Map<string, number>();
  private noThinking = new Set<string>();
  private last: { at: number; model: string; latencyMs: number } | null = null;

  constructor(private readonly config: ConfigService) {
    this.quota = new AiQuota(() => quotaLimits(this.config));
  }

  private key() {
    return (this.config.get<string>('GEMINI_API_KEY') ?? '').trim();
  }
  configured() {
    return this.key().length >= 20;
  }
  private preferred() {
    const raw = (this.config.get<string>('GEMINI_MODEL') ?? '').trim();
    const list = raw ? raw.split(',').map((s) => s.trim().replace(/^models\//, '')).filter((s) => MODEL_NAME.test(s)) : [];
    return list.length ? list : DEFAULT_MODELS;
  }
  private timeout() {
    const value = Number(this.config.get<string>('GEMINI_TIMEOUT_MS') || 20000);
    return Number.isFinite(value) && value >= 3000 && value <= 60000 ? value : 20000;
  }

  /** The real Google endpoint; integration tests may point to a loopback mock (NODE_ENV=test only). */
  private base() {
    const mock = this.config.get<string>('GEMINI_API_BASE');
    if (mock && process.env.NODE_ENV === 'test' && /^http:\/\/127\.0\.0\.1:\d+$/.test(mock)) return mock;
    return API;
  }

  private async call(path: string, body?: unknown, timeout = this.timeout()) {
    let response: Response;
    try {
      response = await fetch(this.base() + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-goog-api-key': this.key(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
    } catch (error) {
      const slow = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new AiUnavailable(slow ? 'TIMEOUT' : 'OFFLINE', slow ? 'Gemini phản hồi quá lâu.' : 'Không kết nối được Gemini API.');
    }
    const text = await response.text().catch(() => '');
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* handled below */
    }
    return { status: response.status, body: parsed };
  }

  private markKeyProblem(message: string): never {
    this.keyProblem = { at: Date.now(), message };
    this.logger.warn(`API key rejected: ${message.slice(0, 160)}`);
    throw new AiUnavailable('KEY_INVALID', 'GEMINI_API_KEY không hợp lệ hoặc chưa được phép dùng Gemini API.');
  }

  /** Models this key may call (cached 10 minutes). Also proves the key is accepted. */
  async models(force = false): Promise<string[]> {
    if (!this.configured()) throw new AiUnavailable('NOT_CONFIGURED', 'Chưa cấu hình GEMINI_API_KEY.');
    if (!force && this.listed && Date.now() - this.listed.at < 600_000) return this.listed.names;
    const { status, body } = await this.call('/models?pageSize=200', undefined, 8000);
    const error = body.error as ApiError | undefined;
    if (status === 400 || status === 401 || status === 403) this.markKeyProblem(error?.message ?? `HTTP ${status}`);
    if (status !== 200) throw new AiUnavailable(status === 429 ? 'QUOTA' : 'BUSY', `Gemini trả lỗi HTTP ${status} khi liệt kê model.`);
    this.keyProblem = null;
    const names = (Array.isArray(body.models) ? (body.models as { name?: string; supportedGenerationMethods?: string[] }[]) : [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => String(m.name ?? '').replace(/^models\//, ''))
      .filter((n) => MODEL_NAME.test(n));
    this.listed = { at: Date.now(), names };
    return names;
  }

  /** Configured order, filtered by what the key lists and by models found unusable on Free Tier. */
  private async candidates() {
    let available: string[] | null = null;
    try {
      available = await this.models();
    } catch (error) {
      if (error instanceof AiUnavailable && error.reason === 'KEY_INVALID') throw error;
      if (error instanceof AiUnavailable && error.reason === 'NOT_CONFIGURED') throw error;
    }
    const now = Date.now();
    for (const [model, until] of this.unusable) if (until < now) this.unusable.delete(model);
    return this.preferred().filter((m) => (!available || available.includes(m)) && !this.unusable.has(m));
  }

  private thinking(model: string) {
    if (this.noThinking.has(model)) return {};
    if (/^gemini-2\.5-flash/.test(model)) return { thinkingConfig: { thinkingBudget: 0 } };
    if (/^gemini-3/.test(model)) return { thinkingConfig: { thinkingLevel: 'minimal' } };
    return {};
  }

  /**
   * One generateContent request (a second one only when the first model turns out to be unusable for
   * this key, e.g. no Free Tier quota). Quota errors are never retried: the caller falls back.
   */
  async generate(request: GeminiRequest): Promise<GeminiResult> {
    if (!this.configured()) throw new AiUnavailable('NOT_CONFIGURED', 'Chưa cấu hình GEMINI_API_KEY.');
    if (this.keyProblem && Date.now() - this.keyProblem.at < 600_000)
      throw new AiUnavailable('KEY_INVALID', 'GEMINI_API_KEY không hợp lệ hoặc chưa được phép dùng Gemini API.');
    if (this.blocked && this.blocked.until > Date.now())
      throw new AiUnavailable(this.blocked.reason, this.blocked.message, undefined, this.blocked.until);
    let attempts = 0;
    for (;;) {
      const model = (await this.candidates())[0];
      if (!model) throw new AiUnavailable('NO_MODEL', 'Không có model Gemini Flash/Flash-Lite khả dụng cho API key này.');
      const limit = this.quota.check(request.audience, request.userId);
      if (limit)
        throw new AiUnavailable('LOCAL_LIMIT', limit.startsWith('CUSTOMER') || limit.startsWith('USER')
          ? 'Trợ lý AI đang đạt giới hạn lượt dùng cho khách hàng.' : 'Hệ thống đang đạt giới hạn lượt gọi AI.', limit);
      this.quota.record(request.audience, request.userId);
      attempts++;
      const started = Date.now();
      const body = {
        systemInstruction: { parts: [{ text: request.system }] },
        contents: request.contents,
        ...(request.functions?.length
          ? { tools: [{ functionDeclarations: request.functions }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } }
          : {}),
        generationConfig: {
          temperature: request.temperature ?? 0.3,
          maxOutputTokens: request.maxOutputTokens ?? 1024,
          candidateCount: 1,
          ...(request.json ? { responseMimeType: 'application/json', responseSchema: request.json } : {}),
          ...this.thinking(model),
        },
      };
      let result: { status: number; body: Record<string, unknown> };
      try {
        result = await this.call(`/models/${model}:generateContent`, body);
      } catch (error) {
        if (error instanceof AiUnavailable && error.reason === 'OFFLINE') this.block(error.reason, error.message, 15_000);
        throw error;
      }
      const { status } = result;
      const error = result.body.error as ApiError | undefined;
      if (status === 200) {
        const parsed = this.parse(model, result.body, Date.now() - started);
        this.last = { at: Date.now(), model, latencyMs: parsed.latencyMs };
        return parsed;
      }
      const message = error?.message ?? `HTTP ${status}`;
      const retryInfo = error?.details?.find((d) => String(d['@type']).endsWith('RetryInfo'));
      const violations = (error?.details?.find((d) => String(d['@type']).endsWith('QuotaFailure'))?.violations ?? []) as
        { quotaId?: string; quotaValue?: string }[];
      // A model this key cannot use (not found, no Free Tier quota, unsupported option): try the next one once.
      const freeTierZero = status === 429 && (/limit:\s*0\b/.test(message) || violations.some((v) => v.quotaValue === '0'));
      if (status === 400 && /thinking/i.test(message) && !this.noThinking.has(model) && attempts < 2) {
        this.noThinking.add(model);
        continue;
      }
      if (status === 404 || freeTierZero) {
        this.unusable.set(model, Date.now() + 3_600_000);
        this.logger.warn(`Model ${model} unusable (${status}); switching model.`);
        if (attempts < 2) continue;
        throw new AiUnavailable('NO_MODEL', 'Model Gemini đã chọn không khả dụng cho Free Tier của API key này.');
      }
      if (status === 401 || status === 403 || (status === 400 && /api[_ ]key/i.test(message))) this.markKeyProblem(message);
      if (status === 429) {
        const daily = violations.some((v) => /PerDay/i.test(v.quotaId ?? '')) || /per ?day/i.test(message);
        const delay = Number(String(retryInfo?.retryDelay ?? '').replace(/s$/, ''));
        const wait = daily ? untilPacificMidnight() : Number.isFinite(delay) && delay > 0 ? Math.min(delay * 1000, 600_000) : 60_000;
        this.block('QUOTA', daily ? 'Gemini API đã hết hạn mức trong ngày.' : 'Gemini API đang hết hạn mức tạm thời.', Math.max(wait, 10_000));
        this.logger.warn(`Quota exhausted on ${model} (${daily ? 'daily' : 'per minute'}).`);
        throw new AiUnavailable('QUOTA', this.blocked!.message, undefined, this.blocked!.until);
      }
      if (status >= 500) {
        // Overloaded model ("high demand"): use the next model for a few minutes, at most one switch per question.
        this.unusable.set(model, Date.now() + 180_000);
        this.logger.warn(`Model ${model} overloaded (${status}).`);
        if (attempts < 2) continue;
        this.block('BUSY', 'Gemini API đang quá tải.', 10_000);
        throw new AiUnavailable('BUSY', 'Gemini API đang quá tải.');
      }
      this.logger.warn(`Request rejected by Gemini (${status}): ${message.slice(0, 160)}`);
      throw new AiUnavailable('BAD_RESPONSE', `Gemini từ chối yêu cầu (HTTP ${status}).`);
    }
  }

  private block(reason: UnavailableReason, message: string, ms: number) {
    this.blocked = { until: Date.now() + ms, reason, message };
  }

  private parse(model: string, body: Record<string, unknown>, latencyMs: number): GeminiResult {
    const feedback = body.promptFeedback as { blockReason?: string } | undefined;
    if (feedback?.blockReason) throw new AiUnavailable('BLOCKED', 'Gemini từ chối nội dung câu hỏi.');
    const candidate = (body.candidates as { content?: { parts?: GeminiPart[] }; finishReason?: string }[] | undefined)?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    if (!candidate || (!parts.length && candidate.finishReason !== 'MAX_TOKENS'))
      throw new AiUnavailable(candidate?.finishReason === 'SAFETY' ? 'BLOCKED' : 'BAD_RESPONSE', 'Gemini không trả về nội dung.');
    const text = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
    const calls = parts
      .filter((p) => p.functionCall && typeof p.functionCall.name === 'string')
      .map((p) => ({ name: p.functionCall!.name, args: (p.functionCall!.args ?? {}) as Record<string, unknown> }));
    return { model, text, parts, calls, truncated: candidate.finishReason === 'MAX_TOKENS', latencyMs };
  }

  /** For status screens: never calls generateContent, so it costs no request quota. */
  async status() {
    const quota = this.quota.snapshot();
    if (!this.configured())
      return { provider: 'GEMINI', state: 'NOT_CONFIGURED', available: false, model: null as string | null, models: [] as string[], quota, last: this.last,
        help: 'Thêm GEMINI_API_KEY vào backend/.env rồi khởi động lại backend.' };
    try {
      const names = await this.models();
      const model = (await this.candidates())[0] ?? null;
      const cooling = this.blocked && this.blocked.until > Date.now() ? this.blocked : null;
      const models = names.filter((n) => /flash/.test(n) && !/(image|tts|audio|live|embedding)/.test(n)).slice(0, 12);
      if (!model)
        return { provider: 'GEMINI', state: 'NO_MODEL', available: false, model, models, quota, last: this.last,
          help: 'API key không có model Flash/Flash-Lite nào khả dụng. Kiểm tra GEMINI_MODEL.' };
      return {
        provider: 'GEMINI', state: cooling ? (cooling.reason === 'QUOTA' ? 'QUOTA_COOLDOWN' : 'BUSY') : 'READY',
        available: true, model, models, quota, last: this.last, retryAt: cooling ? new Date(cooling.until).toISOString() : null,
        help: cooling
          ? `${cooling.message} Câu hỏi cơ bản vẫn được trả lời trực tiếp từ dữ liệu hệ thống.`
          : 'Gemini API sẵn sàng (Free Tier).',
      };
    } catch (error) {
      const reason = error instanceof AiUnavailable ? error.reason : 'OFFLINE';
      return {
        provider: 'GEMINI', state: reason === 'KEY_INVALID' ? 'KEY_INVALID' : reason === 'TIMEOUT' ? 'TIMEOUT' : 'OFFLINE',
        available: false, model: this.preferred()[0] ?? null, models: [] as string[], quota, last: this.last,
        help: reason === 'KEY_INVALID'
          ? 'GEMINI_API_KEY bị từ chối. Kiểm tra lại key trong backend/.env (key tạo từ Google AI Studio).'
          : 'Chưa kết nối được Gemini API (kiểm tra Internet). Câu hỏi cơ bản vẫn được trả lời từ dữ liệu hệ thống.',
      };
    }
  }
}
