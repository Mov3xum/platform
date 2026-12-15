import { payrollCsv } from '@platform/shared';
import { hrJsonError, requireHrContext } from '@/lib/hr/http.server';
import { loadPayroll } from '@/lib/hr/reviews.server';

/**
 * Löneunderlaget som fil (CLAUDE.md § 72). Bara HR-ansvariga; varje uttag
 * loggas. Filen är semikolonseparerad med BOM och öppnas i Excel.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const gate = await requireHrContext(request, { write: true });
  if (!gate.ok) return gate.response;
  const url = new URL(request.url);
  const result = await loadPayroll(gate.ctx, url.searchParams.get('from'), url.searchParams.get('to'), { audit: true });
  if (!result.ok) return hrJsonError(result.error, result.status);
  const { from, to, rows } = result.value;
  return new Response(payrollCsv(rows), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="loneunderlag-${from}--${to}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
