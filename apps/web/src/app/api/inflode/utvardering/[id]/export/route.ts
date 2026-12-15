import ExcelJS from 'exceljs';
import { getCurrentUser, getServerPb } from '@/lib/auth.server';
import { hasRole } from '@/lib/rbac';
import { checkRateLimit, recordFailure } from '@/lib/rate-limit';
import { logAgentAction } from '@/lib/core/write/audit';
import { getSurvey, loadSurveyResponseRows } from '@/lib/surveys/store';
import {
  SURVEY_MANAGE_ROLES,
  SURVEY_QUESTION_TYPE_LABEL,
  aggregateSurvey,
  canManageSurveyAudience,
  filterSurveyResponses,
  isSurveyAnswerQuestion,
  isSurveyResultFilterActive,
  parseSurveyResultFilter,
  slugifySurveyText,
  surveyAnonymityGate,
  type Role,
  type SurveyAnswerValue,
  type SurveyQuestion
} from '@platform/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Excel-export av en enkäts resultat (CLAUDE.md § 72). Två blad:
// "Sammanställning" (antal och andel per svarsalternativ, medel per fråga) och
// "Svar" (en rad per inskick). En INTERN enkät exporteras bara som
// sammanställning — en rad per inskick med alla svar bredvid varandra kan
// peka ut en kollega — och bara när anonymitetsregeln släpper igenom urvalet.
// Samma urval som resultatvyn (period, kanal, svar på en val-fråga).

const EXPORT_WINDOW_MS = 10 * 60 * 1000;
const EXPORT_MAX = 20;

/** Neutraliserar formel-injektion: en cell som börjar med = + - @ blir text. */
function safeCell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function answerCells(q: SurveyQuestion, v: SurveyAnswerValue | undefined): (string | number)[] {
  if (q.type === 'matrix') {
    const obj = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    return (q.rows ?? []).map((r) => (typeof obj[r.id] === 'number' ? obj[r.id]! : ''));
  }
  if (v === undefined || v === null) return [''];
  if (Array.isArray(v)) return [safeCell(v.join('; '))];
  if (typeof v === 'number') return [v];
  if (typeof v === 'object') return [''];
  if (q.type === 'yes_no') return [v === 'yes' ? 'Ja' : v === 'no' ? 'Nej' : ''];
  return [safeCell(String(v))];
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response('Inte inloggad.', { status: 401 });
  if (!hasRole(user.roles, [...SURVEY_MANAGE_ROLES]) || !user.tenant) return new Response('Saknar behörighet.', { status: 403 });
  // Bara egna sidor får starta en export (kvoten ska inte gå att dra av utifrån).
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return new Response('Otillåtet anrop.', { status: 403 });

  const { id } = await params;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return new Response('Enkäten finns inte.', { status: 404 });

  const rlKey = `survey-export:${user.id}`;
  if ((await checkRateLimit(rlKey, EXPORT_MAX)).blocked) {
    return new Response('För många exporter. Försök igen om en stund.', { status: 429 });
  }
  await recordFailure(rlKey, EXPORT_WINDOW_MS);

  const pb = await getServerPb();
  const survey = await getSurvey(pb, user.tenant, id);
  if (!survey || survey.is_template) return new Response('Enkäten finns inte.', { status: 404 });
  if (!canManageSurveyAudience(user.roles, survey.audience)) {
    return new Response('Interna enkäter exporteras bara av ledningen.', { status: 403 });
  }

  const url = new URL(request.url);
  const urval = url.searchParams.get('urval') ?? '';
  const cut = urval.indexOf('|');
  const filter = parseSurveyResultFilter(survey.questions, {
    fran: url.searchParams.get('fran') ?? undefined,
    till: url.searchParams.get('till') ?? undefined,
    kanal: url.searchParams.get('kanal') ?? undefined,
    fraga: cut > 0 ? urval.slice(0, cut) : undefined,
    svar: cut > 0 ? urval.slice(cut + 1) : undefined
  });
  const filtered = isSurveyResultFilterActive(filter);
  const { rows, total, incomplete } = await loadSurveyResponseRows(pb, survey);
  const selected = filtered ? filterSurveyResponses(rows, filter) : rows;
  const staff = survey.audience === 'staff';
  const gate = surveyAnonymityGate(survey.audience, incomplete ? rows.length : total, selected.length, filtered);
  if (!gate.ok) return new Response(gate.reason, { status: 409 });

  const summary = aggregateSurvey(survey.questions, selected.map((r) => r.answers), { sortTexts: staff });
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  const sum = wb.addWorksheet('Sammanställning');
  sum.columns = [{ width: 52 }, { width: 34 }, { width: 12 }, { width: 12 }, { width: 12 }];
  sum.addRow([safeCell(survey.name)]).font = { bold: true, size: 14 };
  sum.addRow([`${selected.length} inskick${filtered ? ` i urvalet av ${total}` : ''}${incomplete ? ' (nedre gräns — alla svar kunde inte läsas)' : ''}`]);
  if (staff) sum.addRow(['Intern enkät. Svaren är anonyma och fritextsvar står i bokstavsordning.']);
  sum.addRow([]);
  const head = sum.addRow(['Fråga', 'Svar', 'Antal', 'Andel', 'Medel']);
  head.font = { bold: true };
  for (const q of summary.questions) {
    const type = SURVEY_QUESTION_TYPE_LABEL[q.type];
    if (q.rows) {
      sum.addRow([safeCell(q.prompt), type, q.answered, '', q.average ?? '']);
      for (const r of q.rows) sum.addRow([`   ${safeCell(r.label)}`, '', r.answered, '', r.average ?? '']);
    } else if (q.distribution) {
      sum.addRow([safeCell(q.prompt), type, q.answered, '', q.nps?.score ?? q.average ?? '']);
      for (const d of q.distribution) {
        sum.addRow(['', safeCell(d.label), d.count, q.answered > 0 ? Math.round((d.count / q.answered) * 1000) / 1000 : 0, '']).getCell(4).numFmt = '0 %';
      }
    } else {
      sum.addRow([safeCell(q.prompt), type, q.answered, '', '']);
      for (const t of q.texts ?? []) sum.addRow(['', safeCell(t), '', '', '']);
    }
    sum.addRow([]);
  }

  if (!staff) {
    const sheet = wb.addWorksheet('Svar');
    const questions = survey.questions.filter(isSurveyAnswerQuestion);
    const header: string[] = ['Inkommet', 'Kanal'];
    for (const q of questions) {
      if (q.type === 'matrix') for (const r of q.rows ?? []) header.push(safeCell(`${q.prompt} — ${r.label}`));
      else header.push(safeCell(q.prompt));
    }
    sheet.addRow(header).font = { bold: true };
    sheet.columns.forEach((c) => {
      c.width = 24;
    });
    for (const r of selected) {
      const line: (string | number)[] = [(r.created || '').slice(0, 16).replace('T', ' '), safeCell(r.channel || '')];
      for (const q of questions) line.push(...answerCells(q, r.answers[q.id]));
      sheet.addRow(line);
    }
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  }

  const buffer = await wb.xlsx.writeBuffer();

  // Audit (ISO 27001 A.8.15): vem exporterade vilken enkät, hur många inskick.
  await logAgentAction(pb, {
    actor: { kind: 'user', id: user.id, tenant: user.tenant, roles: user.roles as Role[] },
    action_type: 'update',
    collection: 'surveys',
    record_id: survey.id,
    field: 'export',
    after_value: { name: survey.name, exported: selected.length, audience: survey.audience, filtered }
  }).catch(() => undefined);

  const filename = `${slugifySurveyText(survey.name, 60) || 'enkat'}-resultat.xlsx`;
  return new Response(buffer as ArrayBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
