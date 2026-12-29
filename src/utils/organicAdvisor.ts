import type { PublicSmmService } from '../types/smm';
import { calculateOrderCharge } from './panelLogic';

export type EngagementRole =
  | 'views'
  | 'likes'
  | 'reposts'
  | 'custom_comments'
  | 'random_comments'
  | 'comment_likes';

export interface OrganicCompanionSuggestion {
  role: EngagementRole;
  serviceId: number;
  serviceName: string;
  shortLabel: string;
  recommendedQty: number;
  minRangeQty: number;
  maxRangeQty: number;
  ratioLabel: string;
  reason: string;
  estimatedChargeInr: number;
  canSwitchInline: boolean;
}

export interface OrganicMixPlan {
  primaryRole: EngagementRole;
  primaryServiceId: number;
  primaryQty: number;
  primaryChargeInr: number;
  anchorViews: number;
  headline: string;
  summaryTip: string;
  warningTip: string | null;
  pacingTip: string;
  companions: OrganicCompanionSuggestion[];
  totalComboCostInr: number;
  massOrderBundleLines: Array<{
    serviceId: number;
    shortLabel: string;
    quantity: number;
    chargeInr: number;
  }>;
}

export function classifyServiceRole(service: Pick<PublicSmmService, 'id' | 'name' | 'category'>): EngagementRole {
  if (service.id === 2068) return 'views';
  if (service.id === 2726) return 'likes';
  if (service.id === 4036) return 'reposts';
  if (service.id === 385) return 'custom_comments';
  if (service.id === 2067) return 'random_comments';
  if (service.id === 2541) return 'comment_likes';

  const haystack = `${service.name} ${service.category}`.toLowerCase();
  if (haystack.includes('comment like')) return 'comment_likes';
  if (haystack.includes('custom comment')) return 'custom_comments';
  if (haystack.includes('comment')) return 'random_comments';
  if (haystack.includes('repost') || haystack.includes('share')) return 'reposts';
  if (haystack.includes('like')) return 'likes';
  return 'views';
}

function roundOrganicCount(raw: number, min: number, max: number): number {
  const safeRaw = Math.max(min, Math.min(max, raw));
  let step = 1;
  if (safeRaw >= 10_000) step = 500;
  else if (safeRaw >= 1_000) step = 100;
  else if (safeRaw >= 200) step = 25;
  else if (safeRaw >= 50) step = 10;
  else if (safeRaw >= 10) step = 5;
  const rounded = Math.round(safeRaw / step) * step;
  return Math.max(min, Math.min(max, rounded));
}

function clampServiceQty(qty: number, service: Pick<PublicSmmService, 'min' | 'max'>): number {
  return roundOrganicCount(qty, service.min, service.max);
}

export function buildOrganicMixPlan(params: {
  selectedService: PublicSmmService;
  quantity: number;
  catalogServices: PublicSmmService[];
}): OrganicMixPlan {
  const { selectedService, catalogServices } = params;
  const safeQty = Math.max(
    selectedService.min,
    Number.isFinite(params.quantity) && params.quantity > 0 ? Math.floor(params.quantity) : selectedService.min
  );
  const primaryRole = classifyServiceRole(selectedService);

  const findByRole = (role: EngagementRole): PublicSmmService | undefined =>
    catalogServices.find((s) => classifyServiceRole(s) === role);

  const viewsSvc = findByRole('views');
  const likesSvc = findByRole('likes');
  const repostsSvc = findByRole('reposts');
  const customCommentsSvc = findByRole('custom_comments');
  const randomCommentsSvc = findByRole('random_comments');
  const commentLikesSvc = findByRole('comment_likes');

  // Anchor the whole recommendation around realistic Instagram Reel/Post views
  let anchorViews: number;
  if (primaryRole === 'views') {
    anchorViews = safeQty;
  } else if (primaryRole === 'likes') {
    // Healthy IG reels convert ~6% of views into likes (so 60 likes ≈ 1,000 views)
    anchorViews = roundOrganicCount(safeQty / 0.06, 1000, viewsSvc?.max ?? 1_000_000);
  } else if (primaryRole === 'reposts') {
    // Healthy IG reposts average ~1% of views (10 reposts ≈ 1,000 views)
    anchorViews = roundOrganicCount(safeQty / 0.01, 1000, viewsSvc?.max ?? 1_000_000);
  } else if (primaryRole === 'custom_comments' || primaryRole === 'random_comments') {
    // Comments typically sit around ~0.6%–1% of views
    anchorViews = roundOrganicCount(safeQty / 0.008, 1000, viewsSvc?.max ?? 1_000_000);
  } else {
    // Comment likes usually appear on posts with solid view/comment traction
    anchorViews = roundOrganicCount(safeQty * 75, 1500, viewsSvc?.max ?? 1_000_000);
  }

  const targetLikes = likesSvc ? clampServiceQty(anchorViews * 0.06, likesSvc) : 0;
  const targetReposts = repostsSvc ? clampServiceQty(anchorViews * 0.01, repostsSvc) : 0;

  // Use Random Comments on larger view runs (5K+) and Custom Comments on smaller/medium runs
  const preferredCommentSvc =
    anchorViews >= 5000 && randomCommentsSvc ? randomCommentsSvc : customCommentsSvc ?? randomCommentsSvc;
  const preferredCommentRole: EngagementRole =
    preferredCommentSvc && classifyServiceRole(preferredCommentSvc) === 'random_comments'
      ? 'random_comments'
      : 'custom_comments';

  const targetComments = preferredCommentSvc
    ? clampServiceQty(Math.max(preferredCommentSvc.min, anchorViews * 0.007), preferredCommentSvc)
    : 0;

  const companions: OrganicCompanionSuggestion[] = [];

  if (primaryRole !== 'views' && viewsSvc) {
    const recViews = clampServiceQty(anchorViews, viewsSvc);
    companions.push({
      role: 'views',
      serviceId: viewsSvc.id,
      serviceName: viewsSvc.name,
      shortLabel: 'Organic Views',
      recommendedQty: recViews,
      minRangeQty: clampServiceQty(recViews * 0.8, viewsSvc),
      maxRangeQty: clampServiceQty(recViews * 1.25, viewsSvc),
      ratioLabel: 'Base Reach (100%)',
      reason: 'Keeps likes, reposts & comments lower than reach so Insights look 100% natural.',
      estimatedChargeInr: calculateOrderCharge(viewsSvc.ratePer1kInr, recViews),
      canSwitchInline: true,
    });
  }

  if (primaryRole !== 'likes' && likesSvc) {
    const minL = clampServiceQty(anchorViews * 0.05, likesSvc);
    const maxL = clampServiceQty(anchorViews * 0.08, likesSvc);
    companions.push({
      role: 'likes',
      serviceId: likesSvc.id,
      serviceName: likesSvc.name,
      shortLabel: 'Organic Likes',
      recommendedQty: targetLikes,
      minRangeQty: Math.min(minL, targetLikes),
      maxRangeQty: Math.max(maxL, targetLikes),
      ratioLabel: '5% – 8% of views',
      reason: `Real Reels typically earn ${Math.min(minL, targetLikes).toLocaleString()}–${Math.max(maxL, targetLikes).toLocaleString()} likes per ${anchorViews.toLocaleString()} views.`,
      estimatedChargeInr: calculateOrderCharge(likesSvc.ratePer1kInr, targetLikes),
      canSwitchInline: true,
    });
  }

  if (primaryRole !== 'reposts' && repostsSvc) {
    const minR = clampServiceQty(anchorViews * 0.007, repostsSvc);
    const maxR = clampServiceQty(anchorViews * 0.015, repostsSvc);
    companions.push({
      role: 'reposts',
      serviceId: repostsSvc.id,
      serviceName: repostsSvc.name,
      shortLabel: 'Reposts / Shares',
      recommendedQty: targetReposts,
      minRangeQty: Math.min(minR, targetReposts),
      maxRangeQty: Math.max(maxR, targetReposts),
      ratioLabel: '0.8% – 1.5% of views',
      reason: 'Saves & reposts signal Explore/Reels discovery without raising suspicion.',
      estimatedChargeInr: calculateOrderCharge(repostsSvc.ratePer1kInr, targetReposts),
      canSwitchInline: true,
    });
  }

  if (primaryRole !== 'custom_comments' && primaryRole !== 'random_comments' && preferredCommentSvc) {
    const minC = clampServiceQty(Math.max(preferredCommentSvc.min, anchorViews * 0.004), preferredCommentSvc);
    const maxC = clampServiceQty(Math.max(preferredCommentSvc.min, anchorViews * 0.012), preferredCommentSvc);
    companions.push({
      role: preferredCommentRole,
      serviceId: preferredCommentSvc.id,
      serviceName: preferredCommentSvc.name,
      shortLabel: preferredCommentRole === 'random_comments' ? 'Random Comments' : 'Custom Comments',
      recommendedQty: targetComments,
      minRangeQty: Math.min(minC, targetComments),
      maxRangeQty: Math.max(maxC, targetComments),
      ratioLabel: '0.5% – 1.2% of views',
      reason: 'A few natural comments anchor social proof alongside likes & reposts.',
      estimatedChargeInr: calculateOrderCharge(preferredCommentSvc.ratePer1kInr, targetComments),
      canSwitchInline: true,
    });
  }

  if (anchorViews >= 3000 && primaryRole !== 'comment_likes' && commentLikesSvc) {
    const recCl = clampServiceQty(Math.max(commentLikesSvc.min, anchorViews * 0.006), commentLikesSvc);
    companions.push({
      role: 'comment_likes',
      serviceId: commentLikesSvc.id,
      serviceName: commentLikesSvc.name,
      shortLabel: 'Top Comment Likes',
      recommendedQty: recCl,
      minRangeQty: commentLikesSvc.min,
      maxRangeQty: clampServiceQty(recCl * 1.5, commentLikesSvc),
      ratioLabel: 'Boosts pinned comment',
      reason: 'Requires full comment URL — lifts top positive comment visibility cleanly.',
      estimatedChargeInr: calculateOrderCharge(commentLikesSvc.ratePer1kInr, recCl),
      canSwitchInline: false,
    });
  }

  const primaryChargeInr = calculateOrderCharge(selectedService.ratePer1kInr, safeQty);

  // Build Mass Order multi-service bundle using all default-type compatible services (skip custom-text-only or comment-url services)
  const massOrderBundleLines: OrganicMixPlan['massOrderBundleLines'] = [];
  const pushBundle = (svc: PublicSmmService | undefined, qty: number, label: string) => {
    if (!svc) return;
    if (massOrderBundleLines.some((l) => l.serviceId === svc.id)) return;
    massOrderBundleLines.push({
      serviceId: svc.id,
      shortLabel: label,
      quantity: qty,
      chargeInr: calculateOrderCharge(svc.ratePer1kInr, qty),
    });
  };

  pushBundle(selectedService, safeQty, primaryRole === 'views' ? 'Organic Views' : selectedService.name);
  for (const item of companions) {
    if (!item.canSwitchInline) continue;
    const svc = catalogServices.find((s) => s.id === item.serviceId);
    // Custom comments require per-line custom text; keep Mass Order bundle strictly Default link-compatible metrics unless user selects Custom Comments directly
    if (svc && svc.type === 'Default') {
      pushBundle(svc, item.recommendedQty, item.shortLabel);
    }
  }

  const inlineCompanionsTotal = companions
    .filter((c) => c.role !== 'comment_likes')
    .reduce((sum, c) => sum + c.estimatedChargeInr, 0);
  const totalComboCostInr = Math.round((primaryChargeInr + inlineCompanionsTotal) * 100) / 100;

  let warningTip: string | null = null;
  if (primaryRole === 'likes' && safeQty >= 100) {
    warningTip = `Adding ${safeQty.toLocaleString()} Likes without enough Views stands out. Pair with ~${anchorViews.toLocaleString()} Views so Likes stay around 5%–8%.`;
  } else if (primaryRole === 'reposts' && safeQty >= 15) {
    warningTip = `${safeQty.toLocaleString()} Reposts look suspicious on low-view posts. Keep Reposts around 1% of views (~${anchorViews.toLocaleString()} Views).`;
  } else if ((primaryRole === 'custom_comments' || primaryRole === 'random_comments') && safeQty >= 20) {
    warningTip = `High comments without Likes & Views looks artificial. Keep comments near ~1% of views (~${anchorViews.toLocaleString()} Views + ${targetLikes.toLocaleString()} Likes).`;
  }

  const headline =
    primaryRole === 'views'
      ? `Recommended Organic Mix for ${safeQty.toLocaleString()} Views`
      : `Make Your ${safeQty.toLocaleString()} Order Look 100% Real`;

  const summaryTip =
    primaryRole === 'views'
      ? `Real Instagram posts convert ~5%–8% views to Likes, ~1% to Reposts, and ~0.7% to Comments.`
      : `Balanced benchmark for ~${anchorViews.toLocaleString()} post views so ratios match real creator Insights.`;

  const pacingTip =
    'Use Natural S-Curve pacing so views first climb, followed naturally by likes, reposts, and comments over hours.';

  return {
    primaryRole,
    primaryServiceId: selectedService.id,
    primaryQty: safeQty,
    primaryChargeInr,
    anchorViews,
    headline,
    summaryTip,
    warningTip,
    pacingTip,
    companions,
    totalComboCostInr,
    massOrderBundleLines,
  };
}
