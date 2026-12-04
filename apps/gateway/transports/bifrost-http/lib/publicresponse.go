package lib

import (
	"strconv"
	"strings"

	"github.com/bytedance/sonic"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
	"github.com/valyala/fasthttp"
)

// The public shape of an answer (Lemru, 2026-12-01): a customer's SDK sees the OpenAI standard,
// as on OpenRouter, the same on every route and every provider. In headers mode (the product's
// config, client.extra_fields_placement) extra_fields has already left the body; this makes
// the rest the platform's own:
//   - id: the platform's generation id, "gen-" and the request id the ledger keeps the charge
//     under (credit_ledger_entry.reference), read back by GET /api/v1/generation, in place of
//     the provider's own (chatcmpl-, resp_, msg_), which says who served it;
//   - model: the model as the caller named it ("openai/gpt-4o"), not the provider's name for it;
//   - usage.cost: what the request was charged, in SAR, from the ledger's micro-SAR integer,
//     with usage.is_byok false, as OpenRouter writes them; and nothing of the engine's own
//     accounting (tool_usage, its USD cost object);
//   - a chat completion: without the fields a provider adds of its own (speed, inference_geo);
//   - errors: the error object alone, without the engine's is_bifrost_error and status_code.
// A stream's events carry the answer under "response" (Responses) or "message" (Messages): those
// are rewritten the same way.

// HeaderGenerationID carries the generation id on every answer, as OpenRouter's X-Generation-Id.
const HeaderGenerationID = "x-generation-id"

// GenerationID is the public id of a request: what GET /api/v1/generation reads back.
func GenerationID(requestID string) string {
	return "gen-" + requestID
}

// generationRoutes are the routes that answer with a generation: the public edge's inference
// routes (deploy/caddy/Caddyfile). Others keep their own ids (files, batches, management).
var generationRoutes = map[string]bool{
	"/v1/chat/completions": true, "/v1/completions": true, "/v1/responses": true, "/v1/embeddings": true,
	"/v1/images/generations": true, "/v1/images/edits": true, "/v1/audio/speech": true,
	"/v1/audio/transcriptions": true, "/v1/rerank": true, "/anthropic/v1/messages": true,
}

// PublicShaper rewrites a marshaled answer, or one event of a stream, to the public shape. Nil
// when the request is not in headers mode: the engine's own shape is kept.
type PublicShaper func(body []byte) []byte

// NewPublicShaper reads what the rewrite needs from the request, on the handler goroutine (a
// stream's producer must not read ctx later: fasthttp recycles it).
func NewPublicShaper(ctx *fasthttp.RequestCtx, bifrostCtx *schemas.BifrostContext) PublicShaper {
	if !ExtraFieldsInHeaders(ctx) || !generationRoutes[string(ctx.Path())] {
		return nil
	}
	if bifrostCtx == nil {
		bifrostCtx, _ = ctx.UserValue(FastHTTPUserValueBifrostContext).(*schemas.BifrostContext)
	}
	var requestID string
	if bifrostCtx != nil {
		requestID, _ = bifrostCtx.Value(schemas.BifrostContextKeyRequestID).(string)
	}
	model := requestedModel(ctx)
	return func(body []byte) []byte {
		return publicShape(body, requestID, model, chargedOf(bifrostCtx))
	}
}

// requestedModel is the model the caller named: the JSON body's, or a multipart form's.
func requestedModel(ctx *fasthttp.RequestCtx) string {
	if model := gjson.GetBytes(ctx.Request.Body(), "model"); model.Type == gjson.String {
		return model.String()
	}
	if form, err := ctx.MultipartForm(); err == nil && form != nil {
		if values := form.Value["model"]; len(values) > 0 {
			return values[0]
		}
	}
	return ""
}

// chargedOf is what the credits plugin charged the request, in micro-SAR; ok is false until it
// has settled.
func chargedOf(bifrostCtx *schemas.BifrostContext) func() (int64, bool) {
	return func() (int64, bool) {
		if bifrostCtx == nil {
			return 0, false
		}
		charged, ok := bifrostCtx.Value(schemas.BifrostContextKeyChargedMicroSAR).(int64)
		return charged, ok
	}
}

// publicShape applies the public shape to one JSON object; anything else comes back unchanged.
func publicShape(body []byte, requestID, model string, charged func() (int64, bool)) []byte {
	root := gjson.ParseBytes(body)
	if !root.IsObject() {
		return body
	}
	set := func(path string, value []byte) {
		if updated, err := providerUtils.SetRawJSONField(body, path, value); err == nil {
			body = updated
		}
	}
	remove := func(path string) {
		if updated, err := providerUtils.DeleteJSONField(body, path); err == nil {
			body = updated
		}
	}
	// an error: the error object alone
	if root.Get("is_bifrost_error").Exists() {
		for _, key := range []string{"is_bifrost_error", "status_code", "event_id", "type", "extra_fields"} {
			remove(key)
		}
		return body
	}
	remove("tool_usage")
	// a provider's own words on a chat completion (Anthropic's speed and inference_geo): not the
	// standard's, and they say who served it
	if object := root.Get("object").String(); object == "chat.completion" || object == "chat.completion.chunk" {
		remove("speed")
		remove("inference_geo")
	}
	for _, prefix := range []string{"", "response.", "message."} {
		object := root
		if prefix != "" {
			object = root.Get(prefix[:len(prefix)-1])
			if !object.IsObject() {
				continue
			}
		}
		if prefix != "" {
			remove(prefix + "tool_usage")
		}
		if requestID != "" && object.Get("id").Type == gjson.String {
			set(prefix+"id", quoted(GenerationID(requestID)))
		}
		if model != "" && object.Get("model").Type == gjson.String {
			set(prefix+"model", quoted(model))
		}
		if object.Get("usage").IsObject() {
			remove(prefix + "usage.tool_usage")
			remove(prefix + "usage.cost")
			if amount, ok := charged(); ok {
				set(prefix+"usage.cost", []byte(sarOf(amount)))
				set(prefix+"usage.is_byok", []byte("false"))
			}
		}
	}
	return body
}

// SSE applies the shape to the JSON of every data line of pre-formatted server-sent events (the
// Anthropic route writes its events so).
func (shape PublicShaper) SSE(events string) string {
	lines := strings.Split(events, "\n")
	for i, line := range lines {
		if data, ok := strings.CutPrefix(line, "data: "); ok && strings.HasPrefix(data, "{") {
			lines[i] = "data: " + string(shape([]byte(data)))
		}
	}
	return strings.Join(lines, "\n")
}

// sarOf writes micro-SAR as SAR, exactly: 15112 is 0.015112.
func sarOf(microSAR int64) string {
	sign := ""
	if microSAR < 0 {
		sign, microSAR = "-", -microSAR
	}
	fraction := strconv.FormatInt(microSAR%1_000_000, 10)
	for len(fraction) < 6 {
		fraction = "0" + fraction
	}
	return sign + strconv.FormatInt(microSAR/1_000_000, 10) + "." + fraction
}

func quoted(value string) []byte {
	encoded, err := sonic.Marshal(value)
	if err != nil {
		return []byte(`""`)
	}
	return encoded
}
