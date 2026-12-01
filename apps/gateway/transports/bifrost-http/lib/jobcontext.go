package lib

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"github.com/maximhq/bifrost/core/schemas"
)

// InternalJobContext builds the context the sweeper polls a provider job with,
// pinned to the key that created the job when the row recorded one.
//
// The sweeper skips the plugin pipeline, so nothing upstream resolves a key for it
// and core is otherwise free to pick any key registered for the provider. On OpenAI
// a video id is scoped to its creating key, so an unpinned poll asks a key that has
// never heard of the job and is told it does not exist.
//
// There is deliberately no unpinned retry when a pinned poll fails, for either kind.
// It would fire on every transient error — a provider outage, a rate limit — and so
// double the load on an upstream already in trouble, to rescue only the rare case of
// a key deleted mid-flight. That case already has two better answers: the job parks
// as unpriceable, which is visible and re-drivable, and a user hitting
// /v1/batches/{id}/results settles it inline with their own key.
//
// BifrostContextKeyAPIKeyID pins by id through the registered pool rather than
// injecting a raw secret, and it is only write-blocked while the plugin pipeline
// holds restricted writes — which is exactly the phase this context never enters.
func InternalJobContext(parent context.Context, selectedKeyID string) *schemas.BifrostContext {
	ctx := schemas.NewBifrostContext(parent, schemas.NoDeadline)
	ctx.SetValue(schemas.BifrostContextKeyRequestID, uuid.NewString())
	ctx.SetValue(schemas.BifrostContextKeySkipPluginPipeline, true)
	ctx.SetValue(schemas.BifrostContextKeySkipBudgetAndRateLimits, true)
	if selectedKeyID = strings.TrimSpace(selectedKeyID); selectedKeyID != "" {
		ctx.SetValue(schemas.BifrostContextKeyAPIKeyID, selectedKeyID)
	}
	return ctx
}
