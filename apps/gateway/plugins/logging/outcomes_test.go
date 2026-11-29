package logging

import (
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
