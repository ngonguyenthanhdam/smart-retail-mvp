import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { bodyObject, choiceValue, listQuery, requiredText, uuidValue } from '../common/validation';
import { creatorSelect, writeActor } from '../common/operations';
import { databaseError } from '../common/database-errors';
import { evaluateStock } from '../replenishment/evaluate-stock';
import {
  importTypes,
  inspectImportFile, suggestMapping, duplicateModes,
  readImportFile,
  type ImportType,
  type SourceFile,
  templates,
} from './import-file';
import { ImportPlanner, type ImportPlan } from './import-plan';

const select = {
  id: true,
  importType: true,
  fileName: true,
  status: true,
  totalRows: true,
  successRows: true,
  failedRows: true,
  errorReport: true,
  resultCounts: true,
  createdAt: true,
  completedAt: true,
  creator: { select: creatorSelect },
} as const;
const fingerprint = (plan: ImportPlan) =>
  createHash('sha256').update(JSON.stringify(plan)).digest('hex');
type Preview = {
  type: ImportType;
  source: SourceFile;
  plan: ImportPlan;
  expiresAt: number;
  token: string;
};

@Injectable()
export class ImportsService {
  private pendingUploads = 0;
  private readonly previews = new Map<string, Preview>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: ImportPlanner,
  ) {}
  definitions(user: AuthenticatedUser) {
    return { types: user.role === 'ADMIN' ? templates : { EXPENSE: templates.EXPENSE }, maxBytes: 2 * 1024 * 1024, maxRows: 1000 };
  }
  private visible(user: AuthenticatedUser) {
    if (user.role === 'ADMIN') return {};
    if (user.role !== 'STORE_MANAGER' || !user.locationId) throw new ForbiddenException();
    return { createdBy: user.id, scopeLocationId: user.locationId, importType: 'EXPENSE' };
  }
  async list(input: unknown, user: AuthenticatedUser) {
    const { query, page, pageSize } = listQuery(input, ['importType']);
    const where = {
      dismissedAt: null,
      ...(query.importType
        ? { importType: choiceValue(query.importType, importTypes, 'Import type') }
        : {}),
      ...this.visible(user),
    };
    return this.prisma.$transaction(
      async (tx) => ({
        items: await tx.importJob.findMany({
          where,
          select,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        total: await tx.importJob.count({ where }),
        page,
        pageSize,
      }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async detail(rawId: string, user: AuthenticatedUser) {
    const row = await this.prisma.importJob.findFirst({ where: { id: uuidValue(rawId), ...this.visible(user) }, select });
    if (!row) throw new NotFoundException('Import job not found.');
    const preview = this.previews.get(row.id);
    return {
      ...row,
      ...(row.status === 'PENDING' && preview && preview.expiresAt > Date.now()
        ? this.previewData(preview)
        : {}),
      previewAvailable: row.status === 'PENDING' && !!preview && preview.expiresAt > Date.now(),
    };
  }
  private previewData(preview: Preview) {
    const invalid = new Set(preview.plan.errors.map((e) => e.row));
    return {
      purchaseMode: preview.type === 'PURCHASE' ? preview.source.purchaseMode : undefined,
      columns: preview.source.columns,
      plannedCounts: this.counts(preview.plan),
      duplicateRows: preview.plan.writes.filter(w => w.existing).length + preview.plan.errors.filter(e => e.kind === 'DUPLICATE').length,
      conflictRows: preview.plan.errors.filter(e => e.kind === 'CONFLICT').length,
      validRows: preview.source.rows.length - invalid.size,
      invalidRows: invalid.size,
      sampleRows: preview.source.rows
        .slice(0, 20)
        .map((row) => ({ row: row.row, values: row.values, valid: !invalid.has(row.row) })),
      expiresAt: new Date(preview.expiresAt).toISOString(),
      previewToken: preview.token,
    };
  }
  private counts(plan: ImportPlan) {
    return {
      created: plan.writes.filter(w => !w.existing).length,
      updated: plan.writes.filter(w => w.existing && !w.skip).length,
      skipped: plan.writes.filter(w => w.skip).length,
      failedRows: new Set(plan.errors.map(e => e.row)).size,
    };
  }
  private async checkScope(tx: Prisma.TransactionClient, user: AuthenticatedUser, type: ImportType, source: SourceFile) {
    const actor = await writeActor(tx, user);
    if (actor.role === 'ADMIN') return null;
    if (actor.role !== 'STORE_MANAGER' || type !== 'EXPENSE' || !actor.locationId || actor.locationId !== user.locationId)
      throw new ForbiddenException('Import is outside your store permissions.');
    const store = await tx.location.findFirst({ where: { id: actor.locationId, locationType: 'STORE', isActive: true, deletedAt: null } });
    if (!store || source.rows.some(r => r.values.location_code !== store.code))
      throw new ForbiddenException('Every expense must belong to your assigned store.');
    return store.id;
  }
  async inspect(input: unknown, file: Express.Multer.File | undefined, user: AuthenticatedUser) {
    const body = bodyObject(input, ['importType']);
    const type = choiceValue(body.importType, importTypes, 'Import type');
    if (!(type in this.definitions(user).types)) throw new ForbiddenException();
    if (!file) throw new BadRequestException('Choose a file.');
    const { headers, records } = await inspectImportFile(file.originalname, file.buffer);
    return { headers, totalRows: records.length, samples: records.slice(0, 5).map(r => r.cells), mapping: suggestMapping(headers, type) };
  }
  async upload(input: unknown, file: Express.Multer.File | undefined, user: AuthenticatedUser) {
    const body = bodyObject(input, ['importType', 'mapping', 'duplicateMode', 'purchaseMode']);
    const requestedType = choiceValue(body.importType, [...importTypes, 'AUTO'], 'Import type');
    if (requestedType !== 'AUTO' && !(requestedType in this.definitions(user).types)) throw new ForbiddenException();
    let mapping: unknown;
    if (body.mapping !== undefined) {
      if (requestedType === 'AUTO' || typeof body.mapping !== 'string') throw new BadRequestException('Choose an import type for mapping.');
      try { mapping = JSON.parse(body.mapping); } catch { throw new BadRequestException('Invalid column mapping.'); }
    }
    if (!file) throw new BadRequestException('Choose a file.');
    const name = requiredText(file.originalname, 'Filename', 255);
    const source = await readImportFile(
      name,
      file.buffer,
      requestedType === 'AUTO' ? undefined : (requestedType as ImportType),
      mapping,
    );
    const type = source.importType!;
    source.uploadedAt = new Date();
    source.purchaseMode = choiceValue(body.purchaseMode ?? 'HISTORICAL', ['HISTORICAL', 'CURRENT_DRAFT'] as const, 'Purchase mode');
    if (source.purchaseMode === 'CURRENT_DRAFT' && type !== 'PURCHASE') throw new BadRequestException('Choose the purchase template for current drafts.');
    source.duplicateMode = choiceValue(body.duplicateMode ?? 'CREATE', duplicateModes, 'Duplicate mode');
    if (source.duplicateMode !== 'CREATE' && !['PRODUCT', 'STORE', 'STORE_PRODUCT'].includes(type))
      throw new BadRequestException('Historical records cannot be updated or skipped by policy.');
    const token = randomUUID();
    const digest = createHash('sha256').update(file.buffer);
    if (source.duplicateMode !== 'CREATE') digest.update('\0' + source.duplicateMode + '\0' + JSON.stringify(mapping ?? source.columns));
    const fileHash = digest.digest('hex');
    for (const [id, preview] of this.previews)
      if (preview.expiresAt <= Date.now()) this.previews.delete(id);
    if (this.previews.size + this.pendingUploads >= 20)
      throw new BadRequestException(
        'There are too many pending previews. Cancel a preview or wait for expiry.',
      );
    this.pendingUploads++;
    try {
      const { job, plan } = await this.prisma.$transaction(
        async (tx) => {
          const scopeLocationId = await this.checkScope(tx, user, type, source);
          const existing = await tx.importJob.findUnique({
            where: { importType_fileHash: { importType: type, fileHash } },
          });
          if (existing && scopeLocationId && (existing.createdBy !== user.id || existing.scopeLocationId !== scopeLocationId))
            throw new ConflictException('File already submitted.');
          if (existing && !['PENDING', 'FAILED'].includes(existing.status))
            throw new ConflictException(
              'This file has already been imported or is being processed.',
            );
          const plan = await this.planner.prepare(tx, type, source, user);
          const data = {
            scopeLocationId,
            resultCounts: { token },
            fileName: name,
            status: 'PENDING',
            totalRows: source.rows.length,
            successRows: 0,
            failedRows: 0,
            errorReport: plan.errors as Prisma.InputJsonValue,
            createdBy: user.id,
            createdAt: new Date(),
            completedAt: null,
            dismissedAt: null,
          };
          const job = existing
            ? await tx.importJob.update({ where: { id: existing.id }, data, select })
            : await tx.importJob.create({ data: { ...data, importType: type, fileHash }, select });
          return { job, plan };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 },
      );
      const preview = {
        type,
        source,
        plan,
        expiresAt: Date.now() + 30 * 60 * 1000,
        token,
      };
      this.previews.set(job.id, preview);
      return { ...job, ...this.previewData(preview), previewAvailable: true };
    } catch (error) {
      databaseError(error, 'This file is already being reviewed. Refresh import history.');
    } finally {
      this.pendingUploads--;
    }
  }
  async confirm(rawId: string, input: unknown, user: AuthenticatedUser) {
    const body = bodyObject(input ?? {}, ['previewToken']);
    const id = uuidValue(rawId);
    await this.detail(id, user);
    const preview = this.previews.get(id);
    if (!preview || preview.expiresAt <= Date.now())
      throw new ConflictException('Preview expired or unavailable. Upload the file again.');
    if (body.previewToken !== preview.token)
      throw new ConflictException(
        'This preview has been replaced. Open the current preview from history before confirming.',
      );
    if (!preview.plan.writes.length)
      throw new BadRequestException(
        'No valid rows can be imported. Correct the file and upload again.',
      );
    try {
      const job = await this.prisma.$transaction(
        async (tx) => {
          await this.checkScope(tx, user, preview.type, preview.source);
          const claimed = await tx.importJob.updateMany({
            where: { id, ...this.visible(user), status: 'PENDING', resultCounts: { path: ['token'], equals: preview.token } },
            data: { status: 'PROCESSING' },
          });
          if (claimed.count !== 1)
            throw new ConflictException('Import already completed or cancelled. Refresh history.');
          const plan = await this.planner.prepare(tx, preview.type, preview.source, user);
          if (fingerprint(plan) !== fingerprint(preview.plan))
            throw new ConflictException(
              'Data changed since preview. Upload the file again to review updated validation.',
            );
          for (const write of plan.writes) await this.planner.apply(tx, write, user.id, id);
          const inventoryPairs = new Map<string, string[]>();
          for (const write of plan.writes) if (write.type === 'INVENTORY' && write.data.locationId && write.data.productId) {
            inventoryPairs.set(write.data.locationId, [...(inventoryPairs.get(write.data.locationId) ?? []), write.data.productId]);
          }
          for (const [locationId, productIds] of inventoryPairs) await evaluateStock(tx, locationId, productIds, `import:${id}`);
          const failedRows = new Set(plan.errors.map((e) => e.row)).size;
          return tx.importJob.update({
            where: { id },
            data: {
              status: failedRows ? 'PARTIAL' : 'COMPLETED',
              completedAt: new Date(),
              successRows: preview.source.rows.length - failedRows - this.counts(plan).skipped,
              resultCounts: { ...this.counts(plan), ...(preview.type === 'PURCHASE' ? {
                purchaseMode: preview.source.purchaseMode,
                draftReferences: plan.writes.flatMap(w => w.type === 'CURRENT_DRAFT' ? [w.reference] : []),
              } : {}) },
              failedRows,
              errorReport: plan.errors as Prisma.InputJsonValue,
            },
            select,
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 },
      );
      this.previews.delete(id);
      return job;
    } catch (error) {
      if (!(error instanceof ConflictException) && !(error instanceof ForbiddenException)) {
        await this.prisma.importJob.updateMany({
          where: { id, status: 'PENDING', resultCounts: { path: ['token'], equals: preview.token } },
          data: {
            status: 'FAILED',
            resultCounts: { created: 0, updated: 0, skipped: 0, failedRows: preview.source.rows.length },
            successRows: 0,
            failedRows: preview.source.rows.length,
            completedAt: new Date(),
            errorReport: [
              {
                row: 0,
                error: 'Import failed. No business data was committed. Upload again to retry.',
              },
            ],
          },
        });
        this.previews.delete(id);
      }
      databaseError(error);
    }
  }
  async cancel(rawId: string, input: unknown, user: AuthenticatedUser) {
    bodyObject(input ?? {}, []);
    const id = uuidValue(rawId);
    await this.prisma.$transaction(async (tx) => {
      const actor = await writeActor(tx, user);
      const scope = this.visible({ ...user, ...actor });
      const result = await tx.importJob.updateMany({
        where: { id, ...scope, status: 'PENDING' },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorReport: [{ row: 0, error: 'Cancelled before importing.' }],
        },
      });
      if (!result.count) throw new ConflictException('Only pending imports can be cancelled.');
    });
    this.previews.delete(id);
    return this.detail(id, user);
  }
  async revalidate(rawId: string, input: unknown, user: AuthenticatedUser) {
    bodyObject(input ?? {}, []);
    const id = uuidValue(rawId);
    await this.detail(id, user);
    const preview = this.previews.get(id);
    if (!preview || preview.expiresAt <= Date.now())
      throw new ConflictException('Preview expired or unavailable. Upload the file again.');
    const token = randomUUID();
    const plan = await this.prisma.$transaction(
      async (tx) => {
        await this.checkScope(tx, user, preview.type, preview.source);
        const plan = await this.planner.prepare(tx, preview.type, preview.source, user);
        const changed = await tx.importJob.updateMany({
          where: { id, ...this.visible(user), status: 'PENDING', dismissedAt: null, resultCounts: { path: ['token'], equals: preview.token } },
          data: { resultCounts: { token }, errorReport: plan.errors as Prisma.InputJsonValue },
        });
        if (!changed.count)
          throw new ConflictException('Import already completed or cancelled. Refresh history.');
        return plan;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 },
    );
    this.previews.set(id, {
      ...preview,
      plan,
      token,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });
    return this.detail(id, user);
  }
  async dismiss(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    await this.prisma.$transaction(async (tx) => {
      const actor = await writeActor(tx, user);
      const changed = await tx.importJob.updateMany({
        where: {
          id,
          ...this.visible({ ...user, ...actor }),
          status: 'FAILED',
          successRows: 0,
          sales: { none: {} },
          purchaseOrders: { none: {} },
        },
        data: { dismissedAt: new Date() },
      });
      if (!changed.count)
        throw new ConflictException(
          'Chỉ xóa khỏi danh sách lần nhập đã hủy hoặc thất bại, chưa ghi dữ liệu nghiệp vụ.',
        );
    });
    this.previews.delete(id);
    return { id, removed: true };
  }
}
