package providerlimits

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func openAIHeaders(remainingRequests int) map[string]string {
	return map[string]string{
		"x-ratelimit-limit-requests":     "5000",
		"x-ratelimit-remaining-requests": fmt.Sprint(remainingRequests),
		"x-ratelimit-reset-requests":     "12ms",
	}
}

func onlyKey(t *testing.T, snapshot []KeyReading) KeyReading {
	t.Helper()
	require.Len(t, snapshot, 1)
	return snapshot[0]
}

func TestTracker_KeepsTheLatestReadingAndTheLowestOfTheHour(t *testing.T) {
	tracker := NewTracker()
	start := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	tracker.Observe("openai", "key-1", "gpt-6.1-terra", openAIHeaders(4999), true, start)
	tracker.Observe("openai", "key-1", "gpt-6.1-terra", openAIHeaders(120), true, start.Add(10*time.Second))
	tracker.Observe("openai", "key-1", "gpt-6.1-terra", openAIHeaders(4990), true, start.Add(20*time.Minute))

	key := onlyKey(t, tracker.Snapshot(start.Add(21*time.Minute)))
	require.Len(t, key.Models, 1)
	model := key.Models[0]
	assert.True(t, model.ReportsLimits)
	assert.Equal(t, start.Add(20*time.Minute), model.ObservedAt)
	require.Len(t, model.Limits, 1)
	limit := model.Limits[0]
	// the latest answer reads almost full; the lowest of the hour says how close it came
	assert.Equal(t, int64(4990), *limit.Remaining)
	assert.Equal(t, int64(5000), *limit.Limit)
	assert.Equal(t, int64(120), *limit.LowestRemaining)
	assert.Equal(t, int64(5000), *limit.LowestLimit)
	assert.Equal(t, start.Add(10*time.Second), *limit.LowestAt)
	assert.Equal(t, start.Add(20*time.Minute+12*time.Millisecond), *limit.ResetsAt)

	// an hour later the low has left the window
	limit = onlyKey(t, tracker.Snapshot(start.Add(61*time.Minute))).Models[0].Limits[0]
	assert.Equal(t, int64(4990), *limit.LowestRemaining)
}

func TestTracker_AProviderThatReportsNothingIsShownAsSuch(t *testing.T) {
	tracker := NewTracker()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	tracker.Observe("deepseek", "key-1", "deepseek-flash", map[string]string{"content-type": "application/json"}, true, now)
	// no headers at all: no provider answered, nothing is recorded
	tracker.Observe("deepseek", "key-2", "deepseek-flash", nil, true, now)
	// an error without limits says nothing about whether the provider reports them
	tracker.Observe("anthropic", "key-3", "claude-opus-5-5", map[string]string{"request-id": "req"}, false, now)

	key := onlyKey(t, tracker.Snapshot(now))
	assert.Equal(t, "key-1", key.KeyID)
	assert.False(t, key.Models[0].ReportsLimits)
	assert.Empty(t, key.Models[0].Limits)
}

func TestTracker_CountsRefusalsPerKeyInTheWindow(t *testing.T) {
	tracker := NewTracker()
	start := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	tracker.Refuse("openai", "key-1", RefusalRateLimit, start)
	tracker.Refuse("openai", "key-1", RefusalRateLimit, start.Add(30*time.Second))
	tracker.Refuse("openai", "key-1", RefusalQuota, start.Add(5*time.Minute))
	tracker.Refuse("openai", "key-1", RefusalClass("unknown"), start)
	tracker.Refuse("anthropic", "key-2", RefusalCredential, start.Add(-2*time.Hour))

	snapshot := tracker.Snapshot(start.Add(10 * time.Minute))
	// key-2's refusal is older than the window: nothing to show for it
	key := onlyKey(t, snapshot)
	assert.Equal(t, []RefusalCount{
		{Class: RefusalRateLimit, InWindow: 2, LastAt: new(start.Add(30 * time.Second))},
		{Class: RefusalQuota, InWindow: 1, LastAt: new(start.Add(5 * time.Minute))},
	}, key.Refusals)

	key = onlyKey(t, tracker.Snapshot(start.Add(62*time.Minute)))
	assert.Equal(t, []RefusalCount{{Class: RefusalQuota, InWindow: 1, LastAt: new(start.Add(5 * time.Minute))}}, key.Refusals)
}

func TestTracker_KeepsAtMostItsBound(t *testing.T) {
	tracker := NewTracker()
	tracker.maxReadings = 3
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	for i := range 5 {
		tracker.Observe("openai", "key-1", fmt.Sprintf("model-%d", i), openAIHeaders(10), true, now.Add(time.Duration(i)*time.Second))
	}
	models := onlyKey(t, tracker.Snapshot(now.Add(time.Minute))).Models
	require.Len(t, models, 3)
	// the readings seen longest ago went
	assert.Equal(t, []string{"model-2", "model-3", "model-4"}, []string{models[0].Model, models[1].Model, models[2].Model})
}

func TestTracker_IsSafeForConcurrentUse(t *testing.T) {
	tracker := NewTracker()
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tracker.Observe("openai", "key-1", "gpt", openAIHeaders(i), true, now)
			tracker.Refuse("openai", "key-1", RefusalRateLimit, now)
			_ = tracker.Snapshot(now)
		}()
	}
	wg.Wait()
	key := onlyKey(t, tracker.Snapshot(now))
	assert.Equal(t, int64(0), *key.Models[0].Limits[0].LowestRemaining)
	assert.Equal(t, 50, key.Refusals[0].InWindow)
}
