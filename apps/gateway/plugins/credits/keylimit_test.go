package credits

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Per-key spending limits are enforced on what the ledger charges
// (docs/platform/adr/0013-key-limits-in-the-ledger.md).

// apiKey stores a key the way the control plane does, with an optional limit, in its
// organization's Default workspace (made with the organization, migration 0050).
func (db *testDB) apiKey(t *testing.T, organizationID, virtualKeyID string, limit *int64, reset *string) {
	t.Helper()
	_, err := db.admin.Exec(context.Background(), `
INSERT INTO api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, limit_micro_sar, limit_reset, workspace_id)
VALUES ($1, $2, 'user_1', $1, $1, 'sk-test', $1, $3, $4,
        (SELECT id FROM workspace WHERE organization_id = $2 AND is_default))`, virtualKeyID, organizationID, limit, reset)
	if err != nil {
		t.Fatalf("api key: %v", err)
	}
}

func ptr[T any](v T) *T { return &v }

func TestReserve_KeyLimitCountsSpendAndOpenHolds(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.apiKey(t, org, "vk_limited", ptr(5*usd), ptr("monthly"))

	first, outcome, err := store.Reserve(ctx, org, "vk_limited", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("first hold: %d %v", outcome, err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_limited", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("hold up to the limit: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_limited", 1, testFX, time.Minute); outcome != KeyLimitReached {
		t.Fatalf("one micro-USD over the limit: %d", outcome)
	}

	// the first attempt cost $1 of its $3 hold: $2 of room comes back, and $1 stays spent
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: first, OrganizationID: org, Cost: usd, FX: testFX, IdempotencyKey: "usage:" + first}))
	if _, outcome, _ := store.Reserve(ctx, org, "vk_limited", 2*usd+1, testFX, time.Minute); outcome != KeyLimitReached {
		t.Fatalf("over the room left: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_limited", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("exactly the room left: %d", outcome)
	}

	var keyOnEntry string
	if err := db.admin.QueryRow(ctx, `SELECT virtual_key_id FROM credit_ledger_entry WHERE idempotency_key = $1`, "usage:"+first).Scan(&keyOnEntry); err != nil || keyOnEntry != "vk_limited" {
		t.Fatalf("usage entry key = %q, %v", keyOnEntry, err)
	}
	// the organization's own balance was never the constraint
	if s := db.consistent(t, org); s.Balance != 99*usd || s.Held != 4*usd {
		t.Fatalf("account: %+v", s)
	}
}

func TestReserve_KeyLimitWindowStartsAtThePlatformBoundary(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)

	for _, tc := range []struct {
		reset  *string
		before string // a moment just before the current window
		inside string // a moment inside it
	}{
		// the windows are cut in the platform's zone (Saudi time to start), held as UTC wall-clock times
		{ptr("daily"), "(date_trunc('day', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC' - interval '1 second'", "(date_trunc('day', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'"},
		{ptr("weekly"), "(date_trunc('week', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC' - interval '1 second'", "(date_trunc('week', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'"},
		{ptr("monthly"), "(date_trunc('month', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC' - interval '1 second'", "(date_trunc('month', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'"},
		{nil, "'2000-01-01'::timestamp", "'2000-01-01'::timestamp"},
	} {
		name := "never"
		if tc.reset != nil {
			name = *tc.reset
		}
		t.Run(name, func(t *testing.T) {
			key := "vk_window_" + name
			db.apiKey(t, org, key, ptr(5*usd), tc.reset)
			spend := func(id, at string, amount int64) {
				if _, err := db.admin.Exec(ctx, `INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, created_at, cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
VALUES ($1, $2, $3, 'usage', $1, $4, `+at+`, 0, 3750000, 0, 3750000)`, id, org, -amount, key); err != nil {
					t.Fatal(err)
				}
			}
			spend(key+"_before", tc.before, 4*usd)
			spend(key+"_inside", tc.inside, 1*usd)

			// daily, weekly, monthly: only the $1 inside the window counts, so $4 is left;
			// never: both count, so nothing is left
			room := 4 * usd
			if tc.reset == nil {
				room = 0
			}
			if _, outcome, _ := store.Reserve(ctx, org, key, room+1, testFX, time.Minute); outcome != KeyLimitReached {
				t.Fatalf("over the room: %d", outcome)
			}
			if room > 0 {
				if _, outcome, _ := store.Reserve(ctx, org, key, room, testFX, time.Minute); outcome != Reserved {
					t.Fatalf("the room: %d", outcome)
				}
			}
		})
	}
}

func TestReserve_ConcurrentHoldsNeverExceedTheKeyLimit(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	org := db.organization(t, 1000*usd)
	db.apiKey(t, org, "vk_race", ptr(5*usd), ptr("daily"))

	var granted, limited atomic.Int64
	var wg sync.WaitGroup
	for range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, outcome, err := store.Reserve(context.Background(), org, "vk_race", usd, testFX, time.Minute)
			if err != nil {
				t.Error(err)
				return
			}
			switch outcome {
			case Reserved:
				granted.Add(1)
			case KeyLimitReached:
				limited.Add(1)
			}
		}()
	}
	wg.Wait()
	if granted.Load() != 5 || limited.Load() != 35 {
		t.Fatalf("granted %d, limited %d: want 5 and 35", granted.Load(), limited.Load())
	}
}

func TestReserve_KeyWithoutLimitOrUnknownOnlyNeedsTheBalance(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 10*usd)
	db.apiKey(t, org, "vk_unlimited", nil, nil)

	for _, key := range []string{"vk_unlimited", "vk_made_outside_the_control_plane"} {
		id, outcome, err := store.Reserve(ctx, org, key, 4*usd, testFX, time.Minute)
		if err != nil || outcome != Reserved {
			t.Fatalf("%s: %d %v", key, outcome, err)
		}
		var recorded string
		if err := db.admin.QueryRow(ctx, `SELECT virtual_key_id FROM credit_reservation WHERE id = $1`, id).Scan(&recorded); err != nil || recorded != key {
			t.Fatalf("%s: reservation key %q, %v", key, recorded, err)
		}
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_unlimited", 2*usd+1, testFX, time.Minute); outcome != InsufficientCredits {
		t.Fatalf("over the balance: %d", outcome)
	}
}

func TestReserve_TheGatewayRoleCannotReadKeyHashes(t *testing.T) {
	db := newTestDB(t)
	org := db.organization(t, usd)
	db.apiKey(t, org, "vk_private", nil, nil)
	var hash string
	err := db.ledger.QueryRow(context.Background(), `SELECT value_hash FROM api_key LIMIT 1`).Scan(&hash)
	if err == nil {
		t.Fatalf("gateway_ledger read a key hash: %q", hash)
	}
}

// Shortfall explains a refused hold with what the ledger holds, read as the gateway_ledger role.
func TestShortfall_ReadsTheBalanceAndTheKeysWindow(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 10*usd)
	db.apiKey(t, org, "vk_short", ptr(5*usd), ptr("weekly"))
	db.apiKey(t, org, "vk_open", nil, nil)

	held, outcome, err := store.Reserve(ctx, org, "vk_short", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("hold: %d %v", outcome, err)
	}
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: held, OrganizationID: org, Cost: usd, FX: testFX, IdempotencyKey: "usage:" + held}))
	if _, outcome, _ := store.Reserve(ctx, org, "vk_short", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("second hold: %d", outcome)
	}

	got, err := store.Shortfall(ctx, org, "vk_short")
	if err != nil {
		t.Fatal(err)
	}
	// balance 10 - 1 charged, 2 held; the key spent 1 this week and holds 2
	if !got.HasAccount || got.Balance != 9*usd || got.Held != 2*usd || got.KeyLimit == nil || *got.KeyLimit != 5*usd || got.KeySpent != 3*usd || got.KeyReset != "weekly" {
		t.Fatalf("shortfall %+v", got)
	}
	// the reset is next Monday at 00:00 in Riyadh (Sunday 21:00 UTC), read from key_limit_window_end
	var monday time.Time
	if err := db.admin.QueryRow(ctx, `SELECT ((date_trunc('week', now() AT TIME ZONE 'Asia/Riyadh') + interval '1 week') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'`).Scan(&monday); err != nil {
		t.Fatal(err)
	}
	if got.KeyResetsAt == nil || !got.KeyResetsAt.Equal(monday) || got.KeyResetsAt.In(riyadh).Weekday() != time.Monday {
		t.Fatalf("resets at %v, want %v", got.KeyResetsAt, monday)
	}
	if open, err := store.Shortfall(ctx, org, "vk_open"); err != nil || open.KeyLimit != nil || open.KeySpent != 0 {
		t.Fatalf("a key without a limit: %+v %v", open, err)
	}
	if none, err := store.Shortfall(ctx, "org_that_does_not_exist", ""); err != nil || none.HasAccount {
		t.Fatalf("no account: %+v %v", none, err)
	}
}

// The windows are defined once, in the database (migrations 0040 and 0068), for the plugin and the
// control plane alike: these are their boundaries, called as the gateway_ledger role. They are cut
// in the platform's zone, Saudi time to start (owner, 2026-11-29: midnight there is 21:00 UTC),
// and follow a change of zone at once.
func TestKeyLimitWindowFunctions_PlatformTimeZoneBoundaries(t *testing.T) {
	db := newTestDB(t)
	ctx := context.Background()
	check := func(cases []struct{ reset, at, start, end string }) {
		t.Helper()
		for _, tc := range cases {
			var start, end time.Time
			if err := db.ledger.QueryRow(ctx, `SELECT key_limit_window_start($1, $2::timestamp), key_limit_window_end($1, $2::timestamp)`, tc.reset, tc.at).Scan(&start, &end); err != nil {
				t.Fatal(err)
			}
			if start.Format(time.RFC3339) != tc.start || end.Format(time.RFC3339) != tc.end {
				t.Errorf("%s at %s: [%s, %s), want [%s, %s)", tc.reset, tc.at, start.Format(time.RFC3339), end.Format(time.RFC3339), tc.start, tc.end)
			}
		}
	}
	// `at` and the results are UTC wall-clock times; Riyadh is UTC+3, with no daylight saving
	check([]struct{ reset, at, start, end string }{
		{"daily", "2026-11-27 20:59:59.999999", "2026-11-26T21:00:00Z", "2026-11-27T21:00:00Z"},
		{"daily", "2026-11-27 21:00:00", "2026-11-27T21:00:00Z", "2026-11-28T21:00:00Z"},
		// Sunday 20:59 UTC is still Sunday in Riyadh; 21:00 UTC is Monday 00:00 there
		{"weekly", "2026-11-29 20:59:59", "2026-11-22T21:00:00Z", "2026-11-29T21:00:00Z"},
		{"weekly", "2026-11-29 21:00:00", "2026-11-29T21:00:00Z", "2026-12-06T21:00:00Z"},
		{"monthly", "2026-12-31 20:59:59", "2026-11-30T21:00:00Z", "2026-12-31T21:00:00Z"},
		{"monthly", "2026-12-31 21:00:00", "2026-12-31T21:00:00Z", "2027-01-31T21:00:00Z"},
		{"monthly", "2028-02-29 12:00:00", "2028-01-31T21:00:00Z", "2028-02-29T21:00:00Z"},
	})
	// staff move the platform to UTC: the same windows follow at once
	if _, err := db.admin.Exec(ctx, `UPDATE account_settings SET time_zone = 'UTC' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	check([]struct{ reset, at, start, end string }{
		{"daily", "2026-11-28 00:00:00", "2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z"},
		{"weekly", "2026-11-29 23:59:59", "2026-11-23T00:00:00Z", "2026-11-30T00:00:00Z"},
		{"monthly", "2027-01-01 00:00:00", "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z"},
	})
	if _, err := db.admin.Exec(ctx, `UPDATE account_settings SET time_zone = 'Asia/Riyadh' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	// a limit that never resets counts all time and never ends
	var infinite bool
	var end *time.Time
	if err := db.ledger.QueryRow(ctx, `SELECT key_limit_window_start(NULL, now()::timestamp) = '-infinity', key_limit_window_end(NULL, now()::timestamp)`).Scan(&infinite, &end); err != nil {
		t.Fatal(err)
	}
	if !infinite || end != nil {
		t.Fatalf("no reset: start -infinity %v, end %v", infinite, end)
	}
}

// Workspace budgets (docs/platform/plans/workspaces.md) are enforced on what the ledger charges,
// as a key's limit is: every budget of the key's workspace must cover the hold.

// workspaceOf is the Default workspace of the organization, where apiKey puts keys.
func (db *testDB) workspaceOf(t *testing.T, organizationID string) string {
	t.Helper()
	var id string
	if err := db.admin.QueryRow(context.Background(),
		`SELECT id FROM workspace WHERE organization_id = $1 AND is_default`, organizationID).Scan(&id); err != nil {
		t.Fatalf("default workspace: %v", err)
	}
	return id
}

// budget sets a workspace's budget for one window, as staff and admins do in the dashboard.
func (db *testDB) budget(t *testing.T, workspaceID, window string, limit int64) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO workspace_budget (workspace_id, "window", limit_micro_sar) VALUES ($1, $2, $3)
ON CONFLICT (workspace_id, "window") DO UPDATE SET limit_micro_sar = excluded.limit_micro_sar`, workspaceID, window, limit); err != nil {
		t.Fatalf("workspace budget: %v", err)
	}
}

func TestReserve_WorkspaceBudgetCountsEveryKeyOfTheWorkspace(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.apiKey(t, org, "vk_a", nil, nil)
	db.apiKey(t, org, "vk_b", nil, nil)
	workspace := db.workspaceOf(t, org)
	db.budget(t, workspace, "monthly", 5*usd)

	first, outcome, err := store.Reserve(ctx, org, "vk_a", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("first hold: %d %v", outcome, err)
	}
	// another key of the same workspace shares the budget
	if _, outcome, _ := store.Reserve(ctx, org, "vk_b", 2*usd+1, testFX, time.Minute); outcome != WorkspaceBudgetReached {
		t.Fatalf("over the workspace's room: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_b", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("exactly the room left: %d", outcome)
	}
	// the charge records the workspace, from the hold
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: first, OrganizationID: org, Cost: usd, FX: testFX, IdempotencyKey: "usage:" + first}))
	var onEntry string
	if err := db.admin.QueryRow(ctx, `SELECT workspace_id FROM credit_ledger_entry WHERE idempotency_key = $1`, "usage:"+first).Scan(&onEntry); err != nil || onEntry != workspace {
		t.Fatalf("usage entry workspace = %q, %v", onEntry, err)
	}
	// $2 of the first hold came back
	if _, outcome, _ := store.Reserve(ctx, org, "vk_a", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("the released room: %d", outcome)
	}
}

func TestReserve_EveryWorkspaceBudgetMustHold(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.apiKey(t, org, "vk_stacked", nil, nil)
	workspace := db.workspaceOf(t, org)
	db.budget(t, workspace, "lifetime", 50*usd)
	db.budget(t, workspace, "daily", 2*usd)

	if _, outcome, _ := store.Reserve(ctx, org, "vk_stacked", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("within both: %d", outcome)
	}
	// the lifetime budget has room, the daily one does not
	if _, outcome, _ := store.Reserve(ctx, org, "vk_stacked", 1, testFX, time.Minute); outcome != WorkspaceBudgetReached {
		t.Fatalf("over the daily budget: %d", outcome)
	}
	shortfall, err := store.Shortfall(ctx, org, "vk_stacked")
	if err != nil {
		t.Fatal(err)
	}
	// the budget with the least room is the one named, with when it starts again
	if shortfall.WorkspaceLimit == nil || *shortfall.WorkspaceLimit != 2*usd || shortfall.WorkspaceWindow != "daily" ||
		shortfall.WorkspaceSpent != 2*usd || shortfall.WorkspaceResetsAt == nil {
		t.Fatalf("shortfall: %+v", shortfall)
	}
}

func TestReserve_KeyLimitAndWorkspaceBudgetBothApply(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.apiKey(t, org, "vk_both", ptr(10*usd), ptr("monthly"))
	db.budget(t, db.workspaceOf(t, org), "monthly", 3*usd)

	if _, outcome, _ := store.Reserve(ctx, org, "vk_both", 4*usd, testFX, time.Minute); outcome != WorkspaceBudgetReached {
		t.Fatalf("within the key's limit, over the workspace's: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_both", 3*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("within both: %d", outcome)
	}
}

func TestReserve_ConcurrentHoldsNeverExceedTheWorkspaceBudget(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	org := db.organization(t, 1000*usd)
	// several keys, one with its own limit: the key and workspace locks are taken in one order
	for _, key := range []string{"vk_w1", "vk_w2", "vk_w3"} {
		db.apiKey(t, org, key, nil, nil)
	}
	db.apiKey(t, org, "vk_w4", ptr(100*usd), ptr("daily"))
	db.budget(t, db.workspaceOf(t, org), "daily", 6*usd)

	var granted, refused atomic.Int64
	var wg sync.WaitGroup
	keys := []string{"vk_w1", "vk_w2", "vk_w3", "vk_w4"}
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, outcome, err := store.Reserve(context.Background(), org, keys[i%len(keys)], usd, testFX, time.Minute)
			if err != nil {
				t.Error(err)
				return
			}
			switch outcome {
			case Reserved:
				granted.Add(1)
			case WorkspaceBudgetReached:
				refused.Add(1)
			}
		}()
	}
	wg.Wait()
	if granted.Load() != 6 || refused.Load() != 34 {
		t.Fatalf("granted %d, refused %d: want 6 and 34", granted.Load(), refused.Load())
	}
}

func TestReserve_TheGatewayRoleReadsOnlyTheBudgetColumnsItNeeds(t *testing.T) {
	db := newTestDB(t)
	ctx := context.Background()
	if _, err := db.ledger.Exec(ctx, `SELECT updated_by FROM workspace_budget`); err == nil {
		t.Fatal("the gateway role read a budget column it does not need")
	}
	if _, err := db.ledger.Exec(ctx, `SELECT name FROM workspace`); err == nil {
		t.Fatal("the gateway role read the workspace table")
	}
}

// riyadh is Saudi time: UTC+3 all year, so a fixed zone needs no time zone database.
var riyadh = time.FixedZone("AST", 3*60*60)
