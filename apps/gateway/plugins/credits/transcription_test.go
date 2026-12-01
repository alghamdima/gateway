package credits

import (
	"encoding/binary"
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// Speech to text (C8): the hold is the most audio the file can hold, the charge what was heard.

var transcriptionModel = [2]string{"openai", "stt-x"}

func transcriptionPlugin(ledger *fakeLedger, pricer *fakePricer, figures transcriptionFigures) *Plugin {
	plugin := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, transcriptionModel})
	offered.transcription = map[string]transcriptionFigures{offerKey(transcriptionModel[0], transcriptionModel[1]): figures}
	offered.transcriptionMinBytesPerSecond = 1000
	plugin.offers = staticOffers{offered}
	plugin.offered.Store(&offered)
	return plugin
}

func transcriptionRequest(file []byte, params *schemas.TranscriptionParameters) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{RequestType: schemas.TranscriptionRequest, TranscriptionRequest: &schemas.BifrostTranscriptionRequest{
		Provider: schemas.OpenAI, Model: transcriptionModel[1], Input: &schemas.TranscriptionInput{File: file, Filename: "clip.mp3"}, Params: params,
	}}
}

func transcriptionResponse(usage *schemas.TranscriptionUsage, duration *float64) *schemas.BifrostResponse {
	return &schemas.BifrostResponse{TranscriptionResponse: &schemas.BifrostTranscriptionResponse{
		Text: "hello", Usage: usage, Duration: duration,
		ExtraFields: schemas.BifrostResponseExtraFields{RequestType: schemas.TranscriptionRequest, Provider: schemas.OpenAI, OriginalModelRequested: transcriptionModel[1]},
	}}
}

// wav builds a PCM WAV file of seconds at byteRate bytes a second.
func wav(seconds, byteRate int) []byte {
	data := seconds * byteRate
	file := make([]byte, 44+data)
	copy(file[0:], "RIFF")
	binary.LittleEndian.PutUint32(file[4:], uint32(36+data))
	copy(file[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(file[16:], 16)
	binary.LittleEndian.PutUint16(file[20:], 1) // PCM
	binary.LittleEndian.PutUint16(file[22:], 1)
	binary.LittleEndian.PutUint32(file[24:], uint32(byteRate/2))
	binary.LittleEndian.PutUint32(file[28:], uint32(byteRate))
	binary.LittleEndian.PutUint16(file[32:], 2)
	binary.LittleEndian.PutUint16(file[34:], 16)
	copy(file[36:], "data")
	binary.LittleEndian.PutUint32(file[40:], uint32(data))
	return file
}

func TestTranscription_WavSecondsCountOnlyTheBytesThere(t *testing.T) {
	if seconds, ok := wavSeconds(wav(10, 32000)); !ok || seconds != 10 {
		t.Fatalf("10 s of 16 kHz PCM: %v %v", seconds, ok)
	}
	// a data chunk that claims more than the file holds is timed by what is there
	short := wav(10, 32000)[:44+32000]
	if seconds, ok := wavSeconds(short); !ok || seconds != 1 {
		t.Fatalf("truncated: %v %v", seconds, ok)
	}
	for _, file := range [][]byte{nil, []byte("ID3not-a-wav"), []byte("RIFF\x00\x00\x00\x00WAVE")} {
		if _, ok := wavSeconds(file); ok {
			t.Errorf("%q timed as a wav", file)
		}
	}
}

// A file is held for the most seconds it can hold, a WAV for its own duration; the charge is the
// seconds the provider reports.
func TestTranscription_HeldForTheMostAudioChargedForWhatWasHeard(t *testing.T) {
	pricer := testPricer()
	pricer.audioInputPerSecond = 0.0001
	for _, tc := range []struct {
		name    string
		file    []byte
		seconds float64
	}{
		{"a compressed file, by its bytes at 1,000 a second", make([]byte, 60_000), 60},
		{"a wav, by its own duration", wav(10, 32000), 10},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := transcriptionPlugin(ledger, pricer, transcriptionFigures{})
			ctx := testContext(testOrg)
			if _, sc, _ := plugin.PreLLMHook(ctx, transcriptionRequest(tc.file, nil)); sc != nil {
				t.Fatalf("refused: %+v", sc)
			}
			// rounded up, so a hair of float may add one micro-unit
			if want := int64(tc.seconds * 100); ledger.reserved[0] < want || ledger.reserved[0] > want+1 {
				t.Fatalf("held %d, want %d", ledger.reserved[0], want)
			}
			if _, _, err := plugin.PostLLMHook(ctx, transcriptionResponse(&schemas.TranscriptionUsage{Type: "duration", Seconds: schemas.Ptr(4.5)}, nil), nil); err != nil {
				t.Fatal(err)
			}
			if st := ledger.settled[0]; st.Cost != 450 || st.Metadata["audio_seconds"] != 4.5 || st.Metadata["usage_counted_by_gateway"] != nil {
				t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
			}
		})
	}
}

// An answer that reports nothing it used is charged its own duration, else the most the file holds.
func TestTranscription_AnAnswerWithoutUsageIsNotFree(t *testing.T) {
	pricer := testPricer()
	pricer.audioInputPerSecond = 0.0001
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := transcriptionPlugin(ledger, pricer, transcriptionFigures{})
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, transcriptionRequest(make([]byte, 60_000), nil))
	if _, _, err := plugin.PostLLMHook(ctx, transcriptionResponse(nil, schemas.Ptr(7.0)), nil); err != nil {
		t.Fatal(err)
	}
	if st := ledger.settled[0]; st.Cost != 700 || st.Metadata["usage_counted_by_gateway"] != true {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
}

// A row priced by tokens needs the staff's figures; a plain-text answer format and unknown
// parameters are refused, and the stream stays switched off.
func TestTranscription_RefusesWhatCannotBeBounded(t *testing.T) {
	tokens := testPricer()
	tokens.audioInputTokenRate = 6e-6
	ledger := &fakeLedger{balance: 10 * usd}
	_, sc, _ := transcriptionPlugin(ledger, tokens, transcriptionFigures{}).PreLLMHook(testContext(testOrg), transcriptionRequest(make([]byte, 6000), nil))
	if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
		t.Fatalf("token row without figures: %d %s", status, kind)
	}
	if _, sc, _ := transcriptionPlugin(&fakeLedger{balance: 10 * usd}, tokens, transcriptionFigures{audio: 600, output: 300}).PreLLMHook(testContext(testOrg), transcriptionRequest(make([]byte, 6000), nil)); sc != nil {
		t.Fatalf("token row with figures refused: %+v", sc)
	}

	seconds := testPricer()
	seconds.audioInputPerSecond = 0.0001
	for _, params := range []*schemas.TranscriptionParameters{
		{ResponseFormat: schemas.Ptr("srt")},
		{ExtraParams: map[string]any{"diarize": "true"}},
	} {
		_, sc, _ := transcriptionPlugin(&fakeLedger{balance: 10 * usd}, seconds, transcriptionFigures{}).PreLLMHook(testContext(testOrg), transcriptionRequest(make([]byte, 6000), params))
		if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
			t.Fatalf("%+v: %d %s", params, status, kind)
		}
		if params.ResponseFormat == nil && !strings.Contains(sc.Error.Error.Message, "diarize") {
			t.Fatalf("unknown parameter not named: %s", sc.Error.Error.Message)
		}
	}
	if classify(schemas.TranscriptionStreamRequest) != classUnsupported {
		t.Error("the transcription stream is served")
	}
	if countsTextTokens(schemas.TranscriptionRequest) {
		t.Error("a transcription counted as text tokens")
	}
}
