package credits

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Budget policies (docs/platform/plans/governance-and-broadcast.md, stage 2) are guardrails with a
// limit and a window. A budget is never a pool: the workspace default gives each member and each
// key a count of their own, a member's policy counts that member's keys in the workspace, a key's
// policy counts the key. Each is checked on its own, beside the key's limit and the workspace's and
// member's own budgets, under the key's and the member's locks.

// member adds a user and makes them a member of the organization; the database puts every new
// member in the Default workspace (migration 0050).
func (db *testDB) member(t *testing.T, organizationID, userID string) {
	t.Helper()
	db.user(t, userID)
	if _, err := db.admin.Exec(context.Background(),
		`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'member', now())`,
		"m_"+userID, organizationID, userID); err != nil {
		t.Fatalf("member: %v", err)
	}
}

// organizationKey stores a key a management key made for the organization: no member made it.
func (db *testDB) organizationKey(t *testing.T, organizationID, virtualKeyID string) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO api_key (id, organization_id, created_by, created_by_management_key_id, name, virtual_key_id, prefix, value_hash, workspace_id)
VALUES ($1, $2, NULL, 'mk_1', $1, $1, 'sk-test', $1, (SELECT id FROM workspace WHERE organization_id = $2 AND is_default))`,
		virtualKeyID, organizationID); err != nil {
		t.Fatalf("organization's key: %v", err)
	}
}

// budgetPolicy makes a budget policy in the workspace, as the owner and admins do on its Guardrails page.
func (db *testDB) budgetPolicy(t *testing.T, workspaceID, name, interval string, limit int64) string {
	t.Helper()
	id := "bp_" + name
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO budget_policy (id, workspace_id, name, limit_micro_sar, reset_interval, created_by, updated_by)
VALUES ($1, $2, $3, $4, $5, 'u_admin', 'u_admin')`, id, workspaceID, name, limit, interval); err != nil {
		t.Fatalf("budget policy: %v", err)
	}
	return id
}

// assignBudget puts a policy on a member, on a key, or, with neither, on the workspace as its default.
func (db *testDB) assignBudget(t *testing.T, workspaceID, policyID string, memberUserID, keyID *string) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO budget_policy_assignment (workspace_id, policy_id, member_user_id, key_id, assigned_by)
VALUES ($1, $2, $3, $4, 'u_admin')`, workspaceID, policyID, memberUserID, keyID); err != nil {
		t.Fatalf("assign budget policy: %v", err)
	}
}

// wantHold reserves amount on the key and fails unless the ledger answers want.
func wantHold(t *testing.T, store *Store, org, key string, amount int64, want ReserveOutcome, why string) string {
	t.Helper()
	id, outcome, err := store.Reserve(context.Background(), org, key, amount, testFX, time.Minute)
	if err != nil || outcome != want {
		t.Fatalf("%s: outcome %d, want %d (%v)", why, outcome, want, err)
	}
	return id
}

func TestReserve_TheDefaultBudgetGivesEachMemberAndEachKeyACountOfTheirOwn(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.member(t, org, "u_badr")
	db.keyBy(t, org, "u_amal", "vk_amal_1", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_amal_2", nil, nil)
	db.keyBy(t, org, "u_badr", "vk_badr", nil, nil)
	db.organizationKey(t, org, "vk_org_1")
	db.organizationKey(t, org, "vk_org_2")
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "default", "daily", 5*usd), nil, nil)

	// a key's spend counts on its creator's count: her second key has what her first left
	first := wantHold(t, store, org, "vk_amal_1", 3*usd, Reserved, "her first key")
	wantHold(t, store, org, "vk_amal_2", 2*usd+1, GuardrailBudgetReached, "her second key, over her room")
	if s := db.consistent(t, org); s.Held != 3*usd {
		t.Fatalf("a refused hold held something: %+v", s)
	}
	wantHold(t, store, org, "vk_amal_2", 2*usd, Reserved, "her second key, exactly her room")
	// another member has a count of their own, not a share of a pool
	wantHold(t, store, org, "vk_badr", 5*usd, Reserved, "another member")
	wantHold(t, store, org, "vk_badr", 1, GuardrailBudgetReached, "another member, spent")
	// a key no member made has the default as a key: each such key its own count
	wantHold(t, store, org, "vk_org_1", 5*usd, Reserved, "the organization's key")
	wantHold(t, store, org, "vk_org_1", 1, GuardrailBudgetReached, "the organization's key, spent")
	wantHold(t, store, org, "vk_org_2", 5*usd, Reserved, "the organization's other key")

	// a charge keeps counting; what a hold did not use comes back
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: first, OrganizationID: org, Cost: usd, FX: testFX, IdempotencyKey: "usage:" + first}))
	wantHold(t, store, org, "vk_amal_1", 2*usd+1, GuardrailBudgetReached, "after a charge of 1 and a hold of 2")
	wantHold(t, store, org, "vk_amal_1", 2*usd, Reserved, "the room the settled hold gave back")

	shortfall, err := store.Shortfall(ctx, org, "vk_amal_1")
	if err != nil {
		t.Fatal(err)
	}
	if g := shortfall.Guardrail; g == nil || g.scope != "workspace_default_member" || g.limit != 5*usd || g.spent != 5*usd ||
		g.window != "daily" || g.resetsAt == nil || !g.resetsAt.After(time.Now()) {
		t.Fatalf("shortfall: %+v", shortfall.Guardrail)
	}
}

func TestReserve_AMembersBudgetPolicyIsCheckedBesideTheDefault(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.member(t, org, "u_badr")
	db.keyBy(t, org, "u_amal", "vk_amal", nil, nil)
	db.keyBy(t, org, "u_badr", "vk_badr", nil, nil)

	// the two windows differ: what was spent just before today counts in the longer one only
	var long string
	if err := db.admin.QueryRow(ctx, `
SELECT w FROM unnest(ARRAY['monthly', 'weekly']) AS w
 WHERE key_limit_window_start(w, now() AT TIME ZONE 'UTC') < key_limit_window_start('daily', now() AT TIME ZONE 'UTC') LIMIT 1`).Scan(&long); err != nil {
		t.Skip("today starts both the week and the month: no window is longer than the day")
	}
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "default", "daily", 4*usd), nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "amal", long, 6*usd), ptr("u_amal"), nil)
	for _, userID := range []string{"u_amal", "u_badr"} {
		if _, err := db.admin.Exec(ctx, `
INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id, created_at,
                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
VALUES ($1, $2, $3, 'usage', $1, 'vk_gone', $4, $5, key_limit_window_start('daily', now() AT TIME ZONE 'UTC') - interval '1 second', 0, 3750000, 0, 3750000)`,
			"before_"+userID, org, -3*usd, workspace, userID); err != nil {
			t.Fatal(err)
		}
	}

	// her own policy has 6 - 3 left in its longer window; the default has all 4 of today
	wantHold(t, store, org, "vk_amal", 3*usd+1, GuardrailBudgetReached, "over her own policy, within the default")
	wantHold(t, store, org, "vk_amal", 3*usd, Reserved, "her own policy's room")
	shortfall, err := store.Shortfall(ctx, org, "vk_amal")
	if err != nil {
		t.Fatal(err)
	}
	if g := shortfall.Guardrail; g == nil || g.scope != "member" || g.limit != 6*usd || g.spent != 6*usd || g.window != long {
		t.Fatalf("the tightest is her own: %+v", shortfall.Guardrail)
	}
	// he has no policy of his own: only the default, which does not count yesterday
	wantHold(t, store, org, "vk_badr", 4*usd, Reserved, "the default's whole day")
	wantHold(t, store, org, "vk_badr", 1, GuardrailBudgetReached, "the default, spent")

	// raising a limit does not reset the count: 3 before today and 3 held, so 8 leaves 2
	if _, err := db.admin.Exec(ctx, `UPDATE budget_policy SET limit_micro_sar = $1 WHERE id = 'bp_amal'`, 8*usd); err != nil {
		t.Fatal(err)
	}
	// ... but the default has 1 left of today's 4, and it is checked on its own
	wantHold(t, store, org, "vk_amal", usd+1, GuardrailBudgetReached, "within her raised policy, over the default")
	wantHold(t, store, org, "vk_amal", usd, Reserved, "the default's room")
	if _, err := db.admin.Exec(ctx, `UPDATE budget_policy SET limit_micro_sar = $1 WHERE id = 'bp_default'`, 100*usd); err != nil {
		t.Fatal(err)
	}
	wantHold(t, store, org, "vk_amal", usd+1, GuardrailBudgetReached, "her raised policy still counts what she spent")
	wantHold(t, store, org, "vk_amal", usd, Reserved, "her raised policy's room")
}

func TestReserve_AKeysBudgetPolicyCountsTheKeyBesideItsMembersAndTheBudgetsWeHad(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.keyBy(t, org, "u_amal", "vk_capped", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_free", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_limited", ptr(usd), ptr("daily"))
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "key", "weekly", 2*usd), nil, ptr("vk_capped"))
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "amal", "monthly", 6*usd), ptr("u_amal"), nil)

	wantHold(t, store, org, "vk_capped", 2*usd, Reserved, "the key's policy")
	wantHold(t, store, org, "vk_capped", 1, GuardrailBudgetReached, "the key's policy, spent")
	shortfall, err := store.Shortfall(ctx, org, "vk_capped")
	if err != nil {
		t.Fatal(err)
	}
	if g := shortfall.Guardrail; g == nil || g.scope != "key" || g.limit != 2*usd || g.spent != 2*usd || g.window != "weekly" {
		t.Fatalf("the tightest is the key's: %+v", shortfall.Guardrail)
	}
	// her other key has no policy of its own, and what the capped key spent counts on hers: 6 - 2
	wantHold(t, store, org, "vk_free", 4*usd+1, GuardrailBudgetReached, "over her policy")
	// the key's own limit, the member's own budget and the workspace's stay as they were, each its own refusal
	wantHold(t, store, org, "vk_limited", usd+1, KeyLimitReached, "the key's own limit")
	db.memberBudget(t, org, "u_amal", "daily", 3*usd)
	wantHold(t, store, org, "vk_free", 2*usd, MemberBudgetReached, "the member's own budget")
	db.budget(t, workspace, "daily", 2*usd+usd/2)
	wantHold(t, store, org, "vk_free", usd, WorkspaceBudgetReached, "the workspace's own budget")
	wantHold(t, store, org, "vk_free", usd/2, Reserved, "within every one of them")
}

func TestReserve_AKeyWhoseCreatorLeftKeepsTheDefaultAsAKeyAndItsOwn(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_gone")
	db.keyBy(t, org, "u_gone", "vk_gone_1", nil, nil)
	db.keyBy(t, org, "u_gone", "vk_gone_2", nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "default", "monthly", 5*usd), nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "gone", "monthly", 2*usd), ptr("u_gone"), nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "key", "monthly", 4*usd), nil, ptr("vk_gone_2"))

	wantHold(t, store, org, "vk_gone_1", 2*usd, Reserved, "within their own policy")
	wantHold(t, store, org, "vk_gone_2", 1, GuardrailBudgetReached, "their policy counts every key of theirs")

	// they leave: their keys are stopped, their policy goes with them (and is in the history);
	// an admin enables the keys again
	if _, err := db.admin.Exec(ctx, `DELETE FROM member WHERE user_id = 'u_gone'`); err != nil {
		t.Fatal(err)
	}
	wantHold(t, store, org, "vk_gone_1", 1, KeyStopping, "the leaver's key")
	if _, err := db.admin.Exec(ctx, `UPDATE api_key SET stop_requested_at = NULL WHERE created_by = 'u_gone'`); err != nil {
		t.Fatal(err)
	}
	var history int
	if err := db.admin.QueryRow(ctx, `SELECT count(*) FROM budget_policy_change WHERE kind = 'unassigned' AND policy_id = 'bp_gone' AND changed_by IS NULL`).Scan(&history); err != nil || history != 1 {
		t.Fatalf("the history of the assignment that left with them: %d %v", history, err)
	}
	// no member count any more: each key has the default as a key (5), and its own policy
	wantHold(t, store, org, "vk_gone_1", 3*usd, Reserved, "the default as a key: 5 - 2")
	wantHold(t, store, org, "vk_gone_1", 1, GuardrailBudgetReached, "the default as a key, spent")
	wantHold(t, store, org, "vk_gone_2", 4*usd, Reserved, "the other key's own policy, not their 5 already spent")
	wantHold(t, store, org, "vk_gone_2", 1, GuardrailBudgetReached, "the other key's own policy, spent")
	shortfall, err := store.Shortfall(ctx, org, "vk_gone_2")
	if err != nil {
		t.Fatal(err)
	}
	if g := shortfall.Guardrail; g == nil || g.scope != "key" {
		t.Fatalf("shortfall: %+v", shortfall.Guardrail)
	}
}

// secondWorkspace makes another workspace in the organization with the users as its members.
func (db *testDB) secondWorkspace(t *testing.T, organizationID string, userIDs ...string) string {
	t.Helper()
	id := "ws_second_" + organizationID
	if _, err := db.admin.Exec(context.Background(),
		`INSERT INTO workspace (id, organization_id, name, slug) VALUES ($1, $2, 'Second', 'second')`, id, organizationID); err != nil {
		t.Fatalf("workspace: %v", err)
	}
	for _, userID := range userIDs {
		if _, err := db.admin.Exec(context.Background(),
			`INSERT INTO workspace_member (workspace_id, user_id) VALUES ($1, $2)`, id, userID); err != nil {
			t.Fatalf("workspace member: %v", err)
		}
	}
	return id
}

// moveKey moves a key to another workspace, as the dashboard does.
func (db *testDB) moveKey(t *testing.T, virtualKeyID, workspaceID string) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `UPDATE api_key SET workspace_id = $2 WHERE id = $1`, virtualKeyID, workspaceID); err != nil {
		t.Fatalf("move key: %v", err)
	}
}

// budgetsOf reads budget_policies_of_key as the gateway's role: spent by scope.
func (db *testDB) budgetsOf(t *testing.T, virtualKeyID string) map[string]int64 {
	t.Helper()
	budgets, err := NewStore(db.ledger).policyBudgets(context.Background(), db.ledger, virtualKeyID)
	if err != nil {
		t.Fatal(err)
	}
	spent := map[string]int64{}
	for _, budget := range budgets {
		spent[budget.scope] = budget.spent
	}
	return spent
}

// A policy is a workspace's: the counts under it are what was spent in that workspace, by the
// member and by the key alike.
func TestReserve_ABudgetPolicyCountsOnlyWhatWasSpentInItsWorkspace(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	first := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	second := db.secondWorkspace(t, org, "u_amal")
	db.keyBy(t, org, "u_amal", "vk_moved", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_first", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_second", nil, nil)
	db.moveKey(t, "vk_second", second)

	// the key charges 10 today in the first workspace, which has no policy, then moves to the
	// second, whose default is 5 a day: there it has spent nothing, as its member has
	hold := wantHold(t, store, org, "vk_moved", 10*usd, Reserved, "no policy in the first workspace")
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: hold, OrganizationID: org, Cost: 10 * usd, FX: testFX, IdempotencyKey: "usage:" + hold}))
	db.assignBudget(t, second, db.budgetPolicy(t, second, "second", "daily", 5*usd), nil, nil)
	db.moveKey(t, "vk_moved", second)
	if got := db.budgetsOf(t, "vk_moved"); len(got) != 2 || got["workspace_default_key"] != 0 || got["workspace_default_member"] != 0 {
		t.Fatalf("counts after the move: %v", got)
	}
	wantHold(t, store, org, "vk_moved", 3*usd, Reserved, "the moved key, within the second workspace's default")
	if got := db.budgetsOf(t, "vk_moved"); got["workspace_default_key"] != 3*usd || got["workspace_default_member"] != 3*usd {
		t.Fatalf("counts after a hold of 3: %v", got)
	}
	wantHold(t, store, org, "vk_moved", 2*usd+1, GuardrailBudgetReached, "the moved key, over its room of 2")

	// the same member has a count in each workspace: a default of 12 in the first, where
	// today's 10 were spent by a key that has since left, and still count on the member there
	db.assignBudget(t, first, db.budgetPolicy(t, first, "first", "daily", 12*usd), nil, nil)
	if got := db.budgetsOf(t, "vk_first"); got["workspace_default_member"] != 10*usd || got["workspace_default_key"] != 0 {
		t.Fatalf("counts in the first workspace: %v", got)
	}
	wantHold(t, store, org, "vk_first", 2*usd+1, GuardrailBudgetReached, "the first workspace: 12 - 10")
	wantHold(t, store, org, "vk_first", 2*usd, Reserved, "the first workspace's room")
	// spending the first workspace's count out leaves the second's as it was: 5 - 3
	wantHold(t, store, org, "vk_second", 2*usd+1, GuardrailBudgetReached, "the second workspace: 5 - 3")
	wantHold(t, store, org, "vk_second", 2*usd, Reserved, "the second workspace's room")
	if got := db.budgetsOf(t, "vk_second"); got["workspace_default_member"] != 5*usd || got["workspace_default_key"] != 2*usd {
		t.Fatalf("counts in the second workspace: %v", got)
	}
}

// A batch's or a video's hold stays open until its job is accounted for: it counts against a
// policy for as long as it is open, and stops when it is released.
func TestReserve_AJobsOpenHoldCountsAgainstABudgetPolicyUntilItIsReleased(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.keyBy(t, org, "u_amal", "vk_batch", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_chat", nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "amal", "daily", 5*usd), ptr("u_amal"), nil)

	job := wantHold(t, store, org, "vk_batch", 4*usd, Reserved, "the batch's hold")
	if err := store.MarkJob(ctx, job, "req_batch"); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.Extend(ctx, job, 24*time.Hour); err != nil || !ok {
		t.Fatalf("extend: %v %v", ok, err)
	}
	wantHold(t, store, org, "vk_chat", usd+1, GuardrailBudgetReached, "while the batch's hold is open: 5 - 4")
	if got := db.budgetsOf(t, "vk_chat"); got["member"] != 4*usd {
		t.Fatalf("counts while open: %v", got)
	}
	// the batch ran for 1.5: its hold is released and only its charge counts
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: job, OrganizationID: org, Cost: usd + usd/2, FX: testFX, IdempotencyKey: "usage:" + job}))
	if got := db.budgetsOf(t, "vk_chat"); got["member"] != usd+usd/2 {
		t.Fatalf("counts after the charge: %v", got)
	}
	wantHold(t, store, org, "vk_chat", 3*usd+usd/2+1, GuardrailBudgetReached, "after the charge: 5 - 1.5")
	released := wantHold(t, store, org, "vk_chat", 3*usd+usd/2, Reserved, "the room the batch gave back")
	// a hold released with no charge gives all of its room back
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: released, OrganizationID: org, Cost: 0, FX: testFX, IdempotencyKey: "usage:" + released}))
	if got := db.budgetsOf(t, "vk_chat"); got["member"] != usd+usd/2 {
		t.Fatalf("counts after a release: %v", got)
	}
}

// A policy's window is cut in the platform's time zone (Saudi time to start): what was spent a
// second before it started is not counted, and resets_at is the next midnight there.
func TestReserve_ABudgetPolicysWindowStartsAndEndsAtThePlatformBoundary(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 1000*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	for interval, unit := range map[string]string{"daily": "day", "weekly": "week", "monthly": "month"} {
		t.Run(interval, func(t *testing.T) {
			key := "vk_edge_" + interval
			db.keyBy(t, org, "u_amal", key, nil, nil)
			db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, interval, interval, 5*usd), nil, ptr(key))
			start := `(date_trunc('` + unit + `', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'`
			for id, at := range map[string]string{"before": start + ` - interval '1 second'`, "inside": start} {
				amount := usd
				if id == "before" {
					amount = 4 * usd
				}
				if _, err := db.admin.Exec(ctx, `
INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id, created_at,
                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
VALUES ($1, $2, $3, 'usage', $1, $4, $5, 'u_amal', `+at+`, 0, 3750000, 0, 3750000)`, key+"_"+id, org, -amount, key, workspace); err != nil {
					t.Fatal(err)
				}
			}
			// only the 1 spent at the window's first moment counts: 4 are left
			if got := db.budgetsOf(t, key); got["key"] != usd {
				t.Fatalf("spent in the window: %v", got)
			}
			wantHold(t, store, org, key, 4*usd+1, GuardrailBudgetReached, "over the window's room")
			wantHold(t, store, org, key, 4*usd, Reserved, "the window's room")

			var want time.Time
			if err := db.admin.QueryRow(ctx, `SELECT ((date_trunc('`+unit+`', now() AT TIME ZONE 'Asia/Riyadh') + interval '1 `+unit+`') AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'UTC'`).Scan(&want); err != nil {
				t.Fatal(err)
			}
			shortfall, err := store.Shortfall(ctx, org, key)
			if err != nil {
				t.Fatal(err)
			}
			g := shortfall.Guardrail
			// midnight in Saudi time (UTC+3 all year) is 21:00 UTC
			if g == nil || g.resetsAt == nil || !g.resetsAt.Equal(want) || g.resetsAt.UTC().Hour() != 21 || g.resetsAt.UTC().Minute() != 0 {
				t.Fatalf("resets_at %v, want %v", g, want)
			}
		})
	}
}

// Two requests at once cannot both pass a budget that fits one: the member's count is checked and
// the hold taken under the member's lock, the key's under the key's, across all the member's keys.
func TestReserve_ConcurrentHoldsNeverExceedABudgetPolicy(t *testing.T) {
	if os.Getenv("CREDITS_TEST_DATABASE_URL") == "" {
		t.Skip("CREDITS_TEST_DATABASE_URL is not set")
	}
	for _, tc := range []struct {
		name   string
		assign func(db *testDB, workspace, policy string)
		keys   []string
	}{
		{"the default, as the member's count over several keys", func(db *testDB, workspace, policy string) {
			db.assignBudget(t, workspace, policy, nil, nil)
		}, []string{"vk_r1", "vk_r2", "vk_r3", "vk_r4"}},
		{"the member's policy over several keys", func(db *testDB, workspace, policy string) {
			db.assignBudget(t, workspace, policy, ptr("u_busy"), nil)
		}, []string{"vk_r1", "vk_r2", "vk_r3", "vk_r4"}},
		{"the key's policy", func(db *testDB, workspace, policy string) {
			db.assignBudget(t, workspace, policy, nil, ptr("vk_r1"))
		}, []string{"vk_r1"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := newTestDB(t)
			store := NewStore(db.ledger)
			org := db.organization(t, 1000*usd)
			workspace := db.workspaceOf(t, org)
			db.member(t, org, "u_busy")
			for _, key := range []string{"vk_r1", "vk_r2", "vk_r3"} {
				db.keyBy(t, org, "u_busy", key, nil, nil)
			}
			// one key has a limit of its own, so its holds take its lock before the member's. No
			// workspace or member budget here: their locks would serialize the holds by themselves,
			// and this is about the locks a policy takes
			db.keyBy(t, org, "u_busy", "vk_r4", ptr(100*usd), ptr("daily"))
			tc.assign(db, workspace, db.budgetPolicy(t, workspace, "race", "daily", usd))

			var granted, refused atomic.Int64
			var wg sync.WaitGroup
			for i := range 40 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					// a budget of 1 fits one hold of 0.6, never two
					_, outcome, err := store.Reserve(context.Background(), org, tc.keys[i%len(tc.keys)], usd*6/10, testFX, time.Minute)
					if err != nil {
						t.Error(err)
						return
					}
					switch outcome {
					case Reserved:
						granted.Add(1)
					case GuardrailBudgetReached:
						refused.Add(1)
					}
				}()
			}
			wg.Wait()
			if granted.Load() != 1 || refused.Load() != 39 {
				t.Fatalf("granted %d, refused %d: want 1 and 39", granted.Load(), refused.Load())
			}
			if s := db.consistent(t, org); s.Held != usd*6/10 {
				t.Fatalf("held %d, want one hold", s.Held)
			}
		})
	}
}

// An organization with no budget policy pays nothing new: the one read of the key says so, and its
// hold is the single statement it always was, outside any transaction.
func TestReserve_WithoutABudgetPolicyNothingChanges(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	other := db.organization(t, 100*usd)
	db.member(t, org, "u_amal")
	db.member(t, other, "u_badr")
	db.keyBy(t, org, "u_amal", "vk_plain", nil, nil)
	db.keyBy(t, other, "u_badr", "vk_other", nil, nil)
	// a policy nobody is under, and another workspace's default, touch no key here
	workspace := db.workspaceOf(t, org)
	db.budgetPolicy(t, workspace, "unassigned", "daily", 1)
	elsewhere := db.workspaceOf(t, other)
	db.assignBudget(t, elsewhere, db.budgetPolicy(t, elsewhere, "theirs", "daily", 1), nil, nil)

	key, found, err := store.readKey(ctx, "vk_plain")
	if err != nil || !found || key.hasBudgetPolicies {
		t.Fatalf("the key reads as under a policy: %+v %v %v", key, found, err)
	}
	wantHold(t, store, org, "vk_plain", 50*usd, Reserved, "no policy applies")
	shortfall, err := store.Shortfall(ctx, org, "vk_plain")
	if err != nil || shortfall.Guardrail != nil {
		t.Fatalf("shortfall: %+v %v", shortfall.Guardrail, err)
	}
	wantHold(t, store, other, "vk_other", 2, GuardrailBudgetReached, "the other workspace's default")
	// a policy that lets nothing through refuses every hold
	if _, err := db.admin.Exec(ctx, `UPDATE budget_policy SET limit_micro_sar = 0 WHERE id = 'bp_theirs'`); err != nil {
		t.Fatal(err)
	}
	wantHold(t, store, other, "vk_other", 1, GuardrailBudgetReached, "a limit of zero")
}

func TestReserve_ABudgetPolicyThatCannotBeReadRefuses(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.keyBy(t, org, "u_amal", "vk_amal", nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "default", "daily", 50*usd), nil, nil)

	// the gateway's role reads only the columns the check needs
	for _, query := range []string{`SELECT name FROM budget_policy`, `SELECT assigned_by FROM budget_policy_assignment`,
		`SELECT before FROM budget_policy_change`, `SELECT added_by FROM workspace_member`} {
		if _, err := db.ledger.Exec(ctx, query); err == nil {
			t.Fatalf("the gateway role ran %q", query)
		}
	}
	if _, err := db.admin.Exec(ctx, `REVOKE SELECT ("limit_micro_sar") ON budget_policy FROM gateway_ledger`); err != nil {
		t.Fatal(err)
	}
	if id, outcome, err := store.Reserve(ctx, org, "vk_amal", usd, testFX, time.Minute); err == nil || id != "" || outcome == Reserved {
		t.Fatalf("a hold was taken though the policy could not be read: %q %d", id, outcome)
	}
	if s := db.consistent(t, org); s.Held != 0 {
		t.Fatalf("held %d", s.Held)
	}
	// and before the migration, when the tables are not there, every hold is refused: migrate first
	if _, err := db.admin.Exec(ctx, `DROP TABLE budget_policy_assignment`); err != nil {
		t.Fatal(err)
	}
	if _, outcome, err := store.Reserve(ctx, org, "vk_amal", usd, testFX, time.Minute); err == nil || outcome == Reserved {
		t.Fatalf("a hold was taken without the assignments table: %d", outcome)
	}
}

// Through the gateway: a request a budget policy cannot cover is refused with 403 before the
// provider is called and holds nothing; raising the limit lets the next one through, and it counts.
func TestEndToEnd_ABudgetPolicyRefusesBeforeTheProvider(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	ctx := context.Background()
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	workspace := db.workspaceOf(t, org)
	db.member(t, org, "u_amal")
	db.keyBy(t, org, "u_amal", "vk-"+org, nil, nil)
	db.assignBudget(t, workspace, db.budgetPolicy(t, workspace, "default", "daily", usd), nil, nil)
	// she spent all but 100 micro-SAR of today's SAR 1 with another key of hers
	if _, err := db.admin.Exec(ctx, `
INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, workspace_id, member_user_id,
                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
VALUES ('spent_today', $1, $2, 'usage', 'spent_today', 'vk_other', $3, 'u_amal', 0, 3750000, 0, 3750000)`, org, -(usd - 100), workspace); err != nil {
		t.Fatal(err)
	}
	if _, err := db.admin.Exec(ctx, `UPDATE credit_account SET balance = balance - $2 WHERE organization_id = $1`, org, usd-100); err != nil {
		t.Fatal(err)
	}
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	before := provider.chats.Load()
	status, body, headers := gw.postWithHeaders(t, "/v1/chat/completions", "sk-bf-e2e-"+org, chatBody(false))
	if status != 403 || !strings.Contains(body, ErrorTypeGuardrailBudget) {
		t.Fatalf("status %d: %s", status, body)
	}
	t.Logf("the refusal: %s", body)
	refusal := checkRefusal(t, status, body, "guardrail_budget", ReasonGuardrailBudgetReached)
	m := refusal.Error.Metadata
	if m["scope"] != "workspace_default_member" || m["limit"] != 1.0 || m["spent"] != 0.9999 || m["remaining"] != 0.0001 ||
		m["limit_reset"] != "daily" || m["currency"] != "SAR" || m["required"] == nil {
		t.Fatalf("metadata %v", m)
	}
	if resetsAt, err := time.Parse(time.RFC3339, fmt.Sprint(m["resets_at"])); err != nil || !resetsAt.After(time.Now()) || time.Until(resetsAt) > 24*time.Hour {
		t.Fatalf("resets_at %v: %v", m["resets_at"], err)
	}
	// as our other budget refusals: no Retry-After
	if headers.Get("Retry-After") != "" {
		t.Fatal("Retry-After on a budget refusal")
	}
	if provider.chats.Load() != before {
		t.Fatal("the provider was called for a request that was refused")
	}
	if s := db.consistent(t, org); s.Held != 0 || s.UsageEntries != 1 {
		t.Fatalf("a refused request held or charged: %+v", s)
	}

	// raising the limit does not reset the count: SAR 2 leaves a little over SAR 1
	if _, err := db.admin.Exec(ctx, `UPDATE budget_policy SET limit_micro_sar = $1 WHERE id = 'bp_default'`, 2*usd); err != nil {
		t.Fatal(err)
	}
	if status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+org, chatBody(false)); status != 200 {
		t.Fatalf("after the limit was raised: %d %s", status, body)
	}
	if s := settled(t, db, org); s.UsageEntries != 2 || s.Held != 0 {
		t.Fatalf("state %+v", s)
	}
	var scope string
	var spent int64
	// the charge counts on her and on the key: 0.9999 + the charge on hers, the charge alone on the key's
	rows, err := db.admin.Query(ctx, `SELECT scope, spent_micro_sar FROM budget_policies_of_key($1) ORDER BY scope`, "vk-"+org)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]int64{}
	for rows.Next() {
		if err := rows.Scan(&scope, &spent); err != nil {
			t.Fatal(err)
		}
		got[scope] = spent
	}
	const charge = int64(1687) // TestEndToEnd_TheGatewayChargesTheLedger works it out
	if len(got) != 2 || got["workspace_default_member"] != usd-100+charge || got["workspace_default_key"] != charge {
		t.Fatalf("counts %v", got)
	}
}
