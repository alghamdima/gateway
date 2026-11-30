package providerlimits

import (
	"context"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var pluginNow = time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)

func newPlugin() *Plugin {
	p := New()
	p.now = func() time.Time { return pluginNow }
	return p
}

func newContext() *schemas.BifrostContext {
	return schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
}

// try is one call of an attempt as the retry loop records it.
func try(keyID string, class schemas.FailureClass, status int) schemas.KeyAttemptRecord {
	record := schemas.KeyAttemptRecord{KeyID: keyID, FailureClass: class}
	if status != 0 {
		record.StatusCode = &status
	}
	return record
}

// startAttempt puts an attempt's tries and its provider's headers on the context, as the retry
// loop leaves them: a new list of tries for every attempt.
func startAttempt(ctx *schemas.BifrostContext, headers map[string]string, tries ...schemas.KeyAttemptRecord) {
	trail := []schemas.KeyAttemptRecord{}
	trail = append(trail, tries...)
	ctx.SetValue(schemas.BifrostContextKeyAttemptTrail, trail)
	if headers == nil {
		ctx.ClearValue(schemas.BifrostContextKeyProviderResponseHeaders)
	} else {
		ctx.SetValue(schemas.BifrostContextKeyProviderResponseHeaders, headers)
	}
}

func answer(provider schemas.ModelProvider, model string, requestType schemas.RequestType) *schemas.BifrostResponse {
	return &schemas.BifrostResponse{ChatResponse: &schemas.BifrostChatResponse{ExtraFields: schemas.BifrostResponseExtraFields{
		RequestType: requestType, Provider: provider, OriginalModelRequested: model, ResolvedModelUsed: model,
	}}}
}

func failure(provider schemas.ModelProvider, model string, status int) *schemas.BifrostError {
	return &schemas.BifrostError{StatusCode: &status, ExtraFields: schemas.BifrostErrorExtraFields{
		RequestType: schemas.ChatCompletionRequest, Provider: provider, OriginalModelRequested: model, ResolvedModelUsed: model,
	}}
}

func refusalsOf(snapshot []KeyReading, provider, keyID string) map[RefusalClass]int {
	out := map[RefusalClass]int{}
	for _, key := range snapshot {
		if key.Provider == provider && key.KeyID == keyID {
			for _, r := range key.Refusals {
				out[r.Class] = r.InWindow
			}
		}
	}
	return out
}

func TestPostLLMHook_ARateLimitRetriedToSuccessIsCountedOnceAndTheAnswerRead(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	startAttempt(ctx, openAIHeaders(4990),
		try("key-1", schemas.FailureClassRateLimit, 429),
		try("key-2", "", 0))

	_, _, err := p.PostLLMHook(ctx, answer(schemas.OpenAI, "gpt-6.1-terra", schemas.ChatCompletionRequest), nil)
	require.NoError(t, err)

	snapshot := p.Snapshot()
	assert.Equal(t, map[RefusalClass]int{RefusalRateLimit: 1}, refusalsOf(snapshot, "openai", "key-1"))
	// the answer came from the key of the last try
	for _, key := range snapshot {
		if key.KeyID == "key-2" {
			require.Len(t, key.Models, 1)
			assert.Equal(t, "gpt-6.1-terra", key.Models[0].Model)
			assert.Equal(t, int64(4990), *key.Models[0].Limits[0].Remaining)
			return
		}
	}
	t.Fatal("no reading for the key that answered")
}

// A last try that failed before the provider answered leaves the earlier try's headers on the
// context: they are not shown as the last key's.
func TestPostLLMHook_ALastTryWithNoAnswerShowsNoOtherKeysLimits(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	startAttempt(ctx, openAIHeaders(10),
		try("key-a", schemas.FailureClassRateLimit, 429),
		try("key-b", "", 0))

	_, _, err := p.PostLLMHook(ctx, nil, failure(schemas.OpenAI, "gpt-6.1-terra", 502))
	require.NoError(t, err)

	for _, key := range p.Snapshot() {
		assert.NotEqual(t, "key-b", key.KeyID, "key-b got no answer, so no reading is its")
	}
	assert.Equal(t, map[RefusalClass]int{RefusalRateLimit: 1}, refusalsOf(p.Snapshot(), "openai", "key-a"))
}

func TestPostLLMHook_ARateLimitThenAFallbackCountsEachAttemptOnce(t *testing.T) {
	p := newPlugin()
	ctx := newContext()

	// the first provider refuses; its attempt ends with that error
	startAttempt(ctx, openAIHeaders(0), try("openai-key", schemas.FailureClassRateLimit, 429))
	_, _, _ = p.PostLLMHook(ctx, nil, failure(schemas.OpenAI, "gpt-6.1-terra", 429))
	// the fallback starts afresh and is answered
	startAttempt(ctx, map[string]string{"anthropic-ratelimit-requests-limit": "4000", "anthropic-ratelimit-requests-remaining": "3999"},
		try("anthropic-key", "", 0))
	_, _, _ = p.PostLLMHook(ctx, answer(schemas.Anthropic, "claude-opus-5-5", schemas.ChatCompletionRequest), nil)

	snapshot := p.Snapshot()
	assert.Equal(t, map[RefusalClass]int{RefusalRateLimit: 1}, refusalsOf(snapshot, "openai", "openai-key"))
	assert.Empty(t, refusalsOf(snapshot, "anthropic", "anthropic-key"))
	require.Len(t, snapshot, 2)
	// the refused answer's headers are read too: they say the limit was spent
	assert.Equal(t, int64(0), *snapshot[1].Models[0].Limits[0].Remaining)
	assert.Equal(t, "openai", snapshot[1].Provider)
}

func TestPostLLMHook_AFallbackRefusedBeforeAnyProviderCountsNothingAgain(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	startAttempt(ctx, openAIHeaders(0), try("openai-key", schemas.FailureClassQuota, 429))
	_, _, _ = p.PostLLMHook(ctx, nil, failure(schemas.OpenAI, "gpt-6.1-terra", 429))

	// a plugin refuses the fallback before any provider is called: the previous attempt's tries
	// are still on the context, its headers are not (the fallback clears them)
	ctx.ClearValue(schemas.BifrostContextKeyProviderResponseHeaders)
	_, _, _ = p.PostLLMHook(ctx, nil, failure(schemas.Anthropic, "claude-opus-5-5", 402))

	snapshot := p.Snapshot()
	assert.Equal(t, map[RefusalClass]int{RefusalQuota: 1}, refusalsOf(snapshot, "openai", "openai-key"))
	for _, key := range snapshot {
		assert.NotEqual(t, "anthropic", key.Provider, "the refused fallback called no provider")
	}
}

func TestPostLLMHook_AStreamIsReadOnceOnItsFinalChunk(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	startAttempt(ctx, openAIHeaders(4000), try("key-1", schemas.FailureClassRateLimit, 429), try("key-1", "", 0))
	chunk := answer(schemas.OpenAI, "gpt-6.1-terra", schemas.ChatCompletionStreamRequest)
	for range 3 {
		_, _, _ = p.PostLLMHook(ctx, chunk, nil)
	}
	assert.Empty(t, p.Snapshot(), "nothing is read before the final chunk")

	ctx.SetValue(schemas.BifrostContextKeyStreamEndIndicator, true)
	_, _, _ = p.PostLLMHook(ctx, chunk, nil)
	_, _, _ = p.PostLLMHook(ctx, chunk, nil)

	key := onlyKey(t, p.Snapshot())
	assert.Equal(t, []RefusalCount{{Class: RefusalRateLimit, InWindow: 1, LastAt: new(pluginNow)}}, key.Refusals)
	assert.Equal(t, int64(4000), *key.Models[0].Limits[0].Remaining)
}

func TestPostLLMHook_OnlyTheAccountsRefusalsAreCounted(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	startAttempt(ctx, nil,
		try("key-1", schemas.FailureClassCallerFault, 400),
		try("key-1", schemas.FailureClassTransient, 503),
		try("key-1", schemas.FailureClassTimeout, 504),
		try("key-1", schemas.FailureClassCredential, 401),
		try("key-1", schemas.FailureClassModelAccess, 404),
		try("key-1", schemas.FailureClassRegionBlocked, 400))
	_, _, _ = p.PostLLMHook(ctx, nil, failure(schemas.OpenAI, "gpt", 400))

	assert.Equal(t, map[RefusalClass]int{RefusalCredential: 1, RefusalAccess: 2}, refusalsOf(p.Snapshot(), "openai", "key-1"))
}

func TestPostLLMHook_ARequestThatReachedNoProviderLeavesNoTrace(t *testing.T) {
	p := newPlugin()
	ctx := newContext()
	// refused by the product itself (its own rate limit, its credits): no tries, no headers
	resp, bifrostErr, err := p.PostLLMHook(ctx, nil, failure(schemas.OpenAI, "gpt", 429))
	require.NoError(t, err)
	assert.Nil(t, resp)
	assert.NotNil(t, bifrostErr)
	assert.Empty(t, p.Snapshot())
}
