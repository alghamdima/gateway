package credits

import (
	"encoding/json"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// imagePartRequest is the test model's chat request carrying one image by URL at a detail level.
func imagePartRequest(model string, detail *string) *schemas.BifrostRequest {
	text := "what is in this picture?"
	req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
	req.ChatRequest.Model = model
	req.ChatRequest.Input = []schemas.ChatMessage{{Role: schemas.ChatMessageRoleUser, Content: &schemas.ChatMessageContent{ContentBlocks: []schemas.ChatContentBlock{
		{Type: schemas.ChatContentBlockTypeText, Text: &text},
		{Type: schemas.ChatContentBlockTypeImage, ImageURLStruct: &schemas.ChatInputImage{URL: "https://example.com/a.png", Detail: detail}},
	}}}}
	return req
}

// An image is held for the most its model can bill for one: gpt-4o-mini bills 2,833 tokens and
// 5,667 for each of up to 8 tiles, 48,169, where 2,000 were held for any image on any model.
func TestPreLLMHook_AnImageIsHeldForTheMostItsModelBills(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), imagePartRequest("gpt-4o-mini", nil)); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// the body's bytes are 80 tokens at 3 bytes a token; 100 output tokens at 2 micro-USD
	if want := int64(80 + 48169 + 200); len(ledger.reserved) != 1 || ledger.reserved[0] != want {
		t.Fatalf("held %v micro-USD, want %d", ledger.reserved, want)
	}
}

// The most one image costs, by model and by the detail the request asks for, from each provider's
// own documentation (bounds.go names the pages).
func TestImageTokens_AreEachProvidersDocumentedMost(t *testing.T) {
	for _, tc := range []struct {
		model, detail string
		want          int
	}{
		// OpenAI, patch-based: 32px patches times the model's multiplier, one token for rounding
		{"gpt-6-astra", "low", 309}, {"gpt-6-astra", "high", 3001}, {"gpt-6-astra", "", 36001}, {"gpt-6-astra", "original", 36001},
		{"gpt-5.6-terra", "auto", 36001},
		{"gpt-5.5", "low", 309}, {"gpt-5.5", "high", 3001}, {"gpt-5.5-2026-04-23", "auto", 12001},
		{"gpt-5.4", "low", 7374}, {"gpt-5.4-mini", "high", 3001}, {"gpt-5.4-nano-2026-03-17", "auto", 3001}, {"gpt-5.4", "original", 12001}, {"gpt-5.4", "", 3001},
		{"gpt-5.2", "low", 7374}, {"gpt-5.2", "", 7374},
		{"gpt-4.1-mini", "high", 9955},
		// OpenAI, tile-based: the base tokens, and 8 tiles at most at high detail
		{"gpt-5.1", "low", 70}, {"gpt-5.1", "", 1190},
		{"gpt-4o", "low", 85}, {"gpt-4o-2024-08-06", "high", 1445}, {"gpt-4.1", "auto", 1445},
		{"gpt-4o-mini", "low", 2833}, {"gpt-4o-mini", "", 48169},
		// a detail level the page does not name is held as the dearest
		{"gpt-5.4", "ultra", 12001},
		// Anthropic: 4,784 visual tokens after its own downscaling, whatever the request says
		{"claude-opus-5-5", "", 4784}, {"claude-fable-5-2", "low", 4784}, {"claude-opus-4-6", "", 4784},
		// Gemini 3 and 4: 2,240 at the highest media resolution
		{"gemini-4-neon", "", 2240}, {"gemini-3.8-flash", "high", 2240},
	} {
		if got := imageTokens("", tc.model, tc.detail); got != tc.want {
			t.Errorf("%s at detail %q: %d tokens, want %d", tc.model, tc.detail, got, tc.want)
		}
	}
}

// A model its provider's page does not size takes the largest figure the page documents for the
// provider's current models; a model of any other family, what every image was held for before.
func TestImageTokens_AModelWithoutAFigureTakesItsFamilysLargest(t *testing.T) {
	for _, tc := range []struct {
		model, detail string
		want          int
	}{
		// OpenAI: the gpt-6-astra and gpt-5.6 row
		{"gpt-6.2-astra", "", 36001}, {"gpt-6.1-terra", "auto", 36001}, {"gpt-6.2-sol", "original", 36001},
		{"gpt-5.4-pro", "low", 309}, {"gpt-5.1-codex", "high", 3001}, {"gpt-5", "", 36001}, {"gpt-4.1-nano", "", 36001},
		{"o4-mini", "", 36001}, {"o3-2025-04-16", "high", 3001}, {"chatgpt-image-latest", "", 36001},
		// Gemini before 3 and the aliases: 2,240
		{"gemini-2.5-flash-lite", "", 2240}, {"gemini-flash-latest", "low", 2240}, {"gemini-pro-latest", "", 2240},
		// any other family: 2,000, as before
		{"glm-5.3", "", 2000}, {"kimi-k3.1-pro", "high", 2000}, {"deepseek-v4-flash-0731", "low", 2000}, {"", "", 2000},
	} {
		if got := imageTokens("", tc.model, tc.detail); got != tc.want {
			t.Errorf("%s at detail %q: %d tokens, want %d", tc.model, tc.detail, got, tc.want)
		}
	}
}

// No image is refused for lack of a figure: a chat and a Responses request carrying one are held,
// exactly, for a model of every family the catalog publishes.
func TestPreLLMHook_NoImageIsRefusedOnAnyModelFamily(t *testing.T) {
	text := "what is in this picture?"
	for model, tc := range map[string]struct {
		provider schemas.ModelProvider
		image    int64
	}{
		"gpt-6-astra": {schemas.OpenAI, 36001}, "gpt-5.5": {schemas.OpenAI, 12001}, "gpt-6.2-astra": {schemas.OpenAI, 36001},
		"gpt-5.4-pro": {schemas.OpenAI, 36001}, "o3": {schemas.OpenAI, 36001}, "chat-latest": {schemas.OpenAI, 36001},
		// a figure under 2,000 is held at 2,000, as before the figures (gpt-4o: 1,445)
		"gpt-4o":           {schemas.OpenAI, 2000},
		"claude-fable-5-2": {schemas.Anthropic, 4784}, "claude-opus-4-6": {schemas.Anthropic, 4784},
		"gemini-4-neon": {schemas.Gemini, 2240}, "gemini-2.5-flash-lite": {schemas.Gemini, 2240}, "gemini-flash-latest": {schemas.Gemini, 2240},
		"glm-5.3": {"kimchi", 2000}, "gemma-4-31b": {"kimchi", 2000},
	} {
		provider, image := tc.provider, tc.image
		chat := imagePartRequest(model, nil)
		chat.ChatRequest.Provider = provider
		responses := &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: provider, Model: model,
			Input: []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentBlocks: []schemas.ResponsesMessageContentBlock{
				{Type: schemas.ResponsesInputMessageContentBlockTypeText, Text: &text},
				{Type: schemas.ResponsesInputMessageContentBlockTypeImage, ResponsesInputMessageContentBlockImage: &schemas.ResponsesInputMessageContentBlockImage{ImageURL: schemas.Ptr("https://example.com/a.png")}},
			}}}},
			Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(100)},
		}}
		for kind, req := range map[string]*schemas.BifrostRequest{"chat": chat, "responses": responses} {
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := testPlugin(ledger, testPricer())
			offered := newOfferedModels([][2]string{{string(provider), model}})
			plugin.offers = staticOffers{offered}
			plugin.offered.Store(&offered)
			body := any(req.ChatRequest)
			if req.ResponsesRequest != nil {
				body = req.ResponsesRequest
			}
			encoded, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
				t.Fatalf("%s to %s: PreLLMHook: sc=%+v err=%v", kind, model, sc, err)
			}
			// the body at 3 bytes a token, the image, and 100 output tokens at 2 micro-USD (the hold
			// rounds up, so a float a hair over the exact amount holds one more micro-unit)
			tokens := (len(encoded)+2)/3 + int(image)
			want, err := plugin.estimate(testContext(testOrg), req, atParity, tokens, 100, 0, nil)
			if exact := int64(tokens + 200); err != nil || want < exact || want > exact+1 {
				t.Fatalf("%s to %s: the hold of %d input tokens: %d (err %v), want %d", kind, model, tokens, want, err, exact)
			}
			if len(ledger.reserved) != 1 || ledger.reserved[0] != want {
				t.Errorf("%s to %s: held %v micro-USD, want %d", kind, model, ledger.reserved, want)
			}
		}
	}
}

// What the request says lowers the hold where the provider's bound depends on it.
func TestPreLLMHook_AnImagesDetailLowersItsHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), imagePartRequest("gpt-4o-mini", schemas.Ptr("low"))); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// the body's bytes, with the detail it names, are 85 tokens (and the float a hair over, rounded up)
	if want := int64(85 + 2833 + 200 + 1); len(ledger.reserved) != 1 || ledger.reserved[0] != want {
		t.Fatalf("held %v micro-USD, want %d", ledger.reserved, want)
	}
}

// The family decides what a model the pages do not size is held for: its name, read without its
// case and without a fine-tune's prefix and suffix, or the provider serving it.
func TestImageTokens_TheFamilyIsTheNamesOrTheProviders(t *testing.T) {
	for _, tc := range []struct {
		provider schemas.ModelProvider
		model    string
		want     int
	}{
		{schemas.OpenAI, "ft:gpt-4.1-nano-2025-04-14", 36001}, {"", "ft:gpt-4o-2024-08-06:acme::abc123", 1445},
		{schemas.OpenAI, "chat-latest", 36001}, {schemas.OpenAI, "computer-use-preview", 36001},
		{schemas.Gemini, "nano-banana-pro-preview", 2240}, {schemas.Gemini, "genie-4", 2240},
		{"bedrock", "anthropic.claude-sonnet-5-5", 4784}, {"kimchi", "claude-opus-5-5", 4784}, {schemas.Anthropic, "sonnet-latest", 4784},
		{schemas.OpenAI, "GPT-6.2-Astra", 36001}, {"", "GPT-4o-Mini", 48169}, {"kimchi", "gpt-6.2-astra", 36001},
		// neither the name nor the provider says: 2,000
		{"kimchi", "chat-latest", 2000}, {"kimchi", "genie-4", 2000},
	} {
		if got := imageTokens(tc.provider, tc.model, ""); got != tc.want {
			t.Errorf("%s served by %q: %d tokens, want %d", tc.model, tc.provider, got, tc.want)
		}
	}
}
