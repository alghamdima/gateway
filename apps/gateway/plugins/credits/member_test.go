package credits

import (
	"context"
	"testing"
	"time"
)

// The member behind a request is the key's creator (docs/platform/plans/members.md, SPEC C2): each
// hold and charge records them, which the budget policies count (budgetpolicy_test.go) and the
// activity pages read. A member's budget is a budget policy on them, as OpenRouter's.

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

func TestReserve_AChargeRecordsItsMemberAndKeepsThemWhenTheKeyIsDeleted(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	ctx := context.Background()
	org := db.organization(t, 100*usd)
	db.user(t, "u_amal")
	db.keyBy(t, org, "u_amal", "vk_amal_1", nil, nil)

	first, outcome, err := store.Reserve(ctx, org, "vk_amal_1", 3*usd, testFX, time.Minute)
	if err != nil || outcome != Reserved {
		t.Fatalf("first hold: %d %v", outcome, err)
	}
	var onHold string
	if err := db.admin.QueryRow(ctx, `SELECT member_user_id FROM credit_reservation WHERE id = $1`, first).Scan(&onHold); err != nil || onHold != "u_amal" {
		t.Fatalf("hold member = %q, %v", onHold, err)
	}
	// the charge records the member, from the hold
	must[SettleResult](t)(store.Settle(ctx, Settlement{ReservationID: first, OrganizationID: org, Cost: 3 * usd, FX: testFX, IdempotencyKey: "usage:" + first}))
	member := func() string {
		t.Helper()
		var onEntry string
		if err := db.admin.QueryRow(ctx, `SELECT member_user_id FROM credit_ledger_entry WHERE idempotency_key = $1`, "usage:"+first).Scan(&onEntry); err != nil {
			t.Fatal(err)
		}
		return onEntry
	}
	if got := member(); got != "u_amal" {
		t.Fatalf("usage entry member = %q", got)
	}
	// deleting the key that spent it does not take the member off the charge
	if _, err := db.admin.Exec(ctx, `DELETE FROM api_key WHERE id = 'vk_amal_1'`); err != nil {
		t.Fatal(err)
	}
	if got := member(); got != "u_amal" {
		t.Fatalf("after the key was deleted: %q", got)
	}
}

func TestReserve_TheGatewayRoleReadsOnlyTheKeyColumnsItNeeds(t *testing.T) {
	db := newTestDB(t)
	ctx := context.Background()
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

	// leaving, by any path, deletes the member row: their key is marked
	if _, err := db.admin.Exec(ctx, `DELETE FROM member WHERE user_id = 'u_gone'`); err != nil {
		t.Fatal(err)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_gone", usd, testFX, time.Minute); outcome != KeyStopping {
		t.Fatalf("the leaver's key: %d", outcome)
	}
	if _, outcome, _ := store.Reserve(ctx, org, "vk_stays", usd, testFX, time.Minute); outcome != Reserved {
		t.Fatalf("another member's key: %d", outcome)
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

// A key a management key made for the organization, naming no member (KEYS-07), is no one's:
// its charges carry no member, and no one leaving stops it. Its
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
	// the admin leaving does not stop it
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
