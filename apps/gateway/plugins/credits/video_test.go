package credits

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/jobaccounting"
)

func videoPlugin(ledger *fakeLedger, perSecond map[string]float64) *Plugin {
	pricer := testPricer()
	pricer.videoPerSecond = perSecond
	p := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, {"openai", "sora-test"}, {"gemini", "veo-test"}, {"openai", "sora-unset"}})
	offered.videoHoldHours = 24
	offered.video = map[string]videoOptions{
		offerKey("openai", "sora-test"): {durations: []int{4, 8, 12}, sizes: []string{"720x1280", "1280x720"}},
		offerKey("gemini", "veo-test"):  {durations: []int{8}, sizes: []string{"1280x720"}},
	}
	p.offers = staticOffers{offered}
	p.offered.Store(&offered)
	return p
}

func videoRequest(model string, params *schemas.VideoGenerationParameters) *schemas.BifrostRequest {
	provider := schemas.OpenAI
	if strings.HasPrefix(model, "veo") {
		provider = schemas.Gemini
	}
	return &schemas.BifrostRequest{RequestType: schemas.VideoGenerationRequest, VideoGenerationRequest: &schemas.BifrostVideoGenerationRequest{
		Provider: provider, Model: model, Input: &schemas.VideoGenerationInput{Prompt: "a cat"}, Params: params,
	}}
}

// A video is held for exactly what runs: the seconds and size asked for, or the model's defaults,
// written into the request, for the video hold's lifetime, named after the request.
func TestVideo_IsHeldForWhatRuns(t *testing.T) {
	for name, tc := range map[string]struct {
		params      *schemas.VideoGenerationParameters
		wantSeconds string
		wantSize    string
		wantHeld    int64
	}{
		"the defaults when none is named": {nil, "4", "720x1280", 400_000},
		"what is asked for":               {&schemas.VideoGenerationParameters{Seconds: schemas.Ptr("12"), Size: "1280x720"}, "12", "1280x720", 1_200_000},
	} {
		t.Run(name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			req := videoRequest("sora-test", tc.params)
			// 0.10 USD a second, held at parity
			if _, sc, _ := videoPlugin(ledger, map[string]float64{"": 0.10}).PreLLMHook(testContext(testOrg), req); sc != nil {
				t.Fatalf("refused: %+v", sc.Error.Error)
			}
			params := req.VideoGenerationRequest.Params
			if params == nil || params.Seconds == nil || *params.Seconds != tc.wantSeconds || params.Size != tc.wantSize {
				t.Fatalf("sent %+v", params)
			}
			// to the micro-SAR: the price is a float, rounded up once
			if len(ledger.reserved) != 1 || ledger.reserved[0] < tc.wantHeld || ledger.reserved[0] > tc.wantHeld+1 || ledger.ttls[0] != 24*time.Hour {
				t.Errorf("held %v for %v, want %d for 24h", ledger.reserved, ledger.ttls, tc.wantHeld)
			}
			if h, ok := ledger.jobHolds["req_1"]; !ok || h.reservationID != "res_1" {
				t.Errorf("the hold is not named after the request: %+v", ledger.jobHolds)
			}
		})
	}
}

// What the estimate cannot price as the provider bills is refused before the provider is called.
func TestVideo_RefusesWhatCannotBeHeld(t *testing.T) {
	for name, tc := range map[string]struct {
		req  *schemas.BifrostRequest
		rate map[string]float64
		want string
	}{
		"seconds staff did not list":      {videoRequest("sora-test", &schemas.VideoGenerationParameters{Seconds: schemas.Ptr("20")}), map[string]float64{"": 0.1}, "seconds must be one of 4, 8, 12"},
		"a size staff did not list":       {videoRequest("sora-test", &schemas.VideoGenerationParameters{Size: "1792x1024"}), map[string]float64{"": 0.1}, "size must be one of"},
		"a model without staff's options": {videoRequest("sora-unset", nil), map[string]float64{"": 0.1}, "cannot be priced"},
		"a model without a video price":   {videoRequest("sora-test", nil), nil, "no video price"},
		"an upscale":                      {videoRequest("sora-test", &schemas.VideoGenerationParameters{Type: schemas.Ptr("upscale")}), map[string]float64{"": 0.1}, "Upscaling"},
		"an extra parameter":              {videoRequest("sora-test", &schemas.VideoGenerationParameters{ExtraParams: map[string]any{"quality": "max"}}), map[string]float64{"": 0.1}, "quality"},
	} {
		t.Run(name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			_, sc, _ := videoPlugin(ledger, tc.rate).PreLLMHook(testContext(testOrg), tc.req)
			if sc == nil || sc.Error == nil || sc.Error.Error == nil || !strings.Contains(sc.Error.Error.Message, tc.want) {
				t.Fatalf("want a refusal naming %q, got %+v", tc.want, sc)
			}
			if len(ledger.reserved) != 0 {
				t.Errorf("held %v", ledger.reserved)
			}
		})
	}
}

// A video is never charged when it is created, even answered made at once: only its report
// charges it, a failed one at nothing, once per provider job.
func TestVideo_ChargedOnlyByItsReport(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	p := videoPlugin(ledger, map[string]float64{"": 0.10})
	ctx := testContext(testOrg)
	if _, sc, _ := p.PreLLMHook(ctx, videoRequest("sora-test", nil)); sc != nil {
		t.Fatalf("refused: %+v", sc.Error.Error)
	}
	resp := &schemas.BifrostResponse{VideoGenerationResponse: &schemas.BifrostVideoGenerationResponse{ID: "video_1:openai", Status: "completed"}}
	_, _, _ = p.PostLLMHook(ctx, resp, nil)
	p.Cleanup()
	if len(ledger.settled) != 0 {
		t.Fatalf("charged at create: %+v", ledger.settled)
	}
	if err := p.ReportUsage(context.Background(), jobaccounting.UsageReport{Provider: schemas.OpenAI, Model: "sora-test", Cost: 0.40, JobID: "video_1", SourceRequestID: "req_1", Kind: "video"}); err != nil {
		t.Fatal(err)
	}
	if len(ledger.settled) != 1 || ledger.settled[0].Cost != 400_000 || ledger.settled[0].IdempotencyKey != "video:openai:video_1" ||
		ledger.settled[0].Metadata["request_type"] != string(schemas.VideoGenerationRequest) {
		t.Errorf("charged %+v", ledger.settled)
	}
}

// A Veo video is always asked for with audio, the price the list carries; a silent one is refused.
func TestVideo_VeoIsAskedForWithAudio(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	req := videoRequest("veo-test", nil)
	if _, sc, _ := videoPlugin(ledger, map[string]float64{"": 0.40}).PreLLMHook(testContext(testOrg), req); sc != nil {
		t.Fatalf("refused: %+v", sc.Error.Error)
	}
	if a := req.VideoGenerationRequest.Params.Audio; a == nil || !*a {
		t.Fatalf("sent audio %v", a)
	}
	silent := videoRequest("veo-test", &schemas.VideoGenerationParameters{Audio: schemas.Ptr(false)})
	_, sc, _ := videoPlugin(&fakeLedger{balance: 10 * usd}, map[string]float64{"": 0.40}).PreLLMHook(testContext(testOrg), silent)
	if sc == nil || sc.Error == nil || !strings.Contains(sc.Error.Error.Message, "without audio") {
		t.Fatalf("a silent Veo video: %+v", sc)
	}
}

// A model that bills its video by tokens (Gemini Omni) is also held for its prompt and the most
// thinking it can do, at its text rates; one that does not is held for the video alone.
func TestVideo_TokenMeteredVideoHoldsItsThinking(t *testing.T) {
	for _, metered := range []bool{false, true} {
		ledger := &fakeLedger{balance: 10 * usd}
		p := videoPlugin(ledger, map[string]float64{"": 0.10})
		p.pricer.(*fakePricer).videoTokenMetered = metered
		if _, sc, _ := p.PreLLMHook(testContext(testOrg), videoRequest("sora-test", nil)); sc != nil {
			t.Fatalf("refused: %+v", sc.Error.Error)
		}
		// 4 s at 0.10 USD, and for a metered model the 1,000 most output tokens at 2 USD a million
		want := int64(400_000)
		if metered {
			want += 2_000
		}
		if got := ledger.reserved[0]; got < want || got > want+5 {
			t.Errorf("metered %v: held %d, want about %d", metered, got, want)
		}
	}
}

// A model offered for video takes video requests only: its chat could make video at its text rate.
func TestVideo_AVideoModelTakesVideoRequestsOnly(t *testing.T) {
	content := "hello"
	chat := &schemas.BifrostRequest{RequestType: schemas.ChatCompletionRequest, ChatRequest: &schemas.BifrostChatRequest{
		Provider: schemas.OpenAI, Model: "sora-test", Params: &schemas.ChatParameters{MaxCompletionTokens: schemas.Ptr(10)},
		Input: []schemas.ChatMessage{{Role: schemas.ChatMessageRoleUser, Content: &schemas.ChatMessageContent{ContentStr: &content}}},
	}}
	_, sc, _ := videoPlugin(&fakeLedger{balance: 10 * usd}, map[string]float64{"": 0.1}).PreLLMHook(testContext(testOrg), chat)
	if sc == nil || sc.Error == nil || !strings.Contains(sc.Error.Error.Message, "video only") {
		t.Fatalf("a chat to a video model: %+v", sc)
	}
}
