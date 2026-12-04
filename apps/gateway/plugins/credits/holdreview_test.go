package credits

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// serving makes the test plugin serve another model of a provider.
func serving(p *Plugin, provider schemas.ModelProvider, model string) *Plugin {
	offered := newOfferedModels([][2]string{{string(provider), model}})
	p.offers = staticOffers{offered}
	p.offered.Store(&offered)
	return p
}

// A hold may be padded, a charge may not: an image is held for the most its model bills for one,
// and an answer without usage is charged for the image as it was before those figures, 2,000
// tokens. One image on gpt-6.2-astra: held 36,001 tokens for it, charged 2,000.
func TestPostLLMHook_AnImagesFigureIsHeldAndNeverCharged(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := serving(testPlugin(ledger, testPricer()), schemas.OpenAI, "gpt-6.2-astra")
	ctx := testContext(testOrg)
	req := imagePartRequest("gpt-6.2-astra", nil)
	if _, sc, err := plugin.PreLLMHook(ctx, req); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// the body's 242 bytes are 81 tokens; 100 output tokens at 2 micro-USD
	if len(ledger.reserved) != 1 || ledger.reserved[0] != 81+36001+200 {
		t.Fatalf("held %v micro-USD, want %d", ledger.reserved, 81+36001+200)
	}
	resp := chatResponse(schemas.ChatCompletionRequest, 0, 0)
	if _, _, err := plugin.PostLLMHook(ctx, resp, nil); err != nil {
		t.Fatal(err)
	}
	if len(ledger.settled) != 1 {
		t.Fatalf("settlements: %+v", ledger.settled)
	}
	if st := ledger.settled[0]; st.Metadata["prompt_tokens"] != 81+2000 || st.Cost != 81+2000 || st.Metadata["usage_counted_by_gateway"] != true {
		t.Errorf("charged %d micro-USD for %v input tokens, want 2081 as before the figures: %+v", st.Cost, st.Metadata["prompt_tokens"], st.Metadata)
	}
}

// A free request's input is measured as it was: an image counts 2,000 tokens against the cap,
// whatever its model is held for.
func TestPreLLMHook_AFreeRequestsImageCountsAsBefore(t *testing.T) {
	for model, want := range map[string]int64{"gpt-6.2-astra": 81 + 2000, "claude-haiku-5-5": 82 + 2000} {
		ledger := &fakeLedger{free: FreeCount{Outcome: FreeAllowed}}
		plugin := testPlugin(ledger, &fakePricer{maxOutput: 1000})
		free := newOfferedModelsWithFree([][2]string{{string(schemas.OpenAI), model}}, [][2]string{{string(schemas.OpenAI), model}})
		plugin.offers = staticOffers{free}
		plugin.offered.Store(&free)
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), imagePartRequest(model, nil)); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", model, sc, err)
		}
		if got := ledger.freeInput.Load(); got != want {
			t.Errorf("%s: %d input tokens counted against the free cap, want %d", model, got, want)
		}
	}
}

// An inline image is a fixed number of tokens, not text: its bytes do not move the hold to a
// dearer price tier, as the same bytes of text do.
func TestPreLLMHook_AnInlineImagesBytesAreNotTextForThePriceTier(t *testing.T) {
	// 1 and 2 micro-USD an input and an output token; 2 and 3 above 272,000 prompt tokens
	tiered := func() *fakePricer {
		return &fakePricer{inputRate: 1e-6, outputRate: 2e-6, tierInputRate: 2e-6, tierOutputRate: 3e-6, maxOutput: 1000}
	}
	text := strings.Repeat("a", 1000)
	image := "data:image/png;base64," + strings.Repeat("A", 300_000)
	withImage := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
	withImage.ChatRequest.Model = "claude-haiku-5-5"
	withImage.ChatRequest.Input = []schemas.ChatMessage{{Role: schemas.ChatMessageRoleUser, Content: &schemas.ChatMessageContent{ContentBlocks: []schemas.ChatContentBlock{
		{Type: schemas.ChatContentBlockTypeText, Text: &text},
		{Type: schemas.ChatContentBlockTypeImage, ImageURLStruct: &schemas.ChatInputImage{URL: image}},
	}}}}
	long := strings.Repeat("a", 300_000)
	textOnly := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
	textOnly.ChatRequest.Model = "claude-haiku-5-5"
	textOnly.ChatRequest.Input[0].Content.ContentStr = &long

	for name, tc := range map[string]struct {
		req  *schemas.BifrostRequest
		want int64
	}{
		// 301,217 bytes are 100,406 tokens as measured, and the image 4,784: under the tier, and
		// its text could be 1,217 tokens at most: the base rates
		"300 KB of image and 1 KB of text": {withImage, 100_406 + 4784 + 200},
		// 300,126 bytes are 100,042 tokens, which could be 300,126: the rates above the tier
		"300 KB of text": {textOnly, 2*100_042 + 300},
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := serving(testPlugin(ledger, tiered()), schemas.OpenAI, "claude-haiku-5-5")
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), tc.req); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		if len(ledger.reserved) != 1 || ledger.reserved[0] != tc.want {
			t.Errorf("%s: held %v micro-USD, want %d", name, ledger.reserved, tc.want)
		}
	}
}

// Every tier a price can carry: a body one byte over the tier is held at the tier's rates, one of
// exactly the tier's bytes at the base rates.
func TestPreLLMHook_EveryPriceTierIsReachedByItsBytes(t *testing.T) {
	for _, tier := range []int{100_000, 128_000, 200_000, 272_000} {
		for _, over := range []bool{false, true} {
			pricer := &fakePricer{inputRate: 1e-6, outputRate: 2e-6, tierTokens: tier, tierInputRate: 2e-6, tierOutputRate: 3e-6, maxOutput: 1000}
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := testPlugin(ledger, pricer)
			req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
			// the body is the text and 121 bytes around it
			bytes := tier
			if over {
				bytes++
			}
			text := strings.Repeat("a", bytes-121)
			req.ChatRequest.Input[0].Content.ContentStr = &text
			if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
				t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
			}
			input := int64((bytes + 2) / 3)
			want := input + 200
			if over {
				want = 2*input + 300
			}
			// the hold rounds up, so a float a hair over the exact amount holds one more micro-unit
			if len(ledger.reserved) != 1 || ledger.reserved[0] < want || ledger.reserved[0] > want+1 {
				t.Errorf("tier %d, over it: %v: held %v micro-USD, want %d", tier, over, ledger.reserved, want)
			}
		}
	}
}

// A plain text request far from any tier is held exactly as on refactor/engine before this work:
// the test request's 124 bytes are 42 input tokens, 100 output tokens at 2 micro-USD, 242.
func TestPreLLMHook_APlainTextRequestIsHeldExactlyAsBefore(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	if len(ledger.reserved) != 1 || ledger.reserved[0] != 242 {
		t.Fatalf("held %v micro-USD, want 242", ledger.reserved)
	}
}

// A batch's request that could reach a dearer price tier is held at that tier's batch rates, as
// the same request sent on its own is at the standard ones.
func TestBatch_ARequestThatCouldReachADearerTierIsHeldAtItsRates(t *testing.T) {
	for name, tc := range map[string]struct {
		bytes int
		want  int64
	}{
		// the request is its text and 121 bytes around it: 33,374 and 93,374 tokens measured, 100 of
		// output; at half the standard rates, 1 and 2 micro-USD, or 2 and 3 above 272,000 tokens
		"cannot reach the tier": {100_000, (33_374 + 200) / 2},
		"could reach the tier":  {280_000, (2*93_374 + 300) / 2},
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := batchPlugin(ledger, 0.5)
		plugin.pricer = &fakePricer{inputRate: 1e-6, outputRate: 2e-6, tierInputRate: 2e-6, tierOutputRate: 3e-6, maxOutput: 1000, batchRatio: 0.5}
		item := chatItem(100)
		item["messages"] = []any{map[string]any{"role": "user", "content": strings.Repeat("a", tc.bytes)}}
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), batchRequest(schemas.BatchEndpointChatCompletions, item)); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		if len(ledger.reserved) != 1 || ledger.reserved[0] != tc.want {
			t.Errorf("%s: held %v micro-USD, want %d", name, ledger.reserved, tc.want)
		}
	}
}
