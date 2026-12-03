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
	plugin := testPlugin(&fakeLedger{}, &fakePricer{inputRate: 4e-6, outputRate: 20e-6, maxOutput: 1000})
	input := "hi"
	request := func(tools []schemas.ResponsesTool) *schemas.BifrostRequest {
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: schemas.Anthropic, Model: "claude-opus-5-5",
			Input:  []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentStr: &input}}},
			Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(16), Tools: tools},
		}}
	}
	held := func(req *schemas.BifrostRequest) (int, int64) {
		t.Helper()
		in, out, err := plugin.tokenBound(req)
		if err != nil {
			t.Fatal(err)
		}
		amount, err := plugin.estimate(testContext(testOrg), req, pegRate, in, out, nil)
		if err != nil {
			t.Fatal(err)
		}
		return in, amount
	}

	plain, _ := held(request(nil))
	withTool, amount := held(request([]schemas.ResponsesTool{{
		Type: schemas.ResponsesToolTypeFunction, Name: schemas.Ptr("get_weather"), Description: schemas.Ptr("Get the current weather of a city, in degrees Celsius, with the wind and the chance of rain for the day ahead."),
	}}))
	// what the provider billed: 339 input and 14 output tokens, 0.001636 USD
	const charged = 6135
	if amount < charged {
		t.Errorf("held %d micro-SAR for %d input tokens, less than the %d the provider's count cost", amount, withTool, charged)
	}
	if added := withTool - plain; added < toolUsePromptTokens {
		t.Errorf("a tool added %d tokens to the bound, want its own and the %d of the provider's prompt", added, toolUsePromptTokens)
	}
	// a request without tools is not held for the prompt
	if _, without := held(request(nil)); without >= charged {
		t.Errorf("held %d micro-SAR without tools", without)
	}
}

// The safety net: an attempt that cost more than its hold is charged what it cost, as any other,
// and its entry says so, for staff to find the bound that missed.
func TestPostLLMHook_AChargeOverItsHoldIsChargedInFullAndMarked(t *testing.T) {
	for name, tc := range map[string]struct {
		prompt int
		over   bool
	}{
		"within the hold": {10, false},
		"over the hold":   {1000, true},
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		// 100 output tokens at most: held a little over 200 micro-USD
		if _, sc, err := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, tc.prompt, 100), nil); err != nil {
			t.Fatalf("%s: PostLLMHook: %v", name, err)
		}
		if len(ledger.settled) != 1 {
			t.Fatalf("%s: settlements: %+v", name, ledger.settled)
		}
		st := ledger.settled[0]
		if want := int64(tc.prompt + 200); st.Cost != want {
			t.Errorf("%s: charged %d micro-USD, want the provider's %d", name, st.Cost, want)
		}
		if _, marked := st.Metadata["charged_over_hold"]; marked != tc.over {
			t.Errorf("%s: held %v, charged %d, marked over its hold: %v", name, st.Metadata["held"], st.Cost, marked)
		}
	}
}
