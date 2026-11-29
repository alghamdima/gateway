package datasheet

import (
	"slices"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

// capabilityFlags are the datasheet's fields that say what a model takes in
// and gives out. The datasheet rarely carries an architecture block of its
// own (none of its 8,555 rows did on 2026-11-29), but most rows carry these.
type capabilityFlags struct {
	SupportsVision            *bool    `json:"supports_vision,omitempty"`
	SupportsPDFInput          *bool    `json:"supports_pdf_input,omitempty"`
	SupportsAudioInput        *bool    `json:"supports_audio_input,omitempty"`
	SupportsAudioOutput       *bool    `json:"supports_audio_output,omitempty"`
	SupportsVideoInput        *bool    `json:"supports_video_input,omitempty"`
	SupportedModalities       []string `json:"supported_modalities,omitempty"`
	SupportedOutputModalities []string `json:"supported_output_modalities,omitempty"`
}

// The modalities a model page names, in the order they are shown (OpenRouter's
// vocabulary: a PDF is a file, an embedding model outputs embeddings).
var (
	inputModalityOrder  = []string{"text", "image", "audio", "video", "file"}
	outputModalityOrder = []string{"text", "image", "audio", "video", "embeddings"}
)

// modeInputs and modeOutputs are what a request mode takes in and gives out
// before any capability flag adds to it.
var (
	modeInputs = map[string][]string{
		"chat": {"text"}, "responses": {"text"}, "completion": {"text"}, "decisions": {"text"},
		"realtime": {"text"}, "embedding": {"text"}, "moderation": {"text"}, "rerank": {"text"},
		"search": {"text"}, "evaluation": {"text"}, "image_generation": {"text"},
		"image_edit": {"text", "image"}, "video_generation": {"text"}, "audio_speech": {"text"},
		"audio_transcription": {"audio"}, "ocr": {"image", "file"},
	}
	modeOutputs = map[string][]string{
		"chat": {"text"}, "responses": {"text"}, "completion": {"text"}, "decisions": {"text"},
		"realtime": {"text"}, "moderation": {"text"}, "rerank": {"text"}, "search": {"text"},
		"evaluation": {"text"}, "embedding": {"embeddings"}, "image_generation": {"image"},
		"image_edit": {"image"}, "video_generation": {"video"}, "audio_speech": {"audio"},
		"audio_transcription": {"text"}, "ocr": {"text"},
	}
)

// deriveArchitecture builds a model's input and output modalities from its
// request mode and capability flags, for a row without an architecture block.
// It returns nil when neither the mode nor a flag says anything, so an
// unknown model stays unknown rather than being called text-only.
func deriveArchitecture(mode string, flags capabilityFlags) *schemas.Architecture {
	inputs := slices.Clone(modeInputs[mode])
	outputs := slices.Clone(modeOutputs[mode])

	for _, modality := range flags.SupportedModalities {
		inputs = append(inputs, inputName(modality))
	}
	for _, modality := range flags.SupportedOutputModalities {
		outputs = append(outputs, outputName(modality))
	}
	if isTrue(flags.SupportsVision) {
		inputs = append(inputs, "image")
	}
	if isTrue(flags.SupportsPDFInput) {
		inputs = append(inputs, "file")
	}
	if isTrue(flags.SupportsAudioInput) {
		inputs = append(inputs, "audio")
	}
	if isTrue(flags.SupportsVideoInput) {
		inputs = append(inputs, "video")
	}
	if isTrue(flags.SupportsAudioOutput) {
		outputs = append(outputs, "audio")
	}

	inputs = ordered(inputs, inputModalityOrder)
	outputs = ordered(outputs, outputModalityOrder)
	if len(inputs) == 0 || len(outputs) == 0 {
		return nil
	}
	modality := strings.Join(inputs, "+") + "->" + strings.Join(outputs, "+")
	return &schemas.Architecture{
		Modality:         &modality,
		InputModalities:  inputs,
		OutputModalities: outputs,
	}
}

func isTrue(value *bool) bool { return value != nil && *value }

// inputName maps the datasheet's names to the model page's: a PDF is a file.
func inputName(modality string) string {
	if modality == "pdf" {
		return "file"
	}
	return modality
}

// outputName maps the datasheet's names to the model page's: code is text.
func outputName(modality string) string {
	if modality == "code" {
		return "text"
	}
	return modality
}

// ordered keeps the known modalities of values, each once, in the given order.
func ordered(values, order []string) []string {
	out := []string{}
	for _, modality := range order {
		if slices.Contains(values, modality) {
			out = append(out, modality)
		}
	}
	return out
}
