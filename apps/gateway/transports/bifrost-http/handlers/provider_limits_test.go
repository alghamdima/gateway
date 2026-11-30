package handlers

import (
	"encoding/json"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/providerlimits"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/valyala/fasthttp"
)

func TestListProviderLimits(t *testing.T) {
	t.Run("names each key as the configuration does", func(t *testing.T) {
		config := &lib.Config{Providers: map[schemas.ModelProvider]configstore.ProviderConfig{
			schemas.OpenAI: {Keys: []schemas.Key{{ID: "key-1", Name: "OpenAI main"}}},
		}}
		plugin := providerlimits.New()
		config.BasePlugins.Store(&[]schemas.BasePlugin{plugin})
		ctx := schemas.NewBifrostContext(t.Context(), schemas.NoDeadline)
		trail := []schemas.KeyAttemptRecord{{KeyID: "key-1"}}
		ctx.SetValue(schemas.BifrostContextKeyAttemptTrail, trail)
		ctx.SetValue(schemas.BifrostContextKeyProviderResponseHeaders, map[string]string{
			"x-ratelimit-limit-requests": "5000", "x-ratelimit-remaining-requests": "4999",
		})
		_, _, err := plugin.PostLLMHook(ctx, &schemas.BifrostResponse{ChatResponse: &schemas.BifrostChatResponse{
			ExtraFields: schemas.BifrostResponseExtraFields{RequestType: schemas.ChatCompletionRequest, Provider: schemas.OpenAI, ResolvedModelUsed: "gpt-6.1-terra"},
		}}, nil)
		require.NoError(t, err)

		handler := &ProviderHandler{inMemoryStore: config}
		request := &fasthttp.RequestCtx{}
		handler.listProviderLimits(request)

		require.Equal(t, fasthttp.StatusOK, request.Response.StatusCode())
		var got struct {
			WindowMinutes int `json:"window_minutes"`
			Keys          []struct {
				Provider string `json:"provider"`
				KeyID    string `json:"key_id"`
				KeyName  string `json:"key_name"`
				Models   []struct {
					Model  string `json:"model"`
					Limits []struct {
						Name      string `json:"name"`
						Limit     int64  `json:"limit"`
						Remaining int64  `json:"remaining"`
					} `json:"limits"`
				} `json:"models"`
				Refusals []any `json:"refusals"`
			} `json:"keys"`
		}
		require.NoError(t, json.Unmarshal(request.Response.Body(), &got))
		assert.Equal(t, 60, got.WindowMinutes)
		require.Len(t, got.Keys, 1)
		key := got.Keys[0]
		assert.Equal(t, "openai", key.Provider)
		assert.Equal(t, "key-1", key.KeyID)
		assert.Equal(t, "OpenAI main", key.KeyName)
		require.Len(t, key.Models, 1)
		assert.Equal(t, "gpt-6.1-terra", key.Models[0].Model)
		assert.Equal(t, int64(4999), key.Models[0].Limits[0].Remaining)
		assert.NotNil(t, key.Refusals)
	})

	t.Run("says so when the plugin is not loaded", func(t *testing.T) {
		config := &lib.Config{}
		config.BasePlugins.Store(&[]schemas.BasePlugin{})
		request := &fasthttp.RequestCtx{}
		(&ProviderHandler{inMemoryStore: config}).listProviderLimits(request)
		assert.Equal(t, fasthttp.StatusServiceUnavailable, request.Response.StatusCode())
	})
}
