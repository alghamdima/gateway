package credits

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
)

// Rate limits (docs/platform/adr/0022-rate-limits.md). An organization may send so many requests a
// second, so many a minute, and use so many tokens a minute: its own limits when staff set them,
// otherwise its plan's. A request is counted when it is admitted, in the database and in one
// statement, so requests arriving at once never pass the limit; the gateway's own rate limit counts
// a request only once it is answered, which lets a burst through.

// The refusals of a rate limit, as the gateway's own rate limit named them (docs/platform/api-errors.md).
const (
	ErrorTypeRequestLimited = "request_limited"
	ErrorTypeTokenLimited   = "token_limited"

	ReasonRequestLimitReached = "request_limit_reached"
	ReasonTokenLimitReached   = "token_limit_reached"
)

// rateContextKey marks a request as counted, so its fallbacks are not counted again.
const rateContextKey schemas.BifrostContextKey = "credits-rate"

// rated is what the plugin remembers of a counted request, to add its tokens once it is answered.
type rated struct {
	organizationID string
	requestType    schemas.RequestType
}

// RateBreach is the limit a request ran into.
type RateBreach struct {
	// Kind is what is counted: "requests" or "tokens".
	Kind string
	// Window is the window the limit is counted in: "1s" or "1m".
	Window string
	Limit  int64
	Used   int64
	// ResetsAt is when the window ends.
	ResetsAt time.Time
}

// RateCount is the outcome of counting a request: nil Breach means it was counted and may go on.
type RateCount struct {
	Breach *RateBreach
}

// countRequestSQL counts a request in the organization's second and minute, unless a limit is
// already reached. The limits are the organization's own row when it has one (a null column is no
// limit of that kind), otherwise its plan's, and the starting plan's when it has no plan row. The
// conditional upsert locks the organization's row, so requests at once never pass a limit.
//
// A window is the clock's own second or minute. A statement that waited for the row may carry an
// older clock than the row already holds; it is counted in the row's window, never moving it back.
// The last SELECT reads the row as it was before this statement, which is what a refusal reports.
const countRequestSQL = `
WITH lim AS (
  SELECT CASE WHEN o.organization_id IS NOT NULL THEN o.requests_per_second ELSE p.requests_per_second END AS rps,
         CASE WHEN o.organization_id IS NOT NULL THEN o.requests_per_minute ELSE p.requests_per_minute END AS rpm,
         CASE WHEN o.organization_id IS NOT NULL THEN o.tokens_per_minute ELSE p.tokens_per_minute END AS tpm
    FROM (SELECT 1) AS one
    LEFT JOIN organization_rate_limit o ON o.organization_id = $1
    LEFT JOIN plan p ON p.id = coalesce((SELECT plan_id FROM account_plan WHERE organization_id = $1),
                                        (SELECT id FROM plan WHERE is_default))
), t AS (
  SELECT date_trunc('second', now()) AS sec, date_trunc('minute', now()) AS min
), counted AS (
  INSERT INTO rate_limit_usage AS u (organization_id, second_start, second_requests, minute_start, minute_requests, minute_tokens)
  SELECT $1, t.sec, 1, t.min, 1, 0 FROM t
  ON CONFLICT (organization_id) DO UPDATE SET
    second_start = greatest(u.second_start, excluded.second_start),
    second_requests = CASE WHEN u.second_start >= excluded.second_start THEN u.second_requests + 1 ELSE 1 END,
    minute_start = greatest(u.minute_start, excluded.minute_start),
    minute_requests = CASE WHEN u.minute_start >= excluded.minute_start THEN u.minute_requests + 1 ELSE 1 END,
    minute_tokens = CASE WHEN u.minute_start >= excluded.minute_start THEN u.minute_tokens ELSE 0 END
  WHERE ((SELECT rps FROM lim) IS NULL OR u.second_start < excluded.second_start OR u.second_requests < (SELECT rps FROM lim))
    AND ((SELECT rpm FROM lim) IS NULL OR u.minute_start < excluded.minute_start OR u.minute_requests < (SELECT rpm FROM lim))
    AND ((SELECT tpm FROM lim) IS NULL OR u.minute_start < excluded.minute_start OR u.minute_tokens < (SELECT tpm FROM lim))
  RETURNING 1
)
SELECT EXISTS (SELECT 1 FROM counted), lim.rps, lim.rpm, lim.tpm, t.sec, t.min,
       u.second_start, u.second_requests, u.minute_start, u.minute_requests, u.minute_tokens
  FROM lim CROSS JOIN t LEFT JOIN rate_limit_usage u ON u.organization_id = $1`

// CountRequest counts one request of the organization, or says which limit it ran into.
func (s *Store) CountRequest(ctx context.Context, organizationID string) (RateCount, error) {
	var counted bool
	var rps, rpm, tpm sql.NullInt64
	var sec, min time.Time
	var secondStart, minuteStart sql.NullTime
	var secondRequests, minuteRequests, minuteTokens sql.NullInt64
	err := s.pool.QueryRow(ctx, countRequestSQL, organizationID).Scan(&counted, &rps, &rpm, &tpm, &sec, &min,
		&secondStart, &secondRequests, &minuteStart, &minuteRequests, &minuteTokens)
	if err != nil {
		return RateCount{}, fmt.Errorf("credits: count request: %w", err)
	}
	if counted {
		return RateCount{}, nil
	}
	// the breach whose window ends last: the request can go through only once every breach has reset
	var breach *RateBreach
	later := func(candidate RateBreach) {
		if breach == nil || candidate.ResetsAt.After(breach.ResetsAt) {
			breach = &candidate
		}
	}
	if rps.Valid && secondStart.Valid && !secondStart.Time.Before(sec) && secondRequests.Int64 >= rps.Int64 {
		later(RateBreach{Kind: "requests", Window: "1s", Limit: rps.Int64, Used: secondRequests.Int64, ResetsAt: secondStart.Time.Add(time.Second)})
	}
	if rpm.Valid && minuteStart.Valid && !minuteStart.Time.Before(min) && minuteRequests.Int64 >= rpm.Int64 {
		later(RateBreach{Kind: "requests", Window: "1m", Limit: rpm.Int64, Used: minuteRequests.Int64, ResetsAt: minuteStart.Time.Add(time.Minute)})
	}
	if tpm.Valid && minuteStart.Valid && !minuteStart.Time.Before(min) && minuteTokens.Int64 >= tpm.Int64 {
		later(RateBreach{Kind: "tokens", Window: "1m", Limit: tpm.Int64, Used: minuteTokens.Int64, ResetsAt: minuteStart.Time.Add(time.Minute)})
	}
	if breach == nil {
		// refused, yet the row read before the statement shows no limit reached: requests at once
		// filled the window in between. The second is the shortest wait that can be right.
		breach = &RateBreach{Kind: "requests", Window: "1s", Limit: rps.Int64, Used: rps.Int64, ResetsAt: sec.Add(time.Second)}
	}
	return RateCount{Breach: breach}, nil
}

// addRateTokensSQL adds an answer's tokens to the minute it was answered in. An organization with
// no row has sent nothing that was counted, so there is nothing to add to.
const addRateTokensSQL = `
UPDATE rate_limit_usage u
   SET minute_tokens = CASE WHEN u.minute_start >= t.min THEN u.minute_tokens + $2 ELSE $2 END,
       minute_requests = CASE WHEN u.minute_start >= t.min THEN u.minute_requests ELSE 0 END,
       minute_start = greatest(u.minute_start, t.min)
  FROM (SELECT date_trunc('minute', now()) AS min) t
 WHERE u.organization_id = $1`

// AddRateTokens adds tokens an answer used to the organization's minute.
func (s *Store) AddRateTokens(ctx context.Context, organizationID string, tokens int64) error {
	if _, err := s.pool.Exec(ctx, addRateTokensSQL, organizationID, tokens); err != nil {
		return fmt.Errorf("credits: add rate tokens: %w", err)
	}
	return nil
}

// countRequest counts the request against its organization's rate limits once, however many
// providers it is tried on, and refuses it when a limit is reached.
func (p *Plugin) countRequest(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, organizationID string) *schemas.LLMPluginShortCircuit {
	if _, counted := ctx.Value(rateContextKey).(*rated); counted {
		return nil
	}
	ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
	defer cancel()
	count, err := p.ledger.CountRequest(ledgerCtx, organizationID)
	if err != nil {
		p.logger.Error("credits: cannot count a request for organization %s: %v", organizationID, err)
		return refuseLedgerUnavailable("The rate limit could not be checked. Try again shortly.")
	}
	if count.Breach != nil {
		return rateLimitRefusal(*count.Breach, time.Now())
	}
	ctx.SetValue(rateContextKey, &rated{organizationID: organizationID, requestType: req.RequestType})
	return nil
}

// rateLimitRefusal is 429 with the limit reached and when its window ends.
func rateLimitRefusal(breach RateBreach, now time.Time) *schemas.LLMPluginShortCircuit {
	errorType, reason, what := ErrorTypeRequestLimited, ReasonRequestLimitReached, "requests"
	if breach.Kind == "tokens" {
		errorType, reason, what = ErrorTypeTokenLimited, ReasonTokenLimitReached, "tokens"
	}
	per := "minute"
	if breach.Window == "1s" {
		per = "second"
	}
	// at least a second: a client that retries at once would be refused again
	wait := max(breach.ResetsAt.Sub(now), time.Second)
	return refuse(429, errorType, fmt.Sprintf("Your organization may use %d %s a %s and has reached that.", breach.Limit, what, per), schemas.Refusal{
		LimitSource: schemas.LimitSourceRateLimit,
		Reason:      reason,
		RemedyHint:  "Retry after the number of seconds in Retry-After, or ask for a higher rate limit.",
		RetryAfter:  wait,
		Details: map[string]any{
			"limit_kind": breach.Kind,
			"limit":      breach.Limit,
			"used":       breach.Used,
			"window":     breach.Window,
			"resets_at":  breach.ResetsAt.UTC().Format(time.RFC3339),
		},
	})
}

// countTokens adds the tokens an attempt used to its organization's minute. It does not wait for
// the database: the answer is not held back for a count that only the next requests read.
func (p *Plugin) countTokens(ctx *schemas.BifrostContext, resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) {
	counted, _ := ctx.Value(rateContextKey).(*rated)
	if counted == nil {
		return
	}
	usage := usageOf(resp, bifrostErr)
	if usage == nil || usage.TotalTokens <= 0 {
		return
	}
	organizationID, tokens := counted.organizationID, int64(usage.TotalTokens)
	p.rateTokens.Add(1)
	go func() {
		defer p.rateTokens.Done()
		ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
		defer cancel()
		if err := p.ledger.AddRateTokens(ledgerCtx, organizationID, tokens); err != nil {
			p.logger.Warn("credits: %d tokens of organization %s were not added to its rate limit: %v", tokens, organizationID, err)
		}
	}()
}

// isLastOfAttempt says whether this call of the post hook ends its attempt: every call does,
// except a stream's chunks before the final one.
func isLastOfAttempt(ctx *schemas.BifrostContext, requestType schemas.RequestType, bifrostErr *schemas.BifrostError) bool {
	return bifrostErr != nil || !bifrost.IsStreamRequestType(requestType) || bifrost.IsFinalChunk(ctx)
}
