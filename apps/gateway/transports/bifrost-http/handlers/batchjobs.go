package handlers

import (
	"errors"
	"fmt"

	"github.com/fasthttp/router"
	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	"github.com/maximhq/bifrost/framework/configstore/tables"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/valyala/fasthttp"
)

// BatchJobHandler deletes what a batch keeps at its provider (Lemru, 2026-12-01, C8,
// docs/platform/plans/batches.md): its prompts and results, when the customer deletes the batch
// or the period staff keep them for ends. The control plane asks; the gateway calls the provider
// with the key that created the batch (lib.InternalJobContext, as the batch accounting polls it),
// whatever happened since to the customer's key.
type BatchJobHandler struct {
	client *bifrost.Bifrost
	store  configstore.ConfigStore
}

// NewBatchJobHandler builds the handler; a gateway without a config store answers 503.
func NewBatchJobHandler(client *bifrost.Bifrost, store configstore.ConfigStore) *BatchJobHandler {
	return &BatchJobHandler{client: client, store: store}
}

// RegisterRoutes registers the management route, behind the management API's auth.
func (h *BatchJobHandler) RegisterRoutes(r *router.Router, middlewares ...schemas.BifrostHTTPMiddleware) {
	r.DELETE("/api/batch-jobs/{provider}/{batch_id}", lib.ChainMiddlewares(h.deleteBatchJob, middlewares...))
}

// deleteBatchJob deletes a batch's files at the provider (its input, output and error files) where
// the provider keeps a batch in files (OpenAI, Azure), or the batch itself where the provider keeps
// it whole (Anthropic). A file or batch the provider no longer has is already deleted.
func (h *BatchJobHandler) deleteBatchJob(ctx *fasthttp.RequestCtx) {
	if h.store == nil || h.client == nil {
		SendError(ctx, fasthttp.StatusServiceUnavailable, "batch jobs need the config store")
		return
	}
	provider, _ := ctx.UserValue("provider").(string)
	batchID, _ := ctx.UserValue("batch_id").(string)
	job, err := h.store.GetProviderJob(ctx, tables.ProviderJobID(tables.ProviderJobKindBatch, provider, batchID))
	if errors.Is(err, configstore.ErrNotFound) {
		SendError(ctx, fasthttp.StatusNotFound, "batch job not found")
		return
	}
	if err != nil {
		SendError(ctx, fasthttp.StatusInternalServerError, fmt.Sprintf("read batch job: %v", err))
		return
	}
	jobCtx := lib.InternalJobContext(ctx, job.SelectedKeyID)
	var model *string
	if job.Model != "" {
		model = &job.Model
	}
	files := make([]string, 0, 3)
	for _, id := range []*string{&job.InputFileID, job.OutputFileID, job.ErrorFileID} {
		if id != nil && *id != "" {
			files = append(files, *id)
		}
	}
	deleted := make([]string, 0, len(files)+1)
	gone := func(bifrostErr *schemas.BifrostError) bool {
		return bifrostErr.StatusCode != nil && (*bifrostErr.StatusCode == fasthttp.StatusNotFound || *bifrostErr.StatusCode == fasthttp.StatusGone)
	}
	if len(files) > 0 {
		for _, id := range files {
			_, bifrostErr := h.client.FileDeleteRequest(jobCtx, &schemas.BifrostFileDeleteRequest{Provider: schemas.ModelProvider(job.Provider), Model: model, FileID: id})
			if bifrostErr != nil && !gone(bifrostErr) {
				SendBifrostError(ctx, bifrostErr)
				return
			}
			deleted = append(deleted, id)
		}
	} else {
		_, bifrostErr := h.client.BatchDeleteRequest(jobCtx, &schemas.BifrostBatchDeleteRequest{Provider: schemas.ModelProvider(job.Provider), Model: model, BatchID: job.JobID})
		if bifrostErr != nil && !gone(bifrostErr) {
			SendBifrostError(ctx, bifrostErr)
			return
		}
		deleted = append(deleted, job.JobID)
	}
	SendJSON(ctx, map[string]any{"deleted": deleted})
}
