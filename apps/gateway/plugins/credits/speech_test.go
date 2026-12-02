package credits

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// Text to speech (C8): the hold is the most the speech can cost, the charge what was read and made.

var speechModel = [2]string{"openai", "tts-x"}

// speechPlugin serves speechModel, with the staff's figures for its output audio.
func speechPlugin(ledger *fakeLedger, pricer *fakePricer, figures speechFigures) *Plugin {
	plugin := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, speechModel})
	offered.speech = map[string]speechFigures{offerKey(speechModel[0], speechModel[1]): figures}
	plugin.offers = staticOffers{offered}
	plugin.offered.Store(&offered)
	return plugin
}

func speechRequest(input string, params *schemas.SpeechParameters) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{RequestType: schemas.SpeechRequest, SpeechRequest: &schemas.BifrostSpeechRequest{
		Provider: schemas.OpenAI, Model: speechModel[1], Input: &schemas.SpeechInput{Input: input}, Params: params,
	}}
}

func speechResponse(usage *schemas.SpeechUsage) *schemas.BifrostResponse {
	return &schemas.BifrostResponse{SpeechResponse: &schemas.BifrostSpeechResponse{
		Audio: []byte("audio"), Usage: usage,
		ExtraFields: schemas.BifrostResponseExtraFields{RequestType: schemas.SpeechRequest, Provider: schemas.OpenAI, OriginalModelRequested: speechModel[1]},
	}}
}

// A row priced per character holds and charges the characters, a Han character counted twice as
// the providers that count their own bill it; nothing is marked counted by the gateway.
func TestSpeech_PerCharacterIsHeldAndChargedByCharacters(t *testing.T) {
	pricer := testPricer()
	pricer.perCharacter = 1e-5
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := speechPlugin(ledger, pricer, speechFigures{})
	ctx := testContext(testOrg)
	// 6 characters, 2 of them Han: 8 billable
	if _, sc, _ := plugin.PreLLMHook(ctx, speechRequest("ab中文cd", nil)); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if got := ledger.reserved[0]; got < 80 {
		t.Fatalf("held %d, want at least 80 (8 characters)", got)
	}
	if _, _, err := plugin.PostLLMHook(ctx, speechResponse(&schemas.SpeechUsage{InputChars: 6}), nil); err != nil {
		t.Fatal(err)
	}
	if st := ledger.settled[0]; st.Cost != 60 || st.Metadata["usage_counted_by_gateway"] != nil || st.Metadata["input_characters"] != 6 {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// A model whose most output the price list knows is held for that, whatever the length of its
// input and with no staff figure: the text itself can ask for slow speech (measured at Google,
// 1,000 characters made 995 to 8,685 audio tokens).
func TestSpeech_OutputAudioIsHeldForTheModelsMostOutput(t *testing.T) {
	pricer := testPricer()
	pricer.audioTokenRate = 1e-5
	pricer.maxOutput = 16_384
	ledger := &fakeLedger{balance: 10 * usd}
	if _, sc, _ := speechPlugin(ledger, pricer, speechFigures{}).PreLLMHook(testContext(testOrg), speechRequest("Read this very slowly.", nil)); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	// 16,384 output tokens x 0.00001 = 0.16384 USD, and the few tokens of input
	if got := ledger.reserved[0]; got < 163_840 || got > 164_000 {
		t.Fatalf("held %d, want a little over 163,840", got)
	}
	// a staff figure above a maximum the price list has too low is never lowered: 1,000
	// characters x 20 a character = 20,000 tokens, over the 16,384
	if _, sc, _ := speechPlugin(ledger, pricer, speechFigures{tokens: 20_000}).PreLLMHook(testContext(testOrg), speechRequest(strings.Repeat("a", 1000), nil)); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if got := ledger.reserved[1]; got < 200_000 {
		t.Fatalf("held %d, want at least 200,000", got)
	}
}

// A row that prices output audio, for a model whose most output is not known, needs the staff's
// figure for it, and is held for the most its input can make, more at a slower speed; an answer
// reporting no output is charged that most.
func TestSpeech_OutputAudioNeedsTheStaffFigure(t *testing.T) {
	pricer := testPricer()
	pricer.audioTokenRate = 1e-5
	pricer.maxOutput = 0
	input := strings.Repeat("a", 1000)

	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := speechPlugin(ledger, pricer, speechFigures{}).PreLLMHook(testContext(testOrg), speechRequest(input, nil))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
		t.Fatalf("refusal %d %s", status, kind)
	}

	ledger = &fakeLedger{balance: 10 * usd}
	plugin := speechPlugin(ledger, pricer, speechFigures{tokens: 5000})
	ctx := testContext(testOrg)
	// at half speed, 1,000 characters and the markup a speed adds (64): 1,064 x 5 x 2 = 10,640
	// output tokens x 0.00001 = 0.1064 USD, and the input
	if _, sc, _ := plugin.PreLLMHook(ctx, speechRequest(input, &schemas.SpeechParameters{Speed: schemas.Ptr(0.5)})); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if got := ledger.reserved[0]; got < 106_400 || got > 107_500 {
		t.Fatalf("held %d", got)
	}
	if _, _, err := plugin.PostLLMHook(ctx, speechResponse(&schemas.SpeechUsage{InputTokens: 250}), nil); err != nil {
		t.Fatal(err)
	}
	if st := ledger.settled[0]; st.Cost < 100_000 || st.Metadata["usage_counted_by_gateway"] != true {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// Parameters the hold cannot price, or that reach the provider's own resources, are refused by name.
func TestSpeech_UnknownParametersAreRefused(t *testing.T) {
	pricer := testPricer()
	pricer.perCharacter = 1e-5
	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := speechPlugin(ledger, pricer, speechFigures{}).PreLLMHook(testContext(testOrg),
		speechRequest("hello", &schemas.SpeechParameters{ExtraParams: map[string]any{"with_timestamps": true}}))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest || !strings.Contains(sc.Error.Error.Message, "with_timestamps") {
		t.Fatalf("refusal %d %s %s", status, kind, sc.Error.Error.Message)
	}
	if classify(schemas.SpeechStreamRequest) != classUnsupported {
		t.Error("the speech stream is served")
	}
}

// A speech answer, which reports no text tokens, is never taken for a text answer without usage.
func TestSpeech_IsNotCountedAsTextWithoutUsage(t *testing.T) {
	if countsTextTokens(schemas.SpeechRequest) || countsTextTokens(schemas.ImageGenerationRequest) {
		t.Fatal("speech or images counted as text tokens")
	}
}

// The characters held for cover what any provider bills: Han twice, Azure's escapes, and its
// markup for a speed.
func TestSpeech_BillableCharactersCoverEveryProvidersCount(t *testing.T) {
	for _, tc := range []struct {
		text     string
		hasSpeed bool
		expected int
	}{
		{"hello", false, 5}, {"中文", false, 4}, {"a & b", false, 9}, {"<x>", false, 9}, {"hi", true, 2 + speechMarkupAllowance},
	} {
		if got := billableCharacters(tc.text, tc.hasSpeed); got != tc.expected {
			t.Errorf("%q: %d, want %d", tc.text, got, tc.expected)
		}
	}
}
