package credits

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Member budgets (docs/platform/plans/members.md, SPEC C2) are enforced on what the ledger charges,
// as workspace budgets are: every budget of the member who made the key must cover the hold, across
// all their keys in the organization. The member is recorded on each hold and charge.

// user adds a user the way sign-up does.
func (db *testDB) user(t *testing.T, id string) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
VALUES ($1, $1, $1 || '@example.com', true, now(), now())`, id); err != nil {
		t.Fatalf("user: %v", err)
	}
}

// keyBy stores a key made by userID in the organization's Default workspace.
func (db *testDB) keyBy(t *testing.T, organizationID, userID, virtualKeyID string, limit *int64, reset *string) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, limit_micro_sar, limit_reset, workspace_id)
VALUES ($1, $2, $3, $1, $1, 'sk-test', $1, $4, $5,
        (SELECT id FROM workspace WHERE organization_id = $2 AND is_default))`, virtualKeyID, organizationID, userID, limit, reset); err != nil {
		t.Fatalf("api key: %v", err)
	}
}

// memberBudget sets a member's budget for one window, as the owner and admins do in the dashboard.
func (db *testDB) memberBudget(t *testing.T, organizationID, userID, window string, limit int64) {
	t.Helper()
	if _, err := db.admin.Exec(context.Background(), `
INSERT INTO member_budget (organization_id, user_id, "window", limit_micro_sar) VALUES ($1, $2, $3, $4)
ON CONFLICT (organization_id, user_id, "window") DO UPDATE SET limit_micro_sar = excluded.limit_micro_sar`,
		organizationID, userID, window, limit); err != nil {
		t.Fatalf("member budget: %v", err)
	}
}

func TestReserve_MemberBudgetCountsEveryKeyOfTheMemberAndOutlivesTheKey(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.user(t, "u_amal")
	db.user(t, "u_badr")
	db.keyBy(t, org, "u_amal", "vk_amal_1", nil, nil)
	db.keyBy(t, org, "u_amal", "vk_amal_2", nil, nil)
	db.keyBy(t, org, "u_badr", "vk_badr", nil, nil)
	db.memberBudget(t, org, "u_amal", "monthly", 5*usd)

	first, outcome, err := store.Reserve(ctx, org, "vk_amal_1", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("first hold: %d %v", outcome, err)
	}
	// her other key shares her budget
	if _, outcome, _ := store.Reserve(ctx, org, "vk_amal_2", 2*usd+1, testFX, time.Minute); outcome != MemberBudgetReached {
		t.Fatalf("over the member's room: %d", outcome)
	}
	// another member is not touched by her budget
	if _, outcome, _ := store.Reserve(ctx, org, "vk_badr", 4*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("another member: %d", outcome)
	}
	// the charge records the member, from the hold
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: first, OrganizationID: org, Cost: 3 * usd, FX: testFX, IdempotencyKey: "usage:" + first}))
	var onEntry string
	if err := db.admin.QueryRow(ctx, `SELECT member_user_id FROM credit_ledger_entry WHERE idempotency_key = $1`, "usage:"+first).Scan(&onEntry); err != nil || onEntry != "u_amal" {
		t.Fatalf("usage entry member = %q, %v", onEntry, err)
	}
	// deleting the key that spent it does not give the room back: the charge keeps its member
	if _, err := db.admin.Exec(ctx, `DELETE FROM api_key WHERE id = 'vk_amal_1'`); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_amal_2", 2*usd+1, testFX, time.Minute); outcome != MemberBudgetReached {
		t.Fatalf("after the key was deleted: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_amal_2", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("exactly the room left: %d", outcome)
	}
}

func TestReserve_MemberBudgetIsPerOrganization(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	work := db.organization(t, 100*usd)
	club := db.organization(t, 100*usd)
	db.user(t, "u_both")
	db.keyBy(t, work, "u_both", "vk_work", nil, nil)
	db.keyBy(t, club, "u_both", "vk_club", nil, nil)
	db.memberBudget(t, work, "u_both", "daily", usd)

	if _, outcome, _ := store.Reserve(ctx, work, "vk_work", 2*usd, testFX, time.Minute); outcome != MemberBudgetReached {
		t.Fatalf("over the budget in the organization that set it: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, club, "vk_club", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("another organization has no budget for them: %d", outcome)
	}
}

func TestReserve_EveryMemberBudgetMustHoldAndTheTightestIsExplained(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.user(t, "u_stacked")
	db.keyBy(t, org, "u_stacked", "vk_stacked", nil, nil)
	db.memberBudget(t, org, "u_stacked", "lifetime", 50*usd)
	db.memberBudget(t, org, "u_stacked", "daily", 2*usd)

	if _, outcome, _ := store.Reserve(ctx, org, "vk_stacked", 2*usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("within both: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_stacked", 1, testFX, time.Minute); outcome != MemberBudgetReached {
		t.Fatalf("over the daily budget: %d", outcome)
	}
	shortfall, err := store.Shortfall(ctx, org, "vk_stacked")
	if err != nil {
		t.Fatal(err)
	}
	if shortfall.MemberLimit == nil || *shortfall.MemberLimit != 2*usd || shortfall.MemberWindow != "daily" ||
		shortfall.MemberSpent != 2*usd || shortfall.MemberResetsAt == nil {
		t.Fatalf("shortfall: %+v", shortfall)
	}
	if shortfall.WorkspaceLimit != nil {
		t.Fatalf("no workspace budget, yet one was named: %+v", shortfall)
	}
}

func TestReserve_ConcurrentHoldsNeverExceedTheMemberBudget(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	org := db.organization(t, 1000*usd)
	db.user(t, "u_busy")
	// several keys of one member, one with its own limit, and a workspace budget that also applies:
	// the key, workspace and member locks are taken in one order
	for _, key := range []string{"vk_b1", "vk_b2", "vk_b3"} {
		db.keyBy(t, org, "u_busy", key, nil, nil)
	}
	db.keyBy(t, org, "u_busy", "vk_b4", ptr(100*usd), ptr("daily"))
	db.budget(t, db.workspaceOf(t, org), "daily", 500*usd)
	db.memberBudget(t, org, "u_busy", "daily", 6*usd)

	var granted, refused atomic.Int64
	var wg sync.WaitGroup
	keys := []string{"vk_b1", "vk_b2", "vk_b3", "vk_b4"}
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
			case MemberBudgetReached:
				refused.Add(1)
			}
		}()
	}
	wg.Wait()
	if granted.Load() != 6 || refused.Load() != 34 {
		t.Fatalf("granted %d, refused %d: want 6 and 34", granted.Load(), refused.Load())
	}
}

func TestReserve_TheGatewayRoleReadsOnlyTheMemberColumnsItNeeds(t *testing.T) {
	db := newTestDB(t)
	ctx := context.Background()
	if _, err := db.ledger.Exec(ctx, `SELECT updated_by FROM member_budget`); err == nil {
		t.Fatal("the gateway role read a member budget column it does not need")
	}
	if _, err := db.ledger.Exec(ctx, `SELECT before FROM member_budget_change`); err == nil {
		t.Fatal("the gateway role read the member budget history")
	}
	if _, err := db.ledger.Exec(ctx, `SELECT name FROM api_key`); err == nil {
		t.Fatal("the gateway role read a key column it does not need")
	}
}

func TestReserve_TheKeyOfAMemberWhoLeftIsRefusedUntilItIsDisabled(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.user(t, "u_gone")
	db.user(t, "u_stays")
	for _, userID := range []string{"u_gone", "u_stays"} {
		if _, err := db.admin.Exec(ctx, `INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'member', now())`,
			"m_"+userID, org, userID); err != nil {
			t.Fatal(err)
		}
	}
	db.keyBy(t, org, "u_gone", "vk_gone", nil, nil)
	db.keyBy(t, org, "u_stays", "vk_stays", nil, nil)
	db.memberBudget(t, org, "u_gone", "monthly", 50*usd)

	// leaving, by any path, deletes the member row: their key is marked, their budget stays
	if _, err := db.admin.Exec(ctx, `DELETE FROM member WHERE user_id = 'u_gone'`); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_gone", usd, testFX, time.Minute); outcome != KeyStopping {
		t.Fatalf("the leaver's key: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_stays", usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("another member's key: %d", outcome)
	}
	var budgets int
	if err := db.admin.QueryRow(ctx, `SELECT count(*) FROM member_budget WHERE user_id = 'u_gone'`).Scan(&budgets); err != nil || budgets != 1 {
		t.Fatalf("the leaver's budget: %d %v", budgets, err)
	}

	// once disabled (the gateway refuses it now), the mark is cleared; an admin enabling it again is final
	if _, err := db.admin.Exec(ctx, `UPDATE api_key SET disabled_at = now(), stop_requested_at = NULL WHERE id = 'vk_gone'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.admin.Exec(ctx, `UPDATE api_key SET disabled_at = NULL WHERE id = 'vk_gone'`); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_gone", usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("enabled again by an admin: %d", outcome)
	}
}

// A key a management key made for the organization, naming no member (KEYS-07), is no one's: it
// counts against no member's budget, its charges carry no member, and no one leaving stops it. Its
// workspace's budgets still apply.
func TestReserve_TheOrganizationsOwnKeyCountsAgainstNoMember(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.user(t, "u_admin")
	if _, err := db.admin.Exec(ctx, `INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m_admin', $1, 'u_admin', 'admin', now())`, org); err != nil {
		t.Fatal(err)
	}
	if _, err := db.admin.Exec(ctx, `
INSERT INTO api_key (id, organization_id, created_by, created_by_management_key_id, name, virtual_key_id, prefix, value_hash, workspace_id)
VALUES ('vk_org', $1, NULL, 'mk_1', 'vk_org', 'vk_org', 'sk-test', 'vk_org',
        (SELECT id FROM workspace WHERE organization_id = $1 AND is_default))`, org); err != nil {
		t.Fatalf("organization's key: %v", err)
	}
	// a member's tight budget does not touch it, and the admin leaving does not stop it
	db.memberBudget(t, org, "u_admin", "monthly", 1)
	if _, err := db.admin.Exec(ctx, `DELETE FROM member WHERE user_id = 'u_admin'`); err != nil {
		t.Fatal(err)
	}
	hold, outcome, err := store.Reserve(ctx, org, "vk_org", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("hold: %d %v", outcome, err)
	}
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: hold, OrganizationID: org, Cost: 2 * usd, FX: testFX, IdempotencyKey: "usage:" + hold}))
	var onEntry *string
	if err := db.admin.QueryRow(ctx, `SELECT member_user_id FROM credit_ledger_entry WHERE idempotency_key = $1`, "usage:"+hold).Scan(&onEntry); err != nil || onEntry != nil {
		t.Fatalf("usage entry member = %v, %v", onEntry, err)
	}
	// its workspace's budget still holds it
	if _, err := db.admin.Exec(ctx, `
INSERT INTO workspace_budget (workspace_id, "window", limit_micro_sar)
SELECT id, 'monthly', $2 FROM workspace WHERE organization_id = $1 AND is_default`, org, 3*usd); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_org", 2*usd, testFX, time.Minute); outcome != WorkspaceBudgetReached {
		t.Fatalf("over the workspace's room: %d", outcome)
	}
	// and a key with neither a member nor a management key behind it cannot exist
	if _, err := db.admin.Exec(ctx, `
INSERT INTO api_key (id, organization_id, name, virtual_key_id, prefix, value_hash, workspace_id)
VALUES ('vk_none', $1, 'vk_none', 'vk_none', 'sk-test', 'vk_none',
        (SELECT id FROM workspace WHERE organization_id = $1 AND is_default))`, org); err == nil {
		t.Fatal("a key with no origin was stored")
	}
}
