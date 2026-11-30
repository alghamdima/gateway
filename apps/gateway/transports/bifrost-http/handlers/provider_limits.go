package handlers

// Lemru addition (docs/platform/adr/0023-provider-limits.md): GET /api/provider-limits says, per
// provider key, the rate limits the provider last reported for each model, the lowest each was
// seen at in the last hour, and the refusals the key met in that hour, so staff see a limit
// coming before customers meet it. What the providers-limits plugin keeps; nothing is stored.

import (
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/providerlimits"
	"github.com/valyala/fasthttp"
)

// providerLimitsKey is one key's readings, with the name the gateway's configuration gives it.
type providerLimitsKey struct {
	providerlimits.KeyReading
	// KeyName is empty when the key is no longer configured.
	KeyName string `json:"key_name"`
}

// providerLimitsResponse is the answer of GET /api/provider-limits.
type providerLimitsResponse struct {
	// WindowMinutes is how far back the lowest readings and the refusals reach.
	WindowMinutes int                 `json:"window_minutes"`
	Keys          []providerLimitsKey `json:"keys"`
}

// listProviderLimits handles GET /api/provider-limits.
func (h *ProviderHandler) listProviderLimits(ctx *fasthttp.RequestCtx) {
	plugin, err := lib.FindPluginAs[*providerlimits.Plugin](h.inMemoryStore, providerlimits.PluginName)
	if err != nil {
		SendError(ctx, fasthttp.StatusServiceUnavailable, "Provider limits are not being recorded on this gateway")
		return
	}
	readings := plugin.Snapshot()
	keys := make([]providerLimitsKey, 0, len(readings))
	names := map[schemas.ModelProvider]map[string]string{}
	for _, reading := range readings {
		provider := schemas.ModelProvider(reading.Provider)
		byID, seen := names[provider]
		if !seen {
			byID = map[string]string{}
			if config, err := h.inMemoryStore.GetProviderConfigRaw(provider); err == nil && config != nil {
				for _, key := range config.Keys {
					byID[key.ID] = key.Name
				}
			}
			names[provider] = byID
		}
		keys = append(keys, providerLimitsKey{KeyReading: reading, KeyName: byID[reading.KeyID]})
	}
	SendJSON(ctx, providerLimitsResponse{WindowMinutes: int(providerlimits.Window.Minutes()), Keys: keys})
}
