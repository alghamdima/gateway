package handlers

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

const pngURI = "data:image/png;base64,aGVsbG8="

// Reference images are taken from OpenRouter's input_references (strings or {url}) and the
// engine's input_images, with the markup, and removed from the generation's parameters.
func TestTakeImageReferences(t *testing.T) {
	params := &schemas.ImageGenerationParameters{
		InputImages: []string{pngURI},
		ExtraParams: map[string]any{
			"input_references": []any{pngURI, map[string]any{"url": pngURI}},
			"markup":           pngURI,
			"style":            "kept",
		},
	}
	images, markup, err := takeImageReferences(params)
	if err != nil || len(images) != 3 || string(images[0].Image) != "hello" || string(markup) != "hello" {
		t.Fatalf("images %d, markup %q, %v", len(images), markup, err)
	}
	if _, left := params.ExtraParams["input_references"]; left || params.InputImages != nil || params.ExtraParams["style"] != "kept" {
		t.Fatalf("parameters left: %+v", params)
	}
	edit := asImageEdit(&schemas.BifrostImageGenerationRequest{Provider: "openai", Model: "gpt-image-2",
		Input: &schemas.ImageGenerationInput{Prompt: "make it blue"}, Params: params}, images, markup)
	if edit.Input.Prompt != "make it blue" || len(edit.Input.Images) != 3 || string(edit.Params.Mask) != "hello" {
		t.Fatalf("edit: %+v", edit)
	}

	// none: a plain generation
	if images, markup, err := takeImageReferences(&schemas.ImageGenerationParameters{}); images != nil || markup != nil || err != nil {
		t.Fatalf("no references: %v %v %v", images, markup, err)
	}
}

func TestTakeImageReferences_RefusesWhatTheGatewayWouldFetchOrCannotRead(t *testing.T) {
	for _, tc := range []struct {
		name   string
		params *schemas.ImageGenerationParameters
		want   string
	}{
		{"an http URL", &schemas.ImageGenerationParameters{ExtraParams: map[string]any{"input_references": []any{"https://example.com/a.png"}}}, "URLs are not accepted"},
		{"not base64", &schemas.ImageGenerationParameters{ExtraParams: map[string]any{"input_references": []any{"data:image/png,raw"}}}, "base64"},
		{"markup alone", &schemas.ImageGenerationParameters{ExtraParams: map[string]any{"markup": pngURI}}, "needs an image"},
		{"too many", &schemas.ImageGenerationParameters{InputImages: make([]string, maxImageReferences+1)}, "at most"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := takeImageReferences(tc.params); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error %v, want %q", err, tc.want)
			}
		})
	}
}
