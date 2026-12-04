package credits

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Videos (C8, docs/platform/plans/videos.md): a video is made over minutes, so its hold outlives the
// request (catalog_settings.video_hold_hours), named after the request as a batch's is; the engine's
// video accounting reports what it cost once the provider has made it, and ReportUsage charges that
// (a failed video at nothing). The hold is the cost of exactly what runs: staff set each video
// model's durations and sizes (catalog_model_endpoint.video_durations, video_sizes, the first of
// each the default); a request outside them is refused, and one that names none is sent the
// defaults, since a provider runs its own default otherwise (OpenAI also turns a size it does not
// know into 720x1280, and prices some sizes in another row).

// videoProviders are the providers whose videos the hold prices as they bill them: the engine does
// not price audio apart, and OpenAI's video request carries no audio flag. Another provider is
// opened here once its bill is proven against the engine's price.
var videoProviders = map[schemas.ModelProvider]bool{schemas.OpenAI: true, schemas.Gemini: true}

// videoWithAudio are the providers whose video price is with audio (Google's Veo prices with and
// without audio apart; the price list carries the price with audio, and the engine does not price
// audio apart): their videos are always asked for with audio, so the hold and the charge are what
// the provider bills, and a request for a silent one is refused until audio is priced apart.
var videoWithAudio = map[schemas.ModelProvider]bool{schemas.Gemini: true, schemas.Vertex: true}

// pricedWithAudio reports whether a model's video price is the one with audio: Veo's, on the
// providers that serve it.
func pricedWithAudio(provider schemas.ModelProvider, model string) bool {
	return videoWithAudio[provider] && strings.HasPrefix(model, "veo")
}

// videoBound is what one video request will be made as.
type videoBound struct {
	seconds int
	size    string
}

// videoBoundOf reads a video request against its model's durations and sizes, and writes the ones
// it is held for into the request, so the provider makes what was priced.
func (p *Plugin) videoBoundOf(req *schemas.BifrostRequest, offered *offeredModels) (videoBound, error) {
	video := req.VideoGenerationRequest
	provider, model, _ := req.GetRequestFields()
	if !videoProviders[provider] {
		return videoBound{}, unboundableError{reason: refusal(fmt.Sprintf("Videos from %s models are not available yet.", provider))}
	}
	options := offered.videoOptions(provider, model)
	if len(options.durations) == 0 || len(options.sizes) == 0 {
		return videoBound{}, unboundableError{reason: "Videos from this model cannot be priced before they are made yet."}
	}
	if video.Input != nil && video.Input.VideoURI != nil && *video.Input.VideoURI != "" {
		return videoBound{}, unboundableError{reason: "A video as input is not available."}
	}
	if video.Params == nil {
		video.Params = &schemas.VideoGenerationParameters{}
	}
	params := video.Params
	if params.Type != nil && *params.Type != "" || params.UpscaleFactor != nil || params.TargetMegapixels != nil {
		return videoBound{}, unboundableError{reason: "Upscaling and 3D videos are not available."}
	}
	if pricedWithAudio(provider, model) {
		if params.Audio != nil && !*params.Audio {
			return videoBound{}, unboundableError{reason: "Videos without audio from this model are not available yet."}
		}
		params.Audio = schemas.Ptr(true)
	}
	b := videoBound{seconds: options.durations[0], size: options.sizes[0]}
	if params.Seconds != nil && strings.TrimSpace(*params.Seconds) != "" {
		seconds, err := strconv.Atoi(strings.TrimSpace(*params.Seconds))
		if err != nil || !slices.Contains(options.durations, seconds) {
			return videoBound{}, unboundableError{reason: refusal(fmt.Sprintf("seconds must be one of %s for this model.", joinInts(options.durations)))}
		}
		b.seconds = seconds
	}
	if size := strings.TrimSpace(params.Size); size != "" {
		if !slices.Contains(options.sizes, size) {
			return videoBound{}, unboundableError{reason: refusal(fmt.Sprintf("size must be one of %s for this model.", strings.Join(options.sizes, ", ")))}
		}
		b.size = size
	}
	// what is sent is what is held
	seconds := strconv.Itoa(b.seconds)
	params.Seconds, params.Size = &seconds, b.size
	return b, nil
}

func joinInts(values []int) string {
	parts := make([]string, len(values))
	for i, value := range values {
		parts[i] = strconv.Itoa(value)
	}
	return strings.Join(parts, ", ")
}

// estimateVideo is what the video will cost, in micro-SAR at rateE6, rounded up: priced by the
// engine's video function, the one its accounting charges by, at the seconds and size held.
func (p *Plugin) estimateVideo(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b videoBound) (int64, error) {
	provider, model, _ := req.GetRequestFields()
	entry := p.pricer.GetPricingEntryForModel(model, provider)
	if entry == nil {
		return 0, fmt.Errorf("no price for %s/%s", provider, model)
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	seconds := b.seconds
	details := p.pricer.CalculateVideoCostDetails(modelcatalog.VideoPricingDimensions{
		Model: model, RequestType: req.RequestType, Seconds: &seconds, Size: b.size, OutputCount: 1,
	}, provider, scopes)
	if !details.Priced || details.Cost <= 0 {
		return 0, unboundableError{reason: "This model has no video price: its videos are not available."}
	}
	worst := details.Cost
	// a model that bills its video by tokens also bills the prompt and its thinking, as text
	// (Gemini Omni): held for the prompt as measured and the most output the model can make
	if entry.OutputCostPerVideoToken != nil {
		prompt := 0
		if video := req.VideoGenerationRequest; video.Input != nil {
			prompt = (len(video.Input.Prompt) + p.inputBytesPerToken - 1) / p.inputBytesPerToken
		}
		worst += p.pricer.CalculateCostForUsage(&schemas.BifrostLLMUsage{
			PromptTokens: prompt, CompletionTokens: p.pricer.GetMaxOutputTokens(model, provider),
		}, provider, model, schemas.ChatCompletionRequest, scopes)
	}
	return ceilMicroSAR(worst, rateE6)
}

// videoHoldTTL is how long a video's hold lasts.
func videoHoldTTL(offered *offeredModels) time.Duration {
	return time.Duration(max(offered.videoHoldHours, 1)) * time.Hour
}
