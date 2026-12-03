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
	// imageTokens is the staff-set most output tokens of one image, by pair and quality (images.go)
	imageTokens map[string]imageTokenCeilings
	// speech is the staff-set most output audio per 1,000 characters, by pair (speech.go)
	speech map[string]speechFigures
	// transcription is the staff-set most tokens a minute of audio makes, by pair (transcription.go)
	transcription map[string]transcriptionFigures
	// transcriptionMinBytesPerSecond is catalog_settings' fewest bytes a second of audio can take
	transcriptionMinBytesPerSecond int
	// batchHoldHours and batchMaxRequests are catalog_settings' lifetime of a batch's hold and the
	// most requests one batch carries (batch.go)
	batchHoldHours, batchMaxRequests int
	// video is the staff-set durations and sizes of each video model, by pair (video.go)
	video map[string]videoOptions
	// videoHoldHours is catalog_settings' lifetime of a video's hold
	videoHoldHours int
}

// transcriptionFigures are the staff-set most audio input and text output tokens a minute of audio
// makes; 0 where unset.
type transcriptionFigures struct {
	audio, output int
}

// videoOptions are the staff-set durations in seconds and sizes a video model's videos are made in,
// the first of each the default (catalog_model_endpoint.video_durations, video_sizes).
type videoOptions struct {
	durations []int
	sizes     []string
}

// videoOptions is what staff set for the pair's videos; empty while not set.
func (o *offeredModels) videoOptions(provider schemas.ModelProvider, model string) videoOptions {
	return o.video[offerKey(string(provider), model)]
}

// transcriptionFigures is what staff set for the pair's transcription tokens.
func (o *offeredModels) transcriptionFigures(provider schemas.ModelProvider, model string) transcriptionFigures {
	return o.transcription[offerKey(string(provider), model)]
}

// speechFigures are the staff-set most output audio tokens and seconds per 1,000 characters of
// input; 0 where unset.
type speechFigures struct {
	tokens, seconds int
}

// speechFigures is what staff set for the pair's speech output.
func (o *offeredModels) speechFigures(provider schemas.ModelProvider, model string) speechFigures {
	return o.speech[offerKey(string(provider), model)]
}

// imageTokenCeilings are the staff-set most output tokens of one image: for a low and for a medium
// quality request, and for any other; 0 where unset.
type imageTokenCeilings struct {
	low, medium, other int
	// input is the most input tokens of one reference image an edit sends
	input int
}

// imageInputTokensPerImage is the staff-set most input tokens of one reference image; 0 when unset.
func (o *offeredModels) imageInputTokensPerImage(provider schemas.ModelProvider, model string) int {
	return o.imageTokens[offerKey(string(provider), model)].input
}

// imageTokensPerImage is the staff-set most output tokens of one image the pair makes at quality:
// the low or medium figure where the request asks for it and staff set one, else the figure for
// any quality; 0 when that is unset.
func (o *offeredModels) imageTokensPerImage(provider schemas.ModelProvider, model, quality string) int {
	c := o.imageTokens[offerKey(string(provider), model)]
	if c.other == 0 {
		return 0
	}
	switch {
	case quality == "low" && c.low > 0:
		return c.low
	case quality == "medium" && c.medium > 0:
		return c.medium
	}
	return c.other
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
SELECT e.provider, e.provider_model, m.is_free, e.image_output_tokens_max, e.image_output_tokens_low, e.image_output_tokens_medium,
       e.image_input_tokens_max,
       e.speech_output_tokens_per_1k_chars, e.speech_seconds_per_1k_chars,
       e.transcription_audio_tokens_per_minute, e.transcription_output_tokens_per_minute,
       e.video_durations, e.video_sizes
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
	imageTokens := map[string]imageTokenCeilings{}
	speech := map[string]speechFigures{}
	transcription := map[string]transcriptionFigures{}
	video := map[string]videoOptions{}
	for rows.Next() {
		var provider, model string
		var isFree bool
		var other, low, medium, inputTokens, speechTokens, speechSeconds, audioTokens, outputTokens *int32
		var videoDurations []int32
		var videoSizes []string
		if err := rows.Scan(&provider, &model, &isFree, &other, &low, &medium, &inputTokens, &speechTokens, &speechSeconds, &audioTokens, &outputTokens, &videoDurations, &videoSizes); err != nil {
			return offeredModels{}, fmt.Errorf("credits: scan offered model: %w", err)
		}
		pairs = append(pairs, [2]string{provider, model})
		if other != nil || inputTokens != nil {
			imageTokens[offerKey(provider, model)] = imageTokenCeilings{low: intOf(low), medium: intOf(medium), other: intOf(other), input: intOf(inputTokens)}
		}
		if speechTokens != nil || speechSeconds != nil {
			speech[offerKey(provider, model)] = speechFigures{tokens: intOf(speechTokens), seconds: intOf(speechSeconds)}
		}
		if audioTokens != nil || outputTokens != nil {
			transcription[offerKey(provider, model)] = transcriptionFigures{audio: intOf(audioTokens), output: intOf(outputTokens)}
		}
		if len(videoDurations) > 0 && len(videoSizes) > 0 {
			options := videoOptions{sizes: videoSizes}
			for _, seconds := range videoDurations {
				options.durations = append(options.durations, int(seconds))
			}
			video[offerKey(provider, model)] = options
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
	offered.speech = speech
	offered.transcription = transcription
	offered.video = video
	if err := s.pool.QueryRow(ctx, `SELECT transcription_min_bytes_per_second, batch_hold_hours, batch_max_requests, video_hold_hours FROM catalog_settings WHERE id = 1`).Scan(
		&offered.transcriptionMinBytesPerSecond, &offered.batchHoldHours, &offered.batchMaxRequests, &offered.videoHoldHours); err != nil {
		return offeredModels{}, fmt.Errorf("credits: load the catalog settings: %w", err)
	}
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

// refuseNotOffered is the answer to a model staff have not published, or have hidden, or that does
// not exist: 404, as OpenRouter's for a model that is not there
// (docs/platform/plans/openrouter-alignment.md, A2).
func refuseNotOffered() *schemas.LLMPluginShortCircuit {
	return refuse(404, ErrorTypeNotOffered, "This model is not offered.", schemas.Refusal{
		LimitSource: schemas.LimitSourceCredits,
		Reason:      ReasonModelNotOffered,
		RemedyHint:  "Choose a model listed on /api/v1/models.",
	})
}

func intOf(value *int32) int {
	if value == nil {
		return 0
	}
	return int(*value)
}
