package server

import (
	"context"
	"fmt"
	"net/http"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	cstables "github.com/maximhq/bifrost/framework/configstore/tables"
	"github.com/maximhq/bifrost/framework/jobaccounting"
	"github.com/maximhq/bifrost/plugins/credits"
	"github.com/maximhq/bifrost/plugins/governance"
	"github.com/maximhq/bifrost/plugins/logging"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
)

type bifrostBatchResultFetcher struct {
	client *bifrost.Bifrost
}

func (f *bifrostBatchResultFetcher) RetrieveBatch(ctx context.Context, job *cstables.TableProviderJob) (*schemas.BifrostBatchRetrieveResponse, error) {
	if f == nil || f.client == nil {
		return nil, fmt.Errorf("bifrost client is nil")
	}
	if job == nil {
		return nil, fmt.Errorf("batch job is nil")
	}
	req := &schemas.BifrostBatchRetrieveRequest{
		Provider: schemas.ModelProvider(job.Provider),
		Model:    modelPtr(job.Model),
		BatchID:  job.JobID,
	}
	resp, bifrostErr := f.client.BatchRetrieveRequest(lib.InternalJobContext(ctx, job.SelectedKeyID), req)
	if bifrostErr != nil {
		return nil, jobaccounting.NewProviderCallError(bifrostErr)
	}
	return resp, nil
}

func (f *bifrostBatchResultFetcher) FetchBatchResults(ctx context.Context, job *cstables.TableProviderJob) (*schemas.BifrostBatchResultsResponse, error) {
	if f == nil || f.client == nil {
		return nil, fmt.Errorf("bifrost client is nil")
	}
	if job == nil {
		return nil, fmt.Errorf("batch job is nil")
	}
	req := &schemas.BifrostBatchResultsRequest{
		Provider: schemas.ModelProvider(job.Provider),
		Model:    modelPtr(job.Model),
		BatchID:  job.JobID,
	}
	resp, bifrostErr := f.client.BatchResultsRequest(lib.InternalJobContext(ctx, job.SelectedKeyID), req)
	if bifrostErr != nil {
		return nil, jobaccounting.NewProviderCallError(bifrostErr)
	}
	return resp, nil
}

func modelPtr(model string) *string {
	if model == "" {
		return nil
	}
	return &model
}

func (s *BifrostHTTPServer) WireBatchAccountingSweeper() {
	if s == nil || s.Client == nil || s.Config == nil {
		return
	}
	loggerPlugin, err := lib.FindPluginAs[*logging.LoggerPlugin](s.Config, logging.PluginName)
	if err != nil || loggerPlugin == nil {
		logger.Warn("batch accounting sweeper not wired: logging plugin not found (err=%v)", err)
		return
	}
	// The reporter must be cleared, not just left alone, when governance is gone:
	// this runs on reload, and a stale reporter keeps the logging plugin (and the
	// sweeper it is about to start, which snapshots it) reporting batch usage
	// through a torn-down plugin instance.
	var usageReporter jobaccounting.UsageReporter
	if governancePlugin, govErr := lib.FindPluginAs[governance.BaseGovernancePlugin](s.Config, s.getGovernancePluginName()); govErr == nil && governancePlugin != nil {
		if reporter, ok := governancePlugin.(jobaccounting.UsageReporter); ok {
			usageReporter = reporter
		}
	}
	// the credits ledger first (Lemru, 2026-12-01): a batch's hold is charged what it cost, then
	// governance's budgets are told; both are idempotent on the report, and an error retries the job
	if creditsPlugin, credErr := lib.FindPluginAs[*credits.Plugin](s.Config, credits.PluginName); credErr == nil && creditsPlugin != nil {
		usageReporter = jobaccounting.UsageReporters{creditsPlugin, usageReporter}
	}
	loggerPlugin.SetBatchUsageReporter(usageReporter)
	// Re-wire the settlement tracer on reload. No-op at first bootstrap (tracer not
	// built yet); Bootstrap calls it again once the tracer exists.
	s.setSettlementTracer()
	loggerPlugin.StartBatchAccountingSweeper(&bifrostBatchResultFetcher{client: s.Client}, time.Minute, s.Config.KVStore)
	// Video jobs finish in minutes, not hours, so their sweeper runs on a much
	// tighter tick than the batch one.
	loggerPlugin.StartVideoAccountingSweeper(&bifrostVideoRetriever{client: s.Client}, 30*time.Second, s.Config.KVStore)
	// Stored interactions (Gemini Deep Research runs) settle once, from their final read; this
	// sweeper reads the runs no client read to the end.
	loggerPlugin.StartInteractionAccountingSweeper(&bifrostInteractionPoller{client: s.Client}, time.Minute, s.Config.KVStore)
}

// setSettlementTracer gives the logging plugin the tracer for emitSettlementSpan.
// No-op until the tracing middleware exists. Re-run on reload to re-wire the rebuilt
// logging plugin (the tracer itself is stable).
func (s *BifrostHTTPServer) setSettlementTracer() {
	if s == nil || s.Config == nil || s.TracingMiddleware == nil {
		return
	}
	loggerPlugin, err := lib.FindPluginAs[*logging.LoggerPlugin](s.Config, logging.PluginName)
	if err != nil || loggerPlugin == nil {
		return
	}
	// Nil-check the concrete *tracing.Tracer so a missing tracer stays a nil interface
	// (not a non-nil interface wrapping a nil pointer, which would panic).
	tracer := s.TracingMiddleware.GetTracer()
	if tracer == nil {
		return
	}
	loggerPlugin.SetSettlementTracer(tracer)
}

type bifrostVideoRetriever struct {
	client *bifrost.Bifrost
}

func (f *bifrostVideoRetriever) RetrieveVideo(ctx context.Context, job *cstables.TableProviderJob) (*schemas.BifrostVideoGenerationResponse, error) {
	if f == nil || f.client == nil {
		return nil, fmt.Errorf("bifrost client is nil")
	}
	if job == nil {
		return nil, fmt.Errorf("video job is nil")
	}
	resp, bifrostErr := f.client.VideoRetrieveRequest(lib.InternalJobContext(ctx, job.SelectedKeyID), &schemas.BifrostVideoRetrieveRequest{
		Provider: schemas.ModelProvider(job.Provider),
		ID:       job.JobID,
	})
	if bifrostErr != nil {
		return nil, jobaccounting.NewProviderCallError(bifrostErr)
	}
	return resp, nil
}

type bifrostInteractionPoller struct {
	client *bifrost.Bifrost
}

// PollInteraction reads a stored interaction through passthrough, pinned to the key that created
// it: an interaction is stored under the project of the key that created it, so another key would
// be told it does not exist. A passthrough answers a provider error as a response, not an error,
// so a non-2xx status is turned into a ProviderCallError here for the settler to classify.
func (f *bifrostInteractionPoller) PollInteraction(ctx context.Context, job *cstables.TableProviderJob) (*schemas.BifrostPassthroughResponse, error) {
	if f == nil || f.client == nil {
		return nil, fmt.Errorf("bifrost client is nil")
	}
	if job == nil || job.Endpoint == "" {
		return nil, fmt.Errorf("interaction job has no poll path")
	}
	params := jobaccounting.InteractionParamsFromJob(job)
	resp, bifrostErr := f.client.Passthrough(lib.InternalJobContext(ctx, job.SelectedKeyID), schemas.ModelProvider(job.Provider), &schemas.BifrostPassthroughRequest{
		Model:      job.Model,
		Method:     http.MethodGet,
		Path:       job.Endpoint,
		APIVersion: params.APIVersion,
	})
	if bifrostErr != nil {
		return nil, jobaccounting.NewProviderCallError(bifrostErr)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, &jobaccounting.ProviderCallError{
			StatusCode: resp.StatusCode,
			Message:    fmt.Sprintf("interaction poll returned status %d: %s", resp.StatusCode, truncateForError(resp.Body)),
		}
	}
	return resp, nil
}

// truncateForError keeps a provider error body short enough for a job row's last_error.
func truncateForError(body []byte) string {
	const limit = 512
	if len(body) > limit {
		return string(body[:limit])
	}
	return string(body)
}
