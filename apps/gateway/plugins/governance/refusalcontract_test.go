package governance

import (
	"context"
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	configstoreTables "github.com/maximhq/bifrost/framework/configstore/tables"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The product's error contract (SPEC API-08, docs/platform/api-errors.md) on governance's
// refusals: each carries a limit source, a reason and a hint, and a rate limit says when it resets.

func TestRateLimitRefusalSaysWhenToRetry(t *testing.T) {
	logger := NewMockLogger()
	rateLimit := buildRateLimitWithUsage("rl1", 10000, 10000, 1000, 0) // tokens at the ceiling, a 1m window
	rateLimit.TokenLastReset = time.Now().Add(-20 * time.Second)
	provider := buildProviderWithGovernance("openai", nil, rateLimit)
	store, err := NewLocalGovernanceStore(context.Background(), logger, nil, &configstore.GovernanceConfig{
		Providers:  []configstoreTables.TableProvider{*provider},
		RateLimits: []configstoreTables.TableRateLimit{*rateLimit},
	}, nil, nil)
	require.NoError(t, err)
	plugin := &GovernancePlugin{store: store, resolver: NewBudgetResolver(store, nil, logger, nil)}

	_, bifrostErr := plugin.Evaluate(emptyCtx(), &EvaluationRequest{Provider: schemas.OpenAI, Model: "gpt-4"})

	require.NotNil(t, bifrostErr)
	assert.Equal(t, 429, *bifrostErr.StatusCode)
	assert.Equal(t, string(DecisionTokenLimited), *bifrostErr.Type, "the type stays the raw decision")
	refusal := bifrostErr.Error.Refusal
	require.NotNil(t, refusal)
	assert.Equal(t, schemas.LimitSourceRateLimit, refusal.LimitSource)
	assert.Equal(t, "token_limit_reached", refusal.Reason)
	// the window reset 20 s ago of 60: about 40 s left
	assert.InDelta(t, 40, refusal.RetryAfterSeconds(), 2, "Retry-After is the time until the window resets")
	assert.Equal(t, "tokens", refusal.Details["limit_kind"])
	assert.Equal(t, int64(10000), refusal.Details["limit"])
	assert.NotNil(t, refusal.Details["resets_at"])

	body, err := json.Marshal(bifrostErr)
	require.NoError(t, err)
	var decoded struct {
		Error struct {
			Code     int            `json:"code"`
			Message  string         `json:"message"`
			Type     string         `json:"type"`
			Metadata map[string]any `json:"metadata"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal(body, &decoded))
	assert.Equal(t, 429, decoded.Error.Code)
	assert.NotEmpty(t, decoded.Error.Message)
	assert.Equal(t, "rate_limit", decoded.Error.Metadata["limit_source"])
	assert.Equal(t, float64(refusal.RetryAfterSeconds()), decoded.Error.Metadata["retry_after_seconds"])
}

func TestRateLimitRetryAfterIsNeverBelowASecond(t *testing.T) {
	expired := &RateLimitError{breach: rateLimitBreach{kind: "requests", resetsAt: time.Now().Add(-time.Minute)}}
	assert.Equal(t, time.Second, expired.RetryAfter(time.Now()))
	unknown := &RateLimitError{breach: rateLimitBreach{kind: "requests"}}
	assert.Equal(t, time.Second, unknown.RetryAfter(time.Now()))
	assert.Nil(t, unknown.Details(time.Now())["resets_at"])
}

func TestEachDecisionHasALimitSource(t *testing.T) {
	for decision, want := range map[Decision][2]string{
		DecisionAccessNotFound:  {schemas.LimitSourceKey, "key_invalid"},
		DecisionProviderBlocked: {schemas.LimitSourceDataPolicy, "provider_not_allowed"},
		DecisionModelBlocked:    {schemas.LimitSourceDataPolicy, "model_not_allowed"},
		DecisionModelNotOffered: {schemas.LimitSourceCredits, "model_not_offered"},
		DecisionRateLimited:     {schemas.LimitSourceRateLimit, "rate_limited"},
		DecisionRequestLimited:  {schemas.LimitSourceRateLimit, "request_limit_reached"},
		DecisionBudgetExceeded:  {schemas.LimitSourceBudget, "budget_exceeded"},
	} {
		got := defaultRefusal(decision)
		assert.Equal(t, want, [2]string{got.LimitSource, got.Reason}, string(decision))
		assert.NotEmpty(t, got.RemedyHint, string(decision))
	}

	t.Run("a wiring fault carries no refusal: there is nothing for the caller to act on", func(t *testing.T) {
		bifrostErr := refusal(&EvaluationResult{Decision: DecisionAccessUnresolved, Reason: "no grant"}, 500, schemas.ErrorTypeBifrostInternal)
		assert.Nil(t, bifrostErr.Error.Refusal)
	})
}

// A key the control plane narrowed with an access policy (a guardrail): a model list on one
// provider, a provider the policy excluded (every model blacklisted under an allowlist of all), a
// provider it left no model of (every model blacklisted under an empty allowlist), and a provider
// the data policy took off the key altogether. The refusal names the guardrail for the first
// three and the data policy for the last, and work already made at an excluded provider can still
// be read back while nothing new starts there.
func TestGuardrailRefusalNamesTheGuardrailAndReadingBackStaysOpen(t *testing.T) {
	logger := NewMockLogger()
	excluded := buildProviderConfig("anthropic", []string{"*"})
	excluded.BlacklistedModels = []string{"*"}
	noModelLeft := buildProviderConfig("gemini", []string{})
	noModelLeft.BlacklistedModels = []string{"*"}
	vk := buildVirtualKeyWithProviders("vk1", "sk-bf-test", "Test VK", []configstoreTables.TableVirtualKeyProviderConfig{
		buildProviderConfig("openai", []string{"gpt-4o-mini"}),
		excluded,
		noModelLeft,
	})
	store, err := NewLocalGovernanceStore(context.Background(), logger, nil, &configstore.GovernanceConfig{
		VirtualKeys: []configstoreTables.TableVirtualKey{*vk},
	}, nil, nil)
	require.NoError(t, err)
	resolver := NewBudgetResolver(store, nil, logger, nil)
	plugin := &GovernancePlugin{store: store, resolver: resolver}

	cases := []struct {
		name        string
		requestType schemas.RequestType
		provider    schemas.ModelProvider
		model       string
		decision    Decision
		limitSource string
		reason      string
	}{
		{"a listed model is served", schemas.ChatCompletionRequest, schemas.OpenAI, "gpt-4o-mini", DecisionAllow, "", ""},
		{"a model the list lacks", schemas.ChatCompletionRequest, schemas.OpenAI, "gpt-4o", DecisionModelBlocked, schemas.LimitSourceGuardrail, "model_not_allowed"},
		{"an excluded provider", schemas.ChatCompletionRequest, schemas.Anthropic, "claude-3-sonnet", DecisionProviderBlocked, schemas.LimitSourceGuardrail, "provider_not_allowed"},
		{"a provider with no model left", schemas.ChatCompletionRequest, schemas.Gemini, "gemini-pro", DecisionModelBlocked, schemas.LimitSourceGuardrail, "model_not_allowed"},
		{"a provider the data policy removed", schemas.ChatCompletionRequest, schemas.Bedrock, "claude-3-sonnet", DecisionProviderBlocked, schemas.LimitSourceDataPolicy, "provider_not_allowed"},
		// reading back, or stopping, what was made before the provider was excluded
		{"a batch's status", schemas.BatchRetrieveRequest, schemas.Anthropic, "", DecisionAllow, "", ""},
		{"a batch's results", schemas.BatchResultsRequest, schemas.Anthropic, "", DecisionAllow, "", ""},
		{"cancelling a batch", schemas.BatchCancelRequest, schemas.Anthropic, "", DecisionAllow, "", ""},
		{"a video's status", schemas.VideoRetrieveRequest, schemas.Gemini, "", DecisionAllow, "", ""},
		{"a video's content", schemas.VideoDownloadRequest, schemas.Gemini, "", DecisionAllow, "", ""},
		{"a file", schemas.FileRetrieveRequest, schemas.Anthropic, "", DecisionAllow, "", ""},
		{"a file's content", schemas.FileContentRequest, schemas.Anthropic, "", DecisionAllow, "", ""},
		// nothing new starts there, model named or not
		{"a new batch with a model", schemas.BatchCreateRequest, schemas.Anthropic, "claude-3-sonnet", DecisionProviderBlocked, schemas.LimitSourceGuardrail, "provider_not_allowed"},
		{"a new batch without one", schemas.BatchCreateRequest, schemas.Anthropic, "", DecisionProviderBlocked, schemas.LimitSourceGuardrail, "provider_not_allowed"},
		{"a file upload", schemas.FileUploadRequest, schemas.Anthropic, "", DecisionProviderBlocked, schemas.LimitSourceGuardrail, "provider_not_allowed"},
		{"a video remix", schemas.VideoRemixRequest, schemas.Gemini, "", DecisionModelBlocked, schemas.LimitSourceGuardrail, "model_not_allowed"},
		{"a batch list", schemas.BatchListRequest, schemas.Anthropic, "", DecisionProviderBlocked, schemas.LimitSourceGuardrail, "provider_not_allowed"},
		// the data policy's removal is not opened for reading back
		{"a batch's results where the data policy removed the provider", schemas.BatchResultsRequest, schemas.Bedrock, "", DecisionProviderBlocked, schemas.LimitSourceDataPolicy, "provider_not_allowed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := resolverCtx(store, "sk-bf-test")
			result := evaluateVirtualKey(resolver, ctx, "sk-bf-test", tc.provider, tc.model, tc.requestType, true, false)
			assertDecision(t, tc.decision, result)
			_, bifrostErr := plugin.decide(ctx, result)
			if tc.decision == DecisionAllow {
				require.Nil(t, bifrostErr)
				return
			}
			require.NotNil(t, bifrostErr)
			assert.Equal(t, 403, *bifrostErr.StatusCode)
			assert.Equal(t, string(tc.decision), *bifrostErr.Type, "the type stays the raw decision")
			refusal := bifrostErr.Error.Refusal
			require.NotNil(t, refusal)
			assert.Equal(t, tc.limitSource, refusal.LimitSource)
			assert.Equal(t, tc.reason, refusal.Reason)
			if tc.limitSource == schemas.LimitSourceGuardrail {
				assert.Contains(t, refusal.RemedyHint, "guardrail")
				assert.NotContains(t, refusal.RemedyHint, "data policy")
			} else {
				assert.Contains(t, refusal.RemedyHint, "data policy")
			}
		})
	}
}

// Every request type the engine defines, on a provider an access policy excluded and on one it
// narrowed to a list of models, with a model named and with none. Only reading back existing work
// (and the model listing, which is filtered on its own) goes ahead without a model the list
// allows: an empty model asks about the provider alone, and must never stand in for an allowed one.
func TestGuardrailHoldsEveryRequestTypeWithAndWithoutAModel(t *testing.T) {
	source, err := os.ReadFile("../../core/schemas/bifrost.go")
	require.NoError(t, err)
	declared := regexp.MustCompile(`(?m)^\s*(\w+Request)\s+RequestType = "([^"]+)"`).FindAllStringSubmatch(string(source), -1)
	require.GreaterOrEqual(t, len(declared), 68, "every request type declared in core/schemas/bifrost.go")
	passes := map[string]bool{
		"ListModelsRequest":    true,
		"BatchRetrieveRequest": true, "BatchResultsRequest": true, "BatchCancelRequest": true, "BatchDeleteRequest": true,
		"VideoRetrieveRequest": true, "VideoDownloadRequest": true,
		"FileRetrieveRequest": true, "FileContentRequest": true,
	}
	for name := range passes {
		require.True(t, slices.ContainsFunc(declared, func(m []string) bool { return m[1] == name }), "%s is a request type", name)
	}

	logger := NewMockLogger()
	excluded := buildProviderConfig("anthropic", []string{"*"})
	excluded.BlacklistedModels = []string{"*"}
	vk := buildVirtualKeyWithProviders("vk1", "sk-bf-test", "Test VK", []configstoreTables.TableVirtualKeyProviderConfig{
		buildProviderConfig("openai", []string{"gpt-4o-mini"}),
		excluded,
	})
	store, err := NewLocalGovernanceStore(context.Background(), logger, nil, &configstore.GovernanceConfig{
		VirtualKeys: []configstoreTables.TableVirtualKey{*vk},
	}, nil, nil)
	require.NoError(t, err)
	resolver := NewBudgetResolver(store, nil, logger, nil)
	decide := func(requestType schemas.RequestType, provider schemas.ModelProvider, model string) *EvaluationResult {
		ctx := resolverCtx(store, "sk-bf-test")
		ctx.SetValue(schemas.BifrostContextKeySkipBudgetAndRateLimits, true)
		return evaluateGrantedRequestWith(resolver, ctx, ctx.Grant().Access(), &EvaluationRequest{
			RequestType: requestType,
			Provider:    provider,
			Model:       model,
			// as PreLLMHook marks a passthrough that names no model anywhere, its body included
			ModelUnseen: model == "",
		})
	}

	for _, match := range declared {
		name, requestType := match[1], schemas.RequestType(match[2])
		t.Run(name, func(t *testing.T) {
			for _, attempt := range []struct {
				about    string
				provider schemas.ModelProvider
				model    string
			}{
				{"excluded provider, a model named", schemas.Anthropic, "claude-3-sonnet"},
				{"excluded provider, no model", schemas.Anthropic, ""},
				{"narrowed provider, a model the list lacks", schemas.OpenAI, "gpt-4o"},
				{"narrowed provider, no model", schemas.OpenAI, ""},
			} {
				result := decide(requestType, attempt.provider, attempt.model)
				if passes[name] {
					assertDecision(t, DecisionAllow, result)
					continue
				}
				assert.NotEqual(t, DecisionAllow, result.Decision, attempt.about)
				if assert.NotNil(t, result.Refusal, attempt.about) {
					assert.Equal(t, schemas.LimitSourceGuardrail, result.Refusal.LimitSource, attempt.about)
				}
			}
			// a model the list names is served, whatever the request type
			assertDecision(t, DecisionAllow, decide(requestType, schemas.OpenAI, "gpt-4o-mini"))
		})
	}
}
