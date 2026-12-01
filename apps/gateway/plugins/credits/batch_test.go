package credits

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/jobaccounting"
)

func batchPlugin(ledger *fakeLedger, batchRatio float64) *Plugin {
	pricer := testPricer()
	pricer.batchRatio = batchRatio
	p := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, {"anthropic", "claude-test"}})
	offered.batchHoldHours, offered.batchMaxRequests = 48, 3
	p.offers = staticOffers{offered}
	p.offered.Store(&offered)
	return p
}

func batchRequest(endpoint schemas.BatchEndpoint, bodies ...map[string]any) *schemas.BifrostRequest {
	items := make([]schemas.BatchRequestItem, len(bodies))
	for i, body := range bodies {
		items[i] = schemas.BatchRequestItem{CustomID: string(rune('a' + i)), Method: "POST", URL: string(endpoint), Body: body}
	}
	return &schemas.BifrostRequest{RequestType: schemas.BatchCreateRequest, BatchCreateRequest: &schemas.BifrostBatchCreateRequest{
		Provider: schemas.OpenAI, Model: schemas.Ptr("gpt-4o-mini"), Endpoint: endpoint, CompletionWindow: "24h", Requests: items,
	}}
}

func chatItem(maxTokens int) map[string]any {
	return map[string]any{"model": "gpt-4o-mini", "max_tokens": maxTokens, "messages": []any{map[string]any{"role": "user", "content": "hello"}}}
}

// A batch is held for the most each of its requests can cost, at the model's batch rate, for the
// hold's long lifetime, named after the request that created it; what is held is what is sent.
func TestBatch_IsHeldForEachRequestAtTheBatchRate(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	req := batchRequest(schemas.BatchEndpointChatCompletions, chatItem(100), chatItem(300))
	req.BatchCreateRequest.Requests[1].Body["model"] = "gpt-4o" // a dearer model may not ride in the batch
	_, sc, _ := batchPlugin(ledger, 0.5).PreLLMHook(testContext(testOrg), req)
	if sc != nil {
		t.Fatalf("refused: %+v", sc.Error.Error)
	}
	if len(ledger.reserved) != 1 || len(ledger.ttls) != 1 || ledger.ttls[0] != 48*time.Hour {
		t.Fatalf("holds %v for %v", ledger.reserved, ledger.ttls)
	}
	// the same two requests sent on their own are held at the standard rate: the batch at half
	single := &fakeLedger{balance: 10 * usd}
	var whole int64
	for _, max := range []int{100, 300} {
		_, sc, _ := testPlugin(single, testPricer()).PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, &max))
		if sc != nil {
			t.Fatalf("refused: %+v", sc.Error.Error)
		}
	}
	for _, amount := range single.reserved {
		whole += amount
	}
	// within a few percent: each request's body also carries the store: false written into it
	if got, half := ledger.reserved[0], whole/2; got < half || got > half*105/100 {
		t.Errorf("held %d, want half of %d", got, whole)
	}
	if h, ok := ledger.batchHolds["req_1"]; !ok || h.reservationID != "res_1" {
		t.Errorf("the hold is not named after the request: %+v", ledger.batchHolds)
	}
	for _, item := range req.BatchCreateRequest.Requests {
		if _, stored := item.Body["store"]; item.Body["model"] != "gpt-4o-mini" || stored {
			t.Errorf("sent %v", item.Body)
		}
	}
}

// What a batch would carry past the estimate is refused before the provider is called.
func TestBatch_RefusesWhatCannotBeHeld(t *testing.T) {
	for name, tc := range map[string]struct {
		req   func() *schemas.BifrostRequest
		ratio float64
		want  string
	}{
		"a model without a batch rate": {func() *schemas.BifrostRequest {
			return batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10))
		}, 0, "no batch price"},
		"a batch from a file": {func() *schemas.BifrostRequest {
			r := batchRequest(schemas.BatchEndpointChatCompletions)
			r.BatchCreateRequest.InputFileID = "file-1"
			return r
		}, 0.5, "inline"},
		"more requests than staff allow": {func() *schemas.BifrostRequest {
			return batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10), chatItem(10), chatItem(10), chatItem(10))
		}, 0.5, "at most 3"},
		"a key the request does not carry": {func() *schemas.BifrostRequest {
			item := chatItem(10)
			item["mystery"] = true
			return batchRequest(schemas.BatchEndpointChatCompletions, item)
		}, 0.5, "mystery"},
		"store true": {func() *schemas.BifrostRequest {
			item := chatItem(10)
			item["store"] = true
			return batchRequest(schemas.BatchEndpointChatCompletions, item)
		}, 0.5, "store"},
		"a streamed request": {func() *schemas.BifrostRequest {
			item := chatItem(10)
			item["stream"] = true
			return batchRequest(schemas.BatchEndpointChatCompletions, item)
		}, 0.5, "stream"},
		"a priority tier": {func() *schemas.BifrostRequest {
			item := chatItem(10)
			item["service_tier"] = "priority"
			return batchRequest(schemas.BatchEndpointChatCompletions, item)
		}, 0.5, "service tier"},
		"the same custom_id twice": {func() *schemas.BifrostRequest {
			r := batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10), chatItem(10))
			r.BatchCreateRequest.Requests[1].CustomID = "a"
			return r
		}, 0.5, "custom_id"},
		"an endpoint the provider does not batch": {func() *schemas.BifrostRequest {
			return batchRequest(schemas.BatchEndpointMessages, chatItem(10))
		}, 0.5, "not available"},
		"another completion window": {func() *schemas.BifrostRequest {
			r := batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10))
			r.BatchCreateRequest.CompletionWindow = "7d"
			return r
		}, 0.5, "24h"},
	} {
		t.Run(name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			_, sc, _ := batchPlugin(ledger, tc.ratio).PreLLMHook(testContext(testOrg), tc.req())
			if sc == nil || sc.Error == nil || sc.Error.Error == nil || !strings.Contains(sc.Error.Error.Message, tc.want) {
				t.Fatalf("want a refusal naming %q, got %+v", tc.want, sc)
			}
			if len(ledger.reserved) != 0 {
				t.Errorf("held %v", ledger.reserved)
			}
		})
	}
}

// An Anthropic batch runs Messages, its requests read as Messages bodies.
func TestBatch_AnthropicMessages(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	req := batchRequest(schemas.BatchEndpointMessages, map[string]any{"max_tokens": 50, "messages": []any{map[string]any{"role": "user", "content": "hi"}}})
	req.BatchCreateRequest.Provider, req.BatchCreateRequest.Model = schemas.Anthropic, schemas.Ptr("claude-test")
	if _, sc, _ := batchPlugin(ledger, 0.5).PreLLMHook(testContext(testOrg), req); sc != nil {
		t.Fatalf("refused: %+v", sc.Error.Error)
	}
	if len(ledger.reserved) != 1 || req.BatchCreateRequest.Requests[0].Body["model"] != "claude-test" {
		t.Fatalf("held %v, sent %v", ledger.reserved, req.BatchCreateRequest.Requests[0].Body)
	}
	if _, stored := req.BatchCreateRequest.Requests[0].Body["store"]; stored {
		t.Error("store written into a Messages body")
	}
}

// A batch the provider took keeps its hold open until its cost is reported; one it refused is
// released uncharged.
func TestBatch_TheHoldOutlivesTheRequest(t *testing.T) {
	for _, refused := range []bool{false, true} {
		ledger := &fakeLedger{balance: 10 * usd}
		p := batchPlugin(ledger, 0.5)
		ctx := testContext(testOrg)
		req := batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10))
		if _, sc, _ := p.PreLLMHook(ctx, req); sc != nil {
			t.Fatalf("refused: %+v", sc.Error.Error)
		}
		var bifrostErr *schemas.BifrostError
		resp := &schemas.BifrostResponse{BatchCreateResponse: &schemas.BifrostBatchCreateResponse{ID: "batch_1"}}
		if refused {
			resp, bifrostErr = nil, &schemas.BifrostError{StatusCode: schemas.Ptr(400), Error: &schemas.ErrorField{Message: "no"}}
		}
		_, _, _ = p.PostLLMHook(ctx, resp, bifrostErr)
		p.Cleanup()
		if got := len(ledger.settled); refused && (got != 1 || ledger.settled[0].Cost != 0) || !refused && got != 0 {
			t.Errorf("refused %v: settled %+v", refused, ledger.settled)
		}
	}
}

// What the engine's accounting reports a batch cost is charged at the rate its hold was taken at,
// once per provider job; a batch with no hold of ours is not charged.
func TestBatch_ReportUsageChargesTheHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	p := batchPlugin(ledger, 0.5)
	p = withRate(p, pegRate, 0)
	if _, sc, _ := p.PreLLMHook(testContext(testOrg), batchRequest(schemas.BatchEndpointChatCompletions, chatItem(10))); sc != nil {
		t.Fatalf("refused: %+v", sc.Error.Error)
	}
	report := jobaccounting.UsageReport{Provider: schemas.OpenAI, Model: "gpt-4o-mini", Cost: 0.002, JobID: "batch_1", SourceRequestID: "req_1"}
	if err := p.ReportUsage(context.Background(), report); err != nil {
		t.Fatal(err)
	}
	if len(ledger.settled) != 1 {
		t.Fatalf("settled %+v", ledger.settled)
	}
	st := ledger.settled[0]
	if st.Cost != 7500 || st.IdempotencyKey != "batch:openai:batch_1" || st.Reference != "req_1" || st.ReservationID != "res_1" {
		t.Errorf("charged %+v", st)
	}
	report.SourceRequestID = "req_unknown"
	if err := p.ReportUsage(context.Background(), report); err != nil || len(ledger.settled) != 1 {
		t.Errorf("a batch without a hold: %v, %d settled", err, len(ledger.settled))
	}
}
