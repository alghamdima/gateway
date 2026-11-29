package credits

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Free requests (SPEC C3, PLANS-03): counted per account and UTC day in one statement, against
// the staff's limit, higher once the account has bought the threshold of credit.

// freeSettings sets the free-model settings, as staff do on /admin/catalog-settings.
func (db *testDB) freeSettings(t *testing.T, enabled bool, daily, dailyBought int, thresholdMicroSAR int64) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
UPDATE catalog_settings SET is_free_models_enabled = $1, free_daily_requests = $2, free_daily_requests_bought = $3,
       free_bought_threshold_micro_sar = $4, free_max_output_tokens = 512 WHERE id = 1`,
		enabled, daily, dailyBought, thresholdMicroSAR); err != nil {
		t.Fatalf("free settings: %v", err)
	}
}

func TestCountFree_CountsToTheLimitAndNoFurtherEvenAtOnce(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	org := db.organization(t, 0)
	db.freeSettings(t, true, 5, 50, 1_000_000)

	var allowed, refused atomic.Int64
	var wg sync.WaitGroup
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			count, err := store.CountFree(context.Background(), org, "", 10)
			if err != nil {
				t.Error(err)
				return
			}
			switch count.Outcome {
			case FreeAllowed:
				allowed.Add(1)
			case FreeDailyLimitReached:
				refused.Add(1)
			}
			if count.Limit != 5 || count.MaxOutputTokens != 512 {
				t.Errorf("limit %d, cap %d", count.Limit, count.MaxOutputTokens)
			}
		}()
	}
	wg.Wait()
	if allowed.Load() != 5 || refused.Load() != 35 {
		t.Fatalf("allowed %d, refused %d: want 5 and 35", allowed.Load(), refused.Load())
	}
	// another account has its own count
	other := db.organization(t, 0)
	if count, _ := store.CountFree(context.Background(), other, "", 10); count.Outcome != FreeAllowed {
		t.Fatalf("another account: %d", count.Outcome)
	}
	// tomorrow starts again
	if _, err := db.admin.Exec(context.Background(), `UPDATE free_request_day SET day = day - 1 WHERE organization_id = $1`, org); err != nil {
		t.Fatal(err)
	}
	if count, _ := store.CountFree(context.Background(), org, "", 10); count.Outcome != FreeAllowed {
		t.Fatalf("the next day: %d", count.Outcome)
	}
}

func TestCountFree_RaisesTheLimitOnceTheAccountHasBoughtCredit(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.freeSettings(t, true, 1, 3, 37_500_000)
	// bought SAR 37.50 by top-ups, as the ledger trigger counts them
	buyer := db.organization(t, 37_500_000)
	poor := db.organization(t, 37_499_999)
	if count, _ := store.CountFree(ctx, buyer, "", 10); count.Limit != 3 {
		t.Fatalf("a buyer's limit: %d", count.Limit)
	}
	if count, _ := store.CountFree(ctx, poor, "", 10); count.Limit != 1 {
		t.Fatalf("under the threshold: %d", count.Limit)
	}
	// a refund takes it back under the threshold
	if _, err := db.admin.Exec(ctx, `INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key)
VALUES ('refund_'||$1, $1, -1, 'refund', 'refund_'||$1)`, buyer); err != nil {
		t.Fatal(err)
	}
	if count, _ := store.CountFree(ctx, buyer, "", 10); count.Limit != 1 {
		t.Fatalf("after a refund: %d", count.Limit)
	}
	// usage and staff adjustments are not purchases
	var bought int64
	if err := db.admin.QueryRow(ctx, `SELECT bought_micro_sar FROM credit_account WHERE organization_id = $1`, buyer).Scan(&bought); err != nil || bought != 37_499_999 {
		t.Fatalf("bought %d %v", bought, err)
	}
}

func TestCountFree_RefusesWhenOffOrThroughTheKeyOfAMemberWhoLeft(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 0)
	db.freeSettings(t, false, 50, 1000, 37_500_000)
	if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeModelsOff {
		t.Fatalf("switched off: %d", count.Outcome)
	}
	db.freeSettings(t, true, 50, 1000, 37_500_000)
	db.apiKey(t, org, "vk_free_stop", nil, nil)
	if _, err := db.admin.Exec(ctx, `UPDATE api_key SET stop_requested_at = now() WHERE id = 'vk_free_stop'`); err != nil {
		t.Fatal(err)
	}
	if count, _ := store.CountFree(ctx, org, "vk_free_stop", 10); count.Outcome != FreeKeyStopping {
		t.Fatalf("a stopping key: %d", count.Outcome)
	}
	// neither refusal counted anything
	var counted int
	_ = db.admin.QueryRow(ctx, `SELECT coalesce(sum(requests), 0) FROM free_request_day WHERE organization_id = $1`, org).Scan(&counted)
	if counted != 0 {
		t.Fatalf("refused requests were counted: %d", counted)
	}
}

func TestReserve_TheFreePlanHasNoPaidRequest(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.apiKey(t, org, "vk_free_plan", nil, nil)
	if _, outcome, _ := store.Reserve(ctx, org, "vk_free_plan", usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("on Standard: %d", outcome)
	}
	if _, err := db.admin.Exec(ctx, `UPDATE account_plan SET plan_id = 'free' WHERE organization_id = $1`, org); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_free_plan", usd, testFX, time.Minute); outcome != FreePlanOnly {
		t.Fatalf("on Free: %d", outcome)
	}
}

func TestLoadOffered_ReadsTheFreeMark(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	if _, err := db.admin.Exec(ctx, `INSERT INTO catalog_model (id, name, status, is_free) VALUES ('openai/free-one', 'Free', 'published', true);
INSERT INTO catalog_model_endpoint (model_id, provider, provider_model) VALUES ('openai/free-one', 'openai', 'free-one')`); err != nil {
		t.Fatal(err)
	}
	offered, err := store.LoadOffered(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !offered.offers("openai", "free-one") || !offered.markedFree("openai", "FREE-ONE") {
		t.Fatal("the free mark was not read")
	}
}

func TestCountFree_RefusesARequestOverTheInputCeilingWithoutCountingIt(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 0)
	db.freeSettings(t, true, 50, 1000, 37_500_000)
	if _, err := db.admin.Exec(ctx, `UPDATE catalog_settings SET free_max_input_tokens = 100`); err != nil {
		t.Fatal(err)
	}
	count, err := store.CountFree(ctx, org, "", 101)
	if err != nil || count.Outcome != FreeTooLarge || count.MaxInputTokens != 100 {
		t.Fatalf("over the ceiling: %+v %v", count, err)
	}
	if count, _ := store.CountFree(ctx, org, "", 100); count.Outcome != FreeAllowed {
		t.Fatalf("at the ceiling: %d", count.Outcome)
	}
	var counted int
	_ = db.admin.QueryRow(ctx, `SELECT requests FROM free_request_day WHERE organization_id = $1`, org).Scan(&counted)
	if counted != 1 {
		t.Fatalf("counted %d: the refused one must not count", counted)
	}
}
