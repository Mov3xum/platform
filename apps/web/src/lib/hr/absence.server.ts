import 'server-only';
import {
  ABSENCE_KIND_META,
  absenceDeciders,
  addDaysToKey,
  canCancelAbsence,
  cleanHrText,
  findAbsenceOverlap,
  formatDateRange,
  formatHrDays,
  hasEmployeeBenefits,
  isEmployedOn,
  isHrId,
  normalizeAbsence,
  summarizeVacation,
  validateAbsenceClose,
  validateAbsenceInput,
  vacationEntitlement,
  vacationYearOf,
  type AbsenceRequest
} from '@platform/shared';
import { withDistributedLock } from '@/lib/distributed-lock';
import {
  canSeePerson,
  getTenantRow,
  hrAudit,
  hrDbError,
  hrFail,
  hrNotify,
  hrOk,
  listTenantRows,
  nowIso,
  pbDate,
  personName,
  type HrContext,
  type HrStoreResult
} from './core.server';

/**
 * Personal (CLAUDE.md § 72) — ledighet och frånvaro.
 *
 * Typen av frånvaro (t.ex. sjuk) är en hälsouppgift: den visas bara för
 * personen själv, närmaste chef och HR-ansvariga, och står aldrig i
 * notiser, audit-rader eller loggar.
 */

/** Hur långt bak frånvaro läses (två semesterår + marginal). */
const HISTORY_DAYS = 800;

/** Alla frånvaroposter i tenanten från `HISTORY_DAYS` bakåt. Anroparen filtrerar på åtkomst. */
export async function loadAbsences(ctx: HrContext): Promise<AbsenceRequest[]> {
  const since = pbDate(addDaysToKey(ctx.today, -HISTORY_DAYS));
  const rows = await listTenantRows(ctx, 'absence_requests', {
    filter: 'start_date >= {:since}',
    params: { since },
    sort: '-start_date'
  });
  return rows.map(normalizeAbsence).filter((a) => a.start);
}

export function decidersFor(ctx: HrContext, employeeId: string): string[] {
  return absenceDeciders({
    employeeId,
    managerId: ctx.recordByUser.get(employeeId)?.manager ?? '',
    hrManagers: ctx.settings.hrManagers,
    leadIds: ctx.leadIds
  });
}

function vacationWarning(ctx: HrContext, userId: string, all: AbsenceRequest[], start: string, days: number): string | null {
  const record = ctx.recordByUser.get(userId);
  if (!record) return null;
  const year = vacationYearOf(start, ctx.settings.vacationYearStartMonth);
  const summary = summarizeVacation(
    vacationEntitlement(record, ctx.settings, year),
    all.filter((a) => a.user === userId),
    year,
    ctx.settings.vacationYearStartMonth,
    ctx.today
  );
  const left = summary.remaining - summary.pending;
  if (days <= left) return null;
  return `Ansökan är på ${formatHrDays(days)} men bara ${formatHrDays(Math.max(0, left))} finns kvar för året. Chefen avgör.`;
}

export interface CreatedAbsence {
  absence: AbsenceRequest;
  warning: string | null;
}

/**
 * Ansökan eller anmälan. `raw.user` får bara anges av HR eller närmaste chef
 * (registrering åt någon som inte kan göra det själv) — då gäller den direkt.
 */
export async function createAbsence(ctx: HrContext, raw: Record<string, unknown>): Promise<HrStoreResult<CreatedAbsence>> {
  const forUser = isHrId(raw.user) && raw.user !== ctx.viewer.id ? raw.user : ctx.viewer.id;
  const onBehalf = forUser !== ctx.viewer.id;
  if (onBehalf && !(ctx.isHr || ctx.reports.includes(forUser))) {
    return hrFail('Du kan bara registrera frånvaro åt dem du är chef för.', 403);
  }
  const record = ctx.recordByUser.get(forUser);
  if (!record) {
    return hrFail(
      onBehalf
        ? 'Personen finns inte i personalregistret.'
        : 'Du finns inte i personalregistret ännu. Be HR lägga upp dig.'
    );
  }
  const parsed = validateAbsenceInput(raw, {
    today: ctx.today,
    vacationYearStartMonth: ctx.settings.vacationYearStartMonth
  });
  if (!parsed.ok) return hrFail(parsed.error);
  const input = parsed.value;
  const meta = ABSENCE_KIND_META[input.kind];
  if (meta.usesVacation && !hasEmployeeBenefits(record.employmentType)) {
    return hrFail('Semester gäller inte för konsulter.');
  }
  if (!isEmployedOn(record, input.start) || (input.end && !isEmployedOn(record, input.end))) {
    return hrFail('Perioden ligger utanför anställningen.');
  }

  try {
    return await withDistributedLock(`hr:absence:${forUser}`, async () => {
      const all = await loadAbsences(ctx);
      const own = all.filter((a) => a.user === forUser);
      const clash = findAbsenceOverlap(own, input.start, input.end, ctx.today);
      if (clash) {
        return hrFail<CreatedAbsence>(
          `Perioden krockar med en frånvaro som redan finns (${formatDateRange(clash.start, clash.end || ctx.today)}).`
        );
      }
      const warning = meta.usesVacation ? vacationWarning(ctx, forUser, all, input.start, input.days) : null;
      // Registrerat av chef eller HR gäller direkt.
      const status = onBehalf ? 'approved' : input.status;
      const row = await ctx.pb.collection('absence_requests').create<Record<string, unknown>>({
        tenant: ctx.viewer.tenant,
        user: forUser,
        kind: input.kind,
        start_date: pbDate(input.start),
        end_date: pbDate(input.end),
        days: input.days,
        half_day: input.halfDay,
        status,
        note: input.note,
        decided_by: onBehalf ? ctx.viewer.id : '',
        decided_at: onBehalf ? nowIso() : ''
      });
      const absence = normalizeAbsence(row);
      await hrAudit(ctx, 'create', 'absence_requests', absence.id, 'status', { status, on_behalf: onBehalf });

      const period = input.end ? formatDateRange(input.start, input.end) : `från ${formatDateRange(input.start, input.start)}`;
      if (onBehalf) {
        await hrNotify(
          ctx,
          'hr_absence_decision',
          [forUser],
          { title: 'Frånvaro har registrerats åt dig', snippet: period, href: '/personal/ledighet' },
          { type: 'absence_requests', id: absence.id }
        );
      } else if (status === 'pending') {
        await hrNotify(
          ctx,
          'hr_absence_request',
          decidersFor(ctx, forUser),
          {
            title: `${personName(ctx, forUser)} ansöker om ledighet`,
            snippet: `${period} · ${formatHrDays(input.days)}`,
            href: '/personal/godkann'
          },
          { type: 'absence_requests', id: absence.id }
        );
      } else {
        // Anmälan: chefen får veta ATT och NÄR — inte varför.
        const manager = record.manager && record.manager !== forUser ? [record.manager] : decidersFor(ctx, forUser);
        await hrNotify(
          ctx,
          'hr_absence_reported',
          manager,
          { title: `${personName(ctx, forUser)} har anmält frånvaro`, snippet: period, href: '/personal/team' },
          { type: 'absence_requests', id: absence.id }
        );
      }
      return hrOk({ absence, warning });
    });
  } catch (err) {
    return hrDbError('absence create', err);
  }
}

async function loadOwnedAbsence(ctx: HrContext, id: unknown): Promise<AbsenceRequest | null> {
  const row = await getTenantRow(ctx, 'absence_requests', id);
  return row ? normalizeAbsence(row) : null;
}

export async function decideAbsence(
  ctx: HrContext,
  raw: { id?: unknown; decision?: unknown; note?: unknown }
): Promise<HrStoreResult<AbsenceRequest>> {
  if (raw.decision !== 'approved' && raw.decision !== 'declined') return hrFail('Välj godkänn eller avslå.');
  const decision = raw.decision;
  const note = cleanHrText(raw.note, 500);
  if (decision === 'declined' && note.length < 3) return hrFail('Skriv en kort motivering när du avslår.');
  if (!isHrId(raw.id)) return hrFail('Ansökan finns inte.', 404);
  try {
    return await withDistributedLock(`hr:absence-row:${String(raw.id)}`, async () => {
      const absence = await loadOwnedAbsence(ctx, raw.id);
      if (!absence) return hrFail<AbsenceRequest>('Ansökan finns inte.', 404);
      if (!decidersFor(ctx, absence.user).includes(ctx.viewer.id)) {
        return hrFail<AbsenceRequest>('Du får inte besluta om den här ansökan.', 403);
      }
      if (absence.status !== 'pending') return hrFail<AbsenceRequest>('Ansökan är redan avgjord.', 409);
      const row = await ctx.pb.collection('absence_requests').update<Record<string, unknown>>(absence.id, {
        status: decision,
        decided_by: ctx.viewer.id,
        decided_at: nowIso(),
        decision_note: note
      });
      await hrAudit(ctx, 'update', 'absence_requests', absence.id, 'status', { status: decision });
      await hrNotify(
        ctx,
        'hr_absence_decision',
        [absence.user],
        {
          title: decision === 'approved' ? 'Din ledighet är godkänd' : 'Din ledighet avslogs',
          snippet: formatDateRange(absence.start, absence.end),
          href: '/personal/ledighet'
        },
        { type: 'absence_requests', id: absence.id }
      );
      return hrOk(normalizeAbsence(row));
    });
  } catch (err) {
    return hrDbError('absence decide', err);
  }
}

export async function cancelAbsence(ctx: HrContext, id: unknown): Promise<HrStoreResult<AbsenceRequest>> {
  try {
    const absence = await loadOwnedAbsence(ctx, id);
    if (!absence) return hrFail('Frånvaron finns inte.', 404);
    const isOwner = absence.user === ctx.viewer.id;
    if (!canCancelAbsence(absence, { isOwner, isHr: ctx.isHr }, ctx.today)) {
      return hrFail(
        isOwner ? 'Ledigheten har redan börjat. Be HR om hjälp om den ska tas bort.' : 'Du får inte ta bort den här frånvaron.',
        isOwner ? 409 : 403
      );
    }
    const wasApproved = absence.status === 'approved';
    const row = await ctx.pb
      .collection('absence_requests')
      .update<Record<string, unknown>>(absence.id, { status: 'cancelled' });
    await hrAudit(ctx, 'update', 'absence_requests', absence.id, 'status', { status: 'cancelled' });
    const period = formatDateRange(absence.start, absence.end || absence.start);
    if (isOwner && wasApproved) {
      await hrNotify(ctx, 'hr_absence_reported', decidersFor(ctx, absence.user), {
        title: `${personName(ctx, absence.user)} har tagit tillbaka en ledighet`,
        snippet: period,
        href: '/personal/team'
      });
    } else if (!isOwner) {
      await hrNotify(ctx, 'hr_absence_decision', [absence.user], {
        title: 'En frånvaro har tagits bort av HR',
        snippet: period,
        href: '/personal/ledighet'
      });
    }
    return hrOk(normalizeAbsence(row));
  } catch (err) {
    return hrDbError('absence cancel', err);
  }
}

/** Friskanmälan: sätter sista dagen på en pågående frånvaro. */
export async function closeAbsence(ctx: HrContext, raw: { id?: unknown; lastDay?: unknown }): Promise<HrStoreResult<AbsenceRequest>> {
  try {
    const absence = await loadOwnedAbsence(ctx, raw.id);
    if (!absence) return hrFail('Frånvaron finns inte.', 404);
    if (!canSeePerson(ctx, absence.user)) return hrFail('Åtkomst nekad.', 403);
    const parsed = validateAbsenceClose(absence, raw.lastDay, ctx.today);
    if (!parsed.ok) return hrFail(parsed.error);
    const row = await ctx.pb.collection('absence_requests').update<Record<string, unknown>>(absence.id, {
      end_date: pbDate(parsed.value.end),
      days: parsed.value.days
    });
    await hrAudit(ctx, 'update', 'absence_requests', absence.id, 'end_date', { closed: true });
    return hrOk(normalizeAbsence(row));
  } catch (err) {
    return hrDbError('absence close', err);
  }
}
