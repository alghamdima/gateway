package credits

import (
	"context"
	"fmt"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

// Only published models are served (docs/platform/plans/catalog-foundation.md, SPEC B1). Staff
// publish a model in the admin; the plugin reads the published (provider, model) pairs from the
// control plane database with the rate, and refuses a request for any other. A model the gateway
// starts listing is therefore refused until staff publish it, and until the first load every
// billable request is, as it is without a rate.

// offerSource loads the published pairs.
type offerSource interface {
	LoadOffered(ctx context.Context) (offeredModels, error)
}

// offeredModels is the set of published (provider, model) pairs. Names are compared without case,
// as the control plane's prices are matched (modules/model-prices/catalog.ts). free holds the
// pairs of models staff marked free (SPEC C3): free only while their price is 0.
type offeredModels struct {
	pairs map[string]struct{}
	free  map[string]struct{}
	// imageTokens is the staff-set most output tokens of one image, by pair (images.go)
	imageTokens map[string]int
}

// imageTokensPerImage is the staff-set most output tokens of one image the pair makes; 0 when unset.
func (o *offeredModels) imageTokensPerImage(provider schemas.ModelProvider, model string) int {
	return o.imageTokens[offerKey(string(provider), model)]
}

func offerKey(provider, model string) string {
	return strings.ToLower(provider) + "/" + strings.ToLower(model)
}

func newOfferedModels(pairs [][2]string) offeredModels {
	return newOfferedModelsWithFree(pairs, nil)
}

// newOfferedModelsWithFree is newOfferedModels with the pairs of the models marked free.
func newOfferedModelsWithFree(pairs, free [][2]string) offeredModels {
	set := make(map[string]struct{}, len(pairs))
	for _, pair := range pairs {
		set[offerKey(pair[0], pair[1])] = struct{}{}
	}
	freeSet := make(map[string]struct{}, len(free))
	for _, pair := range free {
		freeSet[offerKey(pair[0], pair[1])] = struct{}{}
	}
	return offeredModels{pairs: set, free: freeSet}
}

// markedFree reports whether staff marked the model free.
func (o *offeredModels) markedFree(provider schemas.ModelProvider, model string) bool {
	_, ok := o.free[offerKey(string(provider), model)]
	return ok
}

// offers reports whether model, as the gateway names it on provider, is published.
func (o *offeredModels) offers(provider schemas.ModelProvider, model string) bool {
	_, ok := o.pairs[offerKey(string(provider), model)]
	return ok
}

const loadOfferedSQL = `
SELECT e.provider, e.provider_model, m.is_free, e.image_output_tokens_max
  FROM catalog_model_endpoint e
  JOIN catalog_model m ON m.id = e.model_id
 WHERE m.status = 'published'`

// LoadOffered reads every pair that serves a published model.
func (s *Store) LoadOffered(ctx context.Context) (offeredModels, error) {
	rows, err := s.pool.Query(ctx, loadOfferedSQL)
	if err != nil {
		return offeredModels{}, fmt.Errorf("credits: load offered models: %w", err)
	}
	defer rows.Close()
	var pairs, free [][2]string
	imageTokens := map[string]int{}
	for rows.Next() {
		var provider, model string
		var isFree bool
		var tokensPerImage *int32
		if err := rows.Scan(&provider, &model, &isFree, &tokensPerImage); err != nil {
			return offeredModels{}, fmt.Errorf("credits: scan offered model: %w", err)
		}
		pairs = append(pairs, [2]string{provider, model})
		if tokensPerImage != nil {
			imageTokens[offerKey(provider, model)] = int(*tokensPerImage)
		}
		if isFree {
			free = append(free, [2]string{provider, model})
		}
	}
	if err := rows.Err(); err != nil {
		return offeredModels{}, fmt.Errorf("credits: read offered models: %w", err)
	}
	offered := newOfferedModelsWithFree(pairs, free)
	offered.imageTokens = imageTokens
	return offered, nil
}

// refreshOffered loads the published pairs and publishes them. On failure the last set loaded
// stays, as the rate does.
func (p *Plugin) refreshOffered(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, ledgerTimeout)
	defer cancel()
	offered, err := p.offers.LoadOffered(ctx)
	if err != nil {
		if p.offered.Load() == nil {
			p.logger.Error("credits: the published models could not be loaded, billable requests are refused until they are: %v", err)
		} else {
			p.logger.Warn("credits: the published models could not be reloaded, the last set loaded stays in use: %v", err)
		}
		return err
	}
	p.offered.Store(&offered)
	return nil
}

// refuseNotOffered is the answer to a model staff have not published, or have hidden.
func refuseNotOffered() *schemas.LLMPluginShortCircuit {
	return refuse(400, ErrorTypeNotOffered, "This model is not offered.", schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonModelNotOffered,
		RemedyHint:  "Choose a model listed on /api/v1/models.",
	})
}
