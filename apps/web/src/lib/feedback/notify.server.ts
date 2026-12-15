import 'server-only';
import { FEEDBACK_KIND_LABELS, feedbackAreaLabel, type FeedbackKind } from '@platform/shared';
import { configuredAppUrl } from '@/lib/app-integrations/app-url';
import { isEmailConfigured, sendFeedbackNotification } from '@/lib/email';
import { resolveFeedbackNotifyEmails } from '@/lib/feedback-notify';

/**
 * Mejl till den som förvaltar plattformen när ett nytt kort lagts upp under
 * Önskemål & buggar (CLAUDE.md § 49). Mottagare: `MOVEXUM_FEEDBACK_EMAIL` på
 * web-appen, annars standardadressen (`lib/feedback-notify.ts`).
 *
 * BEST-EFFORT: kastar aldrig — ett kort får aldrig misslyckas för att mejlet
 * inte gick fram. Bilagorna mejlas aldrig (bara antalet). Loggen bär status,
 * aldrig adresser eller kortets text.
 */
export async function notifyNewFeedbackCard(card: {
  id: string;
  title: string;
  description: string;
  kind: FeedbackKind;
  area: string;
  attachmentCount: number;
  author: { name: string; email: string };
}): Promise<void> {
  try {
    const recipients = resolveFeedbackNotifyEmails(process.env.MOVEXUM_FEEDBACK_EMAIL, card.author.email);
    if (recipients.length === 0) return;
    if (!isEmailConfigured()) {
      console.warn('[feedback] nytt kort — inget mejl skickat (RESEND_API_KEY saknas på web-appen)');
      return;
    }
    const base = configuredAppUrl();
    // Visningsnamnet faller tillbaka på e-postadressen när namn saknas — den
    // skrivs aldrig ut.
    const authorName = card.author.name && !card.author.name.includes('@') ? card.author.name : 'En kollega';
    await sendFeedbackNotification(recipients, {
      kindLabel: FEEDBACK_KIND_LABELS[card.kind],
      title: card.title,
      areaLabel: feedbackAreaLabel(card.area),
      description: card.description,
      authorName,
      attachmentCount: card.attachmentCount,
      cardUrl: base ? `${base}/onskemal#kort-${card.id}` : undefined
    });
  } catch (err) {
    console.error('[feedback] mejl om nytt kort misslyckades (best-effort)', {
      message: err instanceof Error ? err.message : 'okänt fel'
    });
  }
}
