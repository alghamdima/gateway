package gemini

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/valyala/fasthttp"
)

// Gemini Omni video (Lemru, 2026-12-01, C8, docs/platform/plans/videos.md). Google shut Veo in the
// Gemini API on 2026-10-22; its video model there is Gemini Omni, made through the Interactions API
// (POST /interactions), not predictLongRunning. Measured on a live key:
//   - the call is synchronous (about 26 s for 3 s of 720p video) and answers with the usage it bills:
//     total_output_tokens (the video's: 5,792 a second at 720p), total_thought_tokens (billed as text
//     output) and total_input_tokens;
//   - the video is delivered as a Google-hosted file (response_format.delivery "uri", which Google
//     takes only with store: true), ACTIVE at once, kept 48 hours, downloaded and deleted through
//     the Files API;
//   - deleting the interaction, which holds the prompt for 55 days, leaves the file: it is deleted
//     right after the call.
// The video's id is the file's bare id (no slash), which tells it from a Veo operation's name.

// isOmniVideoModel reports whether a model makes video through the Interactions API.
func isOmniVideoModel(model string) bool {
	return strings.HasPrefix(model, "gemini-omni")
}

// isOmniVideoID reports whether a video id is an Omni file's (a Veo operation's name has slashes).
func isOmniVideoID(id string) bool {
	return id != "" && !strings.Contains(id, "/")
}

type omniResponseFormat struct {
	Type        string `json:"type"`
	Delivery    string `json:"delivery"`
	Duration    string `json:"duration,omitempty"`
	Resolution  string `json:"resolution,omitempty"`
	AspectRatio string `json:"aspect_ratio,omitempty"`
}

type omniInputPart struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mime_type,omitempty"`
}

type omniInteractionRequest struct {
	Model          string             `json:"model"`
	Input          any                `json:"input"`
	ResponseFormat omniResponseFormat `json:"response_format"`
	Store          bool               `json:"store"`
}

type omniInteraction struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Usage  *struct {
		TotalInputTokens   int `json:"total_input_tokens"`
		TotalOutputTokens  int `json:"total_output_tokens"`
		TotalThoughtTokens int `json:"total_thought_tokens"`
	} `json:"usage"`
	Steps []struct {
		Type    string `json:"type"`
		Content []struct {
			Type     string `json:"type"`
			URI      string `json:"uri"`
			MimeType string `json:"mime_type"`
		} `json:"content"`
	} `json:"steps"`
}

type omniFile struct {
	Name          string `json:"name"`
	State         string `json:"state"`
	CreateTime    string `json:"createTime"`
	VideoMetadata *struct {
		VideoDuration string `json:"videoDuration"`
	} `json:"videoMetadata"`
}

var omniFileIDPattern = regexp.MustCompile(`files/([A-Za-z0-9_-]+)`)

// omniFormatOf turns a size into Omni's resolution and aspect ratio: 1280x720 is 720p at 16:9.
func omniFormatOf(size string) (resolution, aspect string, err error) {
	width, height, ok := strings.Cut(size, "x")
	w, werr := strconv.Atoi(width)
	h, herr := strconv.Atoi(height)
	if !ok || werr != nil || herr != nil || w <= 0 || h <= 0 {
		return "", "", fmt.Errorf("size %q is not WIDTHxHEIGHT", size)
	}
	resolutions := map[int]string{360: "360p", 720: "720p", 1080: "1080p", 2160: "4k"}
	resolution, known := resolutions[min(w, h)]
	if !known {
		return "", "", fmt.Errorf("size %q is not one Gemini Omni makes", size)
	}
	if w >= h {
		return resolution, "16:9", nil
	}
	return resolution, "9:16", nil
}

// omniInputOf is the interaction's input: the prompt, with the reference image when there is one.
func omniInputOf(req *schemas.BifrostVideoGenerationRequest) (any, error) {
	if req.Input == nil {
		return nil, fmt.Errorf("a video needs a prompt")
	}
	if req.Input.InputReference == nil || *req.Input.InputReference == "" {
		return req.Input.Prompt, nil
	}
	reference := *req.Input.InputReference
	header, data, ok := strings.Cut(reference, ",")
	if !ok || !strings.HasPrefix(header, "data:") || !strings.HasSuffix(header, ";base64") {
		return nil, fmt.Errorf("the reference image must be a data:image/...;base64 URI")
	}
	mimeType := strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64")
	return []omniInputPart{{Type: "text", Text: req.Input.Prompt}, {Type: "image", Data: data, MimeType: mimeType}}, nil
}

// omniVideoGeneration makes a video with Gemini Omni: the interaction, synchronous, its video
// delivered as a file; the interaction is then deleted, so the prompt is not kept.
func (provider *GeminiProvider) omniVideoGeneration(ctx *schemas.BifrostContext, key schemas.Key, bifrostReq *schemas.BifrostVideoGenerationRequest) (*schemas.BifrostVideoGenerationResponse, *schemas.BifrostError) {
	input, err := omniInputOf(bifrostReq)
	if err != nil {
		return nil, providerUtils.NewBifrostBadRequestError(err.Error())
	}
	format := omniResponseFormat{Type: "video", Delivery: "uri"}
	var seconds string
	if params := bifrostReq.Params; params != nil {
		if params.Seconds != nil && *params.Seconds != "" {
			seconds = *params.Seconds
			format.Duration = seconds + "s"
		}
		if params.Size != "" {
			if format.Resolution, format.AspectRatio, err = omniFormatOf(params.Size); err != nil {
				return nil, providerUtils.NewBifrostBadRequestError(err.Error())
			}
		}
	}
	// Google takes no seed for Omni ("Unknown parameter 'seed'", measured): refused, not dropped
	if bifrostReq.Params != nil && bifrostReq.Params.Seed != nil {
		return nil, providerUtils.NewBifrostBadRequestError("seed is not available for Gemini Omni videos.")
	}
	body := omniInteractionRequest{Model: bifrostReq.Model, Input: input, ResponseFormat: format, Store: true}
	jsonData, err := json.Marshal(body)
	if err != nil {
		return nil, providerUtils.NewBifrostOperationError(schemas.ErrProviderRequestMarshal, err)
	}

	req := fasthttp.AcquireRequest()
	resp := fasthttp.AcquireResponse()
	defer fasthttp.ReleaseRequest(req)
	defer fasthttp.ReleaseResponse(resp)
	providerUtils.SetExtraHeaders(ctx, req, provider.networkConfig.ExtraHeaders, nil)
	req.SetRequestURI(provider.networkConfig.BaseURL + "/interactions")
	req.Header.SetMethod(http.MethodPost)
	req.Header.SetContentType("application/json")
	setGeminiAuthHeader(req, key.Value.GetValue())
	req.SetBody(jsonData)

	latency, bifrostErr, wait := providerUtils.MakeRequestWithContext(ctx, provider.client, req, resp)
	defer wait()
	if bifrostErr != nil {
		return nil, bifrostErr
	}
	if resp.StatusCode() != fasthttp.StatusOK {
		return nil, providerUtils.EnrichError(ctx, parseGeminiError(resp), nil, nil, false, false, latency)
	}
	raw, err := providerUtils.CheckAndDecodeBody(resp)
	if err != nil {
		return nil, providerUtils.NewBifrostOperationError(schemas.ErrProviderResponseDecode, err)
	}
	var interaction omniInteraction
	if err := json.Unmarshal(raw, &interaction); err != nil {
		return nil, providerUtils.NewBifrostOperationError(schemas.ErrProviderResponseDecode, err)
	}
	// the prompt is not kept at Google: the interaction goes, the video's file stays
	provider.omniDelete(ctx, key, "/interactions/"+interaction.ID)

	var fileID string
	for _, step := range interaction.Steps {
		for _, content := range step.Content {
			if content.Type == "video" {
				if match := omniFileIDPattern.FindStringSubmatch(content.URI); match != nil {
					fileID = match[1]
				}
			}
		}
	}
	// no video came back: an error, so nothing is held or recorded for a job that does not exist
	if interaction.Status != "completed" || fileID == "" {
		return nil, providerUtils.NewBifrostOperationError(fmt.Sprintf("Gemini Omni made no video (status %q).", interaction.Status), nil)
	}
	status := schemas.VideoStatusCompleted
	out := &schemas.BifrostVideoGenerationResponse{
		ID:        providerUtils.AddVideoIDProviderSuffix(fileID, provider.GetProviderKey()),
		Object:    "video",
		Model:     bifrostReq.Model,
		Status:    status,
		CreatedAt: time.Now().Unix(),
		Size:      bifrostReq.Params.Size,
	}
	if seconds != "" {
		out.Seconds = &seconds
	}
	if u := interaction.Usage; u != nil {
		out.Usage = &schemas.VideoUsage{OutputTokens: u.TotalOutputTokens, InputTokens: u.TotalInputTokens, ReasoningTokens: u.TotalThoughtTokens}
	}
	out.ExtraFields.Latency = latency.Milliseconds()
	return out, nil
}

// omniDelete deletes a resource at Google, on a best-effort basis: a failure is logged, not
// returned (the file expires in 48 hours, an interaction in 55 days).
func (provider *GeminiProvider) omniDelete(ctx *schemas.BifrostContext, key schemas.Key, path string) {
	req := fasthttp.AcquireRequest()
	resp := fasthttp.AcquireResponse()
	defer fasthttp.ReleaseRequest(req)
	defer fasthttp.ReleaseResponse(resp)
	req.SetRequestURI(provider.networkConfig.BaseURL + path)
	req.Header.SetMethod(http.MethodDelete)
	setGeminiAuthHeader(req, key.Value.GetValue())
	_, bifrostErr, wait := providerUtils.MakeRequestWithContext(ctx, provider.client, req, resp)
	defer wait()
	if bifrostErr != nil || resp.StatusCode() != fasthttp.StatusOK {
		provider.logger.Warn("gemini omni: could not delete %s (status %d)", path, resp.StatusCode())
	}
}

// omniFileGet reads a video's file: its state, and its duration.
func (provider *GeminiProvider) omniFileGet(ctx *schemas.BifrostContext, key schemas.Key, fileID string) (*omniFile, *schemas.BifrostError) {
	req := fasthttp.AcquireRequest()
	resp := fasthttp.AcquireResponse()
	defer fasthttp.ReleaseRequest(req)
	defer fasthttp.ReleaseResponse(resp)
	req.SetRequestURI(provider.networkConfig.BaseURL + "/files/" + fileID)
	req.Header.SetMethod(http.MethodGet)
	setGeminiAuthHeader(req, key.Value.GetValue())
	latency, bifrostErr, wait := providerUtils.MakeRequestWithContext(ctx, provider.client, req, resp)
	defer wait()
	if bifrostErr != nil {
		return nil, bifrostErr
	}
	if resp.StatusCode() != fasthttp.StatusOK {
		return nil, providerUtils.EnrichError(ctx, parseGeminiError(resp), nil, nil, false, false, latency)
	}
	var file omniFile
	if err := json.Unmarshal(resp.Body(), &file); err != nil {
		return nil, providerUtils.NewBifrostOperationError(schemas.ErrProviderResponseDecode, err)
	}
	return &file, nil
}

// omniVideoRetrieve reports an Omni video from its file: ACTIVE is made, FAILED failed.
func (provider *GeminiProvider) omniVideoRetrieve(ctx *schemas.BifrostContext, key schemas.Key, fileID string) (*schemas.BifrostVideoGenerationResponse, *schemas.BifrostError) {
	file, bifrostErr := provider.omniFileGet(ctx, key, fileID)
	if bifrostErr != nil {
		return nil, bifrostErr
	}
	status := schemas.VideoStatusInProgress
	switch file.State {
	case "ACTIVE":
		status = schemas.VideoStatusCompleted
	case "FAILED":
		status = schemas.VideoStatusFailed
	}
	out := &schemas.BifrostVideoGenerationResponse{
		ID:     providerUtils.AddVideoIDProviderSuffix(fileID, provider.GetProviderKey()),
		Object: "video",
		Status: status,
	}
	if created, err := time.Parse(time.RFC3339Nano, file.CreateTime); err == nil {
		out.CreatedAt = created.Unix()
		// Google keeps a generated file 48 hours
		expires := created.Add(48 * time.Hour).Unix()
		out.ExpiresAt = &expires
	}
	if file.VideoMetadata != nil {
		if seconds := strings.TrimSuffix(file.VideoMetadata.VideoDuration, "s"); seconds != "" {
			out.Seconds = &seconds
		}
	}
	return out, nil
}

// omniVideoDownload fetches an Omni video's bytes from its file.
func (provider *GeminiProvider) omniVideoDownload(ctx *schemas.BifrostContext, key schemas.Key, fileID string) (*schemas.BifrostVideoDownloadResponse, *schemas.BifrostError) {
	req := fasthttp.AcquireRequest()
	resp := fasthttp.AcquireResponse()
	defer fasthttp.ReleaseRequest(req)
	defer fasthttp.ReleaseResponse(resp)
	req.SetRequestURI(provider.networkConfig.BaseURL + "/files/" + fileID + ":download?alt=media")
	req.Header.SetMethod(http.MethodGet)
	setGeminiAuthHeader(req, key.Value.GetValue())
	latency, bifrostErr, wait := providerUtils.MakeRequestWithContext(ctx, provider.client, req, resp)
	defer wait()
	if bifrostErr != nil {
		return nil, bifrostErr
	}
	if resp.StatusCode() != fasthttp.StatusOK {
		return nil, providerUtils.EnrichError(ctx, parseGeminiError(resp), nil, nil, false, false, latency)
	}
	contentType := string(resp.Header.ContentType())
	if contentType == "" {
		contentType = "video/mp4"
	}
	return &schemas.BifrostVideoDownloadResponse{
		VideoID:     providerUtils.AddVideoIDProviderSuffix(fileID, provider.GetProviderKey()),
		Content:     append([]byte(nil), resp.Body()...),
		ContentType: contentType,
	}, nil
}
