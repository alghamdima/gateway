package credits

import (
	"fmt"
	"math"
	"unicode"
	"unicode/utf8"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Text to speech (C8, ADR 0009): the hold is the most the request can cost, priced by the engine
// with the rates the answer is charged at (modelcatalog's CalculateSpeechCostForUsage), for any
// provider. A row prices speech by the characters of the input, by the input tokens, by the
// output audio tokens or by the seconds of audio; the hold covers whichever the answer is charged
// by:
//   - the input as characters (counted as the providers that count their own count them: a Han
//     character twice, as Azure and MiniMax bill it) and as the request's measured tokens;
//   - for a row that prices output audio, the staff-set most output tokens or seconds per 1,000
//     characters of input (catalog_model_endpoint.speech_*_per_1k_chars), scaled for a slower
//     speed, or the model's own most output where the price list knows it, whichever is more
//     (the text can ask for slow speech, so its length alone does not bound the audio): with
//     neither, the model's speech is refused.

// speechBound is what one speech request can use.
type speechBound struct {
	// characters is the input as a provider may bill it
	characters int
	// promptTokens is the request measured as the estimate measures text
	promptTokens int
	// outputTokens and seconds are the most output audio the request can make; 0 when neither
	// staff's figure nor the model's most output is known
	outputTokens, seconds int
}

// speechOutputFloorCharacters is the shortest input the output bound is figured on: a provider makes
// some audio whatever the text (silence, a breath), so a few characters are held as a hundred.
const speechOutputFloorCharacters = 100

// speechMarkupAllowance is the most characters of markup a provider wraps the text in and bills:
// Azure's <prosody rate="..."> and </prosody> when a speed is asked (about 32 characters).
const speechMarkupAllowance = 64

// billableCharacters is the most characters a provider bills for text: every character once, a Han
// character twice (Azure Speech and MiniMax count it so), the escapes Azure bills in its SSML
// (& as &amp;, < as &lt;, > as &gt;), and the markup it adds for a speed.
func billableCharacters(text string, hasSpeed bool) int {
	count := utf8.RuneCountInString(text)
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Han, r):
			count++
		case r == '&':
			count += 4
		case r == '<', r == '>':
			count += 3
		}
	}
	if hasSpeed {
		count += speechMarkupAllowance
	}
	return count
}

// speechBoundOf reads a speech request: its input, as characters and as tokens, and the most audio
// it can make, by the staff's figures (slower speech making more) or the model's most output.
func (p *Plugin) speechBoundOf(req *schemas.BifrostRequest, offered *offeredModels) (speechBound, error) {
	speech := req.SpeechRequest
	if speech == nil || speech.Input == nil || speech.Input.Input == "" {
		return speechBound{}, fmt.Errorf("speech request carries no input")
	}
	promptTokens, _, err := p.measureInput("", "", speech)
	if err != nil {
		return speechBound{}, err
	}
	hasSpeed := speech.Params != nil && speech.Params.Speed != nil
	b := speechBound{characters: billableCharacters(speech.Input.Input, hasSpeed), promptTokens: promptTokens}
	slower := 1.0
	if speech.Params != nil && speech.Params.Speed != nil && *speech.Params.Speed > 0 && *speech.Params.Speed < 1 {
		slower = 1 / *speech.Params.Speed
	}
	provider, model, _ := req.GetRequestFields()
	figures := offered.speechFigures(provider, model)
	perInput := func(perThousand int) int {
		return int(math.Ceil(float64(max(b.characters, speechOutputFloorCharacters)) * float64(perThousand) / 1000 * slower))
	}
	b.outputTokens, b.seconds = perInput(figures.tokens), perInput(figures.seconds)
	// The text itself can ask for slower speech, so its length does not bound the audio (measured
	// at Google 2026-12-02: 1,000 characters made 995 to 8,685 audio tokens): the most the model
	// can put out does, where the price list knows it.
	if most := p.pricer.GetMaxOutputTokens(model, provider); most > 0 {
		b.outputTokens = max(b.outputTokens, most)
	}
	return b, nil
}

// estimateSpeech is the most a speech request can cost, in micro-SAR at rateE6, rounded up, and
// whether the model's row prices its output audio.
func (p *Plugin) estimateSpeech(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b speechBound) (int64, bool, error) {
	provider, model, _ := req.GetRequestFields()
	if p.pricer.GetPricingEntryForModel(model, provider) == nil {
		return 0, false, fmt.Errorf("no price for %s/%s", provider, model)
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	price := func(usage schemas.SpeechUsage) float64 {
		return p.pricer.CalculateSpeechCostForUsage(&usage, provider, model, scopes)
	}
	// a row that prices output audio charges more for more of it
	byTokens := price(schemas.SpeechUsage{OutputTokens: 2000}) > price(schemas.SpeechUsage{OutputTokens: 1000})
	bySeconds := price(schemas.SpeechUsage{AudioSeconds: 20}) > price(schemas.SpeechUsage{AudioSeconds: 10})
	// a row may price output both ways (gpt-4o-mini-tts: audio tokens, or seconds when no tokens
	// are reported); a provider reports one of them, so a figure for one priced unit bounds it
	hasTokens := byTokens && b.outputTokens > 0
	hasSeconds := bySeconds && b.seconds > 0
	if (byTokens || bySeconds) && !hasTokens && !hasSeconds {
		return 0, true, unboundableError{reason: "Speech from this model cannot be priced before it is made yet."}
	}
	// the input as the answer may report it, characters or tokens, with the most output it can
	// make, as tokens or as seconds: whichever the row charges, the dearest
	var worst float64
	for _, input := range []schemas.SpeechUsage{{InputChars: b.characters}, {InputTokens: b.promptTokens}} {
		for _, output := range []schemas.SpeechUsage{{OutputTokens: b.outputTokens}, {AudioSeconds: b.seconds}} {
			worst = max(worst, price(schemas.SpeechUsage{
				InputChars: input.InputChars, InputTokens: input.InputTokens,
				OutputTokens: output.OutputTokens, AudioSeconds: output.AudioSeconds,
			}))
		}
	}
	if worst <= 0 {
		// speech is never the platform's to give away
		return 0, false, fmt.Errorf("no speech price for %s/%s", provider, model)
	}
	amount, err := ceilMicroSAR(worst, rateE6)
	return amount, byTokens || bySeconds, err
}

// speechOutputUnreported reports whether a speech answer gave no output tokens and no seconds: on a
// row priced by its output audio it would cost nothing but its input (countSpeechUsage).
func speechOutputUnreported(resp *schemas.BifrostResponse) bool {
	if resp == nil || resp.SpeechResponse == nil {
		return false
	}
	u := resp.SpeechResponse.Usage
	return u == nil || u.OutputTokens <= 0 && u.AudioSeconds <= 0
}

// countSpeechUsage puts on a speech answer the output it is charged by when it reported none: the
// most the input could make by the staff's figures, as the hold held.
func countSpeechUsage(resp *schemas.BifrostResponse, held *hold) {
	if resp.SpeechResponse.Usage == nil {
		resp.SpeechResponse.Usage = &schemas.SpeechUsage{}
	}
	u := resp.SpeechResponse.Usage
	u.OutputTokens, u.AudioSeconds = held.speech.outputTokens, held.speech.seconds
	u.TotalTokens = u.InputTokens + u.OutputTokens
}
