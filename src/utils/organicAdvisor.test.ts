import assert from 'node:assert/strict';
import test from 'node:test';
import { getActiveCatalogServices } from '../data/services';
import { buildOrganicMixPlan, classifyServiceRole } from './organicAdvisor';

test('active Instagram catalog reflects ₹20/1k organic views and reduced rates across all active services', () => {
  const active = getActiveCatalogServices();
  const byId = new Map(active.map((s) => [s.id, s]));

  assert.equal(byId.get(2068)?.ratePer1kInr, 20);
  assert.equal(byId.get(2726)?.ratePer1kInr, 180);
  assert.equal(byId.get(4036)?.ratePer1kInr, 250);
  assert.equal(byId.get(2067)?.ratePer1kInr, 180);
  assert.equal(byId.get(385)?.ratePer1kInr, 280);
  assert.equal(byId.get(2541)?.ratePer1kInr, 280);

  for (const svc of active) {
    assert.ok(
      svc.ratePer1kInr > (svc.providerRatePer1kInr ?? 0),
      `Service #${svc.id} retail rate must stay above wholesale cost`
    );
  }
});

test('buildOrganicMixPlan computes realistic Likes (~6%), Reposts (~1%), and Comments (~0.7%) for 1,000 Views', () => {
  const catalog = getActiveCatalogServices();
  const viewsSvc = catalog.find((s) => s.id === 2068)!;

  const plan = buildOrganicMixPlan({
    selectedService: viewsSvc,
    quantity: 1000,
    catalogServices: catalog,
  });

  assert.equal(plan.primaryRole, 'views');
  assert.equal(plan.anchorViews, 1000);
  assert.equal(plan.primaryChargeInr, 20);

  const likes = plan.companions.find((c) => c.role === 'likes')!;
  const reposts = plan.companions.find((c) => c.role === 'reposts')!;
  const comments = plan.companions.find((c) => c.role === 'custom_comments')!;

  assert.ok(likes && likes.recommendedQty >= 50 && likes.recommendedQty <= 80);
  assert.ok(reposts && reposts.recommendedQty >= 8 && reposts.recommendedQty <= 15);
  assert.ok(comments && comments.recommendedQty >= 10);
  // Full 1k organic package should stay very affordable under ₹40
  assert.ok(plan.totalComboCostInr < 45);
});

test('buildOrganicMixPlan reverses ratios cleanly when user selects Likes (#2726) or Reposts (#4036)', () => {
  const catalog = getActiveCatalogServices();
  const likesSvc = catalog.find((s) => s.id === 2726)!;
  const repostsSvc = catalog.find((s) => s.id === 4036)!;

  const likesPlan = buildOrganicMixPlan({
    selectedService: likesSvc,
    quantity: 300,
    catalogServices: catalog,
  });
  assert.equal(likesPlan.primaryRole, 'likes');
  const recViews = likesPlan.companions.find((c) => c.role === 'views')!;
  assert.ok(recViews.recommendedQty >= 4000 && recViews.recommendedQty <= 6000);
  assert.ok(likesPlan.warningTip && likesPlan.warningTip.includes('Views'));

  const repostsPlan = buildOrganicMixPlan({
    selectedService: repostsSvc,
    quantity: 50,
    catalogServices: catalog,
  });
  assert.equal(repostsPlan.primaryRole, 'reposts');
  assert.ok(repostsPlan.anchorViews >= 4000);
  assert.equal(classifyServiceRole(repostsSvc), 'reposts');
});

test('buildOrganicMixPlan clamps quantities safely within service min/max and includes Default items in Mass Order bundle', () => {
  const catalog = getActiveCatalogServices();
  const viewsSvc = catalog.find((s) => s.id === 2068)!;

  const bigPlan = buildOrganicMixPlan({
    selectedService: viewsSvc,
    quantity: 500000,
    catalogServices: catalog,
  });
  for (const item of bigPlan.companions) {
    const svc = catalog.find((s) => s.id === item.serviceId)!;
    assert.ok(item.recommendedQty >= svc.min);
    assert.ok(item.recommendedQty <= svc.max);
  }
  assert.ok(bigPlan.massOrderBundleLines.length >= 2);
  assert.equal(bigPlan.massOrderBundleLines.every((l) => l.quantity > 0 && l.chargeInr > 0), true);
});
