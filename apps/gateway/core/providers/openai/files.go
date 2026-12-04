package openai

import (
	"bytes"
	"fmt"
	"strings"
	"time"

	"github.com/bytedance/sonic"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
)

// OpenAI File API Types

// OpenAIFileResponse represents an OpenAI file response.
type OpenAIFileResponse struct {
	ID            string              `json:"id"`
	Object        string              `json:"object"`
	Bytes         int64               `json:"bytes"`
	CreatedAt     int64               `json:"created_at"`
	ExpiresAt     *int64              `json:"expires_at,omitempty"`
	Filename      string              `json:"filename"`
	Purpose       schemas.FilePurpose `json:"purpose"`
	Status        string              `json:"status,omitempty"`
	StatusDetails *string             `json:"status_details,omitempty"`
}

// OpenAIFileListResponse represents the response from listing files.
type OpenAIFileListResponse struct {
	Object  string               `json:"object"`
	Data    []OpenAIFileResponse `json:"data"`
	HasMore bool                 `json:"has_more,omitempty"`
}

// OpenAIFileDeleteResponse represents the response from deleting a file.
type OpenAIFileDeleteResponse struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Deleted bool   `json:"deleted"`
}

// ToBifrostFileStatus converts OpenAI status to Bifrost status.
func ToBifrostFileStatus(status string) schemas.FileStatus {
	switch status {
	case "uploaded":
		return schemas.FileStatusUploaded
	case "processed", "completed":
		return schemas.FileStatusProcessed
	case "processing", "in_progress":
		return schemas.FileStatusProcessing
	case "error", "failed":
		return schemas.FileStatusError
	case "deleted", "cancelled":
		return schemas.FileStatusDeleted
	default:
		return schemas.FileStatus(status)
	}
}

// ToBifrostFileUploadResponse converts OpenAI file response to Bifrost file upload response.
func (r *OpenAIFileResponse) ToBifrostFileUploadResponse(latency time.Duration, sendBackRawRequest bool, sendBackRawResponse bool, rawRequest interface{}, rawResponse interface{}) *schemas.BifrostFileUploadResponse {
	resp := &schemas.BifrostFileUploadResponse{
		ID:             r.ID,
		Object:         r.Object,
		Bytes:          r.Bytes,
		CreatedAt:      r.CreatedAt,
		ExpiresAt:      r.ExpiresAt,
		Filename:       r.Filename,
		Purpose:        r.Purpose,
		Status:         ToBifrostFileStatus(r.Status),
		StatusDetails:  r.StatusDetails,
		StorageBackend: schemas.FileStorageAPI,
		ExtraFields: schemas.BifrostResponseExtraFields{
			Latency: latency.Milliseconds(),
		},
	}

	if sendBackRawRequest {
		resp.ExtraFields.RawRequest = rawRequest
	}

	if sendBackRawResponse {
		resp.ExtraFields.RawResponse = rawResponse
	}

	return resp
}

// ToBifrostFileRetrieveResponse converts OpenAI file response to Bifrost file retrieve response.
func (r *OpenAIFileResponse) ToBifrostFileRetrieveResponse(providerName schemas.ModelProvider, latency time.Duration, sendBackRawRequest bool, sendBackRawResponse bool, rawRequest interface{}, rawResponse interface{}) *schemas.BifrostFileRetrieveResponse {
	resp := &schemas.BifrostFileRetrieveResponse{
		ID:             r.ID,
		Object:         r.Object,
		Bytes:          r.Bytes,
		CreatedAt:      r.CreatedAt,
		ExpiresAt:      r.ExpiresAt,
		Filename:       r.Filename,
		Purpose:        r.Purpose,
		Status:         ToBifrostFileStatus(r.Status),
		StatusDetails:  r.StatusDetails,
		StorageBackend: schemas.FileStorageAPI,
		ExtraFields: schemas.BifrostResponseExtraFields{
			Latency: latency.Milliseconds(),
		},
	}

	if sendBackRawRequest {
		resp.ExtraFields.RawRequest = rawRequest
	}

	if sendBackRawResponse {
		resp.ExtraFields.RawResponse = rawResponse
	}
	return resp
}

// ConvertRequestsToJSONL converts batch request items to JSONL format.
// normalizeBatchChatItems rewrites each chat completion item of a batch the way the chat route
// sends a chat: read as OpenAI's chat request, made the engine's, and written back as OpenAI's
// request for the item's model and provider (ToOpenAIChatRequest), so a parameter the model takes
// under another name (max_tokens as max_completion_tokens) or not at all is sent as it would be
// on its own (Lemru, 2026-12-01).
func normalizeBatchChatItems(ctx *schemas.BifrostContext, provider schemas.ModelProvider, requests []schemas.BatchRequestItem) error {
	for i := range requests {
		item := &requests[i]
		if item.URL != string(schemas.BatchEndpointChatCompletions) || item.Body == nil {
			continue
		}
		raw, err := sonic.Marshal(item.Body)
		if err != nil {
			return fmt.Errorf("batch request %q: %w", item.CustomID, err)
		}
		var body OpenAIChatRequest
		if err := sonic.Unmarshal(raw, &body); err != nil {
			return fmt.Errorf("batch request %q: %w", item.CustomID, err)
		}
		chat := body.ToBifrostChatRequest(ctx)
		if chat == nil {
			return fmt.Errorf("batch request %q: no chat request", item.CustomID)
		}
		chat.Provider, chat.Model = provider, body.Model
		out := ToOpenAIChatRequest(ctx, chat)
		if out == nil {
			return fmt.Errorf("batch request %q: no chat request", item.CustomID)
		}
		encoded, err := sonic.Marshal(out)
		if err != nil {
			return fmt.Errorf("batch request %q: %w", item.CustomID, err)
		}
		normalized := map[string]any{}
		if err := sonic.Unmarshal(encoded, &normalized); err != nil {
			return fmt.Errorf("batch request %q: %w", item.CustomID, err)
		}
		item.Body = normalized
	}
	return nil
}

func ConvertRequestsToJSONL(requests []schemas.BatchRequestItem) ([]byte, error) {
	var buf bytes.Buffer
	for i, req := range requests {
		if strings.TrimSpace(req.CustomID) == "" {
			return nil, fmt.Errorf("batch request item %d: custom_id is required", i)
		}
		line, err := providerUtils.MarshalSorted(req)
		if err != nil {
			return nil, fmt.Errorf("batch request item %d: %w", i, err)
		}
		buf.Write(line)
		buf.WriteByte('\n')
	}
	return buf.Bytes(), nil
}
