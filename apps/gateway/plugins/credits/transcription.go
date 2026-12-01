package credits

import (
	"encoding/binary"
	"fmt"
	"math"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Speech to text (C8, ADR 0009): the hold is the most the request can cost, priced by the engine
// with the rates the answer is charged at (modelcatalog's CalculateTranscriptionCostForUsage), for
// any provider. A row prices a transcription by the seconds of audio (in, and some out), or by the
// audio and text tokens; the hold covers whichever the answer is charged by:
//   - the most seconds the file can hold: its bytes over the fewest bytes a second of audio can take
//     in any format (catalog_settings.transcription_min_bytes_per_second), since no duration a
//     file's headers claim can be trusted, except a PCM WAV file, timed from its own format;
//   - for a row priced by tokens, the staff-set most audio input and text output tokens a minute of
//     audio makes (catalog_model_endpoint.transcription_*_tokens_per_minute): without them the
//     model is refused.

// transcriptionFormats are the response formats that carry usage: text, srt and vtt answer with a
// plain body, which says nothing of what was used (OpenRouter refuses them too).
var transcriptionFormats = map[string]bool{"": true, "json": true, "verbose_json": true, "diarized_json": true}

// transcriptionBound is what one transcription request can use.
type transcriptionBound struct {
	// seconds is the most audio the file can hold
	seconds float64
	// promptTokens is the request's prompt, measured as the estimate measures text
	promptTokens int
	// audioTokens and outputTokens are the most tokens the audio can make; 0 without staff figures
	audioTokens, outputTokens int
}

// wavSeconds is the duration of a PCM WAV file from its own format, counting only the audio bytes
// the file holds; ok is false for anything else, which is then bounded by its bytes.
func wavSeconds(file []byte) (float64, bool) {
	if len(file) < 12 || string(file[0:4]) != "RIFF" || string(file[8:12]) != "WAVE" {
		return 0, false
	}
	var byteRate uint32
	for offset := 12; offset+8 <= len(file); {
		id := string(file[offset : offset+4])
		size := int(binary.LittleEndian.Uint32(file[offset+4 : offset+8]))
		body := offset + 8
		switch id {
		case "fmt ":
			if body+16 > len(file) || binary.LittleEndian.Uint16(file[body:body+2]) != 1 {
				return 0, false // not plain PCM: bounded by its bytes
			}
			byteRate = binary.LittleEndian.Uint32(file[body+8 : body+12])
		case "data":
			if byteRate == 0 {
				return 0, false
			}
			// the bytes actually there, whatever the chunk header says
			data := min(size, len(file)-body)
			return float64(data) / float64(byteRate), true
		}
		if size < 0 || body+size < body {
			return 0, false
		}
		offset = body + size + size%2
	}
	return 0, false
}

// transcriptionBoundOf reads a transcription request: the most seconds its file can hold, its
// measured prompt, and the most tokens that audio can make by the staff's figures.
func (p *Plugin) transcriptionBoundOf(req *schemas.BifrostRequest, offered *offeredModels) (transcriptionBound, error) {
	t := req.TranscriptionRequest
	if t == nil || t.Input == nil || len(t.Input.File) == 0 {
		return transcriptionBound{}, fmt.Errorf("transcription request carries no file")
	}
	var b transcriptionBound
	if params := t.Params; params != nil {
		if params.ResponseFormat != nil && !transcriptionFormats[strings.ToLower(*params.ResponseFormat)] {
			return transcriptionBound{}, unboundableError{reason: "response_format must be json or verbose_json: text, srt and vtt carry no usage."}
		}
		if params.Prompt != nil {
			b.promptTokens = (len(*params.Prompt) + p.inputBytesPerToken - 1) / p.inputBytesPerToken
		}
	}
	if seconds, ok := wavSeconds(t.Input.File); ok {
		b.seconds = seconds
	} else {
		minBytes := offered.transcriptionMinBytesPerSecond
		if minBytes <= 0 {
			return transcriptionBound{}, fmt.Errorf("the fewest bytes a second of audio can take is not loaded")
		}
		b.seconds = float64(len(t.Input.File)) / float64(minBytes)
	}
	b.seconds = math.Ceil(b.seconds)
	provider, model, _ := req.GetRequestFields()
	figures := offered.transcriptionFigures(provider, model)
	minutes := b.seconds / 60
	b.audioTokens = int(math.Ceil(minutes * float64(figures.audio)))
	b.outputTokens = int(math.Ceil(minutes * float64(figures.output)))
	return b, nil
}

// estimateTranscription is the most a transcription can cost, in micro-SAR at rateE6, rounded up.
func (p *Plugin) estimateTranscription(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b transcriptionBound) (int64, error) {
	provider, model, _ := req.GetRequestFields()
	if p.pricer.GetPricingEntryForModel(model, provider) == nil {
		return 0, fmt.Errorf("no price for %s/%s", provider, model)
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	price := func(usage schemas.TranscriptionUsage) float64 {
		return p.pricer.CalculateTranscriptionCostForUsage(&usage, provider, model, scopes)
	}
	tokens := func(audio, output int) schemas.TranscriptionUsage {
		return schemas.TranscriptionUsage{
			Type: "tokens", InputTokens: schemas.Ptr(audio + b.promptTokens), OutputTokens: schemas.Ptr(output),
			InputTokenDetails: &schemas.TranscriptionUsageInputTokenDetails{AudioTokens: audio, TextTokens: b.promptTokens},
		}
	}
	// a row priced by tokens charges more for more of them
	byTokens := price(tokens(2000, 2000)) > price(tokens(1000, 1000))
	if byTokens && (b.audioTokens == 0 || b.outputTokens == 0) {
		return 0, unboundableError{reason: "Transcriptions from this model cannot be priced before they are made yet."}
	}
	worst := price(schemas.TranscriptionUsage{Type: "duration", Seconds: schemas.Ptr(b.seconds)})
	if byTokens {
		worst = max(worst, price(tokens(b.audioTokens, b.outputTokens)))
	}
	if worst <= 0 {
		// a transcription is never the platform's to give away
		return 0, fmt.Errorf("no transcription price for %s/%s", provider, model)
	}
	return ceilMicroSAR(worst, rateE6)
}

// transcriptionUnreported reports whether a transcription answer said nothing of what it used.
func transcriptionUnreported(resp *schemas.BifrostResponse) bool {
	if resp == nil || resp.TranscriptionResponse == nil {
		return false
	}
	u := resp.TranscriptionResponse.Usage
	return u == nil || (u.Seconds == nil || *u.Seconds <= 0) && (u.InputTokens == nil || *u.InputTokens <= 0)
}

// countTranscriptionUsage puts on a transcription answer without usage what it is charged by: the
// duration it reports (verbose_json), or else the most seconds the file can hold, as held.
func countTranscriptionUsage(resp *schemas.BifrostResponse, held *hold) {
	seconds := held.transcriptionSeconds
	if d := resp.TranscriptionResponse.Duration; d != nil && *d > 0 {
		seconds = *d
	}
	resp.TranscriptionResponse.Usage = &schemas.TranscriptionUsage{Type: "duration", Seconds: schemas.Ptr(seconds)}
}
