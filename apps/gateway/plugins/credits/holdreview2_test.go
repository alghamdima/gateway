package credits

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/core/toolsearch"
)

// Only a real inline image is taken out of the text that decides the price tier: text dressed as
// an image inside a tool's schema is text the provider reads, and moves the hold to the dearer
// tier as any text does.
func TestPreLLMHook_TextDressedAsAnImageInAToolStillReachesThePriceTier(t *testing.T) {
	text := strings.Repeat("a", 600_000)
	for name, property := range map[string]any{
		"a property typed as an image": map[string]any{"type": "image", "data": text},
		"under default":                map[string]any{"type": "string", "default": map[string]any{"type": "image", "data": text}},
	} {
		raw, err := json.Marshal(map[string]any{"type": "object", "properties": map[string]any{"picture": property}})
		if err != nil {
			t.Fatal(err)
		}
		var parameters schemas.ToolFunctionParameters
		if err := json.Unmarshal(raw, &parameters); err != nil {
			t.Fatal(err)
		}
		req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
		req.ChatRequest.Params.Tools = []schemas.ChatTool{{Type: schemas.ChatToolTypeFunction, Function: &schemas.ChatToolFunction{Name: "draw", Parameters: &parameters}}}
		// 1 and 2 micro-USD an input and an output token; 2 and 3 above 272,000 prompt tokens
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, &fakePricer{inputRate: 1e-6, outputRate: 2e-6, tierInputRate: 2e-6, tierOutputRate: 3e-6, maxOutput: 1000})
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		// the image-typed node is one image part: 2,000 measured and gpt-4o-mini's 46,169 more held
		input, _, err := plugin.measureInput(schemas.OpenAI, "gpt-4o-mini", req.ChatRequest)
		if err != nil {
			t.Fatal(err)
		}
		if want := int64(2*(input+46169+toolUsePromptTokens) + 300); len(ledger.reserved) != 1 || ledger.reserved[0] != want {
			t.Errorf("%s: held %v micro-USD, want %d: %d input tokens at the dearer tier's rates", name, ledger.reserved, want, input+46169+toolUsePromptTokens)
		}
	}
}

// The rate limit reserves tokens as it did before the allowances: the input as measured, an image
// at 2,000, and the output. One image by URL, one tool and 100 output tokens on gpt-6.2-astra
// reserve 2,202 tokens and hold 37,107 micro-USD.
func TestPreLLMHook_TheRateLimitReservesNoAllowance(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := serving(testPlugin(ledger, testPricer()), schemas.OpenAI, "gpt-6.2-astra")
	req := imagePartRequest("gpt-6.2-astra", nil)
	req.ChatRequest.Params.Tools = []schemas.ChatTool{{Type: schemas.ChatToolTypeFunction, Function: &schemas.ChatToolFunction{Name: "get_weather"}}}
	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// 306 bytes are 102 tokens, the image 2,000, and 100 of output
	if got := ledger.rateReserved.Load(); got != 102+2000+100 {
		t.Errorf("reserved %d tokens in the rate limit, want 2202", got)
	}
	// held: those 2,102 input tokens, 34,001 more for the image and 804 for the tool-use prompt
	// at 1 micro-USD, 100 output tokens at 2
	if len(ledger.reserved) != 1 || ledger.reserved[0] != 37107 {
		t.Errorf("held %v micro-USD, want 37107", ledger.reserved)
	}
}

// A batch line with an image is held as the same request sent on its own, at the batch rate.
func TestBatch_ALinesImageIsHeldForItsModelsFigure(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	item := chatItem(100)
	item["messages"] = []any{map[string]any{"role": "user", "content": []any{
		map[string]any{"type": "text", "text": "what is in this picture?"},
		map[string]any{"type": "image_url", "image_url": map[string]any{"url": "https://example.com/a.png"}},
	}}}
	if _, sc, err := batchPlugin(ledger, 0.5).PreLLMHook(testContext(testOrg), batchRequest(schemas.BatchEndpointChatCompletions, item)); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// gpt-4o-mini: 80 tokens of body and 48,169 for the image at 1 micro-USD, 100 output at 2, halved
	if len(ledger.reserved) != 1 || ledger.reserved[0] != (80+48169+200+1)/2 {
		t.Errorf("held %v micro-USD, want %d", ledger.reserved, (80+48169+200+1)/2)
	}
}

// The gateway's own tool search sends the input again on every turn: an image's figure and the
// tool-use prompt are held for each.
func TestTokenBound_ToolSearchHoldsAnImageOnEveryTurn(t *testing.T) {
	plugin := testPlugin(&fakeLedger{}, testPricer())
	text := "find the weather tool and say what is in this picture"
	request := func(deferred bool) *schemas.BifrostRequest {
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: schemas.Mistral, Model: "mistral-large-latest",
			Input: []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentBlocks: []schemas.ResponsesMessageContentBlock{
				{Type: schemas.ResponsesInputMessageContentBlockTypeText, Text: &text},
				{Type: schemas.ResponsesInputMessageContentBlockTypeImage, ResponsesInputMessageContentBlockImage: &schemas.ResponsesInputMessageContentBlockImage{ImageURL: schemas.Ptr("https://example.com/a.png")}},
			}}}},
			Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(100), Tools: []schemas.ResponsesTool{{
				Type: schemas.ResponsesToolTypeFunction, Name: schemas.Ptr("get_weather"), DeferLoading: schemas.Ptr(deferred),
			}}},
		}}
	}
	measured, _, err := plugin.measureInput(schemas.Mistral, "mistral-large-latest", request(true).ResponsesRequest)
	if err != nil {
		t.Fatal(err)
	}
	in, out, allowance, ceiling, err := plugin.tokenBound(request(true))
	if err != nil {
		t.Fatal(err)
	}
	// a model of another family: its image is the 2,000 already measured, so the allowance is the
	// tool-use prompt alone, on each of the 3 turns; each turn reads the earlier turns' output
	turns := toolsearch.MaxTurns
	if allowance != turns*toolUsePromptTokens || out != turns*100 || in != turns*measured+turns*(turns-1)/2*100+allowance {
		t.Errorf("bound: %d input, %d output, allowance %d; measured %d a turn", in, out, allowance, measured)
	}
	if bytes, _ := json.Marshal(request(true).ResponsesRequest); ceiling != turns*(len(bytes)+2000+toolUsePromptTokens)+turns*(turns-1)/2*100 {
		t.Errorf("ceiling %d for a body of %d bytes", ceiling, len(bytes))
	}
}

// An image at low detail: gpt-4o-mini bills 2,833 tokens for it, held; an answer without usage is
// charged for it as 2,000.
func TestPostLLMHook_ALowDetailImageIsHeldAtItsFigureAndChargedAsBefore(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	if _, sc, err := plugin.PreLLMHook(ctx, imagePartRequest("gpt-4o-mini", schemas.Ptr("low"))); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// the body's bytes are 85 tokens (the float of the amount is a hair over, and the hold rounds up)
	if len(ledger.reserved) != 1 || ledger.reserved[0] != 85+2833+200+1 {
		t.Fatalf("held %v micro-USD, want %d", ledger.reserved, 85+2833+200+1)
	}
	if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 0, 0), nil); err != nil {
		t.Fatal(err)
	}
	if len(ledger.settled) != 1 || ledger.settled[0].Cost != 85+2000 || ledger.settled[0].Metadata["prompt_tokens"] != 85+2000 {
		t.Fatalf("settlements: %+v", ledger.settled)
	}
}
