package credits

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// Rate limits (docs/platform/adr/0022-rate-limits.md): requests a second, requests a minute and
// tokens a minute, the organization's own or its plan's, counted as each request is admitted.

// planLimits sets the rate limits of every plan, as staff do on /admin/plans. Zero is no limit.
func (db *testDB) planLimits(t *testing.T, perSecond, perMinute, tokensPerMinute int64) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
UPDATE plan SET requests_per_second = nullif($1::bigint, 0)::int, requests_per_minute = nullif($2::bigint, 0)::int,
       tokens_per_minute = nullif($3::bigint, 0)`, perSecond, perMinute, tokensPerMinute); err != nil {
		t.Fatalf("plan limits: %v", err)
	}
}

// ownLimits gives one organization limits of its own, as staff do on its admin page. Zero is no limit.
func (db *testDB) ownLimits(t *testing.T, organizationID string, perSecond, perMinute, tokensPerMinute int64) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO organization_rate_limit (organization_id, requests_per_second, requests_per_minute, tokens_per_minute, updated_by)
VALUES ($1, nullif($2::bigint, 0)::int, nullif($3::bigint, 0)::int, nullif($4::bigint, 0), 'staff')`,
		organizationID, perSecond, perMinute, tokensPerMinute); err != nil {
		t.Fatalf("own limits: %v", err)
	}
}

// inOneMinute runs body again when the clock's minute changed under it, so a count never
// straddles two windows.
func inOneMinute(t *testing.T, body func()) {
	t.Helper()
	for range 3 {
		before := time.Now().Truncate(time.Minute)
		// too close to the end of the minute to finish inside it
		if time.Until(before.Add(time.Minute)) < 5*time.Second {
			time.Sleep(time.Until(before.Add(time.Minute)) + 50*time.Millisecond)
			continue
		}
		body()
		return
	}
	t.Fatal("no whole minute to run in")
}

// burst sends n requests at once and returns how many were counted and the last breach seen.
// Every refusal of one burst must name the same limit: a request refused while others were
// filling the window is told the limit that refused it, not a guess.
func burst(t *testing.T, store *Store, organizationID string, n int) (int64, *RateBreach) {
	t.Helper()
	var allowed atomic.Int64
	var last atomic.Pointer[RateBreach]
	var mu sync.Mutex
	named := map[string]int{}
	var wg sync.WaitGroup
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			count, err := store.CountRequest(context.Background(), organizationID, 0)
			if err != nil {
				t.Error(err)
				return
			}
			if count.Breach == nil {
				allowed.Add(1)
				return
			}
			last.Store(count.Breach)
			mu.Lock()
			named[fmt.Sprintf("%s %s limit %d", count.Breach.Kind, count.Breach.Window, count.Breach.Limit)]++
			mu.Unlock()
		}()
	}
	wg.Wait()
	if len(named) > 1 {
		t.Errorf("the refusals of one burst name different limits: %v", named)
	}
	return allowed.Load(), last.Load()
}

func TestCountRequest_ANewAccountIsLimitedByItsPlanEvenAtOnce(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	db.planLimits(t, 0, 5, 0)
	inOneMinute(t, func() {
		// nothing was set for this account: the plan it started on limits it
		org := db.organization(t, 0)
		allowed, breach := burst(t, store, org, 40)
		if allowed != 5 {
			t.Fatalf("allowed %d of 40 at once, want 5", allowed)
		}
		if breach == nil || breach.Kind != "requests" || breach.Window != "1m" || breach.Limit != 5 || breach.Used != 5 {
			t.Fatalf("breach: %+v", breach)
		}
		if wait := time.Until(breach.ResetsAt); wait <= 0 || wait > time.Minute {
			t.Fatalf("resets in %s, want within the minute", wait)
		}
		// another account has its own count
		if count, _ := store.CountRequest(context.Background(), db.organization(t, 0), 0); count.Breach != nil {
			t.Fatalf("another account: %+v", count.Breach)
		}
	})
}

func TestCountRequest_AChangeToThePlanAppliesToTheNextRequest(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.planLimits(t, 0, 2, 0)
	inOneMinute(t, func() {
		org := db.organization(t, 0)
		if allowed, _ := burst(t, store, org, 3); allowed != 2 {
			t.Fatalf("allowed %d, want 2", allowed)
		}
		db.planLimits(t, 0, 4, 0)
		if allowed, _ := burst(t, store, org, 5); allowed != 2 {
			t.Fatalf("after the plan was raised to 4: %d more, want 2", allowed)
		}
		// no limit at all on the plan
		db.planLimits(t, 0, 0, 0)
		if count, _ := store.CountRequest(ctx, org, 0); count.Breach != nil {
			t.Fatalf("a plan with no limit refused: %+v", count.Breach)
		}
	})
}

func TestCountRequest_AnOrganizationsOwnLimitsReplaceItsPlans(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	db.planLimits(t, 0, 2, 0)
	inOneMinute(t, func() {
		raised := db.organization(t, 0)
		db.ownLimits(t, raised, 0, 6, 0)
		if allowed, _ := burst(t, store, raised, 10); allowed != 6 {
			t.Fatalf("its own limit of 6: allowed %d", allowed)
		}
		// its own row with no request limit is no request limit, whatever the plan says
		unlimited := db.organization(t, 0)
		db.ownLimits(t, unlimited, 0, 0, 1000)
		if allowed, _ := burst(t, store, unlimited, 10); allowed != 10 {
			t.Fatalf("its own row without a request limit: allowed %d of 10", allowed)
		}
	})
}

func TestCountRequest_TheSecondIsItsOwnWindow(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.planLimits(t, 2, 0, 0)
	org := db.organization(t, 0)
	// start just after a second begins, so the burst and its refusal share it
	time.Sleep(time.Until(time.Now().Truncate(time.Second).Add(time.Second)) + 20*time.Millisecond)
	allowed, breach := burst(t, store, org, 10)
	if allowed != 2 {
		t.Fatalf("allowed %d in a second, want 2", allowed)
	}
	if breach == nil || breach.Window != "1s" || breach.Limit != 2 {
		t.Fatalf("breach: %+v", breach)
	}
	time.Sleep(time.Until(breach.ResetsAt) + 20*time.Millisecond)
	if count, err := store.CountRequest(ctx, org, 0); err != nil || count.Breach != nil {
		t.Fatalf("the next second: %+v, %v", count.Breach, err)
	}
}

func TestAddRateTokens_TokensUsedRefuseTheNextRequestOfTheMinute(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.planLimits(t, 0, 0, 1000)
	inOneMinute(t, func() {
		org := db.organization(t, 0)
		// tokens of an organization that sent nothing counted are not kept
		if err := store.AddRateTokens(ctx, org, 5000); err != nil {
			t.Fatal(err)
		}
		if count, _ := store.CountRequest(ctx, org, 0); count.Breach != nil {
			t.Fatalf("first request: %+v", count.Breach)
		}
		if err := store.AddRateTokens(ctx, org, 600); err != nil {
			t.Fatal(err)
		}
		if count, _ := store.CountRequest(ctx, org, 0); count.Breach != nil {
			t.Fatalf("under the token limit: %+v", count.Breach)
		}
		if err := store.AddRateTokens(ctx, org, 600); err != nil {
			t.Fatal(err)
		}
		count, err := store.CountRequest(ctx, org, 0)
		if err != nil {
			t.Fatal(err)
		}
		if b := count.Breach; b == nil || b.Kind != "tokens" || b.Window != "1m" || b.Limit != 1000 || b.Used != 1200 {
			t.Fatalf("breach: %+v", b)
		}
		// a refused request is not counted
		var requests int
		if err := db.admin.QueryRow(ctx, `SELECT minute_requests FROM rate_limit_usage WHERE organization_id = $1`, org).Scan(&requests); err != nil || requests != 2 {
			t.Fatalf("requests counted: %d, %v; want 2", requests, err)
		}
	})
}

// Requests arriving at once reserve the most tokens each can use, so the token limit holds them
// before any is answered; an answer puts its reservation right, and the next request then fits.
func TestCountRequest_RequestsAtOnceAreHeldByTheTokensTheyReserve(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.planLimits(t, 0, 0, 10000)
	inOneMinute(t, func() {
		org := db.organization(t, 0)
		var allowed atomic.Int64
		var minute time.Time
		var mu sync.Mutex
		var wg sync.WaitGroup
		for range 40 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				count, err := store.CountRequest(ctx, org, 8000)
				if err != nil {
					t.Error(err)
					return
				}
				if count.Breach == nil {
					allowed.Add(1)
					mu.Lock()
					minute = count.MinuteStart
					mu.Unlock()
				}
			}()
		}
		wg.Wait()
		// the first is admitted at 0 of 10,000; it reserves 8,000, and 8,000 is still under the
		// limit, so a second is admitted; then 16,000 refuses the rest
		if got := allowed.Load(); got != 2 {
			t.Fatalf("admitted %d of 40 requests of 8,000 tokens under 10,000 a minute, want 2", got)
		}
		// both answered with 500 tokens each: 1,000 used, room again
		for range 2 {
			if err := store.SettleRateTokens(ctx, org, 500, 8000, minute); err != nil {
				t.Fatal(err)
			}
		}
		var tokens int64
		if err := db.admin.QueryRow(ctx, `SELECT minute_tokens FROM rate_limit_usage WHERE organization_id = $1`, org).Scan(&tokens); err != nil || tokens != 1000 {
			t.Fatalf("tokens after the answers: %d, %v; want 1000", tokens, err)
		}
		if count, _ := store.CountRequest(ctx, org, 8000); count.Breach != nil {
			t.Fatalf("after the answers: %+v", count.Breach)
		}
		// settling into a minute that has ended changes nothing
		if err := store.SettleRateTokens(ctx, org, 0, 8000, minute.Add(-time.Minute)); err != nil {
			t.Fatal(err)
		}
		if err := db.admin.QueryRow(ctx, `SELECT minute_tokens FROM rate_limit_usage WHERE organization_id = $1`, org).Scan(&tokens); err != nil || tokens != 9000 {
			t.Fatalf("tokens: %d, %v; want 9000", tokens, err)
		}
	})
}

// The refusal for a limit that could not be read as reached names a limit that is set: an
// organization with only a token limit is never told it may use 0 requests.
func TestRateBreach_TheFallbackNamesALimitThatIsSet(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	db.planLimits(t, 0, 0, 5000)
	org := db.organization(t, 0)
	_, soonest, err := store.rateBreach(context.Background(), org)
	if err != nil {
		t.Fatal(err)
	}
	if soonest.Kind != "tokens" || soonest.Window != "1m" || soonest.Limit != 5000 {
		t.Fatalf("fallback: %+v", soonest)
	}
}

func TestCountRequest_AnOlderWindowCountsAsEmpty(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	db.planLimits(t, 1, 1, 100)
	org := db.organization(t, 0)
	// a row left full by an earlier minute
	if _, err := db.admin.Exec(ctx, `
INSERT INTO rate_limit_usage (organization_id, second_start, second_requests, minute_start, minute_requests, minute_tokens)
VALUES ($1, now() - interval '5 minutes', 9, date_trunc('minute', now() - interval '5 minutes'), 9, 900)`, org); err != nil {
		t.Fatal(err)
	}
	if count, err := store.CountRequest(ctx, org, 0); err != nil || count.Breach != nil {
		t.Fatalf("after the old window: %+v, %v", count.Breach, err)
	}
	var second, minute int
	var tokens int64
	if err := db.admin.QueryRow(ctx, `SELECT second_requests, minute_requests, minute_tokens FROM rate_limit_usage WHERE organization_id = $1`, org).
		Scan(&second, &minute, &tokens); err != nil || second != 1 || minute != 1 || tokens != 0 {
		t.Fatalf("row: second %d, minute %d, tokens %d, %v; want 1, 1, 0", second, minute, tokens, err)
	}
}

func TestPreLLMHook_ARequestIsCountedOnceHoweverManyProvidersItIsTriedOn(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	for range 3 {
		// a fallback runs the hook again on the same context
		if _, sc, err := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); err != nil || sc != nil {
			t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
		}
	}
	if got := ledger.rateCalls.Load(); got != 1 {
		t.Fatalf("counted %d times, want once", got)
	}
	if got := ledger.reserveCall.Load(); got != 3 {
		t.Fatalf("holds: %d, want one an attempt", got)
	}
}

func TestPreLLMHook_RefusesOverTheRateLimitBeforeAnyHold(t *testing.T) {
	resetsAt := time.Now().Add(30 * time.Second)
	cases := []struct {
		name       string
		breach     RateBreach
		wantType   string
		wantReason string
	}{
		{"requests a minute", RateBreach{Kind: "requests", Window: "1m", Limit: 60, Used: 60, ResetsAt: resetsAt}, ErrorTypeRequestLimited, ReasonRequestLimitReached},
		{"tokens a minute", RateBreach{Kind: "tokens", Window: "1m", Limit: 1000, Used: 1200, ResetsAt: resetsAt}, ErrorTypeTokenLimited, ReasonTokenLimitReached},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd, rateBreach: &tc.breach}
			plugin := testPlugin(ledger, testPricer())
			_, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
			if err != nil || sc == nil {
				t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
			}
			status, errorType := refusalOf(t, sc)
			if status != 429 || errorType != tc.wantType {
				t.Fatalf("refusal: %d %s", status, errorType)
			}
			refusal := sc.Error.Error.Refusal
			if refusal == nil || refusal.LimitSource != schemas.LimitSourceRateLimit || refusal.Reason != tc.wantReason {
				t.Fatalf("refusal: %+v", refusal)
			}
			if refusal.RetryAfter < 25*time.Second || refusal.RetryAfter > 30*time.Second {
				t.Fatalf("Retry-After %s, want about 30s", refusal.RetryAfter)
			}
			if refusal.Details["limit"] != tc.breach.Limit || refusal.Details["window"] != "1m" || refusal.Details["limit_kind"] != tc.breach.Kind {
				t.Fatalf("details: %+v", refusal.Details)
			}
			if ledger.reserveCall.Load() != 0 {
				t.Fatal("a refused request took a hold")
			}
		})
	}
}

func TestPreLLMHook_ARateLimitThatCannotBeReadRefuses(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd, rateErr: errors.New("connection refused")}
	plugin := testPlugin(ledger, testPricer())
	_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if sc == nil {
		t.Fatal("a request went through with its rate limit unread")
	}
	if status, errorType := refusalOf(t, sc); status != 503 || errorType != ErrorTypeLedgerUnavailable {
		t.Fatalf("refusal: %d %s", status, errorType)
	}
}

func TestRateLimitRefusal_WaitsAtLeastASecond(t *testing.T) {
	now := time.Now()
	sc := rateLimitRefusal(RateBreach{Kind: "requests", Window: "1s", Limit: 2, Used: 2, ResetsAt: now.Add(10 * time.Millisecond)}, now)
	if got := sc.Error.Error.Refusal.RetryAfter; got != time.Second {
		t.Fatalf("Retry-After %s, want 1s", got)
	}
}

// A request reserves the most tokens it can use when it is counted, and its answer puts that right:
// the minute then holds what it used, paid or free.
func TestPostLLMHook_AnAnswerReplacesItsReservedTokensWithWhatItUsed(t *testing.T) {
	t.Run("paid", func(t *testing.T) {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		if _, sc, _ := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
			t.Fatalf("refused: %+v", sc.Error)
		}
		reserved := ledger.rateReserved.Load()
		if reserved <= 1000 {
			t.Fatalf("reserved %d tokens: the input and the most output (1,000) together", reserved)
		}
		if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 100, 50), nil); err != nil {
			t.Fatal(err)
		}
		plugin.rateTokens.closeAndWait()
		if ledger.rateSettles.Load() != 1 || ledger.rateSettled.Load() != 150-reserved {
			t.Fatalf("settled %d times by %d, want once by %d", ledger.rateSettles.Load(), ledger.rateSettled.Load(), 150-reserved)
		}
	})
	t.Run("free", func(t *testing.T) {
		ledger := &fakeLedger{free: FreeCount{Outcome: FreeAllowed, Limit: 50, MaxOutputTokens: 512}}
		plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
		ctx := testContext(testOrg)
		if _, sc, _ := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
			t.Fatalf("refused: %+v", sc.Error)
		}
		if ledger.rateCalls.Load() != 1 {
			t.Fatal("a free request was not counted in the rate limit")
		}
		if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 100, 50), nil); err != nil {
			t.Fatal(err)
		}
		plugin.rateTokens.closeAndWait()
		if ledger.rateSettles.Load() != 1 || ledger.rateSettled.Load() != 150-ledger.rateReserved.Load() {
			t.Fatalf("settled %d times by %d", ledger.rateSettles.Load(), ledger.rateSettled.Load())
		}
	})
	t.Run("an error before any token gives the whole reservation back", func(t *testing.T) {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		if _, sc, _ := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
			t.Fatalf("refused: %+v", sc.Error)
		}
		status := 502
		if _, _, err := plugin.PostLLMHook(ctx, nil, &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "bad gateway"}}); err != nil {
			t.Fatal(err)
		}
		plugin.rateTokens.closeAndWait()
		if ledger.rateSettled.Load() != -ledger.rateReserved.Load() {
			t.Fatalf("settled by %d, want -%d", ledger.rateSettled.Load(), ledger.rateReserved.Load())
		}
	})
}

// A free fallback after a paid attempt shares the request's context: it is still seen as free,
// and its tokens are added, not dropped for the paid attempt's settled hold.
func TestPostLLMHook_AFreeFallbackAfterAPaidAttemptCountsItsTokens(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd, free: FreeCount{Outcome: FreeAllowed, Limit: 50, MaxOutputTokens: 512}}
	prices := testPricer()
	plugin := testPlugin(ledger, prices)
	ctx := testContext(testOrg)
	if _, sc, _ := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
		t.Fatalf("refused: %+v", sc.Error)
	}
	status := 500
	if _, _, err := plugin.PostLLMHook(ctx, nil, &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "down"}}); err != nil {
		t.Fatal(err)
	}
	// the fallback is a free model: offered free, at a price of nothing
	markFree(plugin)
	prices.inputRate, prices.outputRate = 0, 0
	if _, sc, _ := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
		t.Fatalf("fallback refused: %+v", sc.Error)
	}
	if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 100, 50), nil); err != nil {
		t.Fatal(err)
	}
	plugin.rateTokens.closeAndWait()
	if got := ledger.rateTokens.Load(); got != 150 {
		t.Fatalf("the free fallback's tokens added: %d, want 150", got)
	}
}

// After closing, a token write is refused rather than racing the wait or meeting a closed pool.
func TestPendingWrites_RefusesNewWritesOnceClosed(t *testing.T) {
	var writes pendingWrites
	if !writes.start() {
		t.Fatal("refused before closing")
	}
	writes.done()
	writes.closeAndWait()
	if writes.start() {
		t.Fatal("a write started after closing")
	}
}
