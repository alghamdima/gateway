package credits

import (
	"context"
	"database/sql"
	"fmt"
	"sync"
	"sync/atomic"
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

// rated is what the plugin remembers of a counted request, to put its tokens right once it is
// answered: the tokens it reserved when it was counted, in which minute, and whether that
// reservation was already settled (its first attempt to end settles it; a later fallback adds).
type rated struct {
	organizationID string
	requestType    schemas.RequestType
	reservedTokens int64
	reservedMinute time.Time
	settled        atomic.Bool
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

// RateCount is the outcome of counting a request: nil Breach means it was counted and may go on,
// its reserved tokens put in the minute MinuteStart.
type RateCount struct {
	Breach      *RateBreach
	MinuteStart time.Time
}

// rateLimitsCTE is the organization's limits and the clock's second and minute. The limits are the
// organization's own row when it has one (a null column is no limit of that kind), otherwise its
// plan's, and the starting plan's when it has no plan row.
const rateLimitsCTE = `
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
)`

// countRequestSQL counts a request in the organization's second and minute, unless a limit is
// already reached, and reserves in its minute the most tokens it can use ($2): requests arriving
// at once are each held to the tokens the ones before them may still use, not only to what was
// answered. The answer puts the reservation right (adjustRateTokensSQL). The conditional upsert
// locks the organization's row, so requests at once never pass a limit.
//
// A window is the clock's own second or minute. A statement that waited for the row may carry an
// older clock than the row already holds; it is counted in the row's window, never moving it back.
const countRequestSQL = rateLimitsCTE + `, counted AS (
  INSERT INTO rate_limit_usage AS u (organization_id, second_start, second_requests, minute_start, minute_requests, minute_tokens)
  SELECT $1, t.sec, 1, t.min, 1, $2 FROM t
  ON CONFLICT (organization_id) DO UPDATE SET
    second_start = greatest(u.second_start, excluded.second_start),
    second_requests = CASE WHEN u.second_start >= excluded.second_start THEN u.second_requests + 1 ELSE 1 END,
    minute_start = greatest(u.minute_start, excluded.minute_start),
    minute_requests = CASE WHEN u.minute_start >= excluded.minute_start THEN u.minute_requests + 1 ELSE 1 END,
    minute_tokens = CASE WHEN u.minute_start >= excluded.minute_start THEN u.minute_tokens + $2 ELSE $2 END
  WHERE ((SELECT rps FROM lim) IS NULL OR u.second_start < excluded.second_start OR u.second_requests < (SELECT rps FROM lim))
    AND ((SELECT rpm FROM lim) IS NULL OR u.minute_start < excluded.minute_start OR u.minute_requests < (SELECT rpm FROM lim))
    AND ((SELECT tpm FROM lim) IS NULL OR u.minute_start < excluded.minute_start OR u.minute_tokens < (SELECT tpm FROM lim))
  RETURNING minute_start
)
SELECT (SELECT minute_start FROM counted)`

// rateBreachSQL reads the limits and the organization's counts, for a refusal to say which limit
// was reached. It is its own statement: the counting statement sees the row as it was before it
// waited for the lock, which under a burst is not the row that refused it.
const rateBreachSQL = rateLimitsCTE + `
SELECT lim.rps, lim.rpm, lim.tpm, t.sec, t.min,
       u.second_start, u.second_requests, u.minute_start, u.minute_requests, u.minute_tokens
  FROM lim CROSS JOIN t LEFT JOIN rate_limit_usage u ON u.organization_id = $1`

// countAttempts is how often a request is counted again when it was refused but the limit that
// refused it is no longer reached once read: its window ended in between.
const countAttempts = 3

// CountRequest counts one request of the organization, or says which limit it ran into.
func (s *Store) CountRequest(ctx context.Context, organizationID string, reserveTokens int64) (RateCount, error) {
	var fallback RateBreach
	for range countAttempts {
		var minuteStart sql.NullTime
		if err := s.pool.QueryRow(ctx, countRequestSQL, organizationID, reserveTokens).Scan(&minuteStart); err != nil {
			return RateCount{}, fmt.Errorf("credits: count request: %w", err)
		}
		if minuteStart.Valid {
			return RateCount{MinuteStart: minuteStart.Time}, nil
		}
		breach, soonest, err := s.rateBreach(ctx, organizationID)
		if err != nil {
			return RateCount{}, err
		}
		if breach != nil {
			return RateCount{Breach: breach}, nil
		}
		fallback = soonest
	}
	// refused each time by a window that had ended by the time it was read: answer with the
	// shortest wait, which is right for any of them
	return RateCount{Breach: &fallback}, nil
}

// rateBreach reads which limit the organization has reached: the one whose window ends last,
// since a request can go through only once every breach has reset. With none reached it returns
// nil and the breach to answer with if that keeps happening: the tightest request limit, for a second.
func (s *Store) rateBreach(ctx context.Context, organizationID string) (*RateBreach, RateBreach, error) {
	var rps, rpm, tpm sql.NullInt64
	var sec, min time.Time
	var secondStart, minuteStart sql.NullTime
	var secondRequests, minuteRequests, minuteTokens sql.NullInt64
	err := s.pool.QueryRow(ctx, rateBreachSQL, organizationID).Scan(&rps, &rpm, &tpm, &sec, &min,
		&secondStart, &secondRequests, &minuteStart, &minuteRequests, &minuteTokens)
	if err != nil {
		return nil, RateBreach{}, fmt.Errorf("credits: read rate limit: %w", err)
	}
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
	// the breach to answer with if no limit reads as reached: the shortest one that is set, never a
	// limit of 0 that does not exist
	var soonest RateBreach
	switch {
	case rps.Valid:
		soonest = RateBreach{Kind: "requests", Window: "1s", Limit: rps.Int64, Used: rps.Int64, ResetsAt: sec.Add(time.Second)}
	case rpm.Valid:
		soonest = RateBreach{Kind: "requests", Window: "1m", Limit: rpm.Int64, Used: rpm.Int64, ResetsAt: min.Add(time.Minute)}
	default:
		soonest = RateBreach{Kind: "tokens", Window: "1m", Limit: tpm.Int64, Used: tpm.Int64, ResetsAt: min.Add(time.Minute)}
	}
	return breach, soonest, nil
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

// adjustRateTokensSQL puts a reservation right: the minute it was made in counts the tokens used
// instead of the tokens reserved. A minute that has ended is left alone: its count no longer
// limits anyone.
const adjustRateTokensSQL = `
UPDATE rate_limit_usage
   SET minute_tokens = greatest(0, minute_tokens + $2 - $3)
 WHERE organization_id = $1 AND minute_start = $4`

// SettleRateTokens replaces a request's reserved tokens with the tokens it used, in the minute it
// was counted in.
func (s *Store) SettleRateTokens(ctx context.Context, organizationID string, used, reserved int64, minute time.Time) error {
	if _, err := s.pool.Exec(ctx, adjustRateTokensSQL, organizationID, used, reserved, minute); err != nil {
		return fmt.Errorf("credits: settle rate tokens: %w", err)
	}
	return nil
}

// countRequest counts the request against its organization's rate limits once, however many
// providers it is tried on, and refuses it when a limit is reached.
func (p *Plugin) countRequest(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, organizationID string, reserveTokens int64) *schemas.LLMPluginShortCircuit {
	if _, counted := ctx.Value(rateContextKey).(*rated); counted {
		return nil
	}
	ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
	defer cancel()
	count, err := p.ledger.CountRequest(ledgerCtx, organizationID, reserveTokens)
	if err != nil {
		p.logger.Error("credits: cannot count a request for organization %s: %v", organizationID, err)
		return refuseLedgerUnavailable("The rate limit could not be checked. Try again shortly.")
	}
	if count.Breach != nil {
		return rateLimitRefusal(*count.Breach, time.Now())
	}
	ctx.SetValue(rateContextKey, &rated{
		organizationID: organizationID,
		requestType:    req.RequestType,
		reservedTokens: reserveTokens,
		reservedMinute: count.MinuteStart,
	})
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
	var used int64
	if usage := usageOf(resp, bifrostErr); usage != nil && usage.TotalTokens > 0 {
		used = int64(usage.TotalTokens)
	}
	// the first attempt to end settles the request's reservation, even with nothing used (an
	// error before any token): a later fallback adds what it used
	settles := counted.settled.CompareAndSwap(false, true) && counted.reservedTokens > 0
	if !settles && used == 0 {
		return
	}
	if !p.rateTokens.start() {
		// shutting down: the count is lost with the process, and only limits a minute that ends
		return
	}
	go func() {
		defer p.rateTokens.done()
		ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
		defer cancel()
		var err error
		if settles {
			err = p.ledger.SettleRateTokens(ledgerCtx, counted.organizationID, used, counted.reservedTokens, counted.reservedMinute)
		} else {
			err = p.ledger.AddRateTokens(ledgerCtx, counted.organizationID, used)
		}
		if err != nil {
			p.logger.Warn("credits: %d tokens of organization %s were not put in its rate limit: %v", used, counted.organizationID, err)
		}
	}()
}

// isLastOfAttempt says whether this call of the post hook ends its attempt: every call does,
// except a stream's chunks before the final one.
func isLastOfAttempt(ctx *schemas.BifrostContext, requestType schemas.RequestType, bifrostErr *schemas.BifrostError) bool {
	return bifrostErr != nil || !bifrost.IsStreamRequestType(requestType) || bifrost.IsFinalChunk(ctx)
}

// pendingWrites counts the token writes still on their way to the database, and refuses new ones
// once the plugin is closing: a write started after close would race the wait (a WaitGroup must
// not gain work while it is waited on) and then meet a closed pool.
type pendingWrites struct {
	mu       sync.Mutex
	isClosed bool
	group    sync.WaitGroup
}

// start reserves a place for one write; false once closing.
func (w *pendingWrites) start() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.isClosed {
		return false
	}
	w.group.Add(1)
	return true
}

func (w *pendingWrites) done() { w.group.Done() }

// closeAndWait refuses new writes, then waits for those already started.
func (w *pendingWrites) closeAndWait() {
	w.mu.Lock()
	w.isClosed = true
	w.mu.Unlock()
	w.group.Wait()
}
