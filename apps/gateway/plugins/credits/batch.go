package credits

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/maximhq/bifrost/core/providers/anthropic"
	"github.com/maximhq/bifrost/core/providers/openai"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/jobaccounting"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Batches (C8, docs/platform/plans/batches.md): a batch's requests go inline in its create call, so
// the hold is the most every one of them can cost, at the model's batch rate, held as one
// reservation that outlives the request (catalog_settings.batch_hold_hours) and carries the
// request's id (credit_reservation.batch_request_id). The engine's accounting reports what the
// batch cost once the provider has finished (framework/jobaccounting), naming that id, and
// ReportUsage charges it at the hold's rate.
//
// The provider is sent each item's raw body (the OpenAI provider writes it into the batch's JSONL as
// it is), so what is bounded is what is sent: every item is read as the typed request of the batch's
// endpoint and goes through the checks a request sent on its own goes through, a key the typed
// request does not carry is refused, and the batch's model and store: false are written into the
// raw body itself.

// batchEndpoints are the endpoints each provider runs a batch of, in the body it takes: OpenAI's
// shape on the providers that take OpenAI's batch files, Anthropic's Messages on Anthropic's.
var batchEndpoints = map[schemas.ModelProvider]map[schemas.BatchEndpoint]bool{
	schemas.OpenAI: {schemas.BatchEndpointChatCompletions: true, schemas.BatchEndpointResponses: true, schemas.BatchEndpointEmbeddings: true},
	schemas.Azure:  {schemas.BatchEndpointChatCompletions: true, schemas.BatchEndpointResponses: true, schemas.BatchEndpointEmbeddings: true},
	schemas.Anthropic: {
		schemas.BatchEndpointMessages: true,
	},
}

// batchItem is one request of a batch, as the estimate measures it.
type batchItem struct {
	request                   *schemas.BifrostRequest
	inputTokens, outputTokens int
	// ceiling is the most input tokens the request can be: the price tier it is held at (tierCost)
	ceiling int
}

// batchBound is what a batch can use: each of its requests.
type batchBound struct {
	items []batchItem
}

func (b batchBound) tokens() (input, output int) {
	for _, item := range b.items {
		input += item.inputTokens
		output += item.outputTokens
	}
	return input, output
}

// batchBoundOf reads a batch create: each inline request, made the request of the batch's endpoint
// and measured, and refused as a request sent on its own would be.
func (p *Plugin) batchBoundOf(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, offered *offeredModels) (batchBound, error) {
	b := req.BatchCreateRequest
	if b.InputFileID != "" || b.InputBlob != nil {
		return batchBound{}, unboundableError{reason: "Send the batch's requests inline in requests: a batch read from a file cannot be priced before it runs."}
	}
	if len(b.Requests) == 0 {
		return batchBound{}, unboundableError{reason: "A batch needs at least one request."}
	}
	if most := offered.batchMaxRequests; most > 0 && len(b.Requests) > most {
		return batchBound{}, unboundableError{reason: refusal(fmt.Sprintf("A batch carries at most %d requests.", most))}
	}
	if b.CompletionWindow != "" && b.CompletionWindow != "24h" {
		return batchBound{}, unboundableError{reason: "completion_window must be 24h."}
	}
	provider, model, _ := req.GetRequestFields()
	if model == "" {
		return batchBound{}, unboundableError{reason: "A batch names its model."}
	}
	if !batchEndpoints[provider][b.Endpoint] {
		return batchBound{}, unboundableError{reason: refusal(fmt.Sprintf("Batches of %s are not available for %s models.", b.Endpoint, provider))}
	}
	bound := batchBound{items: make([]batchItem, 0, len(b.Requests))}
	seen := make(map[string]bool, len(b.Requests))
	for i := range b.Requests {
		item := &b.Requests[i]
		if item.CustomID == "" || seen[item.CustomID] {
			return batchBound{}, unboundableError{reason: "Each request of a batch needs its own custom_id."}
		}
		seen[item.CustomID] = true
		body := item.Body
		if body == nil {
			body = item.Params
		}
		if body == nil {
			return batchBound{}, unboundableError{reason: refusal(fmt.Sprintf("Request %q of the batch has no body.", item.CustomID))}
		}
		if stream, _ := body["stream"].(bool); stream {
			return batchBound{}, unboundableError{reason: "A batch's requests are not streamed: remove stream."}
		}
		if store, _ := body["store"].(bool); store {
			return batchBound{}, unboundableError{reason: "store is not available: answers are not kept at the provider."}
		}
		// what is sent: the batch's one model (a dearer one may not ride in its requests), and
		// nothing kept at the provider beyond the batch itself
		body["model"] = model
		// a Responses answer is kept at OpenAI unless told not to (a chat completion is not, and
		// store: true was refused above)
		if b.Endpoint == schemas.BatchEndpointResponses {
			body["store"] = false
		}
		raw, err := json.Marshal(body)
		if err != nil {
			return batchBound{}, fmt.Errorf("read batch request %q: %w", item.CustomID, err)
		}
		typed, unknown, err := typedBatchRequest(ctx, provider, model, b.Endpoint, raw)
		if err != nil {
			return batchBound{}, unboundableError{reason: refusal(fmt.Sprintf("Request %q of the batch cannot be read: %v.", item.CustomID, err))}
		}
		if len(unknown) > 0 {
			return batchBound{}, unboundableError{reason: refusal(fmt.Sprintf("Request %q of the batch carries what is not available: %s.", item.CustomID, strings.Join(unknown, ", ")))}
		}
		if reason := unboundable(ctx, typed); reason != "" {
			return batchBound{}, unboundableError{reason: reason}
		}
		input, output, _, ceiling, err := p.tokenBound(typed)
		if err != nil {
			return batchBound{}, err
		}
		bound.items = append(bound.items, batchItem{request: typed, inputTokens: input, outputTokens: output, ceiling: ceiling})
	}
	return bound, nil
}

// typedBatchRequest reads one item's body as the request of the batch's endpoint, and names the
// top-level keys that request does not carry.
func typedBatchRequest(ctx *schemas.BifrostContext, provider schemas.ModelProvider, model string, endpoint schemas.BatchEndpoint, raw []byte) (*schemas.BifrostRequest, []string, error) {
	switch endpoint {
	case schemas.BatchEndpointChatCompletions:
		var body openai.OpenAIChatRequest
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, nil, err
		}
		chat := body.ToBifrostChatRequest(ctx)
		if chat == nil {
			return nil, nil, fmt.Errorf("no chat request")
		}
		chat.Provider, chat.Model = provider, model
		unknown := make([]string, 0)
		for name := range openai.OpenAIChatRequestUnknownFields(raw) {
			unknown = append(unknown, name)
		}
		slices.Sort(unknown)
		return &schemas.BifrostRequest{RequestType: schemas.ChatCompletionRequest, ChatRequest: chat}, unknown, nil
	case schemas.BatchEndpointResponses:
		var body openai.OpenAIResponsesRequest
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, nil, err
		}
		responses := body.ToBifrostResponsesRequest(ctx)
		if responses == nil {
			return nil, nil, fmt.Errorf("no responses request")
		}
		responses.Provider, responses.Model = provider, model
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: responses}, unknownKeys(raw, responsesKnownKeys), nil
	case schemas.BatchEndpointEmbeddings:
		var body openai.OpenAIEmbeddingRequest
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, nil, err
		}
		embedding := body.ToBifrostEmbeddingRequest(ctx)
		if embedding == nil {
			return nil, nil, fmt.Errorf("no embedding request")
		}
		embedding.Provider, embedding.Model = provider, model
		return &schemas.BifrostRequest{RequestType: schemas.EmbeddingRequest, EmbeddingRequest: embedding}, unknownKeys(raw, embeddingKnownKeys), nil
	case schemas.BatchEndpointMessages:
		var body anthropic.AnthropicMessageRequest
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, nil, err
		}
		responses := body.ToBifrostResponsesRequest(ctx)
		if responses == nil {
			return nil, nil, fmt.Errorf("no messages request")
		}
		responses.Provider, responses.Model = provider, model
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: responses}, unknownKeys(raw, messagesKnownKeys), nil
	}
	return nil, nil, fmt.Errorf("endpoint %s", endpoint)
}

var (
	responsesKnownKeys = jsonKeysOf(reflect.TypeOf(openai.OpenAIResponsesRequest{}))
	embeddingKnownKeys = jsonKeysOf(reflect.TypeOf(openai.OpenAIEmbeddingRequest{}))
	messagesKnownKeys  = jsonKeysOf(reflect.TypeOf(anthropic.AnthropicMessageRequest{}))
)

// jsonKeysOf is the top-level keys a type decodes, from its JSON tags and those of the structs it
// embeds.
func jsonKeysOf(t reflect.Type) map[string]bool {
	keys := map[string]bool{}
	var walk func(t reflect.Type)
	walk = func(t reflect.Type) {
		for i := range t.NumField() {
			field := t.Field(i)
			tag := field.Tag.Get("json")
			if tag == "-" {
				continue
			}
			name, _, _ := strings.Cut(tag, ",")
			if field.Anonymous && name == "" && field.Type.Kind() == reflect.Struct {
				walk(field.Type)
				continue
			}
			if !field.IsExported() {
				continue
			}
			if name == "" {
				name = field.Name
			}
			keys[name] = true
		}
	}
	walk(t)
	return keys
}

// unknownKeys names the top-level keys of a body outside known.
func unknownKeys(raw []byte, known map[string]bool) []string {
	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil
	}
	unknown := make([]string, 0)
	for name := range body {
		if !known[name] {
			unknown = append(unknown, name)
		}
	}
	slices.Sort(unknown)
	return unknown
}

// estimateBatch is the most a batch can cost, in micro-SAR at rateE6, rounded up: each request at
// the model's batch rate, priced by the engine's batch function, the one its accounting charges by.
func (p *Plugin) estimateBatch(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b batchBound) (int64, error) {
	provider, model, _ := req.GetRequestFields()
	entry := p.pricer.GetPricingEntryForModel(model, provider)
	if entry == nil {
		return 0, fmt.Errorf("no price for %s/%s", provider, model)
	}
	// the engine prices a batch without a batch rate at half the standard one: a guess that could
	// charge less than the provider bills, so a model is batched only at a rate it really has
	if entry.InputCostPerTokenBatches == nil {
		return 0, unboundableError{reason: "This model has no batch price: batches of it are not available."}
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	var worst float64
	for _, item := range b.items {
		cost := tierCost(item.inputTokens, item.outputTokens, item.ceiling, func(input, output int) float64 {
			usage := &schemas.BifrostLLMUsage{PromptTokens: input, CompletionTokens: output, TotalTokens: input + output}
			return p.pricer.CalculateBatchCostDetailsForUsage(usage, provider, model, item.request.RequestType, scopes).Cost
		})
		if cost <= 0 {
			return 0, fmt.Errorf("no batch price for %s/%s", provider, model)
		}
		worst += cost
	}
	return ceilMicroSAR(worst, rateE6)
}

// batchHoldTTL is how long a batch's hold lasts.
func batchHoldTTL(offered *offeredModels) time.Duration {
	return time.Duration(max(offered.batchHoldHours, 25)) * time.Hour
}

var _ jobaccounting.UsageReporter = (*Plugin)(nil)

// ReportUsage charges what a job cost, a batch or a video, once the engine's accounting has priced it
// (jobaccounting.UsageReporter). It is told at least once: the charge is idempotent on the
// provider's job, at the rate the hold was taken at, and is made even after the hold's lifetime
// (Settle charges a hold the reaper released). A batch with no hold of ours is not charged here.
func (p *Plugin) ReportUsage(ctx context.Context, usage jobaccounting.UsageReport) error {
	if usage.SourceRequestID == "" || usage.JobID == "" {
		p.logger.Warn("credits: a batch was reported without its request (%q) or job (%q): not charged", usage.SourceRequestID, usage.JobID)
		return nil
	}
	held, found, err := p.ledger.JobHold(ctx, usage.SourceRequestID)
	if err != nil {
		return fmt.Errorf("credits: read the hold of batch %s: %w", usage.JobID, err)
	}
	if !found {
		p.logger.Warn("credits: batch %s of request %s has no hold: not charged", usage.JobID, usage.SourceRequestID)
		return nil
	}
	cost, err := toMicroSAR(usage.Cost, held.fx.effectiveE6)
	if err != nil {
		return fmt.Errorf("credits: batch %s cost: %w", usage.JobID, err)
	}
	costMicroUSD, err := toMicroUSD(usage.Cost)
	if err != nil {
		return fmt.Errorf("credits: batch %s cost: %w", usage.JobID, err)
	}
	// a batch, or a video (video.go): each charged under its own kind, once per provider job
	kind, requestType := "batch", schemas.BatchCreateRequest
	if usage.Kind == "video" {
		kind, requestType = "video", schemas.VideoGenerationRequest
	}
	models := make([]map[string]any, 0, len(usage.ModelUsage))
	for _, m := range usage.ModelUsage {
		models = append(models, map[string]any{"model": m.Model, "provider_cost_usd": m.Cost, "tokens": m.TokensUsed})
	}
	settlement := Settlement{
		ReservationID:  held.reservationID,
		OrganizationID: held.organizationID,
		Cost:           cost,
		CostMicroUSD:   costMicroUSD,
		FX:             held.fx,
		IdempotencyKey: kind + ":" + string(usage.Provider) + ":" + usage.JobID,
		Reference:      usage.SourceRequestID,
		Metadata: map[string]any{
			"request_type":      string(requestType),
			"provider":          string(usage.Provider),
			"model":             usage.Model,
			"provider_cost_usd": usage.Cost,
			"held":              held.amount,
			"total_tokens":      usage.TokensUsed,
			"job_id":            usage.JobID,
			"models":            models,
		},
	}
	p.markOverHold(&settlement, cost)
	if _, err = p.ledger.Settle(ctx, settlement); err != nil {
		return fmt.Errorf("credits: charge batch %s: %w", usage.JobID, err)
	}
	return nil
}
