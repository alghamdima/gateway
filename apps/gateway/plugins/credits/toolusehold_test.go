package credits

import (
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// 2026-12-01 12:24:22 UTC on staging, request 760feb15: a Responses request to
// anthropic/claude-opus-5-5 (4 USD a million input, 20 output, 3.75 SAR a dollar) carrying one
// tool was held 2716 micro-SAR, for 101 input tokens measured and 16 of output, and charged 6135:
// Anthropic counted 339 input tokens, the request's own and the system prompt it adds to every
// request with tools (286 tokens on that model). The hold covers that prompt.
func TestEstimate_CoversTheToolUsePromptTheProviderAdds(t *testing.T) {
	pricer := &fakePricer{inputRate: 4e-6, outputRate: 20e-6, maxOutput: 1000}
	plugin := testPlugin(&fakeLedger{}, pricer)
	input := "hi"
	request := func(tools []schemas.ResponsesTool) *schemas.BifrostRequest {
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: schemas.Anthropic, Model: "claude-opus-5-5",
			Input:  []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentStr: &input}}},
			Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(16), Tools: tools},
		}}
	}
	held := func(req *schemas.BifrostRequest, in, out int) int64 {
		t.Helper()
		amount, err := plugin.estimate(testContext(testOrg), req, pegRate, in, out, 0, nil)
		if err != nil {
			t.Fatal(err)
		}
		return amount
	}

	withTool := request([]schemas.ResponsesTool{{
		Type: schemas.ResponsesToolTypeFunction, Name: schemas.Ptr("get_weather"),
		Description: schemas.Ptr("Get the current weather of a city, in degrees Celsius, with the wind and the chance of rain for the day ahead."),
	}})
	in, out, allowance, _, err := plugin.tokenBound(withTool)
	if err != nil {
		t.Fatal(err)
	}
	if in != 101+toolUsePromptTokens || out != 16 || allowance != toolUsePromptTokens {
		t.Fatalf("bound: %d input, %d output, %d of it the allowance; want 101 measured and %d allowed for, 16 output", in, out, allowance, toolUsePromptTokens)
	}
	// what the provider billed: 339 input and 14 output tokens, 0.001636 USD
	charged, err := toMicroSAR(pricer.CalculateCostForUsage(&schemas.BifrostLLMUsage{PromptTokens: 339, CompletionTokens: 14}, "", "", "", nil), pegRate)
	if err != nil || charged != 6135 {
		t.Fatalf("the charge: %d (err %v), want 6135", charged, err)
	}
	// as it was held that day, without the allowance: less than the charge
	if before := held(withTool, in-allowance, out); before != 2716 {
		t.Errorf("held %d micro-SAR without the allowance, want the 2716 of that day", before)
	}
	// 905 input tokens at 4 and 16 output at 20 micro-USD: 3940 micro-USD, 14775 micro-SAR
	if now := held(withTool, in, out); now != 14775 {
		t.Errorf("held %d micro-SAR, want 14775", now)
	}

	// a request without tools is held as it was: 42 input tokens measured, 488 micro-USD
	plain := request(nil)
	in, out, allowance, _, err = plugin.tokenBound(plain)
	if err != nil {
		t.Fatal(err)
	}
	if in != 42 || out != 16 || allowance != 0 {
		t.Fatalf("without tools: %d input, %d output, allowance %d", in, out, allowance)
	}
	if amount := held(plain, in, out); amount != 1831 {
		t.Errorf("held %d micro-SAR without tools, want 1831 (488 micro-USD at 3.75 is 1830; the float is a hair over and the hold rounds up)", amount)
	}
}

// A hold may be padded, a charge may not: an answer without usage whose prompt the gateway cannot
// tokenize (an image part) is charged for the input as measured, which the allowance for the
// provider's tool-use prompt is no part of.
func TestPostLLMHook_TheToolUseAllowanceIsHeldAndNeverCharged(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	text := "what is in this picture?"
	req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
	req.ChatRequest.Input = []schemas.ChatMessage{{Role: schemas.ChatMessageRoleUser, Content: &schemas.ChatMessageContent{ContentBlocks: []schemas.ChatContentBlock{
		{Type: schemas.ChatContentBlockTypeText, Text: &text},
		{Type: schemas.ChatContentBlockTypeImage, ImageURLStruct: &schemas.ChatInputImage{URL: "https://example.com/a.png"}},
	}}}}
	req.ChatRequest.Params.Tools = []schemas.ChatTool{{Type: schemas.ChatToolTypeFunction, Function: &schemas.ChatToolFunction{Name: "get_weather"}}}
	// the input as measured: the body's bytes, 101 tokens, and one image part at 2,000; gpt-4o-mini
	// can bill 48,169 for the image, held with the tool-use allowance and not charged
	const allowed = toolUsePromptTokens + 48169 - 2000
	measured, _, err := plugin.measureInput(req.ChatRequest.Provider, req.ChatRequest.Model, req.ChatRequest)
	if err != nil || measured != 2101 {
		t.Fatalf("measured %d input tokens (err %v)", measured, err)
	}

	if _, sc, err := plugin.PreLLMHook(ctx, req); err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	// held: the measured input and the allowance at 1 micro-USD, 100 output tokens at 2 (the hold
	// rounds up, so a float a hair over the exact amount holds one more micro-unit)
	want, err := plugin.estimate(ctx, req, atParity, measured+allowed, 100, 0, nil)
	if exact := int64(measured + allowed + 200); err != nil || want < exact || want > exact+1 {
		t.Fatalf("the hold of %d input tokens: %d (err %v), want %d", measured+allowed, want, err, exact)
	}
	if len(ledger.reserved) != 1 || ledger.reserved[0] != want {
		t.Fatalf("held %v micro-USD, want %d: %d input tokens more than measured", ledger.reserved, want, allowed)
	}
	// the provider answers without usage
	if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 0, 0), nil); err != nil {
		t.Fatal(err)
	}
	if len(ledger.settled) != 1 {
		t.Fatalf("settlements: %+v", ledger.settled)
	}
	st := ledger.settled[0]
	completion, _ := st.Metadata["completion_tokens"].(int)
	if st.Metadata["prompt_tokens"] != measured || st.Cost != int64(measured+2*completion) || st.Metadata["usage_counted_by_gateway"] != true {
		t.Errorf("charged %d micro-USD for %v input tokens, want the %d measured and nothing of the allowance: %+v", st.Cost, st.Metadata["prompt_tokens"], measured, st.Metadata)
	}
}

// The safety net: an attempt that cost more than its hold is charged what it cost, as any other,
// and its settlement says so, for staff to find the bound that missed. A failed attempt is not
// charged (SPEC D7) and is marked all the same, by what the provider billed.
func TestPostLLMHook_ACostOverTheHoldIsMarkedAndChangesNoCharge(t *testing.T) {
	failed := func(prompt int) *schemas.BifrostError {
		status := 500
		return &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "upstream failed"},
			ExtraFields: schemas.BifrostErrorExtraFields{RequestType: schemas.ChatCompletionRequest,
				BilledUsage: &schemas.BifrostLLMUsage{PromptTokens: prompt, CompletionTokens: 100, TotalTokens: prompt + 100}}}
	}
	for name, tc := range map[string]struct {
		prompt  int
		failure bool
		charged int64
		over    bool
	}{
		"within the hold":         {10, false, 210, false},
		"over the hold":           {1000, false, 1200, true},
		"failed, within the hold": {10, true, 0, false},
		"failed, over the hold":   {1000, true, 0, true},
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		// 100 output tokens at most: held 242 micro-USD
		if _, sc, err := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		var resp *schemas.BifrostResponse
		var failure *schemas.BifrostError
		if tc.failure {
			failure = failed(tc.prompt)
		} else {
			resp = chatResponse(schemas.ChatCompletionRequest, tc.prompt, 100)
		}
		if _, _, err := plugin.PostLLMHook(ctx, resp, failure); err != nil {
			t.Fatalf("%s: PostLLMHook: %v", name, err)
		}
		if len(ledger.settled) != 1 {
			t.Fatalf("%s: settlements: %+v", name, ledger.settled)
		}
		st := ledger.settled[0]
		if st.Metadata["held"] != int64(242) || st.Cost != tc.charged {
			t.Errorf("%s: held %v, charged %d micro-USD, want 242 and %d", name, st.Metadata["held"], st.Cost, tc.charged)
		}
		if _, marked := st.Metadata["charged_over_hold"]; marked != tc.over {
			t.Errorf("%s: marked over its hold: %v, want %v", name, marked, tc.over)
		}
	}
}
