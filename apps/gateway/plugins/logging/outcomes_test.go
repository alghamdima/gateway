package logging

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/logstore"
	"github.com/stretchr/testify/require"
)

// Lemru, model page stage 8: an attempt's tool call and structured output outcomes.

func call(name, args string) schemas.ChatAssistantMessageToolCall {
	return schemas.ChatAssistantMessageToolCall{
		Function: schemas.ChatAssistantMessageToolCallFunction{Name: schemas.Ptr(name), Arguments: args},
	}
}

func TestToolCallInvalid_CountsOnlyAttemptsThatCalledATool(t *testing.T) {
	shape := requestShape{OfferedToolNames: []string{"get_weather", "search"}}

	require.Nil(t, toolCallInvalid(shape, nil), "no call: not counted")
	require.False(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{call("get_weather", `{"city":"Riyadh"}`)}))
	// a name the request never offered
	require.True(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{call("delete_all", `{}`)}))
	// arguments that are not JSON, even when another call is fine
	require.True(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{
		call("search", `{"q":"x"}`), call("get_weather", `{"city": "Rij`),
	}))
	// a custom tool's input is free text by design: only its name counts
	custom := call("search", "plain text input")
	custom.Type = schemas.Ptr("custom")
	require.False(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{custom}))
	// a tool that takes no arguments, called with none
	require.False(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{call("search", "")}))
	explicit := call("search", `{}`)
	explicit.Type = schemas.Ptr("function")
	require.False(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{explicit}))
	// a provider's built-in tool is never offered by name: not counted, alone or beside a good call
	shell := call("local_shell", `{"command":["ls"]}`)
	shell.Type = schemas.Ptr("local_shell")
	require.Nil(t, toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{shell}))
	require.False(t, *toolCallInvalid(shape, []schemas.ChatAssistantMessageToolCall{shell, call("search", `{}`)}))
}

func TestStructuredOutputInvalid_CountsOnlyRequestsThatAskedForJSON(t *testing.T) {
	asked := requestShape{WantsJSON: true}

	require.Nil(t, structuredOutputInvalid(requestShape{}, "not json"), "no JSON asked: not counted")
	require.Nil(t, structuredOutputInvalid(asked, "  "), "no text (a tool call or refusal): not counted")
	require.False(t, *structuredOutputInvalid(asked, ` {"answer": 42} `))
	require.False(t, *structuredOutputInvalid(asked, `[1, 2]`))
	require.True(t, *structuredOutputInvalid(asked, `{"answer": 42`))
	require.True(t, *structuredOutputInvalid(asked, "Sure! Here is the JSON: {}"))
}

func TestShapeOf_ReadsTheOfferedToolsAndTheAskedFormat(t *testing.T) {
	var format interface{} = map[string]interface{}{"type": "json_schema", "json_schema": map[string]interface{}{"name": "x"}}
	chat := &schemas.BifrostRequest{
		RequestType: schemas.ChatCompletionRequest,
		ChatRequest: &schemas.BifrostChatRequest{Params: &schemas.ChatParameters{
			ResponseFormat: &format,
			Tools: []schemas.ChatTool{
				{Type: schemas.ChatToolTypeFunction, Function: &schemas.ChatToolFunction{Name: "get_weather"}},
			},
		}},
	}
	require.Equal(t, requestShape{OfferedToolNames: []string{"get_weather"}, WantsJSON: true}, shapeOf(chat))

	var text interface{} = map[string]interface{}{"type": "text"}
	chat.ChatRequest.Params.ResponseFormat = &text
	require.False(t, shapeOf(chat).WantsJSON)

	responses := &schemas.BifrostRequest{
		RequestType: schemas.ResponsesRequest,
		ResponsesRequest: &schemas.BifrostResponsesRequest{Params: &schemas.ResponsesParameters{
			Text: &schemas.ResponsesTextConfig{Format: &schemas.ResponsesTextConfigFormat{Type: "json_object"}},
		}},
	}
	require.True(t, shapeOf(responses).WantsJSON)
	// no params at all: nothing asked, nothing offered, and no panic
	require.Equal(t, requestShape{}, shapeOf(&schemas.BifrostRequest{RequestType: schemas.ChatCompletionRequest, ChatRequest: &schemas.BifrostChatRequest{}}))
}

func TestNonStreamingText_ReadsChatAndResponsesReplies(t *testing.T) {
	answer := `{"ok":true}`
	chat := &schemas.BifrostResponse{ChatResponse: &schemas.BifrostChatResponse{Choices: []schemas.BifrostResponseChoice{{
		ChatNonStreamResponseChoice: &schemas.ChatNonStreamResponseChoice{Message: &schemas.ChatMessage{
			Content: &schemas.ChatMessageContent{ContentStr: &answer},
		}},
	}}}}
	require.Equal(t, answer, nonStreamingText(chat))

	responses := &schemas.BifrostResponse{ResponsesResponse: &schemas.BifrostResponsesResponse{Output: []schemas.ResponsesMessage{{
		Content: &schemas.ResponsesMessageContent{ContentBlocks: []schemas.ResponsesMessageContentBlock{
			{Type: schemas.ResponsesOutputMessageContentTypeText, Text: &answer},
		}},
	}}}}
	require.Equal(t, answer, nonStreamingText(responses))
	require.Equal(t, "", nonStreamingText(nil))
}

func TestApplyOutcomes_LeavesOutARepliesCutShort(t *testing.T) {
	shape := requestShape{OfferedToolNames: []string{"search"}, WantsJSON: true}
	broken := []schemas.ChatAssistantMessageToolCall{call("search", `{"q": "unfini`)}

	// finished on its own: both outcomes count, and both are malformed
	entry := &logstore.Log{StopReason: schemas.Ptr("stop")}
	applyOutcomes(entry, shape, broken, `{"a": 1`)
	require.True(t, *entry.ToolCallInvalid)
	require.True(t, *entry.StructuredOutputInvalid)

	// stopped at the caller's token limit, or by a filter: not the model's error, not counted
	for _, reason := range []string{"length", "max_tokens", "max_output_tokens", "content_filter"} {
		entry := &logstore.Log{StopReason: schemas.Ptr(reason)}
		applyOutcomes(entry, shape, broken, `{"a": 1`)
		require.Nil(t, entry.ToolCallInvalid, reason)
		require.Nil(t, entry.StructuredOutputInvalid, reason)
	}
}

func TestStructuredOutputInvalid_ChecksTheReplyAgainstTheRequestsSchema(t *testing.T) {
	schema := []byte(`{"type":"object","properties":{"city":{"type":"string"},"temp":{"type":"number"}},
		"required":["city","temp"],"additionalProperties":false}`)
	asked := requestShape{WantsJSON: true, JSONSchema: schema}

	require.False(t, *structuredOutputInvalid(asked, `{"city":"Riyadh","temp":41.5}`))
	// parses, but does not match: a missing field, a wrong type, an extra field
	require.True(t, *structuredOutputInvalid(asked, `{"city":"Riyadh"}`))
	require.True(t, *structuredOutputInvalid(asked, `{"city":"Riyadh","temp":"hot"}`))
	require.True(t, *structuredOutputInvalid(asked, `{"city":"Riyadh","temp":41,"x":1}`))
	// text after the value is not JSON
	require.True(t, *structuredOutputInvalid(asked, `{"city":"Riyadh","temp":41} thanks`))

	// a schema that does not compile is the caller's mistake: only parsing counts
	broken := requestShape{WantsJSON: true, JSONSchema: []byte(`{"type": 12}`)}
	require.False(t, *structuredOutputInvalid(broken, `{"anything": true}`))
	require.True(t, *structuredOutputInvalid(broken, `{"anything":`))
}

func TestCompileResponseSchema_NeverReadsAFileOrTheNetwork(t *testing.T) {
	// a file the schema points at: were it read, the reply below would be checked against it
	dir := t.TempDir()
	path := filepath.Join(dir, "evil.json")
	require.NoError(t, os.WriteFile(path, []byte(`{"type":"string"}`), 0o600))
	for _, ref := range []string{"file://" + path, "https://example.com/schema.json", "http://127.0.0.1:1/x.json"} {
		_, err := compileResponseSchema([]byte(`{"$ref":"` + ref + `"}`))
		require.Error(t, err, ref)
	}
	// so such a request is checked for parsing only
	shape := requestShape{WantsJSON: true, JSONSchema: []byte(`{"$ref":"file://` + path + `"}`)}
	require.False(t, *structuredOutputInvalid(shape, `{"not":"a string"}`))
	// a local reference inside the schema still works
	local := requestShape{WantsJSON: true, JSONSchema: []byte(`{"$defs":{"n":{"type":"number"}},"$ref":"#/$defs/n"}`)}
	require.False(t, *structuredOutputInvalid(local, `3`))
	require.True(t, *structuredOutputInvalid(local, `"three"`))
}

func TestShapeOf_KeepsTheSchemaOfBothRequestFormats(t *testing.T) {
	var format interface{} = map[string]interface{}{"type": "json_schema", "json_schema": map[string]interface{}{
		"name": "weather", "strict": true, "schema": map[string]interface{}{"type": "object"},
	}}
	chat := &schemas.BifrostRequest{
		RequestType: schemas.ChatCompletionRequest,
		ChatRequest: &schemas.BifrostChatRequest{Params: &schemas.ChatParameters{ResponseFormat: &format}},
	}
	require.JSONEq(t, `{"type":"object"}`, string(shapeOf(chat).JSONSchema))

	responses := &schemas.BifrostRequest{
		RequestType: schemas.ResponsesRequest,
		ResponsesRequest: &schemas.BifrostResponsesRequest{Params: &schemas.ResponsesParameters{
			Text: &schemas.ResponsesTextConfig{Format: &schemas.ResponsesTextConfigFormat{
				Type: "json_schema", Name: schemas.Ptr("weather"),
				JSONSchema: &schemas.ResponsesTextConfigFormatJSONSchema{Type: schemas.Ptr("object"), Required: []string{"city"}},
			}},
		}},
	}
	got := shapeOf(responses)
	require.True(t, got.WantsJSON)
	require.JSONEq(t, `{"type":"object","required":["city"]}`, string(got.JSONSchema))

	// json_object carries no schema; a schema past the bound is not compiled
	var object interface{} = map[string]interface{}{"type": "json_object"}
	chat.ChatRequest.Params.ResponseFormat = &object
	require.Nil(t, shapeOf(chat).JSONSchema)
	require.Nil(t, boundedSchema([]byte(`"`+strings.Repeat("a", maxResponseSchemaBytes)+`"`)))
}
