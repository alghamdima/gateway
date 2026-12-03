package credits

import (
	"strings"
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
		if got, ok := imageTokens(tc.model, tc.detail); !ok || got != tc.want {
			t.Errorf("%s at detail %q: %d tokens (known: %v), want %d", tc.model, tc.detail, got, ok, tc.want)
		}
	}
	// no documented most: a model the pages do not list, a variant that may differ, Gemini before 3
	for _, model := range []string{"gpt-6.1-terra", "gpt-5.4-pro", "gpt-4.1-nano", "o4-mini", "gpt-5", "gemini-2.5-flash-lite", "gemini-flash-latest", "glm-5.3", ""} {
		if got, ok := imageTokens(model, ""); ok {
			t.Errorf("%s: %d tokens, want no documented bound", model, got)
		}
	}
}

// An image on a model whose provider documents no most for one is refused, not guessed; the same
// model without an image is served.
func TestPreLLMHook_RefusesAnImageOnAModelWithNoDocumentedMost(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	offered := newOfferedModels([][2]string{{string(schemas.OpenAI), "gpt-6.1-terra"}})
	plugin.offers = staticOffers{offered}
	plugin.offered.Store(&offered)
	_, sc, err := plugin.PreLLMHook(testContext(testOrg), imagePartRequest("gpt-6.1-terra", nil))
	if err != nil {
		t.Fatal(err)
	}
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest || !strings.Contains(sc.Error.Error.Message, "Images are not available for gpt-6.1-terra") {
		t.Fatalf("refusal: %d %s %q", status, kind, sc.Error.Error.Message)
	}
	if len(ledger.reserved) != 0 {
		t.Fatalf("held %v for a refused request", ledger.reserved)
	}
	// its text is served, held exactly as before: 43 input tokens, 100 output at 2 micro-USD
	plain := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
	plain.ChatRequest.Model = "gpt-6.1-terra"
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), plain); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	if len(ledger.reserved) != 1 || ledger.reserved[0] != 243 {
		t.Fatalf("held %v micro-USD for text alone, want 243", ledger.reserved)
	}
}

// What the request says lowers the hold where the provider's bound depends on it.
func TestPreLLMHook_AnImagesDetailLowersItsHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), imagePartRequest("gpt-4o-mini", schemas.Ptr("low"))); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// the body's bytes, with the detail it names, are 86 tokens
	if want := int64(86 + 2833 + 200); len(ledger.reserved) != 1 || ledger.reserved[0] != want {
		t.Fatalf("held %v micro-USD, want %d", ledger.reserved, want)
	}
}
