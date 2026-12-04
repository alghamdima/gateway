package handlers

import (
	"encoding/base64"
	"fmt"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

// Image edits the way OpenRouter takes them (Lemru, 2026-12-01, C8): reference images on an image
// generation request, `input_references` (OpenRouter) or `input_images` (the engine's own field),
// and a `markup` overlay that marks where the edit applies. Such a request is an edit, sent to the
// provider's edit route: a provider that reads reference images only on its edit route (OpenAI)
// would otherwise drop them without a word. Only inline images (data: URIs) are taken: an
// http(s) image would be fetched by the gateway, of a size no hold can know.

// maxImageReferences is the most reference images a request may carry (OpenRouter's limit).
const maxImageReferences = 16

// imageReferenceOf decodes one reference: a data URI string, or an object whose `url` is one.
func imageReferenceOf(value any) ([]byte, error) {
	if object, ok := value.(map[string]any); ok {
		value = object["url"]
	}
	text, ok := value.(string)
	if !ok || text == "" {
		return nil, fmt.Errorf("each image reference must be a data URI, or an object with a url that is one")
	}
	if !strings.HasPrefix(text, "data:image/") {
		return nil, fmt.Errorf("image references must be sent inline as data:image/...;base64 URIs: URLs are not accepted")
	}
	comma := strings.IndexByte(text, ',')
	if comma < 0 || !strings.Contains(text[:comma], ";base64") {
		return nil, fmt.Errorf("an image reference data URI must be base64 encoded")
	}
	data, err := base64.StdEncoding.DecodeString(text[comma+1:])
	if err != nil || len(data) == 0 {
		return nil, fmt.Errorf("an image reference is not valid base64")
	}
	return data, nil
}

// takeImageReferences removes the reference images and the markup from a generation request and
// returns them decoded; none when the request carries no reference.
func takeImageReferences(params *schemas.ImageGenerationParameters) ([]schemas.ImageInput, []byte, error) {
	var values []any
	if raw, ok := params.ExtraParams["input_references"]; ok {
		delete(params.ExtraParams, "input_references")
		list, ok := raw.([]any)
		if !ok {
			return nil, nil, fmt.Errorf("input_references must be a list")
		}
		values = append(values, list...)
	}
	for _, image := range params.InputImages {
		values = append(values, image)
	}
	params.InputImages = nil
	var markup []byte
	if raw, ok := params.ExtraParams["markup"]; ok {
		delete(params.ExtraParams, "markup")
		decoded, err := imageReferenceOf(raw)
		if err != nil {
			return nil, nil, fmt.Errorf("markup: %w", err)
		}
		markup = decoded
	}
	if len(values) == 0 {
		if markup != nil {
			return nil, nil, fmt.Errorf("markup needs an image to apply to in input_references")
		}
		return nil, nil, nil
	}
	if len(values) > maxImageReferences {
		return nil, nil, fmt.Errorf("at most %d image references may be sent", maxImageReferences)
	}
	images := make([]schemas.ImageInput, 0, len(values))
	for _, value := range values {
		data, err := imageReferenceOf(value)
		if err != nil {
			return nil, nil, err
		}
		images = append(images, schemas.ImageInput{Image: data})
	}
	return images, markup, nil
}

// asImageEdit is a generation request with reference images, as the edit request the provider's
// edit route takes. Fallbacks are kept, as a generation's are.
func asImageEdit(req *schemas.BifrostImageGenerationRequest, images []schemas.ImageInput, markup []byte) *schemas.BifrostImageEditRequest {
	p := req.Params
	return &schemas.BifrostImageEditRequest{
		Provider: req.Provider,
		Model:    req.Model,
		Input:    &schemas.ImageEditInput{Images: images, Prompt: req.Input.Prompt},
		Params: &schemas.ImageEditParameters{
			Background: p.Background, Mask: markup, N: p.N, OutputCompression: p.OutputCompression,
			OutputFormat: p.OutputFormat, PartialImages: p.PartialImages, Quality: p.Quality,
			ResponseFormat: p.ResponseFormat, Size: p.Size, User: p.User, NegativePrompt: p.NegativePrompt,
			Seed: p.Seed, ExtraParams: p.ExtraParams,
		},
		Fallbacks: req.Fallbacks,
	}
}
