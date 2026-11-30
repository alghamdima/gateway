// Package providerlimits keeps what providers say about the platform's own rate limits with them,
// for staff to see before a limit is reached (Lemru addition, docs/platform/adr/0023-provider-limits.md).
//
// A provider reports the limits of the account a key belongs to in the headers of each answer:
// OpenAI, Azure OpenAI, Groq and others as x-ratelimit-{limit,remaining,reset}-<what>, Anthropic
// as anthropic-ratelimit-<what>-{limit,remaining,reset}. The gateway already reads every header of
// an answer; this package reads those, and the refusals each try of a request met, and keeps them
// in memory. No caller ever receives them (lib.ForwardProviderResponseHeaders).
package providerlimits

import (
	"math"
	"strconv"
	"strings"
	"time"
)

// Dimension is one limit a provider reported: what it counts (requests, tokens, input-tokens,
// requests-day, ...), how much the account may use and how much it has left, and when it refills.
type Dimension struct {
	Name string
	// Limit and Remaining are nil when the provider did not report them, or reported something
	// that is not a whole number.
	Limit     *int64
	Remaining *int64
	// ResetsAt is when the limit refills; zero when the provider gave no reset or one this
	// package cannot read, which ResetRaw then keeps as it was sent.
	ResetsAt time.Time
	ResetRaw string
}

const (
	openAIPrefix    = "x-ratelimit-"
	anthropicPrefix = "anthropic-ratelimit-"
)

// field is which part of a limit a header carries.
type field int

const (
	fieldLimit field = iota
	fieldRemaining
	fieldReset
)

// maxResetSeconds bounds a reset given in seconds: a year. A larger number is not a reset.
const maxResetSeconds = 365 * 24 * 3600

// generalDimension names a limit a provider reported without saying what it counts
// (x-ratelimit-limit with nothing after it).
const generalDimension = "general"

// Parse reads the rate limits in a provider's response headers, keyed by what each counts. An
// answer with none returns an empty map. now anchors a reset given as a duration.
func Parse(headers map[string]string, now time.Time) map[string]*Dimension {
	dimensions := map[string]*Dimension{}
	for name, value := range headers {
		dimension, part, ok := splitHeader(strings.ToLower(strings.TrimSpace(name)))
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		d := dimensions[dimension]
		if d == nil {
			d = &Dimension{Name: dimension}
			dimensions[dimension] = d
		}
		switch part {
		case fieldLimit:
			d.Limit = parseCount(value)
		case fieldRemaining:
			d.Remaining = parseCount(value)
		case fieldReset:
			d.ResetsAt = parseReset(value, now)
			if d.ResetsAt.IsZero() {
				d.ResetRaw = value
			}
		}
	}
	return dimensions
}

// splitHeader tells which limit and which part of it a header names, or false when it names no
// rate limit.
func splitHeader(name string) (string, field, bool) {
	if rest, ok := strings.CutPrefix(name, openAIPrefix); ok {
		// x-ratelimit-<part>[-<what>]
		for _, part := range []struct {
			word  string
			field field
		}{{"limit", fieldLimit}, {"remaining", fieldRemaining}, {"reset", fieldReset}} {
			if rest == part.word {
				return generalDimension, part.field, true
			}
			if what, ok := strings.CutPrefix(rest, part.word+"-"); ok && what != "" {
				return what, part.field, true
			}
		}
		return "", 0, false
	}
	if rest, ok := strings.CutPrefix(name, anthropicPrefix); ok {
		// anthropic-ratelimit-<what>-<part>
		for _, part := range []struct {
			word  string
			field field
		}{{"-limit", fieldLimit}, {"-remaining", fieldRemaining}, {"-reset", fieldReset}} {
			if what, ok := strings.CutSuffix(rest, part.word); ok && what != "" {
				return what, part.field, true
			}
		}
	}
	return "", 0, false
}

// parseCount reads a whole number of requests or tokens, or nil.
func parseCount(value string) *int64 {
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < 0 {
		return nil
	}
	return &n
}

// parseReset reads when a limit refills: a duration from now ("12ms", "6m0s", OpenAI's form), a
// time (RFC 3339, Anthropic's form) or a number of seconds. Anything else is zero.
func parseReset(value string, now time.Time) time.Time {
	if value == "" {
		return time.Time{}
	}
	if d, err := time.ParseDuration(value); err == nil && d >= 0 {
		return now.Add(d)
	}
	if at, err := time.Parse(time.RFC3339, value); err == nil {
		return at
	}
	if seconds, err := strconv.ParseFloat(value, 64); err == nil && seconds >= 0 && seconds <= maxResetSeconds && !math.IsNaN(seconds) {
		// to the millisecond: a float of seconds is not exact below that
		return now.Add(time.Duration(math.Round(seconds*1000)) * time.Millisecond)
	}
	return time.Time{}
}
