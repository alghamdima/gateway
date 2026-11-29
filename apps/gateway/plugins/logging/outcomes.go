package logging

import (
	"strings"

	"github.com/bytedance/sonic"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/logstore"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

// Lemru (docs/platform/plans/model-page.md, stage 8): two outcomes per attempt, the tool call
// error rate and the structured output error rate of the model page. They are decided here, while
// the request and the reply are in memory, and only a yes or no reaches the log: nothing of the
// request or the reply is stored, whatever the content policy (ADR 0014).

// requestShape is what the outcomes need from a request: the names of the tools it offered,
// whether it asked for JSON and the schema it gave. They are kept in memory for the attempt only,
// whether content is logged or not, and never stored.
type requestShape struct {
	OfferedToolNames []string
	WantsJSON        bool
	// JSONSchema is the schema the reply must match (json_schema), as JSON; nil when the request
	// gave none or one larger than maxResponseSchemaBytes, and then only parsing is checked.
	JSONSchema []byte
}

// maxResponseSchemaBytes bounds the schema compiled for one reply.
const maxResponseSchemaBytes = 64 << 10

// shapeOf reads a text request's offered tools and its asked response format.
func shapeOf(req *schemas.BifrostRequest) requestShape {
	var shape requestShape
	if req == nil {
		return shape
	}
	switch req.RequestType {
	case schemas.ChatCompletionRequest, schemas.ChatCompletionStreamRequest:
		if req.ChatRequest == nil || req.ChatRequest.Params == nil {
			return shape
		}
		params := req.ChatRequest.Params
		shape.OfferedToolNames = chatToolNames(params.Tools)
		if params.ResponseFormat != nil {
			shape.WantsJSON, shape.JSONSchema = chatResponseFormat(*params.ResponseFormat)
		}
	case schemas.ResponsesRequest, schemas.ResponsesStreamRequest, schemas.WebSocketResponsesRequest:
		if req.ResponsesRequest == nil || req.ResponsesRequest.Params == nil {
			return shape
		}
		params := req.ResponsesRequest.Params
		tools := make([]schemas.ChatTool, 0, len(params.Tools))
		for _, tool := range params.Tools {
			if chat := tool.ToChatTool(); chat != nil {
				tools = append(tools, *chat)
			}
		}
		shape.OfferedToolNames = chatToolNames(tools)
		if params.Text != nil && params.Text.Format != nil {
			format := params.Text.Format
			shape.WantsJSON = format.Type == "json_object" || format.Type == "json_schema"
			// on the Responses wire the format's "schema" is the schema object itself
			if format.Type == "json_schema" && format.JSONSchema != nil {
				if raw, err := sonic.Marshal(format.JSONSchema); err == nil {
					shape.JSONSchema = boundedSchema(raw)
				}
			}
		}
	}
	return shape
}

func chatToolNames(tools []schemas.ChatTool) []string {
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		switch {
		case tool.Function != nil && tool.Function.Name != "":
			names = append(names, tool.Function.Name)
		case tool.Custom != nil && tool.Custom.Name != "":
			names = append(names, tool.Custom.Name)
		}
	}
	return names
}

// chatResponseFormat reads a chat response_format: whether it asks for JSON ({"type":
// "json_object"} or {"type": "json_schema", ...}), and the schema under json_schema.schema,
// whatever Go shape the format was decoded into.
func chatResponseFormat(format interface{}) (wantsJSON bool, schema []byte) {
	raw, err := sonic.Marshal(format)
	if err != nil {
		return false, nil
	}
	var decoded struct {
		Type       string `json:"type"`
		JSONSchema struct {
			Schema sonicRaw `json:"schema"`
		} `json:"json_schema"`
	}
	if sonic.Unmarshal(raw, &decoded) != nil {
		return false, nil
	}
	switch decoded.Type {
	case "json_object":
		return true, nil
	case "json_schema":
		return true, boundedSchema(decoded.JSONSchema.Schema)
	}
	return false, nil
}

// sonicRaw keeps a JSON value as its bytes.
type sonicRaw []byte

func (r *sonicRaw) UnmarshalJSON(data []byte) error {
	*r = append((*r)[:0], data...)
	return nil
}

func boundedSchema(raw []byte) []byte {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || len(trimmed) > maxResponseSchemaBytes {
		return nil
	}
	return []byte(trimmed)
}

// responseSchemaURL names the request's schema inside the compiler; it is never fetched.
const responseSchemaURL = "urn:lemru:response-schema"

// compileResponseSchema compiles a request's schema with every external reference refused: the
// schema is the caller's, so a "$ref" to a file or a URL must not make the gateway read or fetch
// anything. The library's own meta-schemas are embedded and need no loader.
func compileResponseSchema(raw []byte) (*jsonschema.Schema, error) {
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(string(raw)))
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	compiler.UseLoader(jsonschema.SchemeURLLoader{})
	compiler.DefaultDraft(jsonschema.Draft2020)
	if err := compiler.AddResource(responseSchemaURL, doc); err != nil {
		return nil, err
	}
	return compiler.Compile(responseSchemaURL)
}

// toolCallInvalid is nil for an attempt that made no function or custom tool call (it does not
// count), true when such a call names a tool the request did not offer or carries arguments that
// are not JSON, false otherwise. A call with no arguments at all is a valid call of a tool that
// takes none. A custom tool's free-form input is not JSON by design, so only its name is checked.
// Calls of the provider's built-in tools (a shell, a computer, from the Responses API) are never
// in the request's tool list and are left out. The offered names are those of the request as
// received: tools the engine could add later (MCP) are off in the shipped configuration.
func toolCallInvalid(shape requestShape, calls []schemas.ChatAssistantMessageToolCall) *bool {
	offered := make(map[string]struct{}, len(shape.OfferedToolNames))
	for _, name := range shape.OfferedToolNames {
		offered[name] = struct{}{}
	}
	counted, invalid := false, false
	for _, call := range calls {
		kind := "function"
		if call.Type != nil && *call.Type != "" {
			kind = *call.Type
		}
		if kind != "function" && kind != "custom" {
			continue
		}
		counted = true
		name := ""
		if call.Function.Name != nil {
			name = strings.TrimSpace(*call.Function.Name)
		}
		if _, ok := offered[name]; !ok {
			invalid = true
			break
		}
		args := strings.TrimSpace(call.Function.Arguments)
		if kind == "function" && args != "" && !isJSON(args) {
			invalid = true
			break
		}
	}
	if !counted {
		return nil
	}
	return &invalid
}

// structuredOutputInvalid is nil when the request asked for no JSON, or the reply carried no text
// (a tool call, a refusal); true when the text asked to be JSON does not parse, or does not match
// the schema the request gave; false otherwise. A schema that does not compile is the caller's
// mistake, not the model's: then only parsing is checked.
func structuredOutputInvalid(shape requestShape, text string) *bool {
	if !shape.WantsJSON || strings.TrimSpace(text) == "" {
		return nil
	}
	invalid := true
	if value, err := jsonschema.UnmarshalJSON(strings.NewReader(strings.TrimSpace(text))); err == nil {
		invalid = false
		if shape.JSONSchema != nil {
			if schema, err := compileResponseSchema(shape.JSONSchema); err == nil {
				invalid = schema.Validate(value) != nil
			}
		}
	}
	return &invalid
}

func isJSON(text string) bool {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return false
	}
	var value interface{}
	return sonic.UnmarshalString(trimmed, &value) == nil
}

// chatText is the text of a chat message: its string content or its text blocks.
func chatText(message *schemas.ChatMessage) string {
	if message == nil || message.Content == nil {
		return ""
	}
	if message.Content.ContentStr != nil {
		return *message.Content.ContentStr
	}
	var text strings.Builder
	for _, block := range message.Content.ContentBlocks {
		if block.Type == schemas.ChatContentBlockTypeText && block.Text != nil {
			text.WriteString(*block.Text)
		}
	}
	return text.String()
}

// responsesText is the output text of a Responses reply.
func responsesText(output []schemas.ResponsesMessage) string {
	var text strings.Builder
	for _, message := range output {
		if message.Content == nil {
			continue
		}
		if message.Content.ContentStr != nil {
			text.WriteString(*message.Content.ContentStr)
			continue
		}
		for _, block := range message.Content.ContentBlocks {
			if block.Type == schemas.ResponsesOutputMessageContentTypeText && block.Text != nil {
				text.WriteString(*block.Text)
			}
		}
	}
	return text.String()
}

// cutShortStopReasons are the stop reasons of a reply that did not finish on its own: it hit the
// caller's token limit or a safety filter. Its tool call or JSON can be incomplete through no fault
// of the model, so such an attempt counts in neither rate.
var cutShortStopReasons = map[string]struct{}{
	"length":            {},
	"max_tokens":        {},
	"max_output_tokens": {},
	"content_filter":    {},
}

// applyOutcomes records the two outcomes on a successful attempt's log row, after its stop reason
// is set.
func applyOutcomes(entry *logstore.Log, shape requestShape, calls []schemas.ChatAssistantMessageToolCall, text string) {
	if entry == nil {
		return
	}
	if entry.StopReason != nil {
		if _, cut := cutShortStopReasons[*entry.StopReason]; cut {
			entry.ToolCallInvalid, entry.StructuredOutputInvalid = nil, nil
			return
		}
	}
	entry.ToolCallInvalid = toolCallInvalid(shape, calls)
	entry.StructuredOutputInvalid = structuredOutputInvalid(shape, text)
}

// nonStreamingText is the reply text of a non-streaming chat or Responses result.
func nonStreamingText(result *schemas.BifrostResponse) string {
	if result == nil {
		return ""
	}
	if result.ChatResponse != nil && len(result.ChatResponse.Choices) > 0 {
		if choice := result.ChatResponse.Choices[0].ChatNonStreamResponseChoice; choice != nil {
			return chatText(choice.Message)
		}
	}
	if result.ResponsesResponse != nil {
		return responsesText(result.ResponsesResponse.Output)
	}
	return ""
}
