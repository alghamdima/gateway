package lib

import (
	"testing"

	"github.com/tidwall/gjson"
)

func charged(amount int64, ok bool) func() (int64, bool) {
	return func() (int64, bool) { return amount, ok }
}

// An answer is the platform's: its generation id, the model as the caller named it, what it was
// charged in SAR, and nothing of the engine's own accounting.
func TestPublicShape_AnAnswerIsThePlatforms(t *testing.T) {
	body := []byte(`{"id":"chatcmpl-abc","object":"chat.completion","model":"gpt-4o","speed":"standard","inference_geo":"us","tool_usage":{"web_search":{"num_requests":1}},` +
		`"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5,"tool_usage":{"x":1},"cost":{"total_cost":0.01}}}`)
	got := gjson.ParseBytes(publicShape(body, "r1", "openai/gpt-4o", charged(15112, true)))
	for path, want := range map[string]string{
		"id": "gen-r1", "model": "openai/gpt-4o", "usage.cost": "0.015112", "usage.is_byok": "false",
		"object": "chat.completion", "usage.total_tokens": "5",
	} {
		if got.Get(path).String() != want {
			t.Errorf("%s = %q, want %q", path, got.Get(path).String(), want)
		}
	}
	for _, gone := range []string{"tool_usage", "usage.tool_usage", "usage.cost.total_cost", "speed", "inference_geo"} {
		if got.Get(gone).Exists() {
			t.Errorf("%s is still there", gone)
		}
	}
}

// Before the request has settled, an answer says no cost rather than a wrong one, and drops the
// engine's.
func TestPublicShape_NoCostBeforeTheCharge(t *testing.T) {
	got := gjson.ParseBytes(publicShape([]byte(`{"id":"x","usage":{"total_tokens":1,"cost":{"total_cost":1}}}`), "r1", "m", charged(0, false)))
	if got.Get("usage.cost").Exists() || got.Get("usage.is_byok").Exists() {
		t.Fatalf("cost written before the charge: %s", got.Raw)
	}
}

// A stream event carries the answer under "response" (Responses) or "message" (Messages).
func TestPublicShape_StreamEvents(t *testing.T) {
	for _, key := range []string{"response", "message"} {
		body := []byte(`{"type":"x","` + key + `":{"id":"resp_1","model":"gpt-4o","tool_usage":{"web_search":1},"usage":{"input_tokens":1}}}`)
		got := gjson.ParseBytes(publicShape(body, "r1", "openai/gpt-4o", charged(2_000_000, true)))
		if got.Get(key+".id").String() != "gen-r1" || got.Get(key+".model").String() != "openai/gpt-4o" || got.Get(key+".usage.cost").Raw != "2.000000" {
			t.Errorf("%s: %s", key, got.Raw)
		}
		if got.Get(key + ".tool_usage").Exists() {
			t.Errorf("%s: tool_usage is still there: %s", key, got.Raw)
		}
		if got.Get("type").String() != "x" {
			t.Errorf("%s: the event type changed: %s", key, got.Raw)
		}
	}
}

// An error is the error object alone.
func TestPublicShape_AnErrorIsItsErrorObject(t *testing.T) {
	body := []byte(`{"is_bifrost_error":false,"status_code":400,"type":"x","error":{"message":"no","type":"invalid_request_error","code":"bad"}}`)
	got := gjson.ParseBytes(publicShape(body, "r1", "m", charged(1, true)))
	if len(got.Map()) != 1 || got.Get("error.message").String() != "no" || got.Get("error.code").String() != "bad" {
		t.Fatalf("got %s", got.Raw)
	}
}

// Images and transcriptions have no id: none is added.
func TestPublicShape_NoIDIsAdded(t *testing.T) {
	got := gjson.ParseBytes(publicShape([]byte(`{"text":"hi","usage":{"type":"duration","seconds":1}}`), "r1", "openai/gpt-transcribe", charged(1400, true)))
	if got.Get("id").Exists() || got.Get("model").Exists() || got.Get("usage.cost").Raw != "0.001400" || got.Get("usage.type").String() != "duration" {
		t.Fatalf("got %s", got.Raw)
	}
}

func TestPublicShaper_SSE(t *testing.T) {
	shape := PublicShaper(func(body []byte) []byte { return publicShape(body, "r1", "anthropic/claude", charged(0, false)) })
	got := shape.SSE("event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"model\":\"claude\"}}\n\n")
	want := "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"gen-r1\",\"model\":\"anthropic/claude\"}}\n\n"
	if got != want {
		t.Fatalf("got %q", got)
	}
}

func TestSarOf(t *testing.T) {
	for in, want := range map[int64]string{0: "0.000000", 15112: "0.015112", 1_000_000: "1.000000", 12_345_678: "12.345678"} {
		if got := sarOf(in); got != want {
			t.Errorf("sarOf(%d) = %s, want %s", in, got, want)
		}
	}
}
