import type { Prisma } from '../../generated/prisma/client';
import { decimalValue } from '../common/decimal';
import { dateValue } from '../common/operations';
import { choiceValue, optionalText } from '../common/validation';
import type { SourceFile } from './import-file';
import type { ImportPlan, ImportWrite } from './import-plan';
import { errorRows, sourceErrors, sourceLocation, validationError, DuplicateImportRow, ImportRelationConflict } from './import-validation';

export async function prepareExpenses(
  tx: Prisma.TransactionClient,
  source: SourceFile,
): Promise<ImportPlan> {
  const errors = sourceErrors(source, ['expense_reference']);
  const signatures = new Map<string, { row: number; referenced: boolean }[]>();
  const writes: ImportWrite[] = [];
  for (const row of source.rows) {
    if (errors.has(row.row)) continue;
    try {
      const v = row.values;
      const location = v.location_code ? await sourceLocation(tx, v.location_code) : null;
      const data = {
          locationId: location?.id ?? null,
          expenseType: choiceValue(
            v.expense_type,
            ['RENT', 'SALARY', 'ELECTRICITY', 'WATER', 'TRANSPORT', 'MARKETING', 'OTHER'],
            'Expense type',
          ),
          amount: decimalValue(v.amount, 'Amount', 2),
          expenseDate: dateValue(v.expense_date, 'Expense date'),
          description: optionalText(v.description || null, 'Description', 4000),
      };
      const reference = optionalText(v.expense_reference || null, 'Expense reference', 100);
      if (reference && await tx.expense.findUnique({ where: { importReference: reference } }))
        throw new DuplicateImportRow('Expense reference already exists.');
      const signature = JSON.stringify(data);
      const previous = signatures.get(signature) ?? [];
      signatures.set(signature, [...previous, { row: row.row, referenced: !!reference }]);
      if (await tx.expense.findFirst({ where: { ...data, ...(reference ? { importReference: null } : {}) } }))
        throw new ImportRelationConflict('Possible duplicate expense. Verify the existing record and its reference.');
      writes.push({ type: 'EXPENSE', rows: [row.row], data: { ...data, importReference: reference } });
    } catch (error) {
      errors.set(row.row, validationError(error));
    }
  }
  for (const matches of signatures.values()) {
    if (matches.length > 1 && matches.some(m => !m.referenced))
      for (const m of matches) errors.set(m.row, { kind: 'CONFLICT', error: 'Possible duplicate expense. Supply distinct stable references.' });
  }
  return { writes: writes.filter(w => !errors.has(w.rows[0]!)), errors: errorRows(errors) };
}
