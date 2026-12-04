package providerlimits

import (
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
)

// PluginName is this plugin's name among the gateway's built-in plugins.
const PluginName = "provider-limits"

// countedTrailKey marks the tries of an attempt as counted. A fallback that a plugin refuses
// before any provider is called still finds the previous attempt's tries on the context; they
// were counted when that attempt ended.
const countedTrailKey schemas.BifrostContextKey = "provider-limits-counted-trail"

// Plugin reads, at the end of every attempt, the limits the provider reported in its answer and
// the refusals each try met, into a Tracker. It changes nothing in the request or the answer.
type Plugin struct {
	tracker *Tracker
	now     func() time.Time
}

var _ schemas.LLMPlugin = (*Plugin)(nil)

// New returns the plugin with an empty tracker.
func New() *Plugin {
	return &Plugin{tracker: NewTracker(), now: time.Now}
}

// Snapshot is what the plugin knows now (Tracker.Snapshot).
func (p *Plugin) Snapshot() []KeyReading {
	return p.tracker.Snapshot(p.now())
}

func (p *Plugin) GetName() string { return PluginName }

func (p *Plugin) Cleanup() error { return nil }

// PreRequestHook does nothing: the plugin takes no part in routing.
func (p *Plugin) PreRequestHook(*schemas.BifrostContext, *schemas.BifrostRequest) error {
	return nil
}

// PreLLMHook does nothing: the plugin only reads what an attempt ends with.
func (p *Plugin) PreLLMHook(_ *schemas.BifrostContext, req *schemas.BifrostRequest) (*schemas.BifrostRequest, *schemas.LLMPluginShortCircuit, error) {
	return req, nil, nil
}

// PostLLMHook records the attempt once it ends: on its answer, its error, or a stream's final chunk.
func (p *Plugin) PostLLMHook(ctx *schemas.BifrostContext, resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) (*schemas.BifrostResponse, *schemas.BifrostError, error) {
	requestType, provider, requested, resolved := bifrost.GetResponseFields(resp, bifrostErr)
	model := resolved
	if model == "" {
		model = requested
	}
	if bifrostErr == nil && bifrost.IsStreamRequestType(requestType) && !bifrost.IsFinalChunk(ctx) {
		return resp, bifrostErr, nil
	}
	trail, _ := ctx.Value(schemas.BifrostContextKeyAttemptTrail).([]schemas.KeyAttemptRecord)
	if len(trail) == 0 || isCounted(ctx, trail) {
		// no provider was called in this attempt: nothing it said to record
		return resp, bifrostErr, nil
	}
	ctx.SetValue(countedTrailKey, trail)
	now := p.now()
	for _, try := range trail {
		if class, ok := refusalClassOf(try.FailureClass); ok {
			p.tracker.Refuse(string(provider), try.KeyID, class, now)
		}
	}
	// the headers on the context are those of the last try that got an answer from the provider.
	// They are the last try's only when it got one: a try that failed before any answer (the
	// network, a timeout) leaves an earlier try's headers there, which are not its key's.
	last := trail[len(trail)-1]
	if bifrostErr != nil && last.StatusCode == nil {
		return resp, bifrostErr, nil
	}
	headers, _ := ctx.Value(schemas.BifrostContextKeyProviderResponseHeaders).(map[string]string)
	p.tracker.Observe(string(provider), last.KeyID, model, headers, bifrostErr == nil, now)
	return resp, bifrostErr, nil
}

// isCounted reports whether trail is the one this request's previous attempt already counted: the
// retry loop starts each attempt's tries afresh, so a new attempt has a new one.
func isCounted(ctx *schemas.BifrostContext, trail []schemas.KeyAttemptRecord) bool {
	counted, _ := ctx.Value(countedTrailKey).([]schemas.KeyAttemptRecord)
	return len(counted) == len(trail) && &counted[0] == &trail[0]
}

// refusalClassOf maps the engine's failure class of a try to the refusal it records, or false for
// a failure that is not the provider refusing the account (a bad request, an outage, a timeout).
func refusalClassOf(class schemas.FailureClass) (RefusalClass, bool) {
	switch class {
	case schemas.FailureClassRateLimit:
		return RefusalRateLimit, true
	case schemas.FailureClassQuota:
		return RefusalQuota, true
	case schemas.FailureClassCredential:
		return RefusalCredential, true
	case schemas.FailureClassModelAccess, schemas.FailureClassRegionBlocked:
		return RefusalAccess, true
	}
	return "", false
}
