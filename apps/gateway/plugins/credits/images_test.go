package credits

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// Image generation (C8): the hold is the most the images can cost, the charge is what was made.

var imageModel = [2]string{"openai", "gpt-image-1"}

// imagePlugin serves imageModel, with tokensPerImage as its staff-set most tokens of one image.
func imagePlugin(ledger *fakeLedger, pricer *fakePricer, tokensPerImage int) *Plugin {
	plugin := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, imageModel})
	if tokensPerImage > 0 {
		offered.imageTokens = map[string]imageTokenCeilings{offerKey(imageModel[0], imageModel[1]): {other: tokensPerImage}}
	}
	plugin.offers = staticOffers{offered}
	plugin.offered.Store(&offered)
	return plugin
}

// perImagePricer prices images by quality only, as dall-e's rows do.
func perImagePricer() *fakePricer {
	pricer := testPricer()
	pricer.perImage = map[string]float64{"": 0.04, "low": 0.01, "high": 0.2}
	return pricer
}

func imageRequest(params *schemas.ImageGenerationParameters) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{RequestType: schemas.ImageGenerationRequest, ImageGenerationRequest: &schemas.BifrostImageGenerationRequest{
		Provider: schemas.OpenAI, Model: imageModel[1], Input: &schemas.ImageGenerationInput{Prompt: "a cat on a roof"}, Params: params,
	}}
}

func imageResponse(images int, quality string, usage *schemas.ImageUsage) *schemas.BifrostResponse {
	data := make([]schemas.ImageData, images)
	for i := range data {
		data[i] = schemas.ImageData{B64JSON: "aGVsbG8=", Index: i}
	}
	return &schemas.BifrostResponse{ImageGenerationResponse: &schemas.BifrostImageGenerationResponse{
		Data: data, Usage: usage,
		ImageGenerationResponseParameters: &schemas.ImageGenerationResponseParameters{Size: "1024x1024", Quality: quality},
		ExtraFields: schemas.BifrostResponseExtraFields{
			RequestType: schemas.ImageGenerationRequest, Provider: schemas.OpenAI, OriginalModelRequested: imageModel[1],
		},
	}}
}

func TestImages_TheHoldIsTheImagesAskedForAtTheQualityAskedFor(t *testing.T) {
	for _, tc := range []struct {
		name    string
		params  *schemas.ImageGenerationParameters
		minimum int64 // micro-USD at parity, before the prompt
		maximum int64
	}{
		{"one image, no quality: the dearest quality", nil, 200_000, 201_000},
		{"two low images", &schemas.ImageGenerationParameters{N: schemas.Ptr(2), Quality: schemas.Ptr("low")}, 20_000, 21_000},
		{"three images at auto: the dearest quality", &schemas.ImageGenerationParameters{N: schemas.Ptr(3), Quality: schemas.Ptr("auto")}, 600_000, 601_000},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := imagePlugin(ledger, perImagePricer(), 0)
			_, sc, err := plugin.PreLLMHook(testContext(testOrg), imageRequest(tc.params))
			if err != nil || sc != nil {
				t.Fatalf("refused: %+v %v", sc, err)
			}
			if got := ledger.reserved[0]; got < tc.minimum || got > tc.maximum {
				t.Fatalf("held %d, want %d to %d", got, tc.minimum, tc.maximum)
			}
		})
	}
}

func TestImages_ARequestTheHoldCannotBoundIsRefused(t *testing.T) {
	for _, tc := range []struct {
		name   string
		params *schemas.ImageGenerationParameters
	}{
		{"more images than the API allows", &schemas.ImageGenerationParameters{N: schemas.Ptr(11)}},
		{"no images", &schemas.ImageGenerationParameters{N: schemas.Ptr(0)}},
		{"a URL to the provider's storage", &schemas.ImageGenerationParameters{ResponseFormat: schemas.Ptr("url")}},
		{"partial images", &schemas.ImageGenerationParameters{PartialImages: schemas.Ptr(2)}},
		{"another operation", &schemas.ImageGenerationParameters{Type: schemas.Ptr("vectorize")}},
		{"extra provider parameters", &schemas.ImageGenerationParameters{ExtraParams: map[string]any{"steps": 50}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := imagePlugin(ledger, perImagePricer(), 0)
			_, sc, _ := plugin.PreLLMHook(testContext(testOrg), imageRequest(tc.params))
			if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
				t.Fatalf("refusal %d %s", status, kind)
			}
			if len(ledger.reserved) != 0 {
				t.Fatal("a refused request took a hold")
			}
		})
	}
}

// A model priced by the tokens the provider reports is bounded only by the staff-set most tokens
// of one image: without it, its images are refused.
func TestImages_AModelPricedByTokensNeedsTheMostTokensOfAnImage(t *testing.T) {
	pricer := perImagePricer()
	pricer.imageTokenRate = 4e-5

	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := imagePlugin(ledger, pricer, 0).PreLLMHook(testContext(testOrg), imageRequest(nil))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
		t.Fatalf("refusal %d %s", status, kind)
	}

	ledger = &fakeLedger{balance: 10 * usd}
	plugin := imagePlugin(ledger, pricer, 6000)
	ctx := testContext(testOrg)
	_, sc, _ = plugin.PreLLMHook(ctx, imageRequest(&schemas.ImageGenerationParameters{N: schemas.Ptr(2)}))
	if sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	// 2 x 6,000 tokens x 0.00004 = 0.48 USD, above the 0.4 two images cost per image, and the
	// most text the model can write beside them (testPricer: 1,000 tokens x 0.000002 = 0.002 USD)
	if got := ledger.reserved[0]; got < 482_000 || got > 483_000 {
		t.Fatalf("held %d", got)
	}
	// a model whose most output the price list does not know (OpenAI's image models) holds its images only
	silent := perImagePricer()
	silent.imageTokenRate, silent.maxOutput = 4e-5, 0
	imagesOnly := &fakeLedger{balance: 10 * usd}
	if _, sc, _ := imagePlugin(imagesOnly, silent, 6000).PreLLMHook(testContext(testOrg), imageRequest(&schemas.ImageGenerationParameters{N: schemas.Ptr(2)})); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if got := imagesOnly.reserved[0]; got < 480_000 || got > 481_000 {
		t.Fatalf("held %d without a known most output", got)
	}

	// the provider reports its tokens: charged by them
	usage := &schemas.ImageUsage{InputTokens: 10, OutputTokens: 8000}
	if _, _, err := plugin.PostLLMHook(ctx, imageResponse(2, "high", usage), nil); err != nil {
		t.Fatal(err)
	}
	st := ledger.settled[0]
	if st.Cost != 320_010 || st.Metadata["images"] != 2 || st.Metadata["image_quality"] != "high" || st.Metadata["usage_counted_by_gateway"] != nil {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// An image answer without usage, from a model priced by tokens, is charged for the most tokens of
// each image delivered; from a model priced per image, for the images delivered.
func TestImages_AnAnswerWithoutUsageIsNeverFree(t *testing.T) {
	// priced only by tokens, as gpt-image-2's row is
	pricer := testPricer()
	pricer.imageTokenRate = 4e-5
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := imagePlugin(ledger, pricer, 5000)
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, imageRequest(&schemas.ImageGenerationParameters{N: schemas.Ptr(2)}))
	resp := imageResponse(1, "high", nil)
	if _, _, err := plugin.PostLLMHook(ctx, resp, nil); err != nil {
		t.Fatal(err)
	}
	st := ledger.settled[0]
	// one image delivered of two asked for: 5,000 x 0.00004 = 0.2 USD, and the prompt
	if st.Cost < 200_000 || st.Cost > 201_000 || st.Metadata["usage_counted_by_gateway"] != true || st.Metadata["usage_tokenizer"] != "staff_ceiling" {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
	if u := resp.ImageGenerationResponse.Usage; u == nil || u.OutputTokens != 5000 {
		t.Fatalf("usage on the answer: %+v", u)
	}

	ledger = &fakeLedger{balance: 10 * usd}
	plugin = imagePlugin(ledger, perImagePricer(), 0)
	ctx = testContext(testOrg)
	plugin.PreLLMHook(ctx, imageRequest(&schemas.ImageGenerationParameters{N: schemas.Ptr(2), Quality: schemas.Ptr("low")}))
	if _, _, err := plugin.PostLLMHook(ctx, imageResponse(2, "low", nil), nil); err != nil {
		t.Fatal(err)
	}
	// per image: 2 x 0.01, nothing counted by the gateway, and no text tokens counted either
	if st := ledger.settled[0]; st.Cost != 20_000 || st.Metadata["usage_counted_by_gateway"] != nil {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// The image streams and variations stay refused until they are opened.
func TestImages_OtherImageTypesStayRefused(t *testing.T) {
	for _, requestType := range []schemas.RequestType{schemas.ImageGenerationStreamRequest, schemas.ImageEditStreamRequest, schemas.ImageVariationRequest} {
		if classify(requestType) != classUnsupported {
			t.Errorf("%s is served", requestType)
		}
	}
}

// A hold the balance cannot cover tells the customer what lowers an image request's cost.
func TestImages_ARefusedHoldSpeaksOfImages(t *testing.T) {
	ledger := &fakeLedger{balance: 100}
	_, sc, _ := imagePlugin(ledger, perImagePricer(), 0).PreLLMHook(testContext(testOrg), imageRequest(nil))
	if status, _ := refusalOf(t, sc); status != 402 {
		t.Fatalf("status %d", status)
	}
	if message, hint := sc.Error.Error.Message, sc.Error.Error.Refusal.RemedyHint; strings.Contains(message+hint, "max_tokens") || !strings.Contains(message, "fewer images") {
		t.Fatalf("message %q, hint %q", message, hint)
	}
}

// A request that leaves n out is sent for one image, as it is held for one: some providers make
// several by default (Imagen's sampleCount is 4).
func TestImages_ARequestWithoutNAsksForOneImage(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	req := imageRequest(nil)
	if _, sc, _ := imagePlugin(ledger, perImagePricer(), 0).PreLLMHook(testContext(testOrg), req); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if n := req.ImageGenerationRequest.Params.N; n == nil || *n != 1 {
		t.Fatalf("n sent: %v", n)
	}
}

// Images delivered with their prompt reported but not their output tokens, from a model priced
// only by tokens, are charged for the most tokens of each, not for the prompt alone.
func TestImages_ImagesWithoutTheirOutputTokensAreNotFree(t *testing.T) {
	pricer := testPricer()
	pricer.imageTokenRate = 4e-5
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := imagePlugin(ledger, pricer, 5000)
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, imageRequest(nil))
	if _, _, err := plugin.PostLLMHook(ctx, imageResponse(1, "high", &schemas.ImageUsage{InputTokens: 10, TotalTokens: 10}), nil); err != nil {
		t.Fatal(err)
	}
	// 10 x 0.000001 + 5,000 x 0.00004
	if st := ledger.settled[0]; st.Cost != 200_010 || st.Metadata["usage_counted_by_gateway"] != true {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// A low or medium quality request is held at the staff's figure for that quality; any other at the
// figure for any quality, which is also what a missing low or medium figure falls back to.
func TestImages_TheMostTokensFollowTheQualityAsked(t *testing.T) {
	offered := newOfferedModels(nil)
	offered.imageTokens = map[string]imageTokenCeilings{"openai/gpt-image-2": {low: 2500, medium: 5000, other: 20000}, "openai/only-other": {other: 20000}, "openai/no-other": {low: 2500}}
	for _, tc := range []struct {
		model, quality string
		expected       int
	}{
		{"gpt-image-2", "low", 2500}, {"gpt-image-2", "medium", 5000}, {"gpt-image-2", "high", 20000},
		{"gpt-image-2", "", 20000}, {"gpt-image-2", "max", 20000},
		{"only-other", "low", 20000}, {"no-other", "low", 0},
	} {
		if got := offered.imageTokensPerImage("openai", tc.model, tc.quality); got != tc.expected {
			t.Errorf("%s at %q: %d, want %d", tc.model, tc.quality, got, tc.expected)
		}
	}
}

func editRequest(images int, params *schemas.ImageEditParameters) *schemas.BifrostRequest {
	inputs := make([]schemas.ImageInput, images)
	for i := range inputs {
		inputs[i] = schemas.ImageInput{Image: []byte("a fairly large image, as bytes that are not tokens")}
	}
	return &schemas.BifrostRequest{RequestType: schemas.ImageEditRequest, ImageEditRequest: &schemas.BifrostImageEditRequest{
		Provider: schemas.OpenAI, Model: imageModel[1], Input: &schemas.ImageEditInput{Images: inputs, Prompt: "make it blue"}, Params: params,
	}}
}

// An edit is held for its images and its reference images; the reference images' bytes are not
// counted as prompt tokens.
func TestImages_AnEditIsHeldForItsReferenceImages(t *testing.T) {
	pricer := perImagePricer()
	pricer.perInputImage = 0.01
	ledger := &fakeLedger{balance: 10 * usd}
	if _, sc, _ := imagePlugin(ledger, pricer, 0).PreLLMHook(testContext(testOrg), editRequest(3, &schemas.ImageEditParameters{Quality: schemas.Ptr("low")})); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	// one low image at 0.01 and three reference images at 0.01, and the prompt
	if got := ledger.reserved[0]; got < 40_000 || got > 40_200 {
		t.Fatalf("held %d", got)
	}
}

// Reference images priced by tokens need the staff's figure for one of them.
func TestImages_ReferenceImagesPricedByTokensNeedTheStaffFigure(t *testing.T) {
	pricer := perImagePricer()
	pricer.imageInputTokenRate = 1e-5
	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := imagePlugin(ledger, pricer, 0).PreLLMHook(testContext(testOrg), editRequest(2, nil))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
		t.Fatalf("refusal %d %s", status, kind)
	}

	plugin := imagePlugin(ledger, pricer, 0)
	offered := plugin.offered.Load()
	offered.imageTokens = map[string]imageTokenCeilings{offerKey(imageModel[0], imageModel[1]): {input: 1000}}
	if _, sc, _ := plugin.PreLLMHook(testContext(testOrg), editRequest(2, nil)); sc != nil {
		t.Fatalf("refused with the figure: %+v", sc)
	}
	// the dearest quality (0.2) and two reference images of 1,000 tokens at 0.00001
	if got := ledger.reserved[0]; got < 220_000 || got > 220_300 {
		t.Fatalf("held %d", got)
	}
}

// Reference images on a generation are made an edit by the image route; reaching the plugin as a
// generation, they would be dropped by a provider that reads them only on its edit route.
func TestImages_ReferenceImagesOnAGenerationAreRefused(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := imagePlugin(ledger, perImagePricer(), 0).PreLLMHook(testContext(testOrg), imageRequest(&schemas.ImageGenerationParameters{InputImages: []string{"data:image/png;base64,aGVsbG8="}}))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest || !strings.Contains(sc.Error.Error.Message, "input_references") {
		t.Fatalf("refusal %d %s %s", status, kind, sc.Error.Error.Message)
	}
}
