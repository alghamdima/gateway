package schemas

import (
	"maps"
	"math"
	"time"
)

// Refusal is what a caller is told, beside the message, when the product itself refused a request
// before any provider was called: which limit refused it, why, and what to do next
// (docs/platform/api-errors.md, SPEC API-08). On the wire it adds two fields to the error object:
// "code", the HTTP status as a number, and "metadata". Clients branch on metadata.limit_source and
// metadata.reason, never on the message text.
type Refusal struct {
	// StatusCode is the HTTP status of the refusal, written as error.code.
	StatusCode int
	// LimitSource names what refused the request; one of the LimitSource* values.
	LimitSource string
	// Reason is the machine-readable cause within the limit source, e.g. "insufficient_balance".
	Reason string
	// RemedyHint is one sentence for a person: what to do next.
	RemedyHint string
	// RetryAfter is how long until the same request can succeed. Zero when retrying it will not
	// help; then no Retry-After header is written.
	RetryAfter time.Duration
	// Details are context fields copied into metadata: amounts, limits, reset times. They must
	// describe the caller's own account only.
	Details map[string]any
	// RateLimit is the request limit that refused the request, written as the X-RateLimit-*
	// headers; nil for every refusal that is not such a limit, and then none is written.
	RateLimit *RefusalRateLimit
}

// RefusalRateLimit is a request limit as the X-RateLimit-Limit, X-RateLimit-Remaining and
// X-RateLimit-Reset headers describe it on the refusal of a free-model limit, as OpenRouter's
// (docs/platform/api-errors.md): how many requests the window allows, how many are left, and when
// the window ends.
type RefusalRateLimit struct {
	Limit     int64
	Remaining int64
	ResetsAt  time.Time
}

// The limit sources a refusal can name. Each is documented for customers in
// docs/platform/api-errors.md; a new one is added there in the same change.
const (
	// LimitSourceCredits: the organization's prepaid balance cannot cover the request.
	LimitSourceCredits = "credits"
	// LimitSourceKeyLimit: the API key's own spending limit cannot cover the request.
	LimitSourceKeyLimit = "key_limit"
	// LimitSourceWorkspaceBudget: a budget of the key's workspace cannot cover the request.
	LimitSourceWorkspaceBudget = "workspace_budget"
	// LimitSourceMemberBudget: a budget of the member who made the key cannot cover the request (Lemru, SPEC C2).
	LimitSourceMemberBudget = "member_budget"
	// LimitSourceKey: the API key itself is missing, unknown, disabled or expired.
	LimitSourceKey = "key"
	// LimitSourceRateLimit: the organization sent more requests or tokens than its rate allows.
	LimitSourceRateLimit = "rate_limit"
	// LimitSourceDataPolicy: the organization's data policy allows no endpoint for the request.
	LimitSourceDataPolicy = "data_policy"
	// LimitSourceGuardrail: an access policy on the key, its maker or its workspace does not allow
	// the request's model or provider (Lemru, docs/platform/plans/governance-and-broadcast.md).
	LimitSourceGuardrail = "guardrail"
	// LimitSourceGuardrailBudget: a budget policy on the key, its maker or its workspace cannot cover
	// the request (Lemru, docs/platform/plans/governance-and-broadcast.md stage 2).
	LimitSourceGuardrailBudget = "guardrail_budget"
	// LimitSourceRequestType: the kind of request is not switched on.
	LimitSourceRequestType = "request_type"
	// LimitSourceBudget: a gateway budget on the key or organization is spent.
	LimitSourceBudget = "budget"
	// LimitSourceService: the gateway could not check credits or prices; temporary.
	LimitSourceService = "service"
	// LimitSourceProvider: the model's provider refused or failed for a reason that is the
	// platform's to fix (its account, key or quota there) or the provider's own outage. The
	// provider's words are kept in the logs and never sent to the caller.
	LimitSourceProvider = "provider"
)

// RetryAfterSeconds is RetryAfter in whole seconds, rounded up; 0 when retrying will not help.
func (r *Refusal) RetryAfterSeconds() int64 {
	if r == nil || r.RetryAfter <= 0 {
		return 0
	}
	return int64(math.Ceil(r.RetryAfter.Seconds()))
}

// Metadata is the error.metadata object: the details, then the fixed fields, which win.
func (r *Refusal) Metadata() map[string]any {
	if r == nil {
		return nil
	}
	metadata := make(map[string]any, len(r.Details)+4)
	maps.Copy(metadata, r.Details)
	metadata["limit_source"] = r.LimitSource
	metadata["reason"] = r.Reason
	metadata["remedy_hint"] = r.RemedyHint
	if seconds := r.RetryAfterSeconds(); seconds > 0 {
		metadata["retry_after_seconds"] = seconds
	}
	return metadata
}

// NewRefusalError builds the error a refusal is returned as. errorType is kept both as the error's
// top-level "type" and as error.type, which OpenAI SDKs read.
func NewRefusalError(statusCode int, errorType, message string, refusal Refusal) *BifrostError {
	refusal.StatusCode = statusCode
	return &BifrostError{
		Type:       &errorType,
		StatusCode: &statusCode,
		Error: &ErrorField{
			Type:    &errorType,
			Message: message,
			Refusal: &refusal,
		},
	}
}
