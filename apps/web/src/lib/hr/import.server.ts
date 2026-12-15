import 'server-only';
import {
  EMPLOYMENT_TYPE_LABELS,
  HR_IMPORT_MAX_ROWS,
  parseHrImportRows,
  vacationYearOf,
  type HrImportRow,
  type VacationYearEntry
} from '@platform/shared';
import { readTableFile } from '@/lib/import/table-file';
import { hrAudit, hrFail, hrOk, saveEmployee, type HrContext, type HrStoreResult } from './core.server';
import type { UploadedFile } from './wellness.server';

/**
 * Personal (CLAUDE.md § 72) — import av personalregistret. Bara HR-ansvariga.
 * Importen skapar inga konton: varje rad matchas på e-post mot en användare
 * som redan är Movexum-personal i tenanten. Varje rad sparas via samma
 * `saveEmployee` som formuläret (samma validering, samma audit).
 */

export interface ImportRowView {
  line: number;
  name: string;
  employmentLabel: string;
  startDate: string;
  managerName: string;
  action: 'create' | 'update' | 'skip';
  note: string;
}

export interface ImportResult {
  rows: ImportRowView[];
  warnings: string[];
  ignoredColumns: string[];
  created: number;
  updated: number;
  skipped: number;
  committed: boolean;
}

async function emailMap(ctx: HrContext): Promise<Map<string, string>> {
  const rows = await ctx.pb.collection('users').getFullList<{ id: string; email?: string }>({
    filter: ctx.pb.filter('tenant = {:tenant}', { tenant: ctx.viewer.tenant }),
    fields: 'id,email',
    batch: 200
  });
  const map = new Map<string, string>();
  for (const u of rows) {
    if (u.email && ctx.people.has(u.id)) map.set(u.email.toLowerCase(), u.id);
  }
  return map;
}

export async function importEmployees(
  ctx: HrContext,
  file: UploadedFile | null,
  commit: boolean
): Promise<HrStoreResult<ImportResult>> {
  if (!ctx.isHr) return hrFail('Bara HR-ansvariga får importera personalregistret.', 403);
  if (!file) return hrFail('Välj en fil.');
  const table = await readTableFile(new File([file.blob], file.name, { type: file.type }), {
    maxRows: HR_IMPORT_MAX_ROWS,
    rowNoun: 'person'
  });
  if ('error' in table) return hrFail(table.error);
  const parsed = parseHrImportRows(table.headers, table.rows);
  if (parsed.error) return hrFail(parsed.error);

  const emails = await emailMap(ctx);
  const year = String(vacationYearOf(ctx.today, ctx.settings.vacationYearStartMonth));
  const warnings = [...parsed.warnings];
  const views: ImportRowView[] = [];
  const plan: Array<{ row: HrImportRow; userId: string; managerId: string; view: ImportRowView }> = [];

  for (const row of parsed.rows) {
    const userId = emails.get(row.email);
    if (!userId) {
      warnings.push(`Rad ${row.line}: ingen i Movexums personal har den e-postadressen. Lägg upp kontot först.`);
      views.push({ line: row.line, name: '', employmentLabel: '', startDate: '', managerName: '', action: 'skip', note: 'Inget konto' });
      continue;
    }
    let managerId = row.managerEmail ? (emails.get(row.managerEmail) ?? '') : '';
    let note = '';
    if (row.managerEmail && !managerId) {
      warnings.push(`Rad ${row.line}: chefen har inget konto. Personen läggs upp utan chef.`);
      note = 'Chefen saknar konto';
    }
    if (managerId === userId) {
      managerId = '';
      note = 'Kan inte vara sin egen chef';
    }
    const view: ImportRowView = {
      line: row.line,
      name: ctx.people.get(userId)?.name ?? '',
      employmentLabel: EMPLOYMENT_TYPE_LABELS[row.employmentType],
      startDate: row.startDate,
      managerName: managerId ? (ctx.people.get(managerId)?.name ?? '') : '',
      action: ctx.recordByUser.has(userId) ? 'update' : 'create',
      note
    };
    views.push(view);
    plan.push({ row, userId, managerId, view });
  }

  let created = 0;
  let updated = 0;
  if (commit) {
    for (const item of plan) {
      const existing = ctx.recordByUser.get(item.userId);
      const vacationYears: Record<string, VacationYearEntry> = { ...(existing?.vacationYears ?? {}) };
      if (item.row.savedDays !== null) {
        vacationYears[year] = { ...(vacationYears[year] ?? {}), saved: item.row.savedDays };
      }
      const saved = await saveEmployee(ctx, {
        user: item.userId,
        employmentType: item.row.employmentType,
        startDate: item.row.startDate || existing?.startDate || '',
        endDate: item.row.endDate || existing?.endDate || '',
        employmentPct: item.row.employmentPct,
        manager: item.managerId || existing?.manager || '',
        vacationDaysPerYear: item.row.vacationDays || existing?.vacationDaysPerYear || 0,
        vacationYears
      });
      if (!saved.ok) {
        item.view.action = 'skip';
        item.view.note = saved.error;
        warnings.push(`Rad ${item.row.line}: ${saved.error}`);
        continue;
      }
      // Nästa rad kan peka på den här personen som chef.
      ctx.recordByUser.set(item.userId, saved.value);
      if (item.view.action === 'create') created++;
      else updated++;
    }
    await hrAudit(ctx, 'create', 'employee_import', ctx.viewer.tenant, 'import', {
      created,
      updated,
      skipped: views.filter((v) => v.action === 'skip').length
    });
  } else {
    created = plan.filter((p) => p.view.action === 'create').length;
    updated = plan.filter((p) => p.view.action === 'update').length;
  }

  return hrOk({
    rows: views,
    warnings,
    ignoredColumns: parsed.ignoredColumns,
    created,
    updated,
    skipped: views.filter((v) => v.action === 'skip').length,
    committed: commit
  });
}
