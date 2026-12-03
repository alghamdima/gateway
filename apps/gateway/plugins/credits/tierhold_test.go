package credits

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
	"github.com/maximhq/bifrost/framework/modelcatalog/datasheet"
)

// Text is measured at 3 bytes a token and a tokenizer can make a token of every byte, so a prompt
// measured under a price tier's threshold can be billed above it, the whole of it and its output
// at the dearer rates. A request whose bytes could be more than 272,000 tokens is held at the
// rates above 272,000; one whose bytes cannot is held exactly as before.
func TestPreLLMHook_APromptThatCouldReachADearerTierIsHeldAtItsRates(t *testing.T) {
	// 1 and 2 micro-USD an input and an output token; 2 and 3 above 272,000 prompt tokens
	tiered := &fakePricer{inputRate: 1e-6, outputRate: 2e-6, above272kInputRate: 2e-6, above272kOutputRate: 3e-6, maxOutput: 1000}
	for name, tc := range map[string]struct {
		pricer *fakePricer
		bytes  int
		want   int64
	}{
		// the body is the text and 121 bytes around it: 272,000 and 272,001 bytes, 90,667 tokens
		// measured; 100 output tokens
		// (90,867 micro-USD as a float is a hair over, and the hold rounds up: 90,868, as before)
		"cannot reach the tier":      {tiered, 271_879, 90_667 + 200 + 1},
		"could reach the tier":       {tiered, 271_880, 2*90_667 + 300},
		"a price without a tier":     {testPricer(), 271_880, 90_667 + 200 + 1},
		"far above, still one token": {tiered, 600_000, 2*200_041 + 300},
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, tc.pricer)
		req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
		text := strings.Repeat("a", tc.bytes)
		req.ChatRequest.Input[0].Content.ContentStr = &text
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		if len(ledger.reserved) != 1 || ledger.reserved[0] != tc.want {
			t.Errorf("%s: held %v micro-USD, want %d", name, ledger.reserved, tc.want)
		}
	}
}

// The same against the engine's own pricing, which picks the tier: 2.5 and 15 USD a million input
// and output tokens, 5 and 22.5 above 272,000 prompt tokens.
func TestPreLLMHook_TheEnginesLongContextTierPricesTheHold(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pricing.json")
	prices := `{"gpt-4o-mini":{"provider":"openai","mode":"chat","input_cost_per_token":0.0000025,"output_cost_per_token":0.000015,
		"input_cost_per_token_above_272k_tokens":0.000005,"output_cost_per_token_above_272k_tokens":0.0000225}}`
	if err := os.WriteFile(path, []byte(prices), 0o600); err != nil {
		t.Fatal(err)
	}
	sheet := datasheet.New(nil, bifrost.NewNoOpLogger(), datasheet.Config{URL: "file://" + path, SyncInterval: time.Hour})
	if err := sheet.LoadFromURLIntoMemory(t.Context()); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		bytes int
		want  int64
	}{
		// 90,667 input tokens measured and 100 of output, in a body of 272,000 and of 272,001 bytes
		"cannot reach the tier": {271_879, 228_168}, // 226,667.5 + 1,500, rounded up
		"could reach the tier":  {271_880, 455_586}, // 453,335 + 2,250, a hair over as a float, rounded up
	} {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, modelcatalog.NewTestCatalogWithDatasheet(sheet))
		req := chatRequest(schemas.ChatCompletionRequest, schemas.Ptr(100))
		text := strings.Repeat("a", tc.bytes)
		req.ChatRequest.Input[0].Content.ContentStr = &text
		if _, sc, err := plugin.PreLLMHook(testContext(testOrg), req); err != nil || sc != nil {
			t.Fatalf("%s: PreLLMHook: sc=%+v err=%v", name, sc, err)
		}
		if len(ledger.reserved) != 1 || ledger.reserved[0] != tc.want {
			t.Errorf("%s: held %v micro-USD, want %d", name, ledger.reserved, tc.want)
		}
	}
}
