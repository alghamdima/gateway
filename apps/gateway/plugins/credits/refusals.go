package credits

import (
	"context"
	"fmt"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// Every refusal of this plugin is answered in the product's error contract (SPEC API-08,
// docs/platform/api-errors.md): the HTTP status, a type, a message, and metadata saying which
// limit refused the request (limit_source), why (reason), what to do (remedy_hint) and, for money,
// the numbers in SAR. Clients branch on limit_source and reason, never on the message.

// currency is the unit of every amount in a refusal's metadata (docs/platform/adr/0017-sar-ledger.md).
const currency = "SAR"

// Retry-After values, for the refusals where retrying the same request can succeed.
const (
	// ledgerRetryAfter: the ledger or the prices could not be read; a connection usually comes back
	ledgerRetryAfter = 5 * time.Second
	// inFlightRetryAfter: the balance is held by requests still running, which settle when they end
	inFlightRetryAfter = 5 * time.Second
)

// The reasons this plugin gives, by limit source.
const (
	ReasonInsufficientBalance    = "insufficient_balance"
	ReasonRequestExceedsBalance  = "request_exceeds_balance"
	ReasonBalanceHeldInFlight    = "balance_held_by_requests_in_flight"
	ReasonKeyLimitReached        = "key_limit_reached"
	ReasonRequestExceedsKeyLimit = "request_exceeds_key_limit"
	ReasonRequestTypeNotEnabled  = "request_type_not_enabled"
	ReasonRequestEmpty           = "request_empty"
	ReasonCostCannotBeBounded    = "cost_cannot_be_bounded"
	ReasonModelNotPriced         = "model_not_priced"
	ReasonModelNotOffered        = "model_not_offered"
	ReasonWorkspaceBudgetReached = "workspace_budget_reached"
	// ReasonRequestExceedsWorkspaceBudget: the most the request can cost is more than the budget's whole limit.
	ReasonRequestExceedsWorkspaceBudget = "request_exceeds_workspace_budget"
	// ReasonKeyDisabled: the key is disabled, as governance names it; the credits plugin refuses
	// with it while the key of a member who left waits to be disabled in the gateway.
	ReasonKeyDisabled = "key_disabled"
	// ReasonMemberBudgetReached: a budget of the member who made the key is used up for its window (SPEC C2).
	ReasonMemberBudgetReached = "member_budget_reached"
	// ReasonRequestExceedsMemberBudget: the most the request can cost is more than the member budget's whole limit.
	ReasonRequestExceedsMemberBudget = "request_exceeds_member_budget"
	// ReasonGuardrailBudgetReached: a budget policy that applies to the key is used up for its window
	// (docs/platform/plans/governance-and-broadcast.md, stage 2).
	ReasonGuardrailBudgetReached = "guardrail_budget_reached"
	// ReasonRequestExceedsGuardrailBudget: the most the request can cost is more than the policy's whole limit.
	ReasonRequestExceedsGuardrailBudget = "request_exceeds_guardrail_budget"
	ReasonKeyHasNoOrganization          = "key_has_no_organization"
	ReasonLedgerUnavailable             = "ledger_unavailable"
	ReasonCreditsNotConfigured          = "credits_not_configured"
)

func refuse(status int, errorType, message string, refusal schemas.Refusal) *schemas.LLMPluginShortCircuit {
	allowFallbacks := false
	bifrostErr := schemas.NewRefusalError(status, errorType, message, refusal)
	bifrostErr.AllowFallbacks = &allowFallbacks
	return &schemas.LLMPluginShortCircuit{Error: bifrostErr}
}

func refuseLedgerUnavailable(message string) *schemas.LLMPluginShortCircuit {
	return refuse(503, ErrorTypeLedgerUnavailable, message, schemas.Refusal{
		LimitSource: schemas.LimitSourceService,
		Reason:      ReasonLedgerUnavailable,
		RemedyHint:  "A temporary problem on our side. Retry after the number of seconds in Retry-After.",
		RetryAfter:  ledgerRetryAfter,
	})
}

func refuseNoOrganization() *schemas.LLMPluginShortCircuit {
	return refuse(403, ErrorTypeNoOrganization, "This API key is not linked to an organization.", schemas.Refusal{
		LimitSource: schemas.LimitSourceKey,
		Reason:      ReasonKeyHasNoOrganization,
		RemedyHint:  "Use an API key created in your organization's dashboard.",
	})
}

func refuseUnbounded(message string) *schemas.LLMPluginShortCircuit {
	return refuse(400, ErrorTypeUnsupportedRequest, message, schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonCostCannotBeBounded,
		RemedyHint:  "The most this request could cost cannot be worked out before it is sent. Remove the feature the message names and retry.",
	})
}

// refuseHold explains a hold the ledger refused, with the numbers read after the refusal. A failed
// read still refuses with the right status and source, only without the numbers.
// lower is what lowers the request's cost, in the words of its type: "lower max_tokens" for text.
func (p *Plugin) refuseHold(organizationID, virtualKeyID string, outcome ReserveOutcome, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	ctx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
	defer cancel()
	shortfall, err := p.ledger.Shortfall(ctx, organizationID, virtualKeyID)
	known := err == nil
	if err != nil {
		p.logger.Warn("credits: cannot read why a hold for organization %s was refused: %v", organizationID, err)
	}
	switch outcome {
	case KeyLimitReached:
		return keyLimitRefusal(shortfall, known, amount, lower)
	case WorkspaceBudgetReached:
		return workspaceBudgetRefusal(shortfall, known, amount, lower)
	case MemberBudgetReached:
		return memberBudgetRefusal(shortfall, known, amount, lower)
	case GuardrailBudgetReached:
		return guardrailBudgetRefusal(shortfall, known, amount, lower)
	case KeyStopping:
		return keyStoppingRefusal()
	case FreePlanOnly:
		return freePlanRefusal()
	}
	return creditsRefusal(shortfall, known, amount, lower)
}

// keyStoppingRefusal is what the gateway answers for a disabled key (governance's key_disabled):
// the key of a member who left is being disabled, and an admin may enable it again.
func keyStoppingRefusal() *schemas.LLMPluginShortCircuit {
	return refuse(401, ErrorTypeKeyDisabled, "This API key is disabled. Enable it again in the dashboard, or use another key.", schemas.Refusal{
		LimitSource: schemas.LimitSourceKey,
		Reason:      ReasonKeyDisabled,
		RemedyHint:  "The member who made this key left the organization, so it was disabled. An admin can enable it again in the dashboard.",
	})
}

func creditsRefusal(s Shortfall, known bool, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	refusal := schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonInsufficientBalance,
		RemedyHint:  "Add credits to continue.",
	}
	message := "Insufficient credits. Add credits to continue."
	if known {
		available := max(0, s.Balance-s.Held)
		refusal.Details = map[string]any{
			"balance":   sar(s.Balance),
			"held":      sar(s.Held),
			"available": sar(available),
			"required":  sar(amount),
			"currency":  currency,
		}
		switch {
		case !s.HasAccount || s.Balance <= 0:
			// nothing to spend: the default above
		case amount > s.Balance:
			refusal.Reason = ReasonRequestExceedsBalance
			refusal.RemedyHint = "The most this request can cost is more than your whole balance, so retrying will not help. Add credits, or " + lower + "."
			message = "Insufficient credits: the most this request can cost is more than your balance. Add credits, or " + lower + "."
		default:
			// the balance covers it once the requests still running settle
			refusal.Reason = ReasonBalanceHeldInFlight
			refusal.RemedyHint = "Your balance is held by requests still running. Retry after the number of seconds in Retry-After, or add credits."
			refusal.RetryAfter = inFlightRetryAfter
			message = "Insufficient credits right now: your balance is held by requests still running."
		}
	}
	return refuse(402, ErrorTypeInsufficientCredits, message, refusal)
}

// keyLimitRefusal answers a key's limit as OpenRouter's docs give it
// (docs/platform/plans/openrouter-alignment.md, A1). Spent, open holds counted: 403
// key_limit_reached, their "key's own limit once it is spent". Not spent, but this request can
// cost more than what is left, or more than the whole limit: 402 request_exceeds_key_limit, their
// credit cap that does not cover the request (required against remaining and limit says which).
// Numbers that could not be read: 403, as spent.
func keyLimitRefusal(s Shortfall, known bool, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	status := 403
	refusal := schemas.Refusal{
		LimitSource: schemas.LimitSourceKeyLimit,
		Reason:      ReasonKeyLimitReached,
		RemedyHint:  "Raise this key's spending limit in the dashboard, or wait for it to reset.",
	}
	message := "This API key has reached its spending limit. Raise the limit, wait for it to reset, or " + lower + "."
	if known && s.KeyLimit != nil {
		limit := *s.KeyLimit
		details := map[string]any{
			"limit":       sar(limit),
			"spent":       sar(s.KeySpent),
			"remaining":   sar(max(0, limit-s.KeySpent)),
			"required":    sar(amount),
			"limit_reset": nil,
			"resets_at":   nil,
			"currency":    currency,
		}
		if s.KeyReset != "" && s.KeyResetsAt != nil {
			details["limit_reset"] = s.KeyReset
			details["resets_at"] = s.KeyResetsAt.UTC().Format(time.RFC3339)
		}
		refusal.Details = details
		switch {
		case amount > limit:
			status = 402
			refusal.Reason = ReasonRequestExceedsKeyLimit
			refusal.RemedyHint = "The most this request can cost is more than this key's whole limit, so retrying will not help. Raise the key's limit, or " + lower + "."
			message = "The most this request can cost is more than this API key's spending limit. Raise the limit, or " + lower + "."
		case s.KeySpent < limit:
			// room is left, only not enough for this request: the limit is not spent
			status = 402
			refusal.Reason = ReasonRequestExceedsKeyLimit
			refusal.RemedyHint = "The most this request can cost is more than what is left of this key's limit. Raise the key's limit, wait for it to reset, or " + lower + "."
			message = "The most this request can cost is more than what is left of this API key's spending limit. Raise the limit, wait for it to reset, or " + lower + "."
		}
	}
	return refuse(status, ErrorTypeKeyLimit, message, refusal)
}

func workspaceBudgetRefusal(s Shortfall, known bool, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	return budgetRefusal(budgetWording{
		status:         403,
		source:         schemas.LimitSourceWorkspaceBudget,
		errorType:      ErrorTypeWorkspaceBudget,
		reached:        ReasonWorkspaceBudgetReached,
		exceeds:        ReasonRequestExceedsWorkspaceBudget,
		hint:           "This key's workspace has reached its budget. An admin can raise it in the dashboard, or wait for it to reset.",
		message:        "This key's workspace has reached its budget. Ask an admin to raise it, wait for it to reset, or " + lower + ".",
		exceedsHint:    "The most this request can cost is more than the workspace's whole budget, so retrying will not help. An admin can raise the budget, or " + lower + ".",
		exceedsMessage: "The most this request can cost is more than this key's workspace budget. Ask an admin to raise it, or " + lower + ".",
	}, s.WorkspaceLimit, s.WorkspaceSpent, s.WorkspaceWindow, s.WorkspaceResetsAt, known, amount)
}

func memberBudgetRefusal(s Shortfall, known bool, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	return budgetRefusal(budgetWording{
		status:         403,
		source:         schemas.LimitSourceMemberBudget,
		errorType:      ErrorTypeMemberBudget,
		reached:        ReasonMemberBudgetReached,
		exceeds:        ReasonRequestExceedsMemberBudget,
		hint:           "The member who made this key has reached their budget. An admin can raise it in the dashboard, or wait for it to reset.",
		message:        "The member who made this key has reached their budget. Ask an admin to raise it, wait for it to reset, or " + lower + ".",
		exceedsHint:    "The most this request can cost is more than the member's whole budget, so retrying will not help. An admin can raise the budget, or " + lower + ".",
		exceedsMessage: "The most this request can cost is more than the budget of the member who made this key. Ask an admin to raise it, or " + lower + ".",
	}, s.MemberLimit, s.MemberSpent, s.MemberWindow, s.MemberResetsAt, known, amount)
}

// guardrailBudgetRefusal refuses for a budget policy, naming the one with the least room left and,
// in scope, whose spend it counts: the key's member under the workspace default
// (workspace_default_member) or under their own policy (member), or the key under the default
// (workspace_default_key) or under its own policy (api_key). It is a 403, as every budget refusal.
func guardrailBudgetRefusal(s Shortfall, known bool, amount int64, lower string) *schemas.LLMPluginShortCircuit {
	wording := budgetWording{
		status:         403,
		source:         schemas.LimitSourceGuardrailBudget,
		errorType:      ErrorTypeGuardrailBudget,
		reached:        ReasonGuardrailBudgetReached,
		exceeds:        ReasonRequestExceedsGuardrailBudget,
		hint:           "A budget guardrail on this key, its creator or its workspace is used up. An admin can raise it on the workspace's Guardrails page, or wait for it to reset.",
		message:        "A budget guardrail on this key is used up. Ask an admin to raise it, wait for it to reset, or " + lower + ".",
		exceedsHint:    "The most this request can cost is more than the budget guardrail's whole limit, so retrying will not help. An admin can raise it, or " + lower + ".",
		exceedsMessage: "The most this request can cost is more than a budget guardrail on this key. Ask an admin to raise it, or " + lower + ".",
	}
	if s.Guardrail == nil {
		return budgetRefusal(wording, nil, 0, "", nil, known, amount)
	}
	sc := budgetRefusal(wording, &s.Guardrail.limit, s.Guardrail.spent, s.Guardrail.window, s.Guardrail.resetsAt, known, amount)
	if details := sc.Error.Error.Refusal.Details; details != nil {
		details["scope"] = publicScope(s.Guardrail.scope)
	}
	return sc
}

// publicScope is a budget policy's scope as the API names it: the key's own policy is api_key, as
// in OpenRouter's GET /api/v1/key, where the database's budget_policies_of_key says key.
func publicScope(scope string) string {
	if scope == "key" {
		return "api_key"
	}
	return scope
}

// budgetWording is what a budget refusal says, per kind of budget.
type budgetWording struct {
	status                                     int
	source, errorType, reached, exceeds        string
	hint, message, exceedsHint, exceedsMessage string
}

// budgetRefusal refuses for a budget that cannot cover the hold, with its numbers when
// they could be read (docs/platform/api-errors.md). Every budget an admin set is a 403, as
// OpenRouter's, whether it is used up or smaller than the one request.
func budgetRefusal(w budgetWording, limitPtr *int64, spent int64, window string, resetsAt *time.Time, known bool, amount int64) *schemas.LLMPluginShortCircuit {
	refusal := schemas.Refusal{LimitSource: w.source, Reason: w.reached, RemedyHint: w.hint}
	message := w.message
	if known && limitPtr != nil {
		limit := *limitPtr
		details := map[string]any{
			"limit":       sar(limit),
			"spent":       sar(spent),
			"remaining":   sar(max(0, limit-spent)),
			"required":    sar(amount),
			"limit_reset": window,
			"resets_at":   nil,
			"currency":    currency,
		}
		if resetsAt != nil {
			details["resets_at"] = resetsAt.UTC().Format(time.RFC3339)
		}
		refusal.Details = details
		if amount > limit {
			refusal.Reason, refusal.RemedyHint, message = w.exceeds, w.exceedsHint, w.exceedsMessage
		}
	}
	return refuse(w.status, w.errorType, message, refusal)
}

// sar turns micro-SAR into SAR, as the public API writes amounts (packages/api/src/modules/v1/queries.ts).
func sar(microSAR int64) float64 {
	return float64(microSAR) / microPerUnit
}

func requestTypeRefusal(requestType schemas.RequestType) *schemas.LLMPluginShortCircuit {
	return refuse(403, ErrorTypeUnsupportedRequest, fmt.Sprintf("Requests of type %q are not available.", requestType), schemas.Refusal{
		LimitSource: schemas.LimitSourceRequestType,
		Reason:      ReasonRequestTypeNotEnabled,
		RemedyHint:  "This kind of request is not switched on yet. Chat, responses, Anthropic messages, text completions, embeddings, image generation and edits, speech, transcription, rerank, batches and video generation are available.",
		Details:     map[string]any{"request_type": string(requestType)},
	})
}
