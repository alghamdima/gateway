package credits

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store runs the three statements that move money in the control plane's ledger
// (docs/platform/adr/0001-credits-ledger.md, 0009-credits-plugin-hooks.md).
// Every amount is micro-SAR (1 SAR = 1,000,000; docs/platform/adr/0017-sar-ledger.md). Each
// hold and charge also records the official USD to SAR rate, the bank's spread and the
// effective rate it was converted at. Each method is one SQL statement,
// so it is atomic without an explicit transaction and safe under concurrency.
// The connection only needs the gateway_ledger role.
type Store struct {
	pool *pgxpool.Pool
}

// NewStore wraps a pool. The caller owns the pool and closes it.
func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// ReserveOutcome says whether a hold was taken, and if not, why.
type ReserveOutcome int

const (
	// Reserved means the hold was taken.
	Reserved ReserveOutcome = iota
	// InsufficientCredits means the organization's spendable balance does not cover it,
	// or the organization has no account.
	InsufficientCredits
	// KeyLimitReached means the API key's spending limit for its current window does not
	// cover it (docs/platform/adr/0013-key-limits-in-the-ledger.md).
	KeyLimitReached
	// WorkspaceBudgetReached means a budget of the key's workspace for its current window
	// does not cover it (docs/platform/plans/workspaces.md).
	WorkspaceBudgetReached
	// MemberBudgetReached means a budget of the member who made the key, for its current
	// window, does not cover it (docs/platform/plans/members.md).
	MemberBudgetReached
	// KeyStopping means the member who made the key left the organization and the key is being
	// disabled (migration 0059): refused as a disabled key until the gateway refuses it itself.
	KeyStopping
	// FreePlanOnly means the account is on the Free plan, which uses free models only (SPEC C3).
	FreePlanOnly
	// GuardrailBudgetReached means a budget policy on the key, on its member or on its workspace as
	// the default does not cover it (docs/platform/plans/governance-and-broadcast.md, stage 2).
	GuardrailBudgetReached
)

// reserveSQL raises held only if the spendable balance covers the amount, and records
// the reservation in the same statement. No returned row means the hold was refused:
// either the balance is too low or the organization has no account.
const reserveSQL = `
WITH hold AS (
  UPDATE credit_account
     SET held = held + $3, updated_at = now()
   WHERE organization_id = $2 AND balance - held >= $3
  RETURNING organization_id
)
INSERT INTO credit_reservation (id, organization_id, amount, expires_at, virtual_key_id,
                                usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6, workspace_id,
                                member_user_id)
SELECT $1, organization_id, $3, now() + make_interval(secs => $4), nullif($5, ''), $6, $7, $8, nullif($9, ''),
       nullif($10, '')
  FROM hold
RETURNING id`

// keyLimitSQL reads the limit the control plane stored for a virtual key, the workspace the key
// is in and the member who made it (the member its requests are attributed to, SPEC C2). No
// row: the key was not made by the control plane, and only the balance applies. stopping is true
// while the key of a member who left waits to be disabled. The budgets of the key's workspace and
// of its member come in the same round trip, so a hold with none pays one read for all of them;
// a hold that must check them reads them again under their locks. The last column says whether a
// budget policy applies to the key (its own, its creator's, or the workspace's default): one probe
// of the assignments' index, so a workspace with no policy pays no other read for them.
const keyLimitSQL = `
SELECT k.limit_micro_sar, k.limit_reset, k.workspace_id, k.created_by, k.stop_requested_at IS NOT NULL,
       coalesce((SELECT plan_id = 'free' FROM account_plan WHERE organization_id = k.organization_id), false),
       ARRAY(SELECT "window" FROM workspace_budget WHERE workspace_id = k.workspace_id ORDER BY "window"),
       ARRAY(SELECT limit_micro_sar FROM workspace_budget WHERE workspace_id = k.workspace_id ORDER BY "window"),
       ARRAY(SELECT "window" FROM member_budget WHERE organization_id = k.organization_id AND user_id = k.created_by ORDER BY "window"),
       ARRAY(SELECT limit_micro_sar FROM member_budget WHERE organization_id = k.organization_id AND user_id = k.created_by ORDER BY "window"),
       EXISTS (SELECT 1 FROM budget_policy_assignment a
                WHERE a.workspace_id = k.workspace_id
                  AND (a.key_id = k.id OR a.member_user_id = k.created_by OR num_nonnulls(a.member_user_id, a.key_id) = 0))
  FROM api_key k WHERE k.virtual_key_id = $1`

// keyRow is what keyLimitSQL reads of a key.
type keyRow struct {
	limit                     *int64
	reset, workspace, creator *string
	stopping                  bool
	onFreePlan                bool
	workspaceBudgets          []windowBudget
	memberBudgets             []windowBudget
	// hasBudgetPolicies: a budget policy applies to the key
	hasBudgetPolicies bool
}

func (s *Store) readKey(ctx context.Context, virtualKeyID string) (keyRow, bool, error) {
	var row keyRow
	var workspaceWindows, memberWindows []string
	var workspaceLimits, memberLimits []int64
	err := s.pool.QueryRow(ctx, keyLimitSQL, virtualKeyID).Scan(&row.limit, &row.reset, &row.workspace, &row.creator,
		&row.stopping, &row.onFreePlan, &workspaceWindows, &workspaceLimits, &memberWindows, &memberLimits, &row.hasBudgetPolicies)
	if err == pgx.ErrNoRows {
		return row, false, nil
	}
	if err != nil {
		return row, false, fmt.Errorf("credits: read key limit: %w", err)
	}
	row.workspaceBudgets = zipBudgets(workspaceWindows, workspaceLimits)
	row.memberBudgets = zipBudgets(memberWindows, memberLimits)
	return row, true, nil
}

func zipBudgets(windows []string, limits []int64) []windowBudget {
	budgets := make([]windowBudget, 0, len(windows))
	for i := range min(len(windows), len(limits)) {
		budgets = append(budgets, windowBudget{window: windows[i], limit: limits[i]})
	}
	return budgets
}

// workspaceBudgetsSQL reads the budgets of a workspace, at most one per window.
const workspaceBudgetsSQL = `SELECT "window", limit_micro_sar FROM workspace_budget WHERE workspace_id = $1`

// workspaceLockSQL serializes the budget check of one workspace, as keyLockSQL does for a
// key. A hold always takes the key's lock before the workspace's, so two holds cannot wait
// on each other.
const workspaceLockSQL = `SELECT pg_advisory_xact_lock(hashtextextended('credits:workspace:' || $1, 0))`

// workspaceSpendSQL is what a workspace's keys have spent in a window, plus what its open
// holds may still spend: the key spend's rule, by workspace. 'lifetime' counts from the start
// (key_limit_window_start gives -infinity for any window it does not name).
const workspaceSpendSQL = `
SELECT coalesce((
         SELECT -sum(amount) FROM credit_ledger_entry
          WHERE workspace_id = $1 AND kind = 'usage'
            AND created_at >= key_limit_window_start($2::text, now() AT TIME ZONE 'UTC')), 0)
     + coalesce((
         SELECT sum(amount) FROM credit_reservation
          WHERE workspace_id = $1 AND settled_at IS NULL), 0)`

// memberBudgetsSQL reads the budgets of a member of an organization, at most one per window (SPEC C2).
const memberBudgetsSQL = `SELECT "window", limit_micro_sar FROM member_budget WHERE organization_id = $1 AND user_id = $2`

// memberLockSQL serializes the budget check of one member of an organization. A hold takes the
// key's lock, then the workspace's, then the member's, always in that order, so two holds cannot
// wait on each other.
const memberLockSQL = `SELECT pg_advisory_xact_lock(hashtextextended('credits:member:' || $1 || ':' || $2, 0))`

// memberSpendSQL is what a member's keys have spent in the organization in a window, plus what
// their open holds may still spend, as each charge recorded its member: the workspace rule, by
// member. Charges written before charges recorded their member (migration 0056) are not counted.
const memberSpendSQL = `
SELECT coalesce((
         SELECT -sum(amount) FROM credit_ledger_entry
          WHERE organization_id = $1 AND member_user_id = $2 AND kind = 'usage'
            AND created_at >= key_limit_window_start($3::text, now() AT TIME ZONE 'UTC')), 0)
     + coalesce((
         SELECT sum(amount) FROM credit_reservation
          WHERE organization_id = $1 AND member_user_id = $2 AND settled_at IS NULL), 0)`

// windowBudget is one window's cap on a workspace or a member, in micro-SAR.
type windowBudget struct {
	window string
	limit  int64
}

func (s *Store) workspaceBudgets(ctx context.Context, q querier, workspaceID string) ([]windowBudget, error) {
	if workspaceID == "" {
		return nil, nil
	}
	return readBudgets(ctx, q, "workspace", workspaceBudgetsSQL, workspaceID)
}

func (s *Store) memberBudgets(ctx context.Context, q querier, organizationID, memberID string) ([]windowBudget, error) {
	if memberID == "" {
		return nil, nil
	}
	return readBudgets(ctx, q, "member", memberBudgetsSQL, organizationID, memberID)
}

// readBudgets reads (window, limit) rows; what names the budgets in an error.
func readBudgets(ctx context.Context, q querier, what, query string, args ...any) ([]windowBudget, error) {
	rows, err := q.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("credits: read %s budgets: %w", what, err)
	}
	defer rows.Close()
	var budgets []windowBudget
	for rows.Next() {
		var budget windowBudget
		if err := rows.Scan(&budget.window, &budget.limit); err != nil {
			return nil, fmt.Errorf("credits: scan %s budget: %w", what, err)
		}
		budgets = append(budgets, budget)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("credits: read %s budgets: %w", what, err)
	}
	return budgets, nil
}

// keyLockSQL serializes the limit check of one key: two holds checked at once would both
// see the same spend. The lock ends with the transaction.
const keyLockSQL = `SELECT pg_advisory_xact_lock(hashtextextended('credits:key:' || $1, 0))`

// keySpendSQL is what a key has spent in its current window (UTC calendar day, ISO week
// or month; all time without a reset), plus what its open holds may still spend. The window
// is the control plane's key_limit_window_start (migration 0040), the one definition the
// dashboard and GET /api/v1/key count with too.
const keySpendSQL = `
SELECT coalesce((
         SELECT -sum(amount) FROM credit_ledger_entry
          WHERE virtual_key_id = $1 AND kind = 'usage'
            AND created_at >= key_limit_window_start($2::text, now() AT TIME ZONE 'UTC')), 0)
     + coalesce((
         SELECT sum(amount) FROM credit_reservation
          WHERE virtual_key_id = $1 AND settled_at IS NULL), 0)`

// keyWindowEndSQL is when a key's current limit window ends (key_limit_window_end, migration
// 0040): null for a limit that never resets.
const keyWindowEndSQL = `SELECT key_limit_window_end($1::text, now() AT TIME ZONE 'UTC')`

// policyBudgetsSQL reads the budget policies that apply to a key, each with what its member or the
// key has spent against it in its window and when that window ends: the control plane's
// budget_policies_of_key (migration 0093), the one definition GET /api/v1/key shows too.
const policyBudgetsSQL = `SELECT scope, limit_micro_sar, reset_interval, spent_micro_sar, resets_at FROM budget_policies_of_key($1)`

// policyBudget is one budget policy as it applies to a key. scope says whose spend it counts:
// workspace_default_member and member count the keys of the key's member in the workspace,
// workspace_default_key and key count the key.
type policyBudget struct {
	scope string
	budgetRoom
}

func (s *Store) policyBudgets(ctx context.Context, q querier, virtualKeyID string) ([]policyBudget, error) {
	rows, err := q.Query(ctx, policyBudgetsSQL, virtualKeyID)
	if err != nil {
		return nil, fmt.Errorf("credits: read budget policies: %w", err)
	}
	defer rows.Close()
	var budgets []policyBudget
	for rows.Next() {
		var budget policyBudget
		if err := rows.Scan(&budget.scope, &budget.limit, &budget.window, &budget.spent, &budget.resetsAt); err != nil {
			return nil, fmt.Errorf("credits: scan budget policy: %w", err)
		}
		budgets = append(budgets, budget)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("credits: read budget policies: %w", err)
	}
	return budgets, nil
}

// Reserve holds amount (micro-SAR) against the organization's balance and, when virtualKeyID
// names a key with a spending limit, against that limit too, against every budget of the key's
// workspace, against every budget of the member who made the key, and against every budget
// policy that applies to the key, each on its own. The hold records the
// workspace and the member, so its charge counts there even if the key moves or is deleted
// later. amount must be positive.
// fx is the rate the amount was converted at; the hold keeps it, so its charge is converted
// at the same rate and reports can show it.
func (s *Store) Reserve(ctx context.Context, organizationID, virtualKeyID string, amount int64, fx fxRate, ttl time.Duration) (string, ReserveOutcome, error) {
	if amount <= 0 {
		return "", InsufficientCredits, fmt.Errorf("credits: reservation amount must be positive, got %d", amount)
	}
	if fx.officialE6 <= 0 || fx.effectiveE6 <= 0 {
		return "", InsufficientCredits, fmt.Errorf("credits: reservation rate must be positive, got %+v", fx)
	}
	id := uuid.NewString()
	if virtualKeyID == "" {
		return s.hold(ctx, s.pool, id, organizationID, "", "", "", amount, fx, ttl)
	}

	key, _, err := s.readKey(ctx, virtualKeyID)
	if err != nil {
		return "", InsufficientCredits, err
	}
	if key.stopping {
		return "", KeyStopping, nil
	}
	// a hold is a paid request: the Free plan has none (free requests take no hold)
	if key.onFreePlan {
		return "", FreePlanOnly, nil
	}
	limit, reset := key.limit, key.reset
	workspaceID := ""
	if key.workspace != nil {
		workspaceID = *key.workspace
	}
	memberID := ""
	if key.creator != nil {
		memberID = *key.creator
	}
	budgets, memberBudgets := key.workspaceBudgets, key.memberBudgets
	if limit == nil && len(budgets) == 0 && len(memberBudgets) == 0 && !key.hasBudgetPolicies {
		// no limit, no budget and no policy: the common case pays one read of the key and the balance check
		return s.hold(ctx, s.pool, id, organizationID, virtualKeyID, workspaceID, memberID, amount, fx, ttl)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", InsufficientCredits, fmt.Errorf("credits: reserve: %w", err)
	}
	defer tx.Rollback(context.Background()) //nolint:errcheck // a committed transaction ignores it
	// a budget policy counts the key's spend and its member's: both locks are held before it is
	// read, so no other hold of the key or of the member can pass between its check and this hold
	if limit != nil || key.hasBudgetPolicies {
		if _, err := tx.Exec(ctx, keyLockSQL, virtualKeyID); err != nil {
			return "", InsufficientCredits, fmt.Errorf("credits: lock key: %w", err)
		}
	}
	if limit != nil {
		// read after the lock, so holds committed by the previous holder are counted
		var spent int64
		if err := tx.QueryRow(ctx, keySpendSQL, virtualKeyID, reset).Scan(&spent); err != nil {
			return "", InsufficientCredits, fmt.Errorf("credits: key spend: %w", err)
		}
		if spent+amount > *limit {
			return "", KeyLimitReached, nil
		}
	}
	if len(budgets) > 0 {
		if _, err := tx.Exec(ctx, workspaceLockSQL, workspaceID); err != nil {
			return "", InsufficientCredits, fmt.Errorf("credits: lock workspace: %w", err)
		}
		// read again under the lock: a budget staff changed meanwhile applies to this hold
		if budgets, err = s.workspaceBudgets(ctx, tx, workspaceID); err != nil {
			return "", InsufficientCredits, err
		}
		for _, budget := range budgets {
			var spent int64
			if err := tx.QueryRow(ctx, workspaceSpendSQL, workspaceID, budget.window).Scan(&spent); err != nil {
				return "", InsufficientCredits, fmt.Errorf("credits: workspace spend: %w", err)
			}
			if spent+amount > budget.limit {
				return "", WorkspaceBudgetReached, nil
			}
		}
	}
	if len(memberBudgets) > 0 || (key.hasBudgetPolicies && memberID != "") {
		if _, err := tx.Exec(ctx, memberLockSQL, organizationID, memberID); err != nil {
			return "", InsufficientCredits, fmt.Errorf("credits: lock member: %w", err)
		}
	}
	if len(memberBudgets) > 0 {
		// read again under the lock: a budget an admin changed meanwhile applies to this hold
		if memberBudgets, err = s.memberBudgets(ctx, tx, organizationID, memberID); err != nil {
			return "", InsufficientCredits, err
		}
		for _, budget := range memberBudgets {
			var spent int64
			if err := tx.QueryRow(ctx, memberSpendSQL, organizationID, memberID, budget.window).Scan(&spent); err != nil {
				return "", InsufficientCredits, fmt.Errorf("credits: member spend: %w", err)
			}
			if spent+amount > budget.limit {
				return "", MemberBudgetReached, nil
			}
		}
	}
	if key.hasBudgetPolicies {
		// read under the locks: the policies as they are now, with every hold committed before
		policies, err := s.policyBudgets(ctx, tx, virtualKeyID)
		if err != nil {
			return "", InsufficientCredits, err
		}
		for _, budget := range policies {
			if budget.spent+amount > budget.limit {
				return "", GuardrailBudgetReached, nil
			}
		}
	}
	got, outcome, err := s.hold(ctx, tx, id, organizationID, virtualKeyID, workspaceID, memberID, amount, fx, ttl)
	if err != nil || outcome != Reserved {
		return got, outcome, err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", InsufficientCredits, fmt.Errorf("credits: reserve: %w", err)
	}
	return got, Reserved, nil
}

// Shortfall is what the ledger holds for an organization and a key, read after a hold was refused,
// so the refusal can say by how much (docs/platform/api-errors.md). It is read apart from the
// refused hold, so other requests may have moved it since; it explains, it never decides.
type Shortfall struct {
	// HasAccount is false when the organization has no credit account yet.
	HasAccount bool
	// Balance and Held are the organization's account, in micro-SAR.
	Balance int64
	Held    int64
	// KeyLimit is the key's spending limit in micro-SAR; nil when the key has none.
	KeyLimit *int64
	// KeyReset is the key's limit window: daily, weekly or monthly; empty when it never resets.
	KeyReset string
	// KeySpent is what the key spent in its current window plus what its open holds may spend.
	KeySpent int64
	// KeyResetsAt is when the key's window starts again (UTC); nil when it never resets.
	KeyResetsAt *time.Time
	// WorkspaceLimit is the budget of the key's workspace with the least room left, in
	// micro-SAR; nil when the workspace has no budget.
	WorkspaceLimit *int64
	// WorkspaceWindow is that budget's window: daily, weekly, monthly or lifetime.
	WorkspaceWindow string
	// WorkspaceSpent is what the workspace spent in that window plus what its open holds may spend.
	WorkspaceSpent int64
	// WorkspaceResetsAt is when that window starts again (UTC); nil for a lifetime budget.
	WorkspaceResetsAt *time.Time
	// MemberLimit, MemberWindow, MemberSpent and MemberResetsAt are the same for the budget
	// of the key's member with the least room left; MemberLimit is nil when they have none.
	MemberLimit    *int64
	MemberWindow   string
	MemberSpent    int64
	MemberResetsAt *time.Time
	// Guardrail is the budget policy applying to the key with the least room left; nil when none applies.
	Guardrail *policyBudget
}

const accountSQL = `SELECT balance, held FROM credit_account WHERE organization_id = $1`

// Shortfall reads the balance and, when virtualKeyID names a key with a limit, the key's limit and spend.
func (s *Store) Shortfall(ctx context.Context, organizationID, virtualKeyID string) (Shortfall, error) {
	var out Shortfall
	err := s.pool.QueryRow(ctx, accountSQL, organizationID).Scan(&out.Balance, &out.Held)
	switch {
	case err == nil:
		out.HasAccount = true
	case err != pgx.ErrNoRows:
		return out, fmt.Errorf("credits: read account: %w", err)
	}
	if virtualKeyID == "" {
		return out, nil
	}
	key, _, err := s.readKey(ctx, virtualKeyID)
	if err != nil {
		return out, err
	}
	out.KeyLimit = key.limit
	reset, workspace, creator := key.reset, key.workspace, key.creator
	if workspace != nil {
		if err := s.workspaceShortfall(ctx, *workspace, &out); err != nil {
			return out, err
		}
	}
	if creator != nil {
		if err := s.memberShortfall(ctx, organizationID, *creator, &out); err != nil {
			return out, err
		}
	}
	if key.hasBudgetPolicies {
		policies, err := s.policyBudgets(ctx, s.pool, virtualKeyID)
		if err != nil {
			return out, err
		}
		for i, budget := range policies {
			if out.Guardrail == nil || budget.limit-budget.spent < out.Guardrail.limit-out.Guardrail.spent {
				out.Guardrail = &policies[i]
			}
		}
	}
	if out.KeyLimit == nil {
		return out, nil
	}
	if reset != nil {
		out.KeyReset = *reset
	}
	if err := s.pool.QueryRow(ctx, keySpendSQL, virtualKeyID, reset).Scan(&out.KeySpent); err != nil {
		return out, fmt.Errorf("credits: key spend: %w", err)
	}
	if reset != nil {
		var end *time.Time
		if err := s.pool.QueryRow(ctx, keyWindowEndSQL, reset).Scan(&end); err != nil {
			return out, fmt.Errorf("credits: key window end: %w", err)
		}
		if end != nil {
			utc := end.UTC()
			out.KeyResetsAt = &utc
		}
	}
	return out, nil
}

// workspaceShortfall fills in the workspace budget with the least room left.
func (s *Store) workspaceShortfall(ctx context.Context, workspaceID string, out *Shortfall) error {
	budgets, err := s.workspaceBudgets(ctx, s.pool, workspaceID)
	if err != nil {
		return err
	}
	tightest, err := s.tightestBudget(ctx, "workspace", budgets, workspaceSpendSQL, workspaceID)
	if err != nil || tightest == nil {
		return err
	}
	out.WorkspaceLimit, out.WorkspaceWindow, out.WorkspaceSpent, out.WorkspaceResetsAt =
		&tightest.limit, tightest.window, tightest.spent, tightest.resetsAt
	return nil
}

// memberShortfall fills in the member budget with the least room left.
func (s *Store) memberShortfall(ctx context.Context, organizationID, memberID string, out *Shortfall) error {
	budgets, err := s.memberBudgets(ctx, s.pool, organizationID, memberID)
	if err != nil {
		return err
	}
	tightest, err := s.tightestBudget(ctx, "member", budgets, memberSpendSQL, organizationID, memberID)
	if err != nil || tightest == nil {
		return err
	}
	out.MemberLimit, out.MemberWindow, out.MemberSpent, out.MemberResetsAt =
		&tightest.limit, tightest.window, tightest.spent, tightest.resetsAt
	return nil
}

// budgetRoom is a budget with its spend in its current window and when that window ends.
type budgetRoom struct {
	limit    int64
	window   string
	spent    int64
	resetsAt *time.Time
}

// tightestBudget is the budget with the least room left, nil when there is none. spendSQL takes
// args then the window.
func (s *Store) tightestBudget(ctx context.Context, what string, budgets []windowBudget, spendSQL string, args ...any) (*budgetRoom, error) {
	var tightest *budgetRoom
	for _, budget := range budgets {
		var spent int64
		if err := s.pool.QueryRow(ctx, spendSQL, append(append([]any{}, args...), budget.window)...).Scan(&spent); err != nil {
			return nil, fmt.Errorf("credits: %s spend: %w", what, err)
		}
		if tightest != nil && budget.limit-spent >= tightest.limit-tightest.spent {
			continue
		}
		tightest = &budgetRoom{limit: budget.limit, window: budget.window, spent: spent}
	}
	if tightest == nil || tightest.window == "lifetime" {
		return tightest, nil
	}
	var end *time.Time
	if err := s.pool.QueryRow(ctx, keyWindowEndSQL, tightest.window).Scan(&end); err != nil {
		return nil, fmt.Errorf("credits: %s window end: %w", what, err)
	}
	if end != nil {
		utc := end.UTC()
		tightest.resetsAt = &utc
	}
	return tightest, nil
}

// querier is a pool or a transaction.
type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func (s *Store) hold(ctx context.Context, q querier, id, organizationID, virtualKeyID, workspaceID, memberID string, amount int64, fx fxRate, ttl time.Duration) (string, ReserveOutcome, error) {
	var got string
	err := q.QueryRow(ctx, reserveSQL, id, organizationID, amount, ttl.Seconds(), virtualKeyID,
		fx.officialE6, fx.spreadBps, fx.effectiveE6, workspaceID, memberID).Scan(&got)
	if err == pgx.ErrNoRows {
		return "", InsufficientCredits, nil
	}
	if err != nil {
		return "", InsufficientCredits, fmt.Errorf("credits: reserve: %w", err)
	}
	return got, Reserved, nil
}

// Settlement is the outcome of one attempt.
type Settlement struct {
	// ReservationID is the hold taken for this attempt.
	ReservationID  string
	OrganizationID string
	// Cost is what the attempt is charged, in micro-SAR. Zero releases the hold and writes no entry.
	Cost int64
	// CostMicroUSD is the provider's cost in micro-USD, stored on the entry.
	CostMicroUSD int64
	// FX is the rate Cost was converted at: the hold's.
	FX fxRate
	// IdempotencyKey identifies the attempt. Settling the same key again changes nothing.
	IdempotencyKey string
	// Reference is the request id, for support and reconciliation.
	Reference string
	// Metadata is stored with the entry: the exact provider cost, model, provider.
	Metadata map[string]any
	// Tokens are the attempt's cached and reasoning token counts, stored in their own columns so
	// the activity pages can sum them for as long as the ledger is kept (SPEC ACT-04). Nil when
	// the provider reported no usage.
	Tokens *TokenDetails
}

// TokenDetails are the counts the provider reported inside its usage. Prompt and completion
// tokens stay in the entry's metadata, where every entry before migration 0041 has them.
type TokenDetails struct {
	// CachedTokens is the part of the prompt read from the provider's cache.
	CachedTokens int64
	// CacheWriteTokens is the part of the prompt written to the provider's cache.
	CacheWriteTokens int64
	// ReasoningTokens is the part of the completion spent reasoning.
	ReasoningTokens int64
}

// SettleResult says what a settlement changed.
type SettleResult struct {
	// Charged is true when this call appended the usage entry.
	Charged bool
	// Released is true when this call released the hold.
	Released bool
	// AccountClosed is true when a charge was not written because the account no longer exists:
	// its organization was deleted and its ledger closed. The charge is lost; the caller logs it.
	AccountClosed bool
}

// settleSQL closes the reservation, appends the usage entry and moves the account, in one
// statement. Each part is guarded on its own, so a replay does nothing: the reservation is
// already settled and the idempotency key already exists. A reservation the reaper has
// already released is not released twice, and its usage is still charged.
//
// The usage entry is written only for an account that exists, read under its row lock (live). An
// account is deleted with its organization and its ledger closed at zero in that transaction
// (migration 0095), which the lock waits for: a settlement arriving later finds no row and writes
// nothing, where an entry would leave the closed ledger off zero for good. It then changes
// nothing and returns no error, so nothing retries it; the last column says so (AccountClosed),
// and the caller writes the lost charge to the log (write, settle.go).
//
// Lock order: the reservation's row, then the account's, as the reaper (reapSQL). live reads
// released in its condition, which is always true, so the reservation is closed before the
// account is locked, whichever part the executor starts with. Reserve locks the account's row and
// then only inserts a new reservation: it never waits for a row this statement holds, so the two
// cannot wait for each other.
const settleSQL = `
WITH released AS (
  UPDATE credit_reservation
     SET settled_at = now(),
         -- charged nothing though the provider billed (SPEC D7): the cost the platform carries
         uncharged_cost_micro_usd = CASE WHEN $4::bigint = 0 AND $8::bigint > 0 THEN $8::bigint END
   WHERE id = $1 AND organization_id = $2 AND settled_at IS NULL
  RETURNING amount
), live AS MATERIALIZED (
  SELECT organization_id FROM credit_account
   WHERE organization_id = $2 AND (SELECT count(*) FROM released) >= 0
     FOR UPDATE
), charged AS (
  INSERT INTO credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, reference, metadata, virtual_key_id,
                                   cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6,
                                   cached_tokens, cache_write_tokens, reasoning_tokens, workspace_id, member_user_id)
  SELECT $3, $2, -$4::bigint, 'usage', $5, $6, $7::jsonb,
         (SELECT virtual_key_id FROM credit_reservation WHERE id = $1), $8, $9, $10, $11,
         $12::bigint, $13::bigint, $14::bigint,
         (SELECT workspace_id FROM credit_reservation WHERE id = $1),
         (SELECT member_user_id FROM credit_reservation WHERE id = $1)
    FROM live
   WHERE $4::bigint > 0
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING amount
), account AS (
  UPDATE credit_account
     SET balance = balance + coalesce((SELECT amount FROM charged), 0),
         held = held - coalesce((SELECT amount FROM released), 0),
         updated_at = now()
   WHERE organization_id = $2
     AND (EXISTS (SELECT 1 FROM charged) OR EXISTS (SELECT 1 FROM released))
  RETURNING 1
)
SELECT (SELECT count(*) FROM charged) > 0, (SELECT count(*) FROM released) > 0, (SELECT count(*) FROM account),
       $4::bigint > 0 AND NOT EXISTS (SELECT 1 FROM live)`

// Settle charges an attempt and releases its hold. It is idempotent on IdempotencyKey.
func (s *Store) Settle(ctx context.Context, st Settlement) (SettleResult, error) {
	if st.Cost < 0 {
		return SettleResult{}, fmt.Errorf("credits: settlement cost cannot be negative, got %d", st.Cost)
	}
	if st.IdempotencyKey == "" {
		return SettleResult{}, fmt.Errorf("credits: settlement needs an idempotency key")
	}
	if st.Cost > 0 && (st.CostMicroUSD < 0 || st.FX.officialE6 <= 0 || st.FX.effectiveE6 <= 0) {
		return SettleResult{}, fmt.Errorf("credits: a charge needs its USD cost and rate, got %d micro-USD at %+v", st.CostMicroUSD, st.FX)
	}
	metadata := []byte("null")
	if st.Metadata != nil {
		var err error
		if metadata, err = json.Marshal(st.Metadata); err != nil {
			return SettleResult{}, fmt.Errorf("credits: settlement metadata: %w", err)
		}
	}
	var cached, cacheWrite, reasoning *int64
	if t := st.Tokens; t != nil {
		if t.CachedTokens < 0 || t.CacheWriteTokens < 0 || t.ReasoningTokens < 0 {
			return SettleResult{}, fmt.Errorf("credits: token counts cannot be negative, got %+v", *t)
		}
		cached, cacheWrite, reasoning = &t.CachedTokens, &t.CacheWriteTokens, &t.ReasoningTokens
	}
	var res SettleResult
	var accounts int
	err := s.pool.QueryRow(ctx, settleSQL,
		st.ReservationID, st.OrganizationID, uuid.NewString(), st.Cost, st.IdempotencyKey, st.Reference, string(metadata),
		st.CostMicroUSD, st.FX.officialE6, st.FX.spreadBps, st.FX.effectiveE6,
		cached, cacheWrite, reasoning,
	).Scan(&res.Charged, &res.Released, &accounts, &res.AccountClosed)
	if err != nil {
		return SettleResult{}, fmt.Errorf("credits: settle: %w", err)
	}
	if (res.Charged || res.Released) && accounts != 1 {
		// cannot happen: the entry is written only under the account's row lock, and an account
		// is not deleted under an open reservation (migration 0095); if it does, the ledger and
		// the cache disagree and reconciliation must look at it
		return res, fmt.Errorf("credits: settle moved the ledger for %s but found %d account rows", st.OrganizationID, accounts)
	}
	return res, nil
}

// Extend gives an open hold a new lifetime from now. A hold already settled or reaped
// stays as it is; ok says whether one was extended.
func (s *Store) Extend(ctx context.Context, reservationID string, ttl time.Duration) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`UPDATE credit_reservation SET expires_at = now() + make_interval(secs => $2) WHERE id = $1 AND settled_at IS NULL`,
		reservationID, ttl.Seconds())
	if err != nil {
		return false, fmt.Errorf("credits: extend: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// reapSQL releases every reservation that is past its lifetime and still open.
const reapSQL = `
WITH expired AS (
  UPDATE credit_reservation
     SET settled_at = now()
   WHERE settled_at IS NULL AND expires_at < now()
  RETURNING organization_id, amount
), totals AS (
  SELECT organization_id, sum(amount) AS amount, count(*) AS n FROM expired GROUP BY organization_id
), account AS (
  UPDATE credit_account a
     SET held = a.held - t.amount, updated_at = now()
    FROM totals t
   WHERE a.organization_id = t.organization_id
  RETURNING 1
)
SELECT coalesce((SELECT sum(n) FROM totals), 0)`

// Reap releases holds whose request never settled (a crashed gateway, a lost settlement).
// It returns how many reservations it released.
func (s *Store) Reap(ctx context.Context) (int64, error) {
	var n int64
	if err := s.pool.QueryRow(ctx, reapSQL).Scan(&n); err != nil {
		return 0, fmt.Errorf("credits: reap: %w", err)
	}
	return n, nil
}

// FreeOutcome is what a free request may do (SPEC C3, PLANS-03).
type FreeOutcome int

const (
	// FreeAllowed means the request was counted in today's free requests.
	FreeAllowed FreeOutcome = iota
	// FreeModelsOff means staff switched free models off.
	FreeModelsOff
	// FreeKeyStopping means the key is being disabled (its member left the organization).
	FreeKeyStopping
	// FreeDailyLimitReached means the account used today's free requests.
	FreeDailyLimitReached
	// FreeTooLarge means the request carries more input than a free request may; not counted.
	FreeTooLarge
	// FreeMinuteLimitReached means the account used this minute's free requests; not counted.
	FreeMinuteLimitReached
	// FreeBalanceNegative means the account's balance is below zero: no model is served, free
	// ones included, until credit is added (as OpenRouter; zero is not below zero). Not counted.
	FreeBalanceNegative
)

// FreeCount is the outcome of a free request, with the day's limit and the most its reply may hold.
type FreeCount struct {
	Outcome         FreeOutcome
	Limit           int
	MaxOutputTokens int
	// MaxInputTokens is the most input a free request may carry, as the plugin estimates it.
	MaxInputTokens int
	// ResetsAt is when the day's count starts again: midnight in the platform's time zone.
	ResetsAt time.Time
	// Balance and Held are the account's, in micro-SAR, for the refusal of a balance below zero.
	Balance int64
	Held    int64
	// MinuteLimit is the free requests any account may make a minute; MinuteUsed and
	// MinuteResetsAt are the minute's count and its end, for the refusal of that limit.
	MinuteLimit    int
	MinuteUsed     int
	MinuteResetsAt time.Time
}

// countFreeSQL decides a free request in one statement: whether free models are on, whether the
// key is to stop, whether the account's balance is below zero, the account's limit today (higher
// once it has bought the threshold), and adds one to its count only while the count is under that
// limit and its count this minute is under the minute's limit, which every account has. The
// minute is the clock's own, counted on the day's row as rate_limit_usage counts its minute
// (ratelimit.go): minute_start names the minute minute_requests belongs to, an older start means
// zero. The conditional upsert locks the day's row, so requests at once never pass either limit. No
// row in counted: refused, and so counted in neither. An organization with no account has a
// balance of 0.
const countFreeSQL = `
WITH s AS (
  SELECT is_free_models_enabled AS enabled, free_daily_requests, free_daily_requests_bought,
         free_bought_threshold_micro_sar, free_max_output_tokens, free_max_input_tokens,
         $3::int > free_max_input_tokens AS too_large, free_requests_per_minute AS per_minute
    FROM catalog_settings WHERE id = 1
), k AS (
  SELECT coalesce((SELECT stop_requested_at IS NOT NULL FROM api_key WHERE virtual_key_id = $2), false) AS stopping
), a AS (
  SELECT coalesce(max(balance), 0) AS balance, coalesce(max(held), 0) AS held, coalesce(max(bought_micro_sar), 0) AS bought
    FROM credit_account WHERE organization_id = $1
), lim AS (
  SELECT CASE WHEN a.bought >= s.free_bought_threshold_micro_sar
              THEN s.free_daily_requests_bought ELSE s.free_daily_requests END AS n
    FROM s, a
), t AS (
  SELECT date_trunc('minute', now()) AS min
), counted AS (
  INSERT INTO free_request_day AS d (organization_id, day, requests, minute_start, minute_requests)
  SELECT $1, (now() AT TIME ZONE platform_time_zone())::date, 1, t.min, 1
    FROM s, k, a, lim, t
   WHERE s.enabled AND NOT k.stopping AND a.balance >= 0 AND NOT s.too_large AND lim.n > 0
  ON CONFLICT (organization_id, day) DO UPDATE SET
    requests = d.requests + 1,
    minute_start = greatest(d.minute_start, excluded.minute_start),
    minute_requests = CASE WHEN d.minute_start >= excluded.minute_start THEN d.minute_requests + 1 ELSE 1 END
   WHERE d.requests < (SELECT n FROM lim)
     AND (d.minute_start IS NULL OR d.minute_start < excluded.minute_start OR d.minute_requests < (SELECT per_minute FROM s))
  RETURNING requests
)
SELECT s.enabled, k.stopping, s.too_large, lim.n, s.free_max_output_tokens, s.free_max_input_tokens,
       EXISTS (SELECT 1 FROM counted),
       key_limit_window_end('daily', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
       a.balance, a.held, s.per_minute
  FROM s, k, a, lim`

// freeBreachSQL reads the account's free requests today and this minute, for a refusal to say
// which limit was reached. It is its own statement, as rateBreachSQL is: the counting statement
// sees the row as it was before it waited for the lock.
const freeBreachSQL = `
SELECT t.min, d.requests, d.minute_start, d.minute_requests
  FROM (SELECT date_trunc('minute', now()) AS min) t
  LEFT JOIN free_request_day d
    ON d.organization_id = $1 AND d.day = (now() AT TIME ZONE platform_time_zone())::date`

// CountFree counts a free request of the organization carrying inputTokens, or says why it may
// not be made. A free request takes no hold and writes no entry, so this is all it costs the ledger.
func (s *Store) CountFree(ctx context.Context, organizationID, virtualKeyID string, inputTokens int) (FreeCount, error) {
	var out FreeCount
	for range countAttempts {
		var enabled, stopping, tooLarge, counted bool
		err := s.pool.QueryRow(ctx, countFreeSQL, organizationID, virtualKeyID, inputTokens).
			Scan(&enabled, &stopping, &tooLarge, &out.Limit, &out.MaxOutputTokens, &out.MaxInputTokens, &counted, &out.ResetsAt,
				&out.Balance, &out.Held, &out.MinuteLimit)
		if err != nil {
			return out, fmt.Errorf("credits: count free request: %w", err)
		}
		switch {
		case !enabled:
			out.Outcome = FreeModelsOff
		case stopping:
			out.Outcome = FreeKeyStopping
		case out.Balance < 0:
			out.Outcome = FreeBalanceNegative
		case tooLarge:
			out.Outcome = FreeTooLarge
		case counted:
			out.Outcome = FreeAllowed
		default:
			// refused by the day's limit or the minute's: read which
			var minute time.Time
			var requests, minuteRequests *int
			var minuteStart *time.Time
			if err := s.pool.QueryRow(ctx, freeBreachSQL, organizationID).Scan(&minute, &requests, &minuteStart, &minuteRequests); err != nil {
				return out, fmt.Errorf("credits: read free requests: %w", err)
			}
			out.MinuteUsed, out.MinuteResetsAt = out.MinuteLimit, minute.Add(time.Minute)
			switch {
			case out.Limit <= 0 || (requests != nil && *requests >= out.Limit):
				// the day resets last, so it is the one a caller must wait for
				out.Outcome = FreeDailyLimitReached
			case minuteStart != nil && !minuteStart.Before(minute) && *minuteRequests >= out.MinuteLimit:
				out.Outcome = FreeMinuteLimitReached
				out.MinuteUsed, out.MinuteResetsAt = *minuteRequests, minuteStart.Add(time.Minute)
			default:
				// the minute that refused it ended before it was read: count it in the new one. If that
				// keeps happening, answer for the minute, which is right for a wait of at most a minute
				out.Outcome = FreeMinuteLimitReached
				continue
			}
		}
		return out, nil
	}
	return out, nil
}

// jobHold is the hold of a batch, read back when the engine reports what the batch cost.
type jobHold struct {
	reservationID, organizationID string
	amount                        int64
	fx                            fxRate
}

// MarkJob names an open hold after the request that created the batch (batch.go); the engine's
// accounting names the same request when it reports the batch. A hold already named, settled or
// gone is an error.
func (s *Store) MarkJob(ctx context.Context, reservationID, requestID string) error {
	if requestID == "" {
		return fmt.Errorf("credits: a batch hold needs its request id")
	}
	tag, err := s.pool.Exec(ctx,
		`UPDATE credit_reservation SET batch_request_id = $2 WHERE id = $1 AND settled_at IS NULL AND batch_request_id IS NULL`,
		reservationID, requestID)
	if err != nil {
		return fmt.Errorf("credits: mark batch hold: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("credits: batch hold %s is not open", reservationID)
	}
	return nil
}

// JobHold reads the hold of the batch a request created, open or not: a batch is charged even
// after its hold's lifetime.
func (s *Store) JobHold(ctx context.Context, requestID string) (jobHold, bool, error) {
	var h jobHold
	err := s.pool.QueryRow(ctx,
		`SELECT id, organization_id, amount, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6
		   FROM credit_reservation WHERE batch_request_id = $1`, requestID).
		Scan(&h.reservationID, &h.organizationID, &h.amount, &h.fx.officialE6, &h.fx.spreadBps, &h.fx.effectiveE6)
	if errors.Is(err, pgx.ErrNoRows) {
		return jobHold{}, false, nil
	}
	if err != nil {
		return jobHold{}, false, fmt.Errorf("credits: read batch hold: %w", err)
	}
	return h, true, nil
}
