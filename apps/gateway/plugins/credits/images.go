package credits

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Image generation (C8, ADR 0009): the hold is the most the request can cost, priced by the
// engine with the rates the answer is charged at (modelcatalog's CalculateImageCostForUsage). A
// row may price an image by its size and quality, by its pixels, or by the tokens the provider
// reports; whichever the answer is charged by, the hold covers it:
//   - the number of images asked for, at most maxImagesPerRequest;
//   - the size and quality asked for, or, when the request leaves them open, the dearest of every
//     size and quality the rates know;
//   - for a row that prices image tokens, the staff-set most tokens one image can be
//     (catalog_model_endpoint.image_output_tokens_max) for each image: without it the model's
//     images are refused, since nothing else bounds them.

// maxImagesPerRequest is the images API's own limit on n (OpenAI's, 1 to 10).
const maxImagesPerRequest = 10

// imageCandidateSizes covers every size threshold the engine's image rates have, the largest
// last: a request that names no size is held at the dearest of them.
var imageCandidateSizes = []string{
	"256x256", "512x512", "1024x1024", "1024x1536", "1536x1024", "1792x1024", "1024x1792",
	"2048x2048", "4096x4096", "8192x8192",
}

// imageCandidateQualities are the qualities the engine's image rates distinguish; "" and "auto"
// fall to the size or flat rate.
var imageCandidateQualities = []string{"", "auto", "low", "medium", "high", "standard", "hd"}

// imageNamedQualities are the qualities the engine keeps from the request when the provider's
// answer does not say (BifrostImageGenerationResponse.BackfillParams): held as asked.
var imageNamedQualities = map[string]bool{"low": true, "medium": true, "high": true}

// imageBound is what one image request can use.
type imageBound struct {
	images int
	// promptTokens is the request measured as the estimate measures text
	promptTokens int
	// tokensPerImage is the staff-set most output tokens of one image at the quality asked; 0 when
	// not set
	tokensPerImage int
	size, quality  string
}

// outputTokens is what the rate limit reserves for the images.
func (b imageBound) outputTokens() int {
	return b.images * b.tokensPerImage
}

// imageBoundOf reads an image request: how many images, at what size and quality, and the
// measured prompt. A request the estimate cannot hold for is refused here, as text requests are
// in shapeOf.
func (p *Plugin) imageBoundOf(req *schemas.BifrostRequest, offered *offeredModels) (imageBound, error) {
	image := req.ImageGenerationRequest
	if image == nil || image.Input == nil {
		return imageBound{}, fmt.Errorf("image request carries no prompt")
	}
	b := imageBound{images: 1}
	// a request that leaves n out gets one image: some providers make more by default (Imagen's
	// sampleCount is 4), which the hold would not cover
	if image.Params == nil {
		image.Params = &schemas.ImageGenerationParameters{}
	}
	if image.Params.N == nil {
		image.Params.N = schemas.Ptr(1)
	}
	if params := image.Params; params != nil {
		if params.N != nil {
			if *params.N < 1 || *params.N > maxImagesPerRequest {
				return imageBound{}, unboundableError{reason: refusal(fmt.Sprintf("n must be between 1 and %d.", maxImagesPerRequest))}
			}
			b.images = *params.N
		}
		// a returned URL is the provider's own storage; images come back inline, as OpenRouter's do
		// when it cannot store them
		if params.ResponseFormat != nil && *params.ResponseFormat != "" && *params.ResponseFormat != "b64_json" {
			return imageBound{}, unboundableError{reason: "Images are returned as base64 (b64_json); response_format url is not available."}
		}
		if params.PartialImages != nil && *params.PartialImages > 0 {
			return imageBound{}, unboundableError{reason: "Partial images are not available."}
		}
		// an operation selector runs another priced operation than generation
		if params.Type != nil && *params.Type != "" {
			return imageBound{}, unboundableError{reason: "Image operations other than generation are not available."}
		}
		if params.Size != nil {
			b.size = strings.ToLower(*params.Size)
		}
		if params.Quality != nil {
			b.quality = strings.ToLower(*params.Quality)
		}
		// reference images make it image-to-image, priced and bounded as an edit: not open yet
		if len(params.InputImages) > 0 {
			return imageBound{}, unboundableError{reason: "Reference images (input_images) are not available yet."}
		}
	}
	promptTokens, _, err := p.measureInput(image)
	if err != nil {
		return imageBound{}, err
	}
	b.promptTokens = promptTokens
	provider, model, _ := req.GetRequestFields()
	b.tokensPerImage = offered.imageTokensPerImage(provider, model, b.quality)
	return b, nil
}

// explicitSize reports whether size names exact pixels the rates can tier on.
func explicitSize(size string) bool {
	w, h, ok := strings.Cut(size, "x")
	if !ok {
		return false
	}
	width, errW := strconv.Atoi(w)
	height, errH := strconv.Atoi(h)
	return errW == nil && errH == nil && width > 0 && height > 0
}

// estimateImage is the most an image request can cost, in micro-SAR at rateE6, rounded up, and
// whether the model's row prices image output by tokens.
func (p *Plugin) estimateImage(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b imageBound) (int64, bool, error) {
	provider, model, _ := req.GetRequestFields()
	if p.pricer.GetPricingEntryForModel(model, provider) == nil {
		return 0, false, fmt.Errorf("no price for %s/%s", provider, model)
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	price := func(usage schemas.ImageUsage, size, quality string) float64 {
		return p.pricer.CalculateImageCostForUsage(&usage, size, quality, provider, model, scopes)
	}

	// a row priced per image charges the same whatever tokens are reported; a row priced by tokens
	// (its image token rate, or its text rate where it has none) charges more for more of them
	tokenPriced := price(schemas.ImageUsage{OutputTokens: 2000}, "", "") > price(schemas.ImageUsage{OutputTokens: 1000}, "", "")
	if tokenPriced && b.tokensPerImage == 0 {
		return 0, true, unboundableError{reason: "Images from this model cannot be priced before they are made yet."}
	}

	input := schemas.ImageTokenDetails{TextTokens: b.promptTokens}
	// charged per image or per pixel: the dearest size and quality the request leaves open
	sizes := imageCandidateSizes
	if explicitSize(b.size) {
		sizes = []string{b.size}
	}
	qualities := imageCandidateQualities
	if imageNamedQualities[b.quality] {
		qualities = []string{b.quality}
	}
	var worst float64
	for _, size := range sizes {
		for _, quality := range qualities {
			worst = max(worst, price(schemas.ImageUsage{
				InputTokens: b.promptTokens, InputTokensDetails: &input,
				OutputTokensDetails: &schemas.ImageTokenDetails{NImages: b.images},
			}, size, quality))
		}
	}
	// charged by the tokens reported, whatever the size: the staff-set most of each image, every
	// one priced as an image token and as text, whichever is dearer
	if tokenPriced {
		output := b.images * b.tokensPerImage
		for _, details := range []schemas.ImageTokenDetails{{NImages: b.images, ImageTokens: output}, {NImages: b.images, TextTokens: output}} {
			worst = max(worst, price(schemas.ImageUsage{
				InputTokens: b.promptTokens, InputTokensDetails: &input,
				OutputTokens: output, OutputTokensDetails: &details,
			}, "", ""))
		}
	}
	if worst <= 0 {
		// an image is never the platform's to give away: no free images
		return 0, tokenPriced, fmt.Errorf("no image price for %s/%s", provider, model)
	}
	amount, err := ceilMicroSAR(worst, rateE6)
	return amount, tokenPriced, err
}

// imageOutputUnreported reports whether an image answer delivered images without reporting the
// output tokens they took (no usage, or only its input): on a row priced only by tokens they would
// cost nothing, so they are charged for the staff-set most tokens of each (countImageUsage).
func imageOutputUnreported(resp *schemas.BifrostResponse) bool {
	if resp == nil || resp.ImageGenerationResponse == nil || len(resp.ImageGenerationResponse.Data) == 0 {
		return false
	}
	u := resp.ImageGenerationResponse.Usage
	return u == nil || u.OutputTokens <= 0
}

// countImageUsage puts on an image answer the output tokens it is charged by: the staff-set most
// tokens for each image delivered, and its prompt as reported, or as measured when it was not.
func countImageUsage(resp *schemas.BifrostResponse, held *hold) {
	images := len(resp.ImageGenerationResponse.Data)
	input := held.inputTokens
	if u := resp.ImageGenerationResponse.Usage; u != nil && u.InputTokens > 0 {
		input = u.InputTokens
	}
	resp.ImageGenerationResponse.Usage = &schemas.ImageUsage{
		InputTokens:         input,
		OutputTokens:        images * held.imageTokensPerImage,
		TotalTokens:         input + images*held.imageTokensPerImage,
		OutputTokensDetails: &schemas.ImageTokenDetails{NImages: images, ImageTokens: images * held.imageTokensPerImage},
	}
}

// imagesPriceNothing reports whether the images an answer delivered cost nothing by themselves, at
// their size and quality: a row priced only by tokens, when the tokens are not reported.
func (p *Plugin) imagesPriceNothing(resp *schemas.BifrostResponse, provider schemas.ModelProvider, model string, scopes *modelcatalog.PricingLookupScopes) bool {
	image := resp.ImageGenerationResponse
	size, quality := "", ""
	if params := image.ImageGenerationResponseParameters; params != nil {
		size, quality = params.Size, params.Quality
	}
	usage := schemas.ImageUsage{OutputTokensDetails: &schemas.ImageTokenDetails{NImages: len(image.Data)}}
	return p.pricer.CalculateImageCostForUsage(&usage, size, quality, provider, model, scopes) == 0
}
