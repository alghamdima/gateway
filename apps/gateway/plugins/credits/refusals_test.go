package credits

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// metadataOf is the refusal as a client reads it: the error object of the JSON body.
func metadataOf(t *testing.T, sc *schemas.LLMPluginShortCircuit) (map[string]any, *schemas.Refusal) {
	t.Helper()
	body, err := json.Marshal(sc.Error)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Error map[string]any `json:"error"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded.Error, sc.Error.Error.Refusal
}

func TestCreditsRefusal_SaysWhetherRetryingCanHelp(t *testing.T) {
	cases := []struct {
		name       string
		shortfall  Shortfall
		amount     int64
		wantReason string
		wantRetry  bool
	}{
		{"no account", Shortfall{}, 2_000, ReasonInsufficientBalance, false},
		{"a zero balance", Shortfall{HasAccount: true}, 2_000, ReasonInsufficientBalance, false},
		{"one request costs more than the whole balance", Shortfall{HasAccount: true, Balance: 1_000}, 2_000, ReasonRequestExceedsBalance, false},
		{"the balance is held by requests still running", Shortfall{HasAccount: true, Balance: 5_000, Held: 4_000}, 2_000, ReasonBalanceHeldInFlight, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			sc := creditsRefusal(c.shortfall, true, c.amount, "lower max_tokens")
			if *sc.Error.StatusCode != 402 || *sc.Error.Type != ErrorTypeInsufficientCredits {
				t.Fatalf("refused with %d %s", *sc.Error.StatusCode, *sc.Error.Type)
			}
			errorObject, refusal := metadataOf(t, sc)
			metadata, _ := errorObject["metadata"].(map[string]any)
			if errorObject["code"] != float64(402) || errorObject["type"] != ErrorTypeInsufficientCredits || errorObject["message"] == "" {
				t.Fatalf("error object %v: want numeric code 402, the type and a message (what OpenAI SDKs read)", errorObject)
			}
			if metadata["limit_source"] != "credits" || metadata["reason"] != c.wantReason || metadata["remedy_hint"] == "" || metadata["currency"] != "SAR" {
				t.Fatalf("metadata %v", metadata)
			}
			if metadata["required"] != sar(c.amount) || metadata["available"] != sar(max(0, c.shortfall.Balance-c.shortfall.Held)) {
				t.Fatalf("amounts %v", metadata)
			}
			if got := refusal.RetryAfterSeconds() > 0; got != c.wantRetry {
				t.Fatalf("Retry-After given: %v, want %v", got, c.wantRetry)
			}
			if _, has := metadata["retry_after_seconds"]; has != c.wantRetry {
				t.Fatalf("retry_after_seconds in metadata: %v, want %v", has, c.wantRetry)
			}
		})
	}

	t.Run("a balance that could not be read still refuses as credits, without numbers", func(t *testing.T) {
		errorObject, refusal := metadataOf(t, creditsRefusal(Shortfall{}, false, 2_000, "lower max_tokens"))
		metadata, _ := errorObject["metadata"].(map[string]any)
		if refusal.Reason != ReasonInsufficientBalance || metadata["limit_source"] != "credits" {
			t.Fatalf("refusal %+v", refusal)
		}
		if _, has := metadata["balance"]; has {
			t.Fatal("numbers the plugin could not read must not be made up")
		}
	})
}

func TestKeyLimitRefusal_GivesTheNumbersAndTheReset(t *testing.T) {
	limit := int64(10_000_000)                                // SAR 10
	resetsAt := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC) // read from key_limit_window_end by Shortfall

	// the limit is spent: 403, as OpenRouter's "the key's own limit once it is spent"
	sc := keyLimitRefusal(Shortfall{KeyLimit: &limit, KeySpent: 10_000_000, KeyReset: "daily", KeyResetsAt: &resetsAt}, true, 1_000_000, "lower max_tokens")
	if *sc.Error.StatusCode != 403 || *sc.Error.Type != ErrorTypeKeyLimit {
		t.Fatalf("refused with %d %s, want 403 %s", *sc.Error.StatusCode, *sc.Error.Type, ErrorTypeKeyLimit)
	}
	errorObject, refusal := metadataOf(t, sc)
	metadata, _ := errorObject["metadata"].(map[string]any)
	want := map[string]any{
		"limit_source": "key_limit", "reason": ReasonKeyLimitReached, "limit": 10.0, "spent": 10.0,
		"remaining": 0.0, "required": 1.0, "limit_reset": "daily", "resets_at": "2026-11-28T00:00:00Z", "currency": "SAR",
	}
	for k, v := range want {
		if metadata[k] != v {
			t.Errorf("metadata[%s] = %v, want %v", k, metadata[k], v)
		}
	}
	if refusal.RetryAfterSeconds() != 0 {
		t.Error("waiting for a key's window is hours away: no Retry-After")
	}

	t.Run("one request bigger than the whole limit says retrying will not help", func(t *testing.T) {
		sc := keyLimitRefusal(Shortfall{KeyLimit: &limit}, true, limit+1, "lower max_tokens")
		if reason := sc.Error.Error.Refusal.Reason; reason != ReasonRequestExceedsKeyLimit {
			t.Fatalf("reason %s", reason)
		}
	})

	t.Run("a limit with no reset has no reset time", func(t *testing.T) {
		errorObject, _ := metadataOf(t, keyLimitRefusal(Shortfall{KeyLimit: &limit, KeySpent: limit}, true, 1, "lower max_tokens"))
		metadata, _ := errorObject["metadata"].(map[string]any)
		if metadata["resets_at"] != nil || metadata["limit_reset"] != nil {
			t.Fatalf("metadata %v", metadata)
		}
	})
}

func TestWorkspaceBudgetRefusal_GivesTheNumbersAndTheReset(t *testing.T) {
	limit := int64(50_000_000) // SAR 50
	resetsAt := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

	sc := workspaceBudgetRefusal(Shortfall{WorkspaceLimit: &limit, WorkspaceSpent: 49_000_000, WorkspaceWindow: "monthly", WorkspaceResetsAt: &resetsAt}, true, 2_000_000, "lower max_tokens")
	if *sc.Error.StatusCode != 403 || *sc.Error.Type != ErrorTypeWorkspaceBudget {
		t.Fatalf("refused with %d %s, want 403 %s", *sc.Error.StatusCode, *sc.Error.Type, ErrorTypeWorkspaceBudget)
	}
	errorObject, refusal := metadataOf(t, sc)
	metadata, _ := errorObject["metadata"].(map[string]any)
	want := map[string]any{
		"limit_source": "workspace_budget", "reason": ReasonWorkspaceBudgetReached, "limit": 50.0, "spent": 49.0,
		"remaining": 1.0, "required": 2.0, "limit_reset": "monthly", "resets_at": "2026-12-01T00:00:00Z", "currency": "SAR",
	}
	for k, v := range want {
		if metadata[k] != v {
			t.Errorf("metadata[%s] = %v, want %v", k, metadata[k], v)
		}
	}
	if refusal.RetryAfterSeconds() != 0 {
		t.Error("waiting for a budget's window is hours away: no Retry-After")
	}

	t.Run("one request bigger than the whole budget says retrying will not help", func(t *testing.T) {
		sc := workspaceBudgetRefusal(Shortfall{WorkspaceLimit: &limit}, true, limit+1, "lower max_tokens")
		if reason := sc.Error.Error.Refusal.Reason; reason != ReasonRequestExceedsWorkspaceBudget {
			t.Fatalf("reason %s", reason)
		}
	})

	t.Run("a lifetime budget never resets", func(t *testing.T) {
		errorObject, _ := metadataOf(t, workspaceBudgetRefusal(Shortfall{WorkspaceLimit: &limit, WorkspaceSpent: limit, WorkspaceWindow: "lifetime"}, true, 1, "lower max_tokens"))
		metadata, _ := errorObject["metadata"].(map[string]any)
		if metadata["resets_at"] != nil || metadata["limit_reset"] != "lifetime" {
			t.Fatalf("metadata %v", metadata)
		}
	})
}

func TestMemberBudgetRefusal_GivesTheNumbersAndTheReset(t *testing.T) {
	limit := int64(20_000_000) // SAR 20
	resetsAt := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)

	sc := memberBudgetRefusal(Shortfall{MemberLimit: &limit, MemberSpent: 19_500_000, MemberWindow: "daily", MemberResetsAt: &resetsAt}, true, 1_000_000, "lower max_tokens")
	if *sc.Error.StatusCode != 403 || *sc.Error.Type != ErrorTypeMemberBudget {
		t.Fatalf("refused with %d %s, want 403 %s", *sc.Error.StatusCode, *sc.Error.Type, ErrorTypeMemberBudget)
	}
	errorObject, _ := metadataOf(t, sc)
	metadata, _ := errorObject["metadata"].(map[string]any)
	want := map[string]any{
		"limit_source": "member_budget", "reason": ReasonMemberBudgetReached, "limit": 20.0, "spent": 19.5,
		"remaining": 0.5, "required": 1.0, "limit_reset": "daily", "resets_at": "2026-11-30T00:00:00Z", "currency": "SAR",
	}
	for k, v := range want {
		if metadata[k] != v {
			t.Errorf("metadata[%s] = %v, want %v", k, metadata[k], v)
		}
	}
	if !strings.Contains(sc.Error.Error.Message, "member who made this key") {
		t.Errorf("message %q does not name the member's budget", sc.Error.Error.Message)
	}

	t.Run("one request bigger than the whole budget says retrying will not help", func(t *testing.T) {
		sc := memberBudgetRefusal(Shortfall{MemberLimit: &limit}, true, limit+1, "lower max_tokens")
		if reason := sc.Error.Error.Refusal.Reason; reason != ReasonRequestExceedsMemberBudget {
			t.Fatalf("reason %s", reason)
		}
	})

	t.Run("without the numbers it still refuses with the member's source", func(t *testing.T) {
		sc := memberBudgetRefusal(Shortfall{}, false, 1, "lower max_tokens")
		if sc.Error.Error.Refusal.LimitSource != "member_budget" || sc.Error.Error.Refusal.Details != nil {
			t.Fatalf("refusal %+v", sc.Error.Error.Refusal)
		}
	})
}

func TestGuardrailBudgetRefusal_Is403WithTheScopeTheNumbersAndTheReset(t *testing.T) {
	resetsAt := time.Date(2026, 12, 6, 21, 0, 0, 0, time.UTC)
	for _, scope := range []string{"workspace_default_member", "workspace_default_key", "member", "key"} {
		budget := &policyBudget{scope: scope, budgetRoom: budgetRoom{limit: 50_000_000, spent: 49_250_000, window: "weekly", resetsAt: &resetsAt}}
		sc := guardrailBudgetRefusal(Shortfall{Guardrail: budget}, true, 1_000_000, "lower max_tokens")
		if *sc.Error.StatusCode != 403 || *sc.Error.Type != ErrorTypeGuardrailBudget {
			t.Fatalf("refused with %d %s, want 403 %s", *sc.Error.StatusCode, *sc.Error.Type, ErrorTypeGuardrailBudget)
		}
		errorObject, refusal := metadataOf(t, sc)
		metadata, _ := errorObject["metadata"].(map[string]any)
		wantScope := scope
		if scope == "key" {
			wantScope = "api_key"
		}
		want := map[string]any{
			// the key's own policy is named api_key, as OpenRouter's GET /api/v1/key names it
			"limit_source": "guardrail_budget", "reason": ReasonGuardrailBudgetReached, "scope": wantScope, "limit": 50.0, "spent": 49.25,
			"remaining": 0.75, "required": 1.0, "limit_reset": "weekly", "resets_at": "2026-12-06T21:00:00Z", "currency": "SAR",
		}
		for k, v := range want {
			if metadata[k] != v {
				t.Errorf("%s: metadata[%s] = %v, want %v", scope, k, metadata[k], v)
			}
		}
		// a fallback is a new attempt under the same budget: the refusal ends the request
		if sc.Error.AllowFallbacks == nil || *sc.Error.AllowFallbacks {
			t.Errorf("%s: a budget refusal allows fallbacks", scope)
		}
		// as every budget refusal of ours: waiting out a window is not a retry, so no Retry-After
		if refusal.RetryAfter != 0 || metadata["retry_after_seconds"] != nil {
			t.Errorf("%s: a budget refusal carries Retry-After", scope)
		}
	}

	t.Run("one request bigger than the whole budget says retrying will not help", func(t *testing.T) {
		budget := &policyBudget{scope: "key", budgetRoom: budgetRoom{limit: 5, window: "daily"}}
		sc := guardrailBudgetRefusal(Shortfall{Guardrail: budget}, true, 6, "lower max_tokens")
		if reason := sc.Error.Error.Refusal.Reason; reason != ReasonRequestExceedsGuardrailBudget {
			t.Fatalf("reason %s", reason)
		}
	})

	t.Run("without the numbers it still refuses with 403 and the guardrail's source", func(t *testing.T) {
		for _, s := range []Shortfall{{}, {Guardrail: &policyBudget{scope: "key"}}} {
			sc := guardrailBudgetRefusal(s, s.Guardrail == nil, 1, "lower max_tokens")
			if *sc.Error.StatusCode != 403 || sc.Error.Error.Refusal.LimitSource != "guardrail_budget" || sc.Error.Error.Refusal.Details != nil {
				t.Fatalf("refusal %+v", sc.Error.Error.Refusal)
			}
		}
	})
}

func TestKeyStoppingRefusal_IsTheGatewaysDisabledKey(t *testing.T) {
	sc := keyStoppingRefusal()
	if *sc.Error.StatusCode != 401 || sc.Error.Error.Refusal.LimitSource != "key" || sc.Error.Error.Refusal.Reason != "key_disabled" {
		t.Fatalf("refusal %d %+v", *sc.Error.StatusCode, sc.Error.Error.Refusal)
	}
}

// Each money refusal answers the status OpenRouter's docs give it
// (docs/platform/plans/openrouter-alignment.md, A1): a budget an admin set, once it cannot take the
// request, is 403; the balance, and one request larger than the key's whole limit, are 402. Only a
// balance held by requests in flight says when to retry.
func TestMoneyRefusals_StatusesAndBodies(t *testing.T) {
	limit := int64(10_000_000) // SAR 10
	resetsAt := time.Date(2026, 12, 6, 21, 0, 0, 0, time.UTC)
	key := Shortfall{KeyLimit: &limit, KeySpent: 9_500_000, KeyReset: "weekly", KeyResetsAt: &resetsAt}
	workspace := Shortfall{WorkspaceLimit: &limit, WorkspaceSpent: 9_500_000, WorkspaceWindow: "weekly", WorkspaceResetsAt: &resetsAt}
	member := Shortfall{MemberLimit: &limit, MemberSpent: 9_500_000, MemberWindow: "weekly", MemberResetsAt: &resetsAt}
	guardrail := Shortfall{Guardrail: &policyBudget{scope: "member", budgetRoom: budgetRoom{limit: limit, spent: 9_500_000, window: "weekly", resetsAt: &resetsAt}}}
	keySpent := Shortfall{KeyLimit: &limit, KeySpent: 10_250_000, KeyReset: "weekly", KeyResetsAt: &resetsAt}
	const (
		reached = `"limit":10,"spent":9.5,"remaining":0.5,"required":1,"limit_reset":"weekly","resets_at":"2026-12-06T21:00:00Z","currency":"SAR"`
		exceeds = `"limit":10,"spent":9.5,"remaining":0.5,"required":11,"limit_reset":"weekly","resets_at":"2026-12-06T21:00:00Z","currency":"SAR"`
	)
	cases := []struct {
		reason     string
		sc         *schemas.LLMPluginShortCircuit
		status     int
		retryAfter int64
		body       string
	}{
		{ReasonInsufficientBalance, creditsRefusal(Shortfall{HasAccount: true}, true, 1_000_000, "lower max_tokens"), 402, 0,
			`{"code":402,"type":"insufficient_credits","message":"Insufficient credits. Add credits to continue.","metadata":{"limit_source":"credits","reason":"insufficient_balance","remedy_hint":"Add credits to continue.","balance":0,"held":0,"available":0,"required":1,"currency":"SAR"}}`},
		{ReasonRequestExceedsBalance, creditsRefusal(Shortfall{HasAccount: true, Balance: 500_000}, true, 1_000_000, "lower max_tokens"), 402, 0,
			`{"code":402,"type":"insufficient_credits","message":"Insufficient credits: the most this request can cost is more than your balance. Add credits, or lower max_tokens.","metadata":{"limit_source":"credits","reason":"request_exceeds_balance","remedy_hint":"The most this request can cost is more than your whole balance, so retrying will not help. Add credits, or lower max_tokens.","balance":0.5,"held":0,"available":0.5,"required":1,"currency":"SAR"}}`},
		{ReasonBalanceHeldInFlight, creditsRefusal(Shortfall{HasAccount: true, Balance: 5_000_000, Held: 4_500_000}, true, 1_000_000, "lower max_tokens"), 402, 5,
			`{"code":402,"type":"insufficient_credits","message":"Insufficient credits right now: your balance is held by requests still running.","metadata":{"limit_source":"credits","reason":"balance_held_by_requests_in_flight","remedy_hint":"Your balance is held by requests still running. Retry after the number of seconds in Retry-After, or add credits.","retry_after_seconds":5,"balance":5,"held":4.5,"available":0.5,"required":1,"currency":"SAR"}}`},
		// the key's limit, three cases. Spent (what is left is zero or less): 403
		{ReasonKeyLimitReached, keyLimitRefusal(keySpent, true, 1_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_key_limit","message":"This API key has reached its spending limit. Raise the limit, wait for it to reset, or lower max_tokens.","metadata":{"limit_source":"key_limit","reason":"key_limit_reached","remedy_hint":"Raise this key's spending limit in the dashboard, or wait for it to reset.","limit":10,"spent":10.25,"remaining":0,"required":1,"limit_reset":"weekly","resets_at":"2026-12-06T21:00:00Z","currency":"SAR"}}`},
		// room left, but less than this request can cost: 402, a cap that does not cover the request
		{ReasonRequestExceedsKeyLimit + "/room left", keyLimitRefusal(key, true, 1_000_000, "lower max_tokens"), 402, 0,
			`{"code":402,"type":"credits_key_limit","message":"The most this request can cost is more than what is left of this API key's spending limit. Raise the limit, wait for it to reset, or lower max_tokens.","metadata":{"limit_source":"key_limit","reason":"request_exceeds_key_limit","remedy_hint":"The most this request can cost is more than what is left of this key's limit. Raise the key's limit, wait for it to reset, or lower max_tokens.",` + reached + `}}`},
		// more than the key's whole limit: 402
		{ReasonRequestExceedsKeyLimit, keyLimitRefusal(key, true, 11_000_000, "lower max_tokens"), 402, 0,
			`{"code":402,"type":"credits_key_limit","message":"The most this request can cost is more than this API key's spending limit. Raise the limit, or lower max_tokens.","metadata":{"limit_source":"key_limit","reason":"request_exceeds_key_limit","remedy_hint":"The most this request can cost is more than this key's whole limit, so retrying will not help. Raise the key's limit, or lower max_tokens.",` + exceeds + `}}`},
		{ReasonWorkspaceBudgetReached, workspaceBudgetRefusal(workspace, true, 1_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_workspace_budget","message":"This key's workspace has reached its budget. Ask an admin to raise it, wait for it to reset, or lower max_tokens.","metadata":{"limit_source":"workspace_budget","reason":"workspace_budget_reached","remedy_hint":"This key's workspace has reached its budget. An admin can raise it in the dashboard, or wait for it to reset.",` + reached + `}}`},
		{ReasonRequestExceedsWorkspaceBudget, workspaceBudgetRefusal(workspace, true, 11_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_workspace_budget","message":"The most this request can cost is more than this key's workspace budget. Ask an admin to raise it, or lower max_tokens.","metadata":{"limit_source":"workspace_budget","reason":"request_exceeds_workspace_budget","remedy_hint":"The most this request can cost is more than the workspace's whole budget, so retrying will not help. An admin can raise the budget, or lower max_tokens.",` + exceeds + `}}`},
		{ReasonMemberBudgetReached, memberBudgetRefusal(member, true, 1_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_member_budget","message":"The member who made this key has reached their budget. Ask an admin to raise it, wait for it to reset, or lower max_tokens.","metadata":{"limit_source":"member_budget","reason":"member_budget_reached","remedy_hint":"The member who made this key has reached their budget. An admin can raise it in the dashboard, or wait for it to reset.",` + reached + `}}`},
		{ReasonRequestExceedsMemberBudget, memberBudgetRefusal(member, true, 11_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_member_budget","message":"The most this request can cost is more than the budget of the member who made this key. Ask an admin to raise it, or lower max_tokens.","metadata":{"limit_source":"member_budget","reason":"request_exceeds_member_budget","remedy_hint":"The most this request can cost is more than the member's whole budget, so retrying will not help. An admin can raise the budget, or lower max_tokens.",` + exceeds + `}}`},
		{ReasonGuardrailBudgetReached, guardrailBudgetRefusal(guardrail, true, 1_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_guardrail_budget","message":"A budget guardrail on this key is used up. Ask an admin to raise it, wait for it to reset, or lower max_tokens.","metadata":{"limit_source":"guardrail_budget","reason":"guardrail_budget_reached","remedy_hint":"A budget guardrail on this key, its creator or its workspace is used up. An admin can raise it on the workspace's Guardrails page, or wait for it to reset.","scope":"member",` + reached + `}}`},
		{ReasonRequestExceedsGuardrailBudget, guardrailBudgetRefusal(guardrail, true, 11_000_000, "lower max_tokens"), 403, 0,
			`{"code":403,"type":"credits_guardrail_budget","message":"The most this request can cost is more than a budget guardrail on this key. Ask an admin to raise it, or lower max_tokens.","metadata":{"limit_source":"guardrail_budget","reason":"request_exceeds_guardrail_budget","remedy_hint":"The most this request can cost is more than the budget guardrail's whole limit, so retrying will not help. An admin can raise it, or lower max_tokens.","scope":"member",` + exceeds + `}}`},
	}
	for _, c := range cases {
		t.Run(c.reason, func(t *testing.T) {
			if reason, _, _ := strings.Cut(c.reason, "/"); c.sc.Error.Error.Refusal.Reason != reason {
				t.Errorf("reason %s, want %s", c.sc.Error.Error.Refusal.Reason, reason)
			}
			if got := *c.sc.Error.StatusCode; got != c.status {
				t.Errorf("status %d, want %d", got, c.status)
			}
			if got := c.sc.Error.Error.Refusal.RetryAfterSeconds(); got != c.retryAfter {
				t.Errorf("Retry-After %d seconds, want %d", got, c.retryAfter)
			}
			errorObject, _ := metadataOf(t, c.sc)
			var want map[string]any
			if err := json.Unmarshal([]byte(c.body), &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(errorObject, want) {
				got, _ := json.Marshal(errorObject)
				t.Errorf("body\n got %s\nwant %s", got, c.body)
			}
		})
	}
}
