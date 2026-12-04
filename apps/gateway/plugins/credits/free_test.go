package credits

import (
	"context"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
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

// A balance below zero refuses free models too, until credit is added, as OpenRouter's limits page
// says (docs/platform/plans/openrouter-alignment.md, row 9). Zero is not below zero.
func TestCountFree_ABalanceBelowZeroRefusesAndCountsNothing(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.freeSettings(t, true, 50, 1000, 37_500_000)
	org := db.organization(t, 0)
	setBalance := func(balance int64) {
		t.Helper()
		if _, err := db.admin.Exec(ctx, `INSERT INTO credit_account (organization_id, balance) VALUES ($1, $2)
 ON CONFLICT (organization_id) DO UPDATE SET balance = excluded.balance`, org, balance); err != nil {
			t.Fatal(err)
		}
	}
	counted := func() int {
		t.Helper()
		var n int
		if err := db.admin.QueryRow(ctx, `SELECT coalesce(sum(requests), 0) FROM free_request_day WHERE organization_id = $1`, org).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// at zero a free model works, with an account or with none (the organization's first top-up makes it)
	if count, err := store.CountFree(ctx, org, "", 10); err != nil || count.Outcome != FreeAllowed {
		t.Fatalf("no account: %+v %v", count, err)
	}
	setBalance(0)
	if count, err := store.CountFree(ctx, org, "", 10); err != nil || count.Outcome != FreeAllowed {
		t.Fatalf("at zero: %+v %v", count, err)
	}
	// one micro-SAR below zero it does not, and the refused request is not counted
	setBalance(-1)
	count, err := store.CountFree(ctx, org, "", 10)
	if err != nil || count.Outcome != FreeBalanceNegative || count.Balance != -1 {
		t.Fatalf("below zero: %+v %v", count, err)
	}
	if n := counted(); n != 2 {
		t.Fatalf("counted %d: the refused request must not count", n)
	}
	// back at zero it works again
	setBalance(0)
	if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeAllowed {
		t.Fatalf("back at zero: %+v", count)
	}
	// a paid request is as before on both sides of zero: refused for credit, never held
	db.apiKey(t, org, "vk_paid_zero", nil, nil)
	for _, balance := range []int64{0, -1} {
		setBalance(balance)
		if _, outcome, err := store.Reserve(ctx, org, "vk_paid_zero", 1, testFX, time.Minute); err != nil || outcome != InsufficientCredits {
			t.Fatalf("a paid request at %d: %d %v", balance, outcome, err)
		}
	}
}

func TestPreLLMHook_AFreeModelIsRefusedWhileTheBalanceIsBelowZero(t *testing.T) {
	ledger := &fakeLedger{free: FreeCount{Outcome: FreeBalanceNegative, Balance: -2_500_000, Held: 0}}
	plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
	_, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if err != nil || sc == nil {
		t.Fatalf("sc=%+v err=%v", sc, err)
	}
	if status, errorType := refusalOf(t, sc); status != 402 || errorType != ErrorTypeInsufficientCredits {
		t.Fatalf("refusal: %d %s", status, errorType)
	}
	if got := sc.Error.Error.Message; got != "Your balance is below zero, so free models are not available either. Add credits to continue." {
		t.Fatalf("message %q", got)
	}
	errorObject, refusal := metadataOf(t, sc)
	if errorObject["code"] != float64(402) {
		t.Fatalf("code %v", errorObject["code"])
	}
	metadata, _ := errorObject["metadata"].(map[string]any)
	want := map[string]any{
		"limit_source": "credits",
		"reason":       "insufficient_balance",
		"remedy_hint":  "Add credits to clear the balance below zero. Free models work again then.",
		"balance":      -2.5,
		"held":         0.0,
		"available":    0.0,
		"required":     0.0,
		"currency":     "SAR",
	}
	if !reflect.DeepEqual(metadata, want) {
		t.Fatalf("metadata %+v, want %+v", metadata, want)
	}
	if refusal.RetryAfter != 0 {
		t.Fatalf("Retry-After %s: waiting does not help", refusal.RetryAfter)
	}
	if ledger.reserveCall.Load() != 0 {
		t.Fatal("a refused free request took a hold")
	}
}

// Free requests a minute (docs/platform/plans/openrouter-alignment.md, row 10): every account may
// make so many a minute, beside the day's, counted on the day's row in the same statement.
func (db *testDB) freePerMinute(t *testing.T, perMinute int) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_settings SET free_requests_per_minute = $1 WHERE id = 1`, perMinute); err != nil {
		t.Fatalf("free requests a minute: %v", err)
	}
}

func TestCountFree_CountsAMinuteToItsLimitAndNoFurtherEvenAtOnce(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 0)
	db.freeSettings(t, true, 50, 1000, 37_500_000)
	db.freePerMinute(t, 3)

	var allowed, refused atomic.Int64
	var wg sync.WaitGroup
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			count, err := store.CountFree(ctx, org, "", 10)
			if err != nil {
				t.Error(err)
				return
			}
			switch count.Outcome {
			case FreeAllowed:
				allowed.Add(1)
			case FreeMinuteLimitReached:
				refused.Add(1)
				wait := time.Until(count.MinuteResetsAt)
				if count.MinuteLimit != 3 || count.MinuteUsed != 3 || wait <= -5*time.Second || wait > time.Minute {
					t.Errorf("refusal %+v, resets in %s", count, wait)
				}
			}
		}()
	}
	wg.Wait()
	if allowed.Load() != 3 || refused.Load() != 37 {
		t.Fatalf("allowed %d, refused %d: want 3 and 37", allowed.Load(), refused.Load())
	}
	// a refused request is not counted in the day either
	var day, minute int
	if err := db.admin.QueryRow(ctx, `SELECT requests, minute_requests FROM free_request_day WHERE organization_id = $1`, org).Scan(&day, &minute); err != nil || day != 3 || minute != 3 {
		t.Fatalf("day %d, minute %d, %v: want 3 and 3", day, minute, err)
	}
	// another account has its own minute
	other := db.organization(t, 0)
	if count, _ := store.CountFree(ctx, other, "", 10); count.Outcome != FreeAllowed {
		t.Fatalf("another account: %d", count.Outcome)
	}
	// the next minute starts again at one, and the day goes on counting
	if _, err := db.admin.Exec(ctx, `UPDATE free_request_day SET minute_start = minute_start - interval '1 minute' WHERE organization_id = $1`, org); err != nil {
		t.Fatal(err)
	}
	if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeAllowed {
		t.Fatalf("the next minute: %d", count.Outcome)
	}
	if err := db.admin.QueryRow(ctx, `SELECT requests, minute_requests FROM free_request_day WHERE organization_id = $1`, org).Scan(&day, &minute); err != nil || day != 4 || minute != 1 {
		t.Fatalf("day %d, minute %d, %v: want 4 and 1", day, minute, err)
	}
	// a change staff make applies to the next request
	db.freePerMinute(t, 1)
	if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeMinuteLimitReached || count.MinuteLimit != 1 {
		t.Fatalf("after staff lowered it: %+v", count)
	}
}

// With the day used up and the minute full, the day is named: it is the one that resets last.
func TestCountFree_TheDayIsNamedBeforeTheMinute(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 0)
	db.freeSettings(t, true, 2, 2, 37_500_000)
	db.freePerMinute(t, 2)
	for range 2 {
		if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeAllowed {
			t.Fatalf("under both limits: %d", count.Outcome)
		}
	}
	if count, _ := store.CountFree(ctx, org, "", 10); count.Outcome != FreeDailyLimitReached || count.Limit != 2 {
		t.Fatalf("both reached: %+v", count)
	}
}

func TestFreeMinuteLimitRefusal_SaysTheLimitAndNamesItInTheHeaders(t *testing.T) {
	now := time.Date(2026, 12, 4, 10, 30, 40, 0, time.UTC)
	resetsAt := time.Date(2026, 12, 4, 10, 31, 0, 0, time.UTC)
	sc := freeMinuteLimitRefusal(20, 20, resetsAt, now)
	if status, errorType := refusalOf(t, sc); status != 429 || errorType != ErrorTypeFreeModels {
		t.Fatalf("refusal: %d %s", status, errorType)
	}
	if got := sc.Error.Error.Message; got != "This account may make 20 free-model requests a minute and has reached that." {
		t.Fatalf("message %q", got)
	}
	errorObject, refusal := metadataOf(t, sc)
	metadata, _ := errorObject["metadata"].(map[string]any)
	want := map[string]any{
		"limit_source":        "credits",
		"reason":              "free_model_minute_limit",
		"remedy_hint":         "Retry after the number of seconds in Retry-After, or use a paid model.",
		"retry_after_seconds": 20.0,
		"limit":               20.0,
		"used":                20.0,
		"window":              "1m",
		"resets_at":           "2026-12-04T10:31:00Z",
	}
	if !reflect.DeepEqual(metadata, want) {
		t.Fatalf("metadata %+v, want %+v", metadata, want)
	}
	if got := refusal.RateLimit; got == nil || got.Limit != 20 || got.Remaining != 0 || !got.ResetsAt.Equal(resetsAt) {
		t.Fatalf("X-RateLimit-*: %+v", got)
	}
	// a window that ended while the refusal was written still waits a second
	if got := freeMinuteLimitRefusal(20, 20, now.Add(-time.Second), now).Error.Error.Refusal.RetryAfter; got != time.Second {
		t.Fatalf("Retry-After %s, want 1s", got)
	}
}

// The day's limit is a free-model limit too: its 429 names it in the same headers.
func TestFreeDailyLimitRefusal_NamesTheLimitInTheHeaders(t *testing.T) {
	resetsAt := time.Date(2026, 11, 29, 21, 0, 0, 0, time.UTC)
	sc := freeDailyLimitRefusal(50, resetsAt, time.Date(2026, 11, 29, 19, 30, 0, 0, time.UTC))
	if got := sc.Error.Error.Refusal.RateLimit; got == nil || got.Limit != 50 || got.Remaining != 0 || !got.ResetsAt.Equal(resetsAt) {
		t.Fatalf("X-RateLimit-*: %+v", got)
	}
}

func TestPreLLMHook_RefusesAFreeRequestOverTheMinuteLimit(t *testing.T) {
	ledger := &fakeLedger{free: FreeCount{Outcome: FreeMinuteLimitReached, MinuteLimit: 20, MinuteUsed: 20, MinuteResetsAt: time.Now().Add(30 * time.Second)}}
	plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
	_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if sc == nil || *sc.Error.StatusCode != 429 || sc.Error.Error.Refusal.Reason != ReasonFreeMinuteLimit {
		t.Fatalf("refusal %+v", sc)
	}
}
