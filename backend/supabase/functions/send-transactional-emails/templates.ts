export type EmailCategory = 'lifecycle' | 'activity';

export type EmailEventType =
  | 'welcome'
  | 'account_banned'
  | 'account_suspended'
  | 'account_unbanned'
  | 'account_unsuspended'
  | 'account_suspension_expired'
  | 'account_review_submitted_admin'
  | 'account_review_decided'
  | 'idea_approved'
  | 'idea_rejected'
  | 'idea_removed'
  | 'idea_pending_review'
  | 'account_warning'
  | 'moderation_appeal_submitted_admin'
  | 'moderation_appeal_decided'
  | 'collaboration_request'
  | 'role_invited'
  | 'request_accepted'
  | 'request_declined'
  | 'role_filled'
  | 'new_message'
  | 'new_message_digest'
  | 'new_comment'
  | 'idea_upvoted'
  | 'feedback_updated'
  | 'platform_announcement'
  | 'admin_direct_message'
  | 'pending_request_reminder'
  | 'stale_request_followup'
  | 'profile_completion_nudge'
  | 'draft_idea_reminder'
  | 'idea_view_request'
  | 'idea_view_approved';

export interface OutboxEmailRecord {
  id: string;
  idempotency_key: string;
  provider_idempotency_key: string;
  recipient_user_id: string | null;
  recipient_email: string;
  category: EmailCategory;
  event_type: EmailEventType;
  template_payload: Record<string, unknown>;
  attempt_count: number;
  max_attempts: number;
  lock_token: string;
  created_at: string;
}

export interface RenderedEmailContent {
  subject: string;
  html: string;
  text: string;
}

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  return fallback;
}

function asPositiveInt(value: unknown, fallback = 1): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  return fallback;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatUtcTimestamp(isoValue: string): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return isoValue;
  return `${date.toLocaleString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} UTC`;
}

function buildAppUrl(appBaseUrl: string, path: string): string {
  const base = (appBaseUrl || 'https://ideorahq.top').replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

interface LayoutSpec {
  badgeLabel: string;
  badgeTone: 'brand' | 'success' | 'warning' | 'danger';
  heading: string;
  greeting: string;
  paragraphs: string[];
  details?: Array<{ label: string; value: string }>;
  ctaLabel?: string;
  ctaUrl?: string;
  secondaryNote?: string;
  footerNote: string;
  unsubscribeUrl?: string;
}

function splitBodyIntoParagraphs(raw: string, fallback: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [fallback];
  const parts = normalized
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [fallback];
}

const BADGE_COLORS: Record<
  LayoutSpec['badgeTone'],
  { bg: string; border: string; text: string }
> = {
  brand: { bg: '#EFF6FF', border: '#DBEAFE', text: '#2563EB' },
  success: { bg: '#ECFDF5', border: '#A7F3D0', text: '#047857' },
  warning: { bg: '#FFFBEB', border: '#FDE68A', text: '#B45309' },
  danger: { bg: '#FEF2F2', border: '#FECACA', text: '#B91C1C' },
};

function renderBrandedLayout(
  subject: string,
  appBaseUrl: string,
  spec: LayoutSpec
): RenderedEmailContent {
  const badge = BADGE_COLORS[spec.badgeTone];
  const settingsUrl = buildAppUrl(appBaseUrl, '/settings');

  const detailsHtml =
    spec.details && spec.details.length > 0
      ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:20px 0;border-collapse:separate;border-spacing:0;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;">
          <tbody>
            ${spec.details
              .map(
                (item, idx) => `
              <tr>
                <td style="padding:12px 16px;font-size:13px;line-height:1.5;color:#64748B;width:36%;vertical-align:top;${
                  idx > 0 ? 'border-top:1px solid #E2E8F0;' : ''
                }font-weight:600;word-break:normal;overflow-wrap:break-word;">
                  ${escapeHtml(item.label)}
                </td>
                <td style="padding:12px 16px;font-size:13px;line-height:1.5;color:#14213D;vertical-align:top;${
                  idx > 0 ? 'border-top:1px solid #E2E8F0;' : ''
                }word-break:normal;overflow-wrap:break-word;">
                  ${escapeHtml(item.value)}
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '';

  const ctaHtml =
    spec.ctaLabel && spec.ctaUrl
      ? `<div style="margin:24px 0 8px 0;">
          <a href="${escapeHtml(spec.ctaUrl)}" style="display:inline-block;background-color:#2563EB;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;line-height:1.2;padding:12px 24px;border-radius:10px;">
            ${escapeHtml(spec.ctaLabel)}
          </a>
        </div>`
      : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E293B;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px 20px 28px;border-bottom:1px solid #E2E8F0;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <span style="display:inline-block;width:10px;height:10px;border-radius:999px;background-color:#2563EB;margin-right:8px;vertical-align:middle;"></span>
                    <span style="font-size:18px;font-weight:600;letter-spacing:-0.02em;color:#14213D;vertical-align:middle;">IDEORA</span>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:0.03em;text-transform:uppercase;background-color:${badge.bg};border:1px solid ${badge.border};color:${badge.text};">
                      ${escapeHtml(spec.badgeLabel)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;font-weight:600;color:#14213D;word-break:normal;overflow-wrap:break-word;">
                ${escapeHtml(spec.heading)}
              </h1>
              <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#1E293B;word-break:normal;overflow-wrap:break-word;">
                ${escapeHtml(spec.greeting)}
              </p>
              ${spec.paragraphs
                .map(
                  (p) =>
                    `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;word-break:normal;overflow-wrap:break-word;">${escapeHtml(
                      p
                    )}</p>`
                )
                .join('')}
              ${detailsHtml}
              ${ctaHtml}
              ${
                spec.secondaryNote
                  ? `<p style="margin:16px 0 0 0;font-size:13px;line-height:1.5;color:#64748B;word-break:normal;overflow-wrap:break-word;">${escapeHtml(
                      spec.secondaryNote
                    )}</p>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <p style="margin:0 0 6px 0;font-size:12px;line-height:1.5;color:#64748B;word-break:normal;overflow-wrap:break-word;">
                ${escapeHtml(spec.footerNote)}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#94A3B8;">
                Ideora — Where unfinished ideas meet the people who build them.
                <a href="${escapeHtml(settingsUrl)}" style="color:#2563EB;text-decoration:underline;margin-left:6px;">Notification settings</a>
                ${
                  spec.unsubscribeUrl
                    ? `<a href="${escapeHtml(spec.unsubscribeUrl)}" style="color:#2563EB;text-decoration:underline;margin-left:10px;">Unsubscribe from announcements</a>`
                    : ''
                }
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines: string[] = [
    `IDEORA — ${spec.heading}`,
    '',
    spec.greeting,
    '',
    ...spec.paragraphs,
  ];
  if (spec.details && spec.details.length > 0) {
    textLines.push('');
    for (const d of spec.details) {
      textLines.push(`${d.label}: ${d.value}`);
    }
  }
  if (spec.ctaLabel && spec.ctaUrl) {
    textLines.push('', `${spec.ctaLabel}: ${spec.ctaUrl}`);
  }
  if (spec.secondaryNote) {
    textLines.push('', spec.secondaryNote);
  }
  textLines.push('', '---', spec.footerNote, `Manage notification settings: ${settingsUrl}`);
  if (spec.unsubscribeUrl) {
    textLines.push(`Unsubscribe from announcement emails: ${spec.unsubscribeUrl}`);
  }

  return {
    subject,
    html,
    text: textLines.join('\n'),
  };
}

export function renderOutboxEmail(
  item: OutboxEmailRecord,
  appBaseUrl = 'https://ideorahq.top',
  options?: { unsubscribeUrl?: string }
): RenderedEmailContent {
  const payload = item.template_payload || {};
  const recipientName = asString(payload.recipient_name || payload.full_name, 'Builder');
  const actorName = asString(payload.actor_name, 'A builder');
  const actorHandle = asString(payload.actor_username);
  const actorDisplay = actorHandle ? `${actorName} (@${actorHandle})` : actorName;
  const ideaTitle = asString(payload.idea_title);

  switch (item.event_type) {
    case 'welcome': {
      const subject = 'Welcome to Ideora — Start building unfinished ideas';
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Welcome',
        badgeTone: 'brand',
        heading: 'Welcome to Ideora',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Your Ideora account is verified and ready. You can now publish early-stage concepts, define the builder roles you need, and team up with collaborators who bring ideas to life.',
          'Explore active ideas or update your skills and discovery settings so compatible builders can find you.',
        ],
        ctaLabel: 'Open Your Workspace',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.dashboard_path, '/dashboard')),
        secondaryNote: `Or browse community initiatives at ${buildAppUrl(
          appBaseUrl,
          asString(payload.explore_path, '/explore')
        )}.`,
        footerNote:
          'You received this account confirmation email because a new Ideora account was verified with this address.',
      });
    }

    case 'account_banned': {
      const reason = asString(payload.reason);
      const reviewUrl = buildAppUrl(appBaseUrl, asString(payload.review_path, '/account-restricted'));
      const subject = 'Important: Your Ideora account has been banned';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Account Status', value: 'Banned' },
      ];
      if (reason) {
        details.push({ label: 'Recorded Reason', value: reason });
      }
      details.push({ label: 'Appeal Process', value: 'Submit a Review Request at /account-restricted' });

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Account Restricted',
        badgeTone: 'danger',
        heading: 'Account Banned',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Your Ideora account has been permanently banned, and access to protected Ideora workspaces and community features is currently restricted.',
          'If you believe this decision was made in error or would like our moderation team to review your case, sign in to Ideora to open your Account Restriction page and submit a review request.',
        ],
        details,
        ctaLabel: 'Request a Review',
        ctaUrl: reviewUrl,
        secondaryNote:
          'A review request does not automatically restore access; all appeals are evaluated by an authorized administrator.',
        footerNote:
          'This is a mandatory account security notice regarding a change to your Ideora account status.',
      });
    }

    case 'account_suspended': {
      const reason = asString(payload.reason);
      const hasExpiry = asBoolean(payload.has_expiry, false);
      const suspendedUntil = asString(payload.suspended_until);
      const reviewUrl = buildAppUrl(appBaseUrl, asString(payload.review_path, '/account-restricted'));
      const subject = 'Notice: Your Ideora account has been temporarily suspended';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Account Status', value: 'Temporarily Suspended' },
      ];
      if (reason) {
        details.push({ label: 'Reason', value: reason });
      }
      if (hasExpiry && suspendedUntil) {
        details.push({ label: 'Expected Restoration', value: formatUtcTimestamp(suspendedUntil) });
      } else {
        details.push({
          label: 'Suspension Duration',
          value: 'Active pending an authorized administrator review (no fixed expiry date set)',
        });
      }

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Account Suspended',
        badgeTone: 'warning',
        heading: 'Account Temporarily Suspended',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Your Ideora account has been temporarily suspended. During this restriction period, access to authenticated platform workspaces and actions is disabled.',
          hasExpiry && suspendedUntil
            ? 'Your account is scheduled to regain access automatically once the suspension expiry time passes.'
            : 'No automatic expiry timestamp was attached to this restriction; access remains paused pending an authorized administrator decision.',
        ],
        details,
        ctaLabel: 'View Status or Request Review',
        ctaUrl: reviewUrl,
        secondaryNote:
          'You may submit one review request if you believe this suspension was applied in error.',
        footerNote:
          'This is a mandatory account security notice regarding a temporary restriction on your Ideora account.',
      });
    }

    case 'account_unbanned': {
      const viaAppeal = asBoolean(payload.via_appeal, false);
      const adminNotes = asString(payload.admin_notes);
      const subject = viaAppeal
        ? 'Account Review Approved — Your Ideora access is restored'
        : 'Your Ideora account access has been restored';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Account Status', value: 'Active' },
      ];
      if (adminNotes) {
        details.push({ label: 'Moderator Notes', value: adminNotes });
      }

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Access Restored',
        badgeTone: 'success',
        heading: viaAppeal ? 'Appeal Approved — Account Restored' : 'Account Unbanned',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          viaAppeal
            ? 'Our moderation team has approved your account review request and lifted your account ban. Full access to Ideora has been restored.'
            : 'An administrator has lifted the ban on your Ideora account and restored your access to the platform.',
          'Thank you for helping keep Ideora a constructive community for builders and creators.',
        ],
        details,
        ctaLabel: 'Return to Ideora',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.dashboard_path, '/dashboard')),
        footerNote: 'This is a mandatory account security confirmation from Ideora.',
      });
    }

    case 'account_unsuspended': {
      const viaAppeal = asBoolean(payload.via_appeal, false);
      const adminNotes = asString(payload.admin_notes);
      const subject = viaAppeal
        ? 'Account Review Approved — Your suspension has been lifted'
        : 'Your Ideora suspension has been lifted';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Account Status', value: 'Active' },
      ];
      if (adminNotes) {
        details.push({ label: 'Moderator Notes', value: adminNotes });
      }

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Suspension Lifted',
        badgeTone: 'success',
        heading: 'Account Access Restored',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          viaAppeal
            ? 'Your review request was approved and the temporary suspension on your Ideora account has been lifted.'
            : 'An administrator has lifted the temporary suspension on your Ideora account. You now have full access to your workspace, ideas, and messages.',
        ],
        details,
        ctaLabel: 'Open Workspace',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.dashboard_path, '/dashboard')),
        footerNote: 'This is a mandatory account security confirmation from Ideora.',
      });
    }

    case 'account_suspension_expired': {
      const subject = 'Your Ideora temporary suspension has ended';
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Suspension Expired',
        badgeTone: 'success',
        heading: 'Account Automatically Restored',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Your temporary suspension period on Ideora has ended and your account has returned to active status automatically.',
          'You can now sign in and resume collaborating with builders across the platform.',
        ],
        details: [{ label: 'Account Status', value: 'Active' }],
        ctaLabel: 'Open Workspace',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.dashboard_path, '/dashboard')),
        footerNote: 'This is a mandatory account lifecycle confirmation from Ideora.',
      });
    }

    case 'account_review_submitted_admin': {
      const reqHandle = asString(payload.requester_username, 'user');
      const reqName = asString(payload.requester_name, `@${reqHandle}`);
      const subject = `[Admin] Account review request from @${reqHandle}`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Admin Review',
        badgeTone: 'warning',
        heading: 'New Account Review Request',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `${reqName} (@${reqHandle}) submitted a new review appeal for a restricted account.`,
          'Open the Admin Users Console to inspect their full explanation, review the restriction history, and approve or decline the request.',
        ],
        ctaLabel: 'Review in Admin Center',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.admin_users_path, '/admin/users')),
        footerNote: 'Mandatory administrator moderation alert from Ideora.',
      });
    }

    case 'account_review_decided': {
      const decision = asString(payload.decision, 'reviewed');
      const adminNotes = asString(payload.admin_notes);
      const subject = 'Update on your Ideora account review request';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Review Decision', value: decision.toUpperCase() },
      ];
      if (adminNotes) {
        details.push({ label: 'Moderator Notes', value: adminNotes });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Review Update',
        badgeTone: 'warning',
        heading: 'Account Review Decision',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Our moderation team has completed reviewing your account review request. Based on this review, the current restriction remains in place.',
          'You can sign in to view the updated status details on your restriction page.',
        ],
        details,
        ctaLabel: 'View Review Status',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.review_path, '/account-restricted')),
        footerNote: 'This is a mandatory account security update regarding your review request.',
      });
    }

    case 'idea_approved': {
      const targetTitle = ideaTitle || 'Your Ideora idea';
      const reason = asString(payload.reason);
      const subject = `Approved: "${targetTitle}" is now live on Ideora`;
      const details: Array<{ label: string; value: string }> = [
        { label: 'Idea', value: targetTitle },
        { label: 'Moderation Status', value: 'Approved' },
      ];
      if (reason) {
        details.push({ label: 'Moderator Notes', value: reason });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Idea Approved',
        badgeTone: 'success',
        heading: 'Your Idea Is Approved',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `Great news — "${targetTitle}" passed moderation review and is now visible to builders across Ideora.`
          ),
        ],
        details,
        ctaLabel: 'View Your Idea',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'This is a mandatory moderation outcome notification from Ideora.',
      });
    }

    case 'idea_pending_review': {
      const targetTitle = ideaTitle || 'Your Ideora idea';
      const reason = asString(payload.reason);
      const subject = `Under Review: "${targetTitle}" is queued for moderation`;
      const details: Array<{ label: string; value: string }> = [
        { label: 'Idea', value: targetTitle },
        { label: 'Moderation Status', value: 'Pending Review' },
      ];
      if (reason) {
        details.push({ label: 'Review Context', value: reason });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Pending Review',
        badgeTone: 'warning',
        heading: 'Idea Queued for Moderation Review',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `"${targetTitle}" has been placed in our moderation review queue before appearing in public discovery.`
          ),
          'You will receive another confirmation email as soon as an Ideora moderator completes the review.',
        ],
        details,
        ctaLabel: 'Check Idea Status',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'This is a mandatory moderation status notice from Ideora.',
      });
    }

    case 'idea_rejected': {
      const targetTitle = ideaTitle || 'Your Ideora idea';
      const reason = asString(payload.reason);
      const subject = `Moderation Update: "${targetTitle}" was not approved`;
      const details: Array<{ label: string; value: string }> = [
        { label: 'Idea', value: targetTitle },
        { label: 'Moderation Status', value: 'Rejected' },
      ];
      if (reason) {
        details.push({ label: 'Reason', value: reason });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Idea Rejected',
        badgeTone: 'danger',
        heading: 'Idea Not Approved for Public Listing',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `"${targetTitle}" was reviewed by Ideora moderation and was not approved for public discovery.`
          ),
          'You can view details in your Notifications Center and submit a moderation appeal if you believe this decision needs another look.',
        ],
        details,
        ctaLabel: 'View Details or Appeal',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'This is a mandatory moderation decision notice from Ideora.',
      });
    }

    case 'idea_removed': {
      const targetTitle = ideaTitle || 'Your Ideora idea';
      const reason = asString(payload.reason);
      const subject = `Notice: "${targetTitle}" was removed from Ideora`;
      const details: Array<{ label: string; value: string }> = [
        { label: 'Idea', value: targetTitle },
        { label: 'Moderation Status', value: 'Removed' },
      ];
      if (reason) {
        details.push({ label: 'Reason', value: reason });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Content Removed',
        badgeTone: 'danger',
        heading: 'Idea Removed by Moderation',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `"${targetTitle}" has been removed from Ideora following a moderation review.`
          ),
          'If you believe this removal was made in error, review the decision in Notifications and submit an appeal.',
        ],
        details,
        ctaLabel: 'Open Notifications',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'This is a mandatory moderation enforcement notice from Ideora.',
      });
    }

    case 'account_warning': {
      const category = asString(payload.category, 'community guidelines');
      const targetType = asString(payload.target_type, 'submission');
      const reason = asString(payload.reason);
      const subject = 'Important: Ideora community safety warning on your account';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Target Surface', value: targetType },
        { label: 'Category', value: category.replace(/_/g, ' ') },
      ];
      if (reason) {
        details.push({ label: 'Details', value: reason });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Safety Warning',
        badgeTone: 'warning',
        heading: 'Community Safety Warning Issued',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `A recent ${targetType} on your Ideora account triggered a moderation safety warning. Repeated violations may lead to a temporary suspension.`
          ),
          'You can review this warning inside your Notifications Center or submit an appeal for a human moderator to review.',
        ],
        details,
        ctaLabel: 'Review or Appeal Warning',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.appeal_path, '/notifications')),
        footerNote: 'This is a mandatory account safety notice from Ideora.',
      });
    }

    case 'moderation_appeal_submitted_admin': {
      const reqHandle = asString(payload.requester_username, 'user');
      const reqName = asString(payload.requester_name, `@${reqHandle}`);
      const targetType = asString(payload.target_type, 'content');
      const subject = `[Admin] Moderation appeal from @${reqHandle} (${targetType})`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Moderation Appeal',
        badgeTone: 'warning',
        heading: 'New Content Moderation Appeal',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `${reqName} (@${reqHandle}) submitted a moderation appeal regarding a ${targetType} decision.`,
          'Open the Admin Reports & Appeals Console to inspect the moderation log and approve or decline the appeal.',
        ],
        ctaLabel: 'Open Moderation Appeals',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.admin_reports_path, '/admin/reports?tab=appeals')),
        footerNote: 'Mandatory administrator moderation alert from Ideora.',
      });
    }

    case 'moderation_appeal_decided': {
      const decision = asString(payload.decision, 'reviewed');
      const targetType = asString(payload.target_type, 'content');
      const adminNotes = asString(payload.admin_notes);
      const isApproved = decision.toLowerCase() === 'approved';
      const subject = isApproved
        ? 'Your Ideora moderation appeal was approved'
        : 'Update on your Ideora moderation appeal';
      const details: Array<{ label: string; value: string }> = [
        { label: 'Appeal Target', value: targetType },
        { label: 'Decision', value: decision.toUpperCase() },
      ];
      if (adminNotes) {
        details.push({ label: 'Moderator Notes', value: adminNotes });
      }
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: isApproved ? 'Appeal Approved' : 'Appeal Update',
        badgeTone: isApproved ? 'success' : 'warning',
        heading: isApproved ? 'Moderation Appeal Approved' : 'Moderation Appeal Decision',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          isApproved
            ? `A moderator has approved your appeal regarding your ${targetType} decision and restored eligibility where applicable.`
            : `A moderator has reviewed your appeal regarding your ${targetType} decision and kept the current determination in place.`,
        ],
        details,
        ctaLabel: 'View in Notifications',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'This is a mandatory moderation appeal confirmation from Ideora.',
      });
    }

    case 'role_invited': {
      const subject = ideaTitle
        ? `${actorName} invited you to collaborate on "${ideaTitle}"`
        : `${actorName} sent you a role invitation on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Role Invitation',
        badgeTone: 'brand',
        heading: 'You Received a Role Invitation',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} invited you to join an initiative on Ideora.`
          ),
          'Review the invitation details in your workspace and respond when ready.',
        ],
        ctaLabel: 'View Invitation',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard')),
        footerNote: 'You are receiving this email because collaboration request emails are enabled in your Settings.',
      });
    }

    case 'idea_view_request': {
      const subject = ideaTitle
        ? `New request to view your idea "${ideaTitle}"`
        : `${actorName} requested to view your idea on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'View Request',
        badgeTone: 'brand',
        heading: 'Request to View Full Idea',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} requested read-only access to view your idea on Ideora.`
          ),
          'Approving view access only lets them read the full idea so they can decide whether to apply — it does not add them to your project team or fill any role seat.',
        ],
        ctaLabel: 'Review View Request',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard')),
        footerNote: 'You can customize activity email notifications anytime in Settings.',
      });
    }

    case 'idea_view_approved': {
      const subject = ideaTitle
        ? `View access approved for "${ideaTitle}"`
        : `${actorName} approved your request to view their idea`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Access Approved',
        badgeTone: 'success',
        heading: 'Full Idea Unlocked',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} approved your request to read the full details of their idea on Ideora.`
          ),
          'Open the idea page to read the full concept. If it matches your skills, you can apply for an open role anytime.',
        ],
        ctaLabel: 'Read Full Idea',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard')),
        footerNote: 'You can customize activity email notifications anytime in Settings.',
      });
    }

    case 'collaboration_request': {
      const subject = ideaTitle
        ? `New collaboration request for "${ideaTitle}"`
        : `${actorName} wants to collaborate with you on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Collaboration',
        badgeTone: 'brand',
        heading: 'New Collaboration Request',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} sent you a new collaboration request on Ideora.`
          ),
          'Open your workspace dashboard to review their profile and accept or decline.',
        ],
        ctaLabel: 'Review Request',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard')),
        footerNote: 'You can customize collaboration request emails anytime in Settings.',
      });
    }

    case 'request_accepted': {
      const subject = ideaTitle
        ? `Your collaboration request for "${ideaTitle}" was accepted`
        : `${actorName} accepted your collaboration request on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Accepted',
        badgeTone: 'success',
        heading: 'Collaboration Request Accepted',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} accepted your collaboration request on Ideora.`
          ),
          'Jump into Messages or your Project Workspace to coordinate next steps.',
        ],
        ctaLabel: 'Open Workspace',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard')),
        footerNote: 'You can customize collaboration update emails anytime in Settings.',
      });
    }

    case 'request_declined': {
      const subject = 'Update on your Ideora collaboration request';
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Request Update',
        badgeTone: 'brand',
        heading: 'Collaboration Request Update',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            'There is an update on one of your recent collaboration requests on Ideora.'
          ),
          'Explore other open roles matching your skills across the platform.',
        ],
        ctaLabel: 'Explore Opportunities',
        ctaUrl: buildAppUrl(appBaseUrl, '/explore'),
        footerNote: 'You can customize collaboration update emails anytime in Settings.',
      });
    }

    case 'role_filled': {
      const subject = ideaTitle
        ? `Role update for "${ideaTitle}"`
        : 'An open role you applied to has been filled';
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Role Filled',
        badgeTone: 'brand',
        heading: 'Role Position Filled',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            'An open role you applied to on Ideora has now been filled.'
          ),
          'Discover more active ideas currently looking for builders with your background.',
        ],
        ctaLabel: 'Browse Open Roles',
        ctaUrl: buildAppUrl(appBaseUrl, '/explore'),
        footerNote: 'You can customize role update emails anytime in Settings.',
      });
    }

    case 'new_message': {
      // PRIVACY RULE: Never render or expose message body text in direct message emails.
      const subject = `New direct message from ${actorName} on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'New Message',
        badgeTone: 'brand',
        heading: 'You Have a New Direct Message',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `${actorDisplay} sent you a new direct message on Ideora.`,
          'For your privacy, message contents are kept inside your encrypted workspace and are never included in email previews.',
        ],
        ctaLabel: 'Open Messages',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.messages_path, '/messages')),
        secondaryNote:
          'To keep your inbox quiet, any extra messages sent over the next 15 minutes will be grouped into a single follow-up summary if they remain unread.',
        footerNote: 'You can turn direct message email alerts on or off in Settings.',
      });
    }

    case 'new_message_digest': {
      // PRIVACY RULE: Never render or expose message body text in digest emails.
      const unreadCount = asPositiveInt(
        payload.total_unread_count ?? payload.additional_unread_count,
        1
      );
      const countLabel = unreadCount === 1 ? '1 unread message' : `${unreadCount} unread messages`;
      const subject = `${actorName} sent ${countLabel} on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Unread Messages',
        badgeTone: 'brand',
        heading: 'You Still Have Unread Messages',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `${actorDisplay} sent ${countLabel} that are still waiting for you on Ideora.`,
          'Open Ideora Messages to read and reply securely. For privacy, message text is not shown in emails.',
        ],
        details: [
          { label: 'Conversation With', value: actorDisplay },
          { label: 'Unread Messages', value: String(unreadCount) },
        ],
        ctaLabel: 'View Unread Messages',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.messages_path, '/messages')),
        footerNote: 'You can adjust direct message email preferences anytime in Settings.',
      });
    }

    case 'new_comment': {
      const subject = ideaTitle
        ? `${actorName} commented on "${ideaTitle}"`
        : `${actorName} posted a new comment on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Discussion',
        badgeTone: 'brand',
        heading: 'New Comment on Your Idea',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            `${actorDisplay} left a comment on your idea.`
          ),
        ],
        ctaLabel: 'View Discussion',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'You can customize idea activity emails anytime in Settings.',
      });
    }

    case 'idea_upvoted': {
      const subject = ideaTitle
        ? `${actorName} upvoted "${ideaTitle}"`
        : `${actorName} upvoted your idea on Ideora`;
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Upvote',
        badgeTone: 'brand',
        heading: 'Your Idea Received an Upvote',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(payload.summary_line, `${actorDisplay} upvoted your idea on Ideora.`),
        ],
        ctaLabel: 'View Idea',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/notifications')),
        footerNote: 'You can customize idea activity emails anytime in Settings.',
      });
    }

    case 'feedback_updated': {
      const subject = asString(payload.title, 'Your Ideora feedback was updated');
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Feedback Update',
        badgeTone: 'brand',
        heading: asString(payload.title, 'Feedback Status Updated'),
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          asString(
            payload.summary_line,
            'An Ideora administrator updated the status of your feedback submission.'
          ),
        ],
        ctaLabel: 'View Feedback Center',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/feedback')),
        footerNote: 'You can customize activity email preferences anytime in Settings.',
      });
    }

    case 'pending_request_reminder': {
      const reqName = asString(payload.requester_name, 'A builder');
      const reqHandle = asString(payload.requester_username);
      const reqDisplay = reqHandle ? `${reqName} (@${reqHandle})` : reqName;
      const roleTitle = asString(payload.role_title, 'Collaborator');
      const tier = asString(payload.escalation_tier, '48h');
      const daysWaiting = asPositiveInt(payload.days_waiting, tier === '7d' ? 7 : 2);
      const isSevenDay = tier === '7d';
      const subject = ideaTitle
        ? `${isSevenDay ? 'Reminder: ' : ''}${reqName} is waiting for a reply on "${ideaTitle}"`
        : `${reqName} is waiting on your collaboration request on Ideora`;

      const details: Array<{ label: string; value: string }> = [
        { label: 'Applicant', value: reqDisplay },
        { label: 'Requested Role', value: roleTitle },
        { label: 'Waiting Time', value: `${daysWaiting} day${daysWaiting === 1 ? '' : 's'}` },
      ];
      if (ideaTitle) {
        details.unshift({ label: 'Idea', value: ideaTitle });
      }

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: isSevenDay ? '7-Day Reminder' : 'Pending Request',
        badgeTone: isSevenDay ? 'warning' : 'brand',
        heading: isSevenDay
          ? 'Collaboration Request Waiting 7+ Days'
          : 'You Have a Pending Collaboration Request',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `${reqDisplay} requested to collaborate with you ${daysWaiting} day${
            daysWaiting === 1 ? '' : 's'
          } ago and is still awaiting a decision.`,
          'Quickly accept, decline, or message them from your Ideora Dashboard so momentum stays strong.',
        ],
        details,
        ctaLabel: 'Review Request',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard?tab=incoming')),
        footerNote:
          'You are receiving this reminder because collaboration request emails are enabled in your Settings.',
      });
    }

    case 'stale_request_followup': {
      const roleTitle = asString(payload.role_title, 'Collaborator');
      const daysWaiting = asPositiveInt(payload.days_waiting, 14);
      const subject = ideaTitle
        ? `Your application for "${ideaTitle}" has been pending ${daysWaiting} days`
        : `Your collaboration request on Ideora has been pending ${daysWaiting} days`;

      const details: Array<{ label: string; value: string }> = [
        { label: 'Role', value: roleTitle },
        { label: 'Time Pending', value: `${daysWaiting} days` },
      ];
      if (ideaTitle) {
        details.unshift({ label: 'Idea', value: ideaTitle });
      }

      const exploreUrl = buildAppUrl(appBaseUrl, asString(payload.explore_path, '/match'));
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Application Update',
        badgeTone: 'brand',
        heading: 'Follow Up or Explore New Projects',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          `Your collaboration request has been awaiting a reply for ${daysWaiting} days.`,
          'You can send a polite follow-up in Messages, withdraw the request if your plans changed, or discover active teams matched to your skills on Ideora Match.',
        ],
        details,
        ctaLabel: 'Manage Application',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard?tab=sent')),
        secondaryNote: `Looking for faster-moving builds? Check Ideora Match at ${exploreUrl}.`,
        footerNote:
          'You can adjust collaboration update email preferences anytime in Settings.',
      });
    }

    case 'profile_completion_nudge': {
      const missingItems: string[] = [];
      if (asBoolean(payload.missing_bio, true)) missingItems.push('Short Bio');
      if (asBoolean(payload.missing_skills, true)) missingItems.push('Skills');
      if (asBoolean(payload.missing_roles, true)) missingItems.push('Preferred Roles');
      const subject = 'Finish your Ideora builder profile to unlock better matches';

      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Complete Profile',
        badgeTone: 'brand',
        heading: 'Complete Your Builder Profile',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          'Founders and collaborators check your bio and skills before accepting collaboration requests — and Ideora Match uses them to recommend relevant projects.',
          'Take two minutes to add your background so teams can find and trust you faster.',
        ],
        details:
          missingItems.length > 0
            ? [{ label: 'Recommended Additions', value: missingItems.join(', ') }]
            : undefined,
        ctaLabel: 'Complete Your Profile',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/settings')),
        footerNote:
          'You are receiving this onboarding tip because announcement emails are enabled in your Settings.',
        unsubscribeUrl: options?.unsubscribeUrl,
      });
    }

    case 'draft_idea_reminder': {
      const subject = ideaTitle
        ? `Finish & publish your draft "${ideaTitle}" on Ideora`
        : 'Your saved draft idea is waiting on Ideora';
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Saved Draft',
        badgeTone: 'brand',
        heading: 'Ready to Publish Your Idea Draft?',
        greeting: `Hi ${recipientName},`,
        paragraphs: [
          ideaTitle
            ? `Your draft idea "${ideaTitle}" is saved safely in your workspace and ready whenever you want to invite collaborators.`
            : 'You have an unpublished idea draft waiting in your Ideora workspace.',
          'Publishing makes your concept discoverable to engineers, designers, and co-founders looking to build.',
        ],
        ctaLabel: 'Finish & Publish Idea',
        ctaUrl: buildAppUrl(appBaseUrl, asString(payload.action_path, '/dashboard?tab=ideas')),
        footerNote:
          'You can adjust idea activity email preferences anytime in Settings.',
      });
    }

    case 'admin_direct_message': {
      const subject = asString(payload.title, 'Message from the Ideora Team');
      const isEssential =
        asString(payload.communication_class) === 'essential_account' ||
        item.category === 'lifecycle';
      const bodyParagraphs = splitBodyIntoParagraphs(
        asString(payload.message_body, asString(payload.summary_line)),
        'Please check your Ideora notifications for details from the team.'
      );
      const ctaLabel = asString(payload.cta_label, 'Open Notifications');
      const actionPath = asString(payload.action_path, '/notifications');
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: isEssential ? 'Account Notice' : 'Direct Notice',
        badgeTone: isEssential ? 'warning' : 'brand',
        heading: subject,
        greeting: `Hi ${recipientName},`,
        paragraphs: bodyParagraphs,
        ctaLabel,
        ctaUrl: buildAppUrl(appBaseUrl, actionPath),
        footerNote: isEssential
          ? 'This is an essential account communication sent by an Ideora administrator.'
          : 'You are receiving this message because platform announcement & admin notice emails are enabled in your Settings.',
        unsubscribeUrl: !isEssential ? options?.unsubscribeUrl : undefined,
      });
    }

    case 'platform_announcement':
    default: {
      const subject = asString(payload.title, 'Update from Ideora');
      const bodyParagraphs = splitBodyIntoParagraphs(
        asString(payload.message_body, asString(payload.summary_line)),
        'Check your Ideora workspace for the latest updates.'
      );
      const ctaLabel = asString(payload.cta_label, 'Open Ideora');
      const actionPath = asString(payload.action_path, '/dashboard');
      return renderBrandedLayout(subject, appBaseUrl, {
        badgeLabel: 'Platform Update',
        badgeTone: 'brand',
        heading: subject,
        greeting: `Hi ${recipientName},`,
        paragraphs: bodyParagraphs,
        ctaLabel,
        ctaUrl: buildAppUrl(appBaseUrl, actionPath),
        footerNote: 'You are receiving this announcement because Platform Announcements emails are enabled in your Settings.',
        unsubscribeUrl: item.category === 'activity' ? options?.unsubscribeUrl : undefined,
      });
    }
  }
}
