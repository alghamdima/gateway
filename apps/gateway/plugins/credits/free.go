package credits

import (
	"context"
	"fmt"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// Free models (docs/platform/plans/plans-to-customer.md, SPEC C3, PLANS-03, D8). A request whose
// most it can cost is 0 is free only when staff marked its model free: a price of 0 without the
// mark is refused, so a mistyped price never gives a model away. A free request takes no hold and
// writes no ledger entry; it is counted per account and day in the platform's time zone (Saudi time to start), against a staff-set limit, and its
// reply is capped at a staff-set number of tokens, since every free request is the platform's cost.
// Each attempt the gateway sends counts (a fallback to a free model is one more), and a failed one
// is not given back, as OpenRouter counts requests to free models.

const (
	ErrorTypeFreeModels = "credits_free_models"
	ErrorTypeFreePlan   = "credits_free_plan"

	// ReasonModelPricedZero: the model's price is 0 but staff did not offer it free.
	ReasonModelPricedZero = "model_priced_zero"
	// ReasonFreeModelsDisabled: staff switched free models off.
	ReasonFreeModelsDisabled = "free_models_disabled"
	// ReasonFreeDailyLimit: the account used today's free requests.
	ReasonFreeDailyLimit = "free_model_daily_limit"
	// ReasonFreeMinuteLimit: the account used this minute's free requests.
	ReasonFreeMinuteLimit = "free_model_minute_limit"
	// ReasonFreePlanOnly: the account is on the Free plan, which uses free models only.
	ReasonFreePlanOnly = "plan_free_models_only"
	// ReasonFreeRequestTooLarge: the request carries more input than a free request may.
	ReasonFreeRequestTooLarge = "free_request_too_large"
)

// allowFree counts a free request, or refuses it, and caps its reply.
func (p *Plugin) allowFree(ctx context.Context, req *schemas.BifrostRequest, organizationID, virtualKeyID string, offered *offeredModels) (*schemas.BifrostRequest, *schemas.LLMPluginShortCircuit, error) {
	provider, model, _ := req.GetRequestFields()
	if !offered.markedFree(provider, model) {
		return req, refuse(400, ErrorTypeUnpriced, "This model is not priced, so the request was not sent.", schemas.Refusal{
			LimitSource: schemas.LimitSourceCredits,
			Reason:      ReasonModelPricedZero,
			RemedyHint:  "Choose a model listed with a price on /api/v1/models.",
		}), nil
	}
	// one answer per free request, and its input measured as the estimate measures it
	limitCompletions(req)
	body, _, _, err := requestBody(req)
	if err != nil {
		return req, refuseUnbounded(err.Error()), nil
	}
	inputTokens, _, err := p.measureInput(provider, model, body)
	if err != nil {
		return req, refuseUnbounded(err.Error()), nil
	}
	ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
	defer cancel()
	count, err := p.ledger.CountFree(ledgerCtx, organizationID, virtualKeyID, inputTokens)
	if err != nil {
		p.logger.Error("credits: cannot count a free request for organization %s: %v", organizationID, err)
		return req, refuseLedgerUnavailable("Free requests could not be checked. Try again shortly."), nil
	}
	switch count.Outcome {
	case FreeModelsOff:
		return req, refuse(403, ErrorTypeFreeModels, "Free models are not available right now.", schemas.Refusal{
			LimitSource: schemas.LimitSourceCredits,
			Reason:      ReasonFreeModelsDisabled,
			RemedyHint:  "Choose a paid model listed on /api/v1/models.",
		}), nil
	case FreeKeyStopping:
		return req, keyStoppingRefusal(), nil
	case FreeBalanceNegative:
		return req, freeBalanceNegativeRefusal(count.Balance, count.Held), nil
	case FreeDailyLimitReached:
		return req, freeDailyLimitRefusal(count.Limit, count.ResetsAt, time.Now()), nil
	case FreeMinuteLimitReached:
		return req, freeMinuteLimitRefusal(count.MinuteLimit, count.MinuteUsed, count.MinuteResetsAt, time.Now()), nil
	case FreeTooLarge:
		return req, refuse(400, ErrorTypeFreeModels, fmt.Sprintf("A free request may carry about %d tokens of input; this one carries more.", count.MaxInputTokens), schemas.Refusal{
			LimitSource: schemas.LimitSourceCredits,
			Reason:      ReasonFreeRequestTooLarge,
			RemedyHint:  "Send a shorter request, or use a paid model.",
			Details:     map[string]any{"max_input_tokens": count.MaxInputTokens, "input_tokens": inputTokens},
		}), nil
	}
	capOutput(req, count.MaxOutputTokens)
	return req, nil, nil
}

// freeMinuteLimitRefusal is 429 with the free requests an account may make a minute and when the
// minute ends (docs/platform/plans/openrouter-alignment.md, row 10). As OpenRouter's 429 for a
// free-model limit, it names the limit in the X-RateLimit-* headers; Retry-After is ours, as on
// every refusal a wait can fix.
func freeMinuteLimitRefusal(limit, used int, resetsAt, now time.Time) *schemas.LLMPluginShortCircuit {
	resetsAt = resetsAt.UTC()
	return refuse(429, ErrorTypeFreeModels, fmt.Sprintf("This account may make %d free-model requests a minute and has reached that.", limit), schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonFreeMinuteLimit,
		RemedyHint:  "Retry after the number of seconds in Retry-After, or use a paid model.",
		// at least a second: a client that retries at once would be refused again
		RetryAfter: max(resetsAt.Sub(now), time.Second),
		RateLimit:  &schemas.RefusalRateLimit{Limit: int64(limit), Remaining: 0, ResetsAt: resetsAt},
		Details: map[string]any{
			"limit":     limit,
			"used":      used,
			"window":    "1m",
			"resets_at": resetsAt.Format(time.RFC3339),
		},
	})
}

// freeDailyLimitRefusal is 429 with the day's limit and when it starts again: midnight in the
// platform's time zone (Saudi time to start, owner 2026-11-29), as the database counts the day.
// It names the limit in the X-RateLimit-* headers too, as OpenRouter's 429 for a free-model limit.
func freeDailyLimitRefusal(limit int, resetsAt, now time.Time) *schemas.LLMPluginShortCircuit {
	resetsAt = resetsAt.UTC()
	return refuse(429, ErrorTypeFreeModels, fmt.Sprintf("This account has used its %d free-model requests for today.", limit), schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonFreeDailyLimit,
		RemedyHint:  "Wait until the daily limit resets (resets_at), buy credit for a higher daily limit, or use a paid model.",
		RetryAfter:  resetsAt.Sub(now),
		RateLimit:   &schemas.RefusalRateLimit{Limit: int64(limit), Remaining: 0, ResetsAt: resetsAt},
		Details: map[string]any{
			"limit":       limit,
			"limit_reset": "daily",
			"resets_at":   resetsAt.Format(time.RFC3339),
		},
	})
}

// freeBalanceNegativeRefusal is 402 for a free model while the account's balance is below zero,
// as OpenRouter's limits page gives it (docs/platform/plans/openrouter-alignment.md, row 9): the
// same source and reason as a paid request without credit, with the same amounts. A free request
// needs none, so required is 0; nothing is available below zero. Waiting does not help.
func freeBalanceNegativeRefusal(balance, held int64) *schemas.LLMPluginShortCircuit {
	return refuse(402, ErrorTypeInsufficientCredits, "Your balance is below zero, so free models are not available either. Add credits to continue.", schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonInsufficientBalance,
		RemedyHint:  "Add credits to clear the balance below zero. Free models work again then.",
		Details: map[string]any{
			"balance":   sar(balance),
			"held":      sar(held),
			"available": 0.0,
			"required":  0.0,
			"currency":  currency,
		},
	})
}

// freePlanRefusal is the answer to a paid model from an account on the Free plan.
func freePlanRefusal() *schemas.LLMPluginShortCircuit {
	return refuse(402, ErrorTypeFreePlan, "The Free plan uses free models only.", schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonFreePlanOnly,
		RemedyHint:  "Buy credit (your account moves to the Standard plan) or change your plan in the dashboard, or use a free model.",
	})
}

// limitCompletions asks for one answer: n and best_of multiply what a request generates, and a
// free request's cost to the platform must stay bounded.
func limitCompletions(req *schemas.BifrostRequest) {
	one := func(value **int) {
		if *value != nil && **value > 1 {
			single := 1
			*value = &single
		}
	}
	switch {
	case req.ChatRequest != nil && req.ChatRequest.Params != nil:
		one(&req.ChatRequest.Params.N)
	case req.TextCompletionRequest != nil && req.TextCompletionRequest.Params != nil:
		one(&req.TextCompletionRequest.Params.N)
		one(&req.TextCompletionRequest.Params.BestOf)
	}
}

// capOutput lowers the most tokens the reply may hold to max, setting it when the request named
// none, so a free request's cost to the platform is bounded.
func capOutput(req *schemas.BifrostRequest, max int) {
	if max <= 0 {
		return
	}
	lower := func(limit **int) {
		if *limit == nil || **limit <= 0 || **limit > max {
			value := max
			*limit = &value
		}
	}
	switch {
	case req.ChatRequest != nil:
		if req.ChatRequest.Params == nil {
			req.ChatRequest.Params = &schemas.ChatParameters{}
		}
		lower(&req.ChatRequest.Params.MaxCompletionTokens)
	case req.ResponsesRequest != nil:
		if req.ResponsesRequest.Params == nil {
			req.ResponsesRequest.Params = &schemas.ResponsesParameters{}
		}
		lower(&req.ResponsesRequest.Params.MaxOutputTokens)
	case req.TextCompletionRequest != nil:
		if req.TextCompletionRequest.Params == nil {
			req.TextCompletionRequest.Params = &schemas.TextCompletionParameters{}
		}
		lower(&req.TextCompletionRequest.Params.MaxTokens)
	}
}
