package datasheet

import (
	"slices"
	"testing"

	"github.com/bytedance/sonic"
)

// The datasheet says what a model takes in and gives out through its mode and
// supports_* flags; a parsed row carries it as the model's architecture.
func TestEntryUnmarshal_DerivesArchitectureFromModeAndFlags(t *testing.T) {
	cases := []struct {
		name    string
		row     string
		inputs  []string
		outputs []string
	}{
		{
			name:    "a chat model that reads images and PDFs",
			row:     `{"provider":"openai","mode":"chat","supports_vision":true,"supports_pdf_input":true}`,
			inputs:  []string{"text", "image", "file"},
			outputs: []string{"text"},
		},
		{
			name:    "listed modalities, a pdf named as a file and code as text",
			row:     `{"provider":"x","mode":"chat","supported_modalities":["text","image","pdf","video"],"supported_output_modalities":["text","code"]}`,
			inputs:  []string{"text", "image", "video", "file"},
			outputs: []string{"text"},
		},
		{
			name:    "audio in and out",
			row:     `{"provider":"openai","mode":"chat","supports_audio_input":true,"supports_audio_output":true}`,
			inputs:  []string{"text", "audio"},
			outputs: []string{"text", "audio"},
		},
		{
			name:    "an embedding model",
			row:     `{"provider":"openai","mode":"embedding"}`,
			inputs:  []string{"text"},
			outputs: []string{"embeddings"},
		},
		{
			name:    "an image model",
			row:     `{"provider":"openai","mode":"image_generation"}`,
			inputs:  []string{"text"},
			outputs: []string{"image"},
		},
		{
			name:    "a transcription model",
			row:     `{"provider":"openai","mode":"audio_transcription"}`,
			inputs:  []string{"audio"},
			outputs: []string{"text"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var entry Entry
			if err := sonic.Unmarshal([]byte(tc.row), &entry); err != nil {
				t.Fatal(err)
			}
			if entry.Architecture == nil {
				t.Fatal("no architecture")
			}
			if got := entry.Architecture.InputModalities; !slices.Equal(got, tc.inputs) {
				t.Errorf("inputs %v, want %v", got, tc.inputs)
			}
			if got := entry.Architecture.OutputModalities; !slices.Equal(got, tc.outputs) {
				t.Errorf("outputs %v, want %v", got, tc.outputs)
			}
		})
	}
}

func TestEntryUnmarshal_KeepsAnArchitectureTheRowGivesAndLeavesAnUnknownModelUnknown(t *testing.T) {
	var given Entry
	if err := sonic.Unmarshal([]byte(`{"provider":"x","mode":"chat","supports_vision":true,"architecture":{"input_modalities":["text"],"output_modalities":["text"]}}`), &given); err != nil {
		t.Fatal(err)
	}
	if got := given.Architecture.InputModalities; !slices.Equal(got, []string{"text"}) {
		t.Errorf("the row's own architecture was replaced: %v", got)
	}
	var unknown Entry
	if err := sonic.Unmarshal([]byte(`{"provider":"x"}`), &unknown); err != nil {
		t.Fatal(err)
	}
	if unknown.Architecture != nil {
		t.Errorf("a row with no mode and no flag got %+v", unknown.Architecture)
	}
}
