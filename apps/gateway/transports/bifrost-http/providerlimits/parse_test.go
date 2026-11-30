package providerlimits

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var parseNow = time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)

func count(n int64) *int64 { return &n }

func TestParse(t *testing.T) {
	cases := []struct {
		name    string
		headers map[string]string
		want    map[string]Dimension
	}{
		{
			// captured from OpenAI on staging, 2026-11-30 (gpt-6.1-terra, a streamed answer)
			name: "openai",
			headers: map[string]string{
				"X-Ratelimit-Limit-Requests":     "5000",
				"X-Ratelimit-Limit-Tokens":       "1000000",
				"X-Ratelimit-Remaining-Requests": "4999",
				"X-Ratelimit-Remaining-Tokens":   "999850",
				"X-Ratelimit-Reset-Requests":     "12ms",
				"X-Ratelimit-Reset-Tokens":       "9ms",
				"Openai-Processing-Ms":           "279",
				"X-Request-Id":                   "req_1",
			},
			want: map[string]Dimension{
				"requests": {Name: "requests", Limit: count(5000), Remaining: count(4999), ResetsAt: parseNow.Add(12 * time.Millisecond)},
				"tokens":   {Name: "tokens", Limit: count(1000000), Remaining: count(999850), ResetsAt: parseNow.Add(9 * time.Millisecond)},
			},
		},
		{
			// header names and the RFC 3339 reset as Anthropic's rate-limit page documents them
			// (platform.claude.com/docs/en/api/rate-limits, read 2026-11-30); not yet captured live
			name: "anthropic, from its documentation",
			headers: map[string]string{
				"anthropic-ratelimit-requests-limit":          "4000",
				"anthropic-ratelimit-requests-remaining":      "3999",
				"anthropic-ratelimit-requests-reset":          "2026-11-30T12:00:01Z",
				"anthropic-ratelimit-input-tokens-limit":      "2000000",
				"anthropic-ratelimit-input-tokens-remaining":  "1990000",
				"anthropic-ratelimit-input-tokens-reset":      "2026-11-30T12:00:00Z",
				"anthropic-ratelimit-output-tokens-limit":     "400000",
				"anthropic-ratelimit-output-tokens-remaining": "399000",
				"anthropic-organization-id":                   "org",
			},
			want: map[string]Dimension{
				"requests":      {Name: "requests", Limit: count(4000), Remaining: count(3999), ResetsAt: parseNow.Add(time.Second)},
				"input-tokens":  {Name: "input-tokens", Limit: count(2000000), Remaining: count(1990000), ResetsAt: parseNow},
				"output-tokens": {Name: "output-tokens", Limit: count(400000), Remaining: count(399000)},
			},
		},
		{
			name: "a limit named with its window, a reset in seconds, and one without a name",
			headers: map[string]string{
				"x-ratelimit-limit-requests-day":     "14400",
				"x-ratelimit-remaining-requests-day": "14370",
				"x-ratelimit-reset-requests-day":     "33011.38",
				"x-ratelimit-limit":                  "60",
				"x-ratelimit-remaining":              "59",
			},
			want: map[string]Dimension{
				"requests-day": {Name: "requests-day", Limit: count(14400), Remaining: count(14370), ResetsAt: parseNow.Add(33011380 * time.Millisecond)},
				"general":      {Name: "general", Limit: count(60), Remaining: count(59)},
			},
		},
		{
			name: "what cannot be read is kept as nothing, and an unreadable reset as sent",
			headers: map[string]string{
				"x-ratelimit-limit-tokens":     "lots",
				"x-ratelimit-remaining-tokens": "-5",
				"x-ratelimit-reset-tokens":     "tomorrow",
			},
			want: map[string]Dimension{
				"tokens": {Name: "tokens", ResetRaw: "tomorrow"},
			},
		},
		{
			name:    "no limit at all",
			headers: map[string]string{"content-type": "application/json", "x-ratelimit-": "1", "anthropic-ratelimit--limit": "2"},
			want:    map[string]Dimension{},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Parse(tc.headers, parseNow)
			require.Len(t, got, len(tc.want))
			for name, want := range tc.want {
				d := got[name]
				require.NotNil(t, d, name)
				assert.Equal(t, want, *d, name)
			}
		})
	}
}

func TestParseReset_RefusesAnAbsurdNumberOfSeconds(t *testing.T) {
	assert.True(t, parseReset("1e30", parseNow).IsZero())
	assert.True(t, parseReset("-3s", parseNow).IsZero())
}
