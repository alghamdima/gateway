// Package credits is the gateway plugin that enforces the prepaid balance: it holds the
// maximum cost of each attempt before the provider is called and charges the real cost
// afterwards (docs/platform/adr/0001-credits-ledger.md, 0009-credits-plugin-hooks.md). The
// charge is the provider's cost at the USD to SAR rate staff set in the admin console, with no
// markup (0010-admin-controlled-pricing.md); the ledger is in micro-SAR (0017-sar-ledger.md).
//
// It fails closed. A request it cannot attribute to an organization, cannot price, or
// cannot record is refused, not served for free.
package credits

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/core/streamusage"
	"github.com/maximhq/bifrost/core/toolsearch"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// PluginName is the name the plugin is configured under.
const PluginName = "credits"

const (
	defaultReservationTTL     = 15 * time.Minute
	defaultInputBytesPerToken = 3
	ledgerTimeout             = 10 * time.Second
)

// Error types returned to the caller in the error's "type" field.
const (
	ErrorTypeInsufficientCredits = "insufficient_credits"
	ErrorTypeNoOrganization      = "credits_no_organization"
	ErrorTypeUnsupportedRequest  = "credits_unsupported_request"
	ErrorTypeUnpriced            = "credits_unpriced_model"
	// the one type of a model that is not offered, whichever check answers it: core's for a
	// provider it has no configuration for, governance's for a model the catalog does not know
	ErrorTypeNotOffered        = "model_not_offered"
	ErrorTypeLedgerUnavailable = "credits_ledger_unavailable"
	ErrorTypeKeyLimit          = "credits_key_limit"
	ErrorTypeWorkspaceBudget   = "credits_workspace_budget"
	ErrorTypeMemberBudget      = "credits_member_budget"
	ErrorTypeGuardrailBudget   = "credits_guardrail_budget"
	ErrorTypeKeyDisabled       = "credits_key_disabled"
)

// Config is the plugin's entry in the gateway config.
type Config struct {
	// DatabaseURL is the control plane database, reached as the gateway_ledger role.
	// "env.NAME" reads it from the environment.
	DatabaseURL string `json:"database_url"`
	// ReservationTTLSeconds is how long a hold lives before the reaper may release it.
	ReservationTTLSeconds int `json:"reservation_ttl_seconds"`
	// InputBytesPerToken turns the size of a request into an input token estimate.
	// Lower is more cautious: it holds more for the same request.
	InputBytesPerToken int `json:"input_bytes_per_token"`
}

// ledger is the part of Store the hooks use.
type ledger interface {
	OrganizationFor(ctx context.Context, customerID string) (string, bool, error)
	Reserve(ctx context.Context, organizationID, virtualKeyID string, amount int64, fx fxRate, ttl time.Duration) (string, ReserveOutcome, error)
	Settle(ctx context.Context, st Settlement) (SettleResult, error)
	Extend(ctx context.Context, reservationID string, ttl time.Duration) (bool, error)
	// MarkJob names a batch's hold after the request that created it; JobHold reads it back
	// when the batch's cost is reported (batch.go)
	MarkJob(ctx context.Context, reservationID, requestID string) error
	JobHold(ctx context.Context, requestID string) (jobHold, bool, error)
	Shortfall(ctx context.Context, organizationID, virtualKeyID string) (Shortfall, error)
	CountFree(ctx context.Context, organizationID, virtualKeyID string, inputTokens int) (FreeCount, error)
	CountRequest(ctx context.Context, organizationID string, reserveTokens int64) (RateCount, error)
	AddRateTokens(ctx context.Context, organizationID string, tokens int64) error
	SettleRateTokens(ctx context.Context, organizationID string, used, reserved int64, minute time.Time) error
}

// reaper releases holds whose settlement never arrived.
type reaper interface {
	Reap(ctx context.Context) (int64, error)
}

// pricer is the part of the model catalog the plugin uses.
type pricer interface {
	GetPricingEntryForModel(model string, provider schemas.ModelProvider) *modelcatalog.PricingEntry
	GetMaxOutputTokens(model string, provider schemas.ModelProvider) int
	CalculateCost(result *schemas.BifrostResponse, scopes *modelcatalog.PricingLookupScopes) float64
	CalculateCostForUsage(usage *schemas.BifrostLLMUsage, provider schemas.ModelProvider, model string, requestType schemas.RequestType, scopes *modelcatalog.PricingLookupScopes) float64
	// CalculateImageCostForUsage prices an image generation from a bare usage, size and quality, as
	// CalculateCost prices the image answer (images.go)
	CalculateImageCostForUsage(usage *schemas.ImageUsage, size, quality string, requestType schemas.RequestType, provider schemas.ModelProvider, model string, scopes *modelcatalog.PricingLookupScopes) float64
	// CalculateSpeechCostForUsage prices a speech request from a bare usage, as CalculateCost
	// prices the speech answer (speech.go)
	CalculateSpeechCostForUsage(usage *schemas.SpeechUsage, provider schemas.ModelProvider, model string, scopes *modelcatalog.PricingLookupScopes) float64
	// CalculateTranscriptionCostForUsage prices a transcription from a bare usage, as CalculateCost
	// prices the transcription answer (transcription.go)
	CalculateTranscriptionCostForUsage(usage *schemas.TranscriptionUsage, provider schemas.ModelProvider, model string, scopes *modelcatalog.PricingLookupScopes) float64
	// CalculateBatchCostDetailsForUsage prices a batch's request at the batch rate, as the engine's
	// batch accounting prices its results (batch.go)
	CalculateBatchCostDetailsForUsage(usage *schemas.BifrostLLMUsage, provider schemas.ModelProvider, model string, requestType schemas.RequestType, scopes *modelcatalog.PricingLookupScopes) modelcatalog.BatchCostDetails
	// CalculateVideoCostDetails prices a video from its dimensions, as the engine's video
	// accounting prices it once made (video.go)
	CalculateVideoCostDetails(dims modelcatalog.VideoPricingDimensions, provider schemas.ModelProvider, scopes *modelcatalog.PricingLookupScopes) modelcatalog.VideoCostDetails
	// PricingOverrideName names the pricing override that priced the attempt: the control
	// plane names each one after the version of its price table (docs/platform/adr/0018-model-price-table.md)
	PricingOverrideName(model string, requestType schemas.RequestType, scopes *modelcatalog.PricingLookupScopes) string
}

// Plugin implements schemas.LLMPlugin.
type Plugin struct {
	ledger ledger
	pricer pricer
	logger schemas.Logger
	rates  rateSource
	offers offerSource
	// rate is the USD to SAR rate new holds convert at; nil until the first load (rates.go)
	rate atomic.Pointer[fxRate]
	// offered is the set of published models; nil until the first load (offered.go)
	offered atomic.Pointer[offeredModels]
	// organizations caches gateway customer id -> organization id (organizations.go)
	organizations      sync.Map
	reservationTTL     time.Duration
	inputBytesPerToken int
	// refuseAll is set when the plugin could not be configured. It then refuses every
	// request with this reason, so a broken setup cannot serve traffic unaccounted.
	refuseAll  string
	pool       *pgxpool.Pool
	reaper     reaper
	background *background

	settleBackoff time.Duration
	shutdownGrace time.Duration
	// rateTokens counts the token counts still on their way to the database (ratelimit.go)
	rateTokens pendingWrites
}

// hold is what PreLLMHook leaves on the context for the matching PostLLMHook.
type hold struct {
	reservationID  string
	organizationID string
	requestType    schemas.RequestType
	// amount is the hold in micro-SAR
	amount int64
	// fx is fixed when the hold is taken, so the attempt is charged at the rate its hold was
	// sized for even if staff change it meanwhile
	fx fxRate
	// request and inputTokens are what an answer without usage is counted from
	// (countMissingUsage): the request as sent, and its input as the estimate measured it
	request     *schemas.BifrostRequest
	inputTokens int
	// imageTokensPerImage is set for an image model priced by tokens: the staff-set most tokens of
	// one image, which an image answer without usage is charged for (images.go)
	imageTokensPerImage int
	// speech is set for a speech model that prices its output audio: the most the input could make,
	// which an answer reporting no output is charged for (speech.go)
	speech *speechBound
	// transcriptionSeconds is the most audio a transcription's file can hold, which an answer
	// reporting nothing it used is charged for (transcription.go)
	transcriptionSeconds float64
	settled              atomic.Bool
	// when the hold's lifetime last started (unix nanoseconds): a stream that is still
	// running pushes it forward (keepAlive)
	renewedAt atomic.Int64
}

const holdContextKey schemas.BifrostContextKey = "credits-hold"

// Init builds the plugin. It does not return an error for a configuration it cannot use:
// the gateway only logs a plugin that fails to load and then serves without it, which here
// would mean serving for free. A misconfigured plugin loads and refuses every request.
func Init(ctx context.Context, config *Config, logger schemas.Logger, catalog *modelcatalog.ModelCatalog) (schemas.LLMPlugin, error) {
	plugin, err := build(ctx, config, logger, catalog)
	if err != nil {
		logger.Error("credits plugin is misconfigured and will refuse every request: %v", err)
		return Refusing(err.Error(), logger), nil
	}
	return plugin, nil
}

// Refusing returns a plugin that refuses every request with the given reason.
func Refusing(reason string, logger schemas.Logger) *Plugin {
	return &Plugin{refuseAll: reason, logger: logger}
}

func build(ctx context.Context, config *Config, logger schemas.Logger, catalog *modelcatalog.ModelCatalog) (*Plugin, error) {
	if config == nil {
		return nil, errors.New("no configuration")
	}
	if catalog == nil {
		return nil, errors.New("no model catalog: requests cannot be priced")
	}
	url := config.DatabaseURL
	if name, ok := strings.CutPrefix(url, "env."); ok {
		url = os.Getenv(name)
	}
	if url == "" {
		return nil, errors.New("database_url is empty")
	}
	// NewWithConfig does not connect: a database that is down at boot is a runtime
	// condition, handled per request by refusing.
	poolConfig, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("database_url: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("database pool: %w", err)
	}
	store := NewStore(pool)
	plugin := newPlugin(store, catalog, logger, config)
	plugin.pool = pool
	plugin.reaper = store
	plugin.rates = store
	plugin.offers = store
	// a failure is logged and retried by the refresh loop; until then requests are refused.
	// Bounded, so a database that is down delays the gateway's boot by seconds at most.
	bootCtx, cancelBoot := context.WithTimeout(ctx, rateBootTimeout)
	_ = plugin.refreshRate(bootCtx)
	_ = plugin.refreshOffered(bootCtx)
	cancelBoot()
	plugin.start(defaultSettleQueueSize, defaultSettleWorkers, defaultReapInterval)
	return plugin, nil
}

func newPlugin(l ledger, p pricer, logger schemas.Logger, config *Config) *Plugin {
	plugin := &Plugin{
		ledger:             l,
		pricer:             p,
		logger:             logger,
		reservationTTL:     defaultReservationTTL,
		inputBytesPerToken: defaultInputBytesPerToken,
		settleBackoff:      settleBackoff,
		shutdownGrace:      defaultShutdownGrace,
	}
	if config.ReservationTTLSeconds > 0 {
		plugin.reservationTTL = time.Duration(config.ReservationTTLSeconds) * time.Second
	}
	if config.InputBytesPerToken > 0 {
		plugin.inputBytesPerToken = config.InputBytesPerToken
	}
	return plugin
}

// GetName returns the plugin's name.
func (p *Plugin) GetName() string { return PluginName }

// Cleanup writes the settlements still queued, then closes the ledger connection.
func (p *Plugin) Cleanup() error {
	if p.background != nil {
		p.background.stop()
	}
	p.rateTokens.closeAndWait()
	if p.pool != nil {
		p.pool.Close()
	}
	return nil
}

// PreRequestHook does nothing: the plugin takes no part in routing.
func (p *Plugin) PreRequestHook(_ *schemas.BifrostContext, _ *schemas.BifrostRequest) error {
	return nil
}

// requestClass says how the plugin treats a request type.
type requestClass int

const (
	classUnsupported requestClass = iota // refused: it may cost money and cannot be bounded yet
	classFree                            // passes: it calls no model
	classBillable                        // held and charged
)

func classify(requestType schemas.RequestType) requestClass {
	switch requestType {
	case schemas.ListModelsRequest, schemas.ModelRetrieveRequest:
		return classFree
	case schemas.ChatCompletionRequest, schemas.ChatCompletionStreamRequest,
		schemas.ResponsesRequest, schemas.ResponsesStreamRequest,
		schemas.TextCompletionRequest, schemas.TextCompletionStreamRequest,
		schemas.EmbeddingRequest, schemas.ImageGenerationRequest, schemas.SpeechRequest,
		schemas.TranscriptionRequest, schemas.RerankRequest, schemas.ImageEditRequest,
		schemas.BatchCreateRequest, schemas.VideoGenerationRequest:
		return classBillable
	// reading, listing, cancelling or deleting a batch calls no model: what it ran is charged when
	// the engine's accounting reports it (batch.go)
	case schemas.BatchRetrieveRequest, schemas.BatchListRequest, schemas.BatchResultsRequest,
		schemas.BatchCancelRequest, schemas.BatchDeleteRequest,
		// nor reading, downloading, listing or deleting a video (video.go)
		schemas.VideoRetrieveRequest, schemas.VideoDownloadRequest, schemas.VideoListRequest, schemas.VideoDeleteRequest:
		return classFree
	default:
		return classUnsupported
	}
}

// PreLLMHook holds the maximum cost of this attempt, or refuses the request.
func (p *Plugin) PreLLMHook(ctx *schemas.BifrostContext, req *schemas.BifrostRequest) (*schemas.BifrostRequest, *schemas.LLMPluginShortCircuit, error) {
	if p.refuseAll != "" {
		return req, refuse(503, ErrorTypeLedgerUnavailable, "Credits are not configured on this gateway.", schemas.Refusal{
			LimitSource: schemas.LimitSourceService,
			Reason:      ReasonCreditsNotConfigured,
			RemedyHint:  "A problem on our side that retrying will not fix. Contact support.",
		}), nil
	}
	// each attempt has its own hold: a fallback shares the request's context, and a free fallback
	// after a paid attempt must not find that attempt's settled hold and be taken for paid
	ctx.ClearValue(holdContextKey)
	if req == nil {
		return req, refuse(400, ErrorTypeUnsupportedRequest, "The request is empty.", schemas.Refusal{
			LimitSource: schemas.LimitSourceRequestType,
			Reason:      ReasonRequestEmpty,
			RemedyHint:  "Send a request body.",
		}), nil
	}
	switch classify(req.RequestType) {
	case classFree:
		return req, nil, nil
	case classUnsupported:
		return req, requestTypeRefusal(req.RequestType), nil
	}

	offered := p.offered.Load()
	if offered == nil {
		return req, refuseLedgerUnavailable("Models could not be checked. Try again shortly."), nil
	}
	if provider, model, _ := req.GetRequestFields(); !offered.offers(provider, model) {
		return req, refuseNotOffered(), nil
	}
	// a model offered for video (staff set its durations and sizes) takes video requests only: its
	// chat could make video billed at its text rate, outside any bound (video.go)
	if provider, model, _ := req.GetRequestFields(); req.VideoGenerationRequest == nil && len(offered.videoOptions(provider, model).durations) > 0 {
		return req, refuseUnbounded("This model is offered for video only: send it to /api/v1/videos."), nil
	}

	customerID := bifrost.GetStringFromContext(ctx, schemas.BifrostContextKeyGovernanceCustomerID)
	if customerID == "" {
		return req, refuseNoOrganization(), nil
	}
	lookupCtx, cancelLookup := context.WithTimeout(context.Background(), ledgerTimeout)
	organizationID, mapped, err := p.organizationFor(lookupCtx, customerID)
	cancelLookup()
	if err != nil {
		p.logger.Error("credits: cannot resolve gateway customer %s: %v", customerID, err)
		return req, refuseLedgerUnavailable("Credits could not be checked. Try again shortly."), nil
	}
	if !mapped {
		return req, refuseNoOrganization(), nil
	}

	// the most tokens this request can use, reserved in the token limit as it is counted; a request
	// whose size cannot be told reserves none, and is refused by the estimate below anyway
	// allowance: the part of inputTokens held for what a provider adds, never charged (tokenBound)
	// ceiling: the most input tokens of a text request at a token for every byte (tokenBound)
	var inputTokens, outputTokens, allowance, ceiling int
	var boundErr error
	// images and speech are bounded by their own units (images.go, speech.go); the rest by tokens
	var image imageBound
	var speech speechBound
	var transcription transcriptionBound
	var rerank rerankBound
	var batch batchBound
	var video videoBound
	switch {
	case req.ImageGenerationRequest != nil || req.ImageEditRequest != nil:
		image, boundErr = p.imageBoundOf(req, offered)
		inputTokens, outputTokens = image.promptTokens, image.outputTokens()
	case req.SpeechRequest != nil:
		speech, boundErr = p.speechBoundOf(req, offered)
		inputTokens, outputTokens = speech.promptTokens, speech.outputTokens
	case req.TranscriptionRequest != nil:
		transcription, boundErr = p.transcriptionBoundOf(req, offered)
		inputTokens, outputTokens = transcription.promptTokens+transcription.audioTokens, transcription.outputTokens
	case req.RerankRequest != nil:
		rerank, boundErr = p.rerankBoundOf(req)
		inputTokens = rerank.tokens
	case req.BatchCreateRequest != nil:
		batch, boundErr = p.batchBoundOf(ctx, req, offered)
		inputTokens, outputTokens = batch.tokens()
	case req.VideoGenerationRequest != nil:
		video, boundErr = p.videoBoundOf(req, offered)
	default:
		inputTokens, outputTokens, allowance, ceiling, boundErr = p.tokenBound(req)
	}
	reserve := int64(0)
	// a batch runs over hours and takes no tokens from the per-minute limit (OpenRouter limits
	// batches by their number in progress); it counts as one request
	if boundErr == nil && req.BatchCreateRequest == nil && req.VideoGenerationRequest == nil {
		// as measured: what is held beyond it for a provider's own additions is no token of the limit
		reserve = int64(inputTokens - allowance + outputTokens)
	}
	// the rate limit before anything is priced or held: a request over it costs the ledger one statement
	if refusal := p.countRequest(ctx, req, organizationID, reserve); refusal != nil {
		return req, refusal, nil
	}

	rate := p.rate.Load()
	if rate == nil {
		return req, refuseLedgerUnavailable("Prices could not be loaded. Try again shortly."), nil
	}
	fx := *rate

	if reason := unboundable(ctx, req); reason != "" {
		return req, refuseUnbounded(string(reason)), nil
	}
	var amount int64
	var imageTokenPriced, speechOutputPriced bool
	switch {
	case (req.ImageGenerationRequest != nil || req.ImageEditRequest != nil || req.SpeechRequest != nil || req.TranscriptionRequest != nil || req.RerankRequest != nil || req.BatchCreateRequest != nil || req.VideoGenerationRequest != nil) && boundErr != nil:
		err = boundErr
	case req.ImageGenerationRequest != nil || req.ImageEditRequest != nil:
		amount, imageTokenPriced, err = p.estimateImage(ctx, req, fx.effectiveE6, image)
	case req.SpeechRequest != nil:
		amount, speechOutputPriced, err = p.estimateSpeech(ctx, req, fx.effectiveE6, speech)
	case req.TranscriptionRequest != nil:
		amount, err = p.estimateTranscription(ctx, req, fx.effectiveE6, transcription)
	case req.RerankRequest != nil:
		amount, err = p.estimateRerank(ctx, req, fx.effectiveE6, rerank)
	case req.BatchCreateRequest != nil:
		amount, err = p.estimateBatch(ctx, req, fx.effectiveE6, batch)
	case req.VideoGenerationRequest != nil:
		amount, err = p.estimateVideo(ctx, req, fx.effectiveE6, video)
	default:
		amount, err = p.estimate(ctx, req, fx.effectiveE6, inputTokens, outputTokens, ceiling, boundErr)
	}
	var cannotBound unboundableError
	if errors.As(err, &cannotBound) {
		return req, refuseUnbounded(string(cannotBound.reason)), nil
	}
	if err != nil {
		p.logger.Warn("credits: cannot estimate %s for organization %s: %v", req.RequestType, organizationID, err)
		return req, refuse(400, ErrorTypeUnpriced, "This model cannot be priced, so the request was not sent.", schemas.Refusal{
			LimitSource: schemas.LimitSourceCredits,
			Reason:      ReasonModelNotPriced,
			RemedyHint:  "Choose a model listed with a price on /api/v1/models.",
		}), nil
	}
	virtualKeyID := bifrost.GetStringFromContext(ctx, schemas.BifrostContextKeyGovernanceVirtualKeyID)
	if amount == 0 {
		// costs nothing: a free model, which takes no hold and settles nothing, but is counted
		return p.allowFree(ctx, req, organizationID, virtualKeyID, offered)
	}

	ledgerCtx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
	defer cancel()
	ttl := p.reservationTTL
	switch {
	case req.BatchCreateRequest != nil:
		// a batch's hold outlives the request: it settles when the batch has run (batch.go)
		ttl = batchHoldTTL(offered)
	case req.VideoGenerationRequest != nil:
		// as a video's, when the provider has made it (video.go)
		ttl = videoHoldTTL(offered)
	}
	reservationID, outcome, err := p.ledger.Reserve(ledgerCtx, organizationID, virtualKeyID, amount, fx, ttl)
	if err != nil {
		p.logger.Error("credits: reserve failed for organization %s: %v", organizationID, err)
		return req, refuseLedgerUnavailable("Credits could not be checked. Try again shortly."), nil
	}
	if outcome != Reserved {
		lower := "lower max_tokens"
		switch {
		case req.ImageGenerationRequest != nil || req.ImageEditRequest != nil:
			lower = "ask for fewer images"
		case req.SpeechRequest != nil:
			lower = "send shorter text"
		case req.TranscriptionRequest != nil:
			lower = "send shorter audio"
		case req.RerankRequest != nil:
			lower = "send fewer or shorter documents"
		case req.BatchCreateRequest != nil:
			lower = "send fewer requests or lower their max_tokens"
		case req.VideoGenerationRequest != nil:
			lower = "ask for a shorter or smaller video"
		}
		return req, p.refuseHold(organizationID, virtualKeyID, outcome, amount, lower), nil
	}

	if req.BatchCreateRequest != nil || req.VideoGenerationRequest != nil {
		// named before the provider is called: a job that runs is never without its hold
		requestID := bifrost.GetStringFromContext(ctx, schemas.BifrostContextKeyRequestID)
		if err := p.ledger.MarkJob(ledgerCtx, reservationID, requestID); err != nil {
			p.logger.Error("credits: cannot name the hold of job request %s: %v", requestID, err)
			p.settle(Settlement{ReservationID: reservationID, OrganizationID: organizationID, FX: fx, IdempotencyKey: "usage:" + reservationID})
			return req, refuseLedgerUnavailable("Credits could not be checked. Try again shortly."), nil
		}
	}

	held := &hold{
		reservationID:  reservationID,
		organizationID: organizationID,
		requestType:    req.RequestType,
		amount:         amount,
		fx:             fx,
		request:        heldRequest(req),
		inputTokens:    inputTokens - allowance,
	}
	if imageTokenPriced {
		held.imageTokensPerImage = image.tokensPerImage
	}
	if speechOutputPriced {
		held.speech = &speech
	}
	if req.TranscriptionRequest != nil {
		held.transcriptionSeconds = transcription.seconds
	}
	// nothing is kept at the provider: OpenAI keeps every Responses answer unless told not to
	// (bounds.go has refused a request that asks it to)
	if req.ResponsesRequest != nil {
		if req.ResponsesRequest.Params == nil {
			req.ResponsesRequest.Params = &schemas.ResponsesParameters{}
		}
		req.ResponsesRequest.Params.Store = schemas.Ptr(false)
	}
	held.renewedAt.Store(time.Now().UnixNano())
	ctx.SetValue(holdContextKey, held)
	return req, nil, nil
}

// PostLLMHook charges the attempt and releases its hold. For a stream it acts once, on the
// final chunk or on an error.
func (p *Plugin) PostLLMHook(ctx *schemas.BifrostContext, resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) (*schemas.BifrostResponse, *schemas.BifrostError, error) {
	held, _ := ctx.Value(holdContextKey).(*hold)
	if held == nil {
		// a free request: nothing to charge, but its tokens count in the rate limit
		if counted, _ := ctx.Value(rateContextKey).(*rated); counted != nil && isLastOfAttempt(ctx, counted.requestType, bifrostErr) {
			p.countTokens(ctx, resp, bifrostErr)
		}
		return resp, bifrostErr, nil
	}
	if bifrostErr == nil && bifrost.IsStreamRequestType(held.requestType) && !bifrost.IsFinalChunk(ctx) {
		p.keepAlive(held)
		return resp, bifrostErr, nil
	}
	// a batch the provider took runs for hours: its hold stays open until the engine's accounting
	// reports what it cost (ReportUsage); one the provider refused is released below, uncharged
	// (a video too: never charged here, even when the provider answers it made at once)
	if bifrostErr == nil && (held.requestType == schemas.BatchCreateRequest || held.requestType == schemas.VideoGenerationRequest) {
		return resp, bifrostErr, nil
	}
	if !held.settled.CompareAndSwap(false, true) {
		return resp, bifrostErr, nil
	}
	p.countTokens(ctx, resp, bifrostErr)

	requestType, provider, model, _ := bifrost.GetResponseFields(resp, bifrostErr)
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	var costUSD float64
	// an answer without usage is never free: its tokens are counted here (E2)
	estimated := countsTextTokens(held.requestType) && missingUsage(resp, bifrostErr)
	unitsCounted := false
	rerankTokenizer := ""
	if estimated {
		usage := p.countMissingUsage(ctx, held, model, resp)
		setUsage(resp, usage)
		p.logger.Warn("credits: %s/%s answered without usage; attempt %s was charged for %d tokens counted by the gateway",
			provider, model, held.reservationID, usage.TotalTokens)
	}
	switch {
	case resp != nil:
		costUSD = p.pricer.CalculateCost(resp, scopes)
		// images delivered without their output tokens, from a model priced only by tokens, cost
		// nothing: they are charged for the staff-set most tokens of each (a row with a per-image
		// rate charged the images delivered above)
		if held.imageTokensPerImage > 0 && imageOutputUnreported(resp) && p.imagesPriceNothing(resp, provider, model, scopes) {
			countImageUsage(resp, held)
			costUSD = p.pricer.CalculateCost(resp, scopes)
			unitsCounted = true
			p.logger.Warn("credits: %s/%s answered images without usage; attempt %s was charged for the most tokens of each image",
				provider, model, held.reservationID)
		}
		// speech that reported no output, from a model that prices it, is charged for the most its
		// input could make
		if held.speech != nil && speechOutputUnreported(resp) {
			countSpeechUsage(resp, held)
			costUSD = p.pricer.CalculateCost(resp, scopes)
			unitsCounted = true
			p.logger.Warn("credits: %s/%s answered speech without its output; attempt %s was charged for the most its input could make",
				provider, model, held.reservationID)
		}
		// a transcription that reported nothing it used is charged for its duration, or the most
		// seconds its file can hold
		if held.requestType == schemas.TranscriptionRequest && transcriptionUnreported(resp) {
			countTranscriptionUsage(resp, held)
			costUSD = p.pricer.CalculateCost(resp, scopes)
			unitsCounted = true
			p.logger.Warn("credits: %s/%s answered a transcription without usage; attempt %s was charged for its duration",
				provider, model, held.reservationID)
		}
		// a rerank that reported nothing it used is charged its searches and counted tokens
		if held.requestType == schemas.RerankRequest && rerankUsageUnreported(resp) {
			rerankTokenizer = countRerankUsage(resp, held, model)
			costUSD = p.pricer.CalculateCost(resp, scopes)
			unitsCounted = true
			p.logger.Warn("credits: %s/%s answered a rerank without usage; attempt %s was charged for its searches and counted tokens",
				provider, model, held.reservationID)
		}
	case bifrostErr != nil && bifrostErr.ExtraFields.BilledUsage != nil:
		// the provider billed for tokens before the attempt failed; for a stream
		// that was cancelled or timed out, the gateway counts the prompt and the
		// text already received (core/streamusage)
		costUSD = p.pricer.CalculateCostForUsage(bifrostErr.ExtraFields.BilledUsage, provider, model, requestType, scopes)
	}
	// the provider's cost converted at the hold's rate, with no markup, so one attempt is never
	// split between two rates; rounded half up to the nearest micro-SAR (the hold was rounded up)
	cost, err := toMicroSAR(costUSD, held.fx.effectiveE6)
	costMicroUSD, usdErr := toMicroUSD(costUSD)
	if err = errors.Join(err, usdErr); err != nil {
		// never guess a charge: release the hold and leave the difference to reconciliation
		p.logger.Error("credits: attempt %s for organization %s has an unusable cost and was not charged: %v", held.reservationID, held.organizationID, err)
		cost, costMicroUSD = 0, 0
	}
	// a failed attempt is never charged (owner, 2026-11-29, SPEC D7, as OpenRouter's "Zero
	// Completion Insurance"), even when the provider billed tokens before it failed: the platform
	// carries that cost, recorded on the hold (uncharged_cost_micro_usd) so reconciliation still
	// matches what the provider bills us. A reply the caller stopped is not a failure: as on
	// OpenRouter, what was received up to then is charged
	notCharged := bifrostErr != nil && cost > 0 &&
		schemas.ClassifyErrorType(bifrostErr, requestType) != schemas.ErrorTypeCallerCancelled
	// what the attempt cost, charged or not: the safety net compares it with the hold
	providerCost := cost
	if notCharged {
		cost = 0
	}

	requestID := bifrost.GetStringFromContext(ctx, schemas.BifrostContextKeyRequestID)
	settlement := Settlement{
		ReservationID:  held.reservationID,
		OrganizationID: held.organizationID,
		Cost:           cost,
		CostMicroUSD:   costMicroUSD,
		FX:             held.fx,
		// one reservation is one attempt, so its id identifies the attempt
		IdempotencyKey: "usage:" + held.reservationID,
		Reference:      requestID,
		Metadata: map[string]any{
			"provider_cost_usd": costUSD,
			"held":              held.amount,
			"provider":          string(provider),
			"model":             model,
			"request_type":      string(requestType),
			"fallback_index":    bifrost.GetIntFromContext(ctx, schemas.BifrostContextKeyFallbackIndex),
			"attempt":           bifrost.GetIntFromContext(ctx, schemas.BifrostContextKeyNumberOfRetries),
			"failed":            bifrostErr != nil,
		},
	}
	if notCharged {
		settlement.Metadata["provider_billed_not_charged"] = true
	}
	p.markOverHold(&settlement, providerCost)
	// the provider reported no usage: the tokens were counted by the gateway, with this tokenizer
	if estimated {
		settlement.Metadata["usage_counted_by_gateway"] = true
		if usage := usageOf(resp, bifrostErr); usage != nil && usage.Estimation != nil {
			settlement.Metadata["usage_tokenizer"] = usage.Estimation.Tokenizer
		}
	}
	if unitsCounted {
		settlement.Metadata["usage_counted_by_gateway"] = true
		settlement.Metadata["usage_tokenizer"] = "staff_ceiling"
		if rerankTokenizer != "" {
			settlement.Metadata["usage_tokenizer"] = rerankTokenizer
		}
	}
	// what a speech request read and made
	if resp != nil && resp.SpeechResponse != nil && resp.SpeechResponse.Usage != nil {
		if u := resp.SpeechResponse.Usage; u.InputChars > 0 {
			settlement.Metadata["input_characters"] = u.InputChars
		}
		if u := resp.SpeechResponse.Usage; u.AudioSeconds > 0 {
			settlement.Metadata["audio_seconds"] = u.AudioSeconds
		}
	}
	// how much audio a transcription read
	if resp != nil && resp.TranscriptionResponse != nil && resp.TranscriptionResponse.Usage != nil {
		if u := resp.TranscriptionResponse.Usage; u.Seconds != nil && *u.Seconds > 0 {
			settlement.Metadata["audio_seconds"] = *u.Seconds
		}
	}
	// what an image request made: how many, at what size and quality
	if resp != nil && resp.ImageGenerationResponse != nil {
		settlement.Metadata["images"] = len(resp.ImageGenerationResponse.Data)
		if params := resp.ImageGenerationResponse.ImageGenerationResponseParameters; params != nil {
			if params.Size != "" {
				settlement.Metadata["image_size"] = params.Size
			}
			if params.Quality != "" {
				settlement.Metadata["image_quality"] = params.Quality
			}
		}
	}
	// the price it was charged at: the pricing override that priced it, named after the
	// control plane's price version (ADR 0018); absent when the datasheet priced it alone
	if name := p.pricer.PricingOverrideName(model, requestType, scopes); name != "" {
		settlement.Metadata["price_override"] = name
	}
	// which provider key served the attempt: the ledger keeps it for good, as evidence
	// of where the request went (docs/platform/adr/0015-data-policy.md)
	if keyID := bifrost.GetStringFromContext(ctx, schemas.BifrostContextKeySelectedKeyID); keyID != "" {
		settlement.Metadata["provider_key_id"] = keyID
	}
	// token counts for the activity pages, which read the ledger (kept for good) rather
	// than the gateway's logs (kept for the retention window, ADR 0014)
	if usage := usageOf(resp, bifrostErr); usage != nil {
		settlement.Metadata["prompt_tokens"] = usage.PromptTokens
		settlement.Metadata["completion_tokens"] = usage.CompletionTokens
		settlement.Metadata["total_tokens"] = usage.TotalTokens
		settlement.Tokens = tokenDetailsOf(usage)
	}
	p.settle(settlement)
	// what the request was charged, every attempt summed as GET /api/v1/generation sums them: the
	// answer says it as usage.cost (transports lib.PublicShaper)
	charged, _ := ctx.Value(schemas.BifrostContextKeyChargedMicroSAR).(int64)
	ctx.SetValue(schemas.BifrostContextKeyChargedMicroSAR, charged+cost)
	return resp, bifrostErr, nil
}

// tokenBound is the most tokens a request can use: its input, measured, and the most output it
// may generate (the model's maximum, or the request's own lower limit, times the answers asked
// for). It is what the rate limit reserves and what the estimate prices.
//
// allowance is the part of inputTokens held beyond the input as measured: the prompt a provider
// adds to a request with tools (toolUsePromptTokens), and what its images are held for above
// their count in the measure (imageTokens). It is held, and never charged: an answer without
// usage is charged for the input as measured (countMissingUsage).
//
// ceiling is the most input tokens the request can be at a token for every byte, the hard limit of
// any tokenizer: the hold is priced at the tier it could reach (estimate).
func (p *Plugin) tokenBound(req *schemas.BifrostRequest) (inputTokens, outputTokens, allowance, ceiling int, err error) {
	provider, model, _ := req.GetRequestFields()
	if model == "" {
		return 0, 0, 0, 0, errors.New("request names no model")
	}
	body, outputLimit, generates, err := requestBody(req)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	inputTokens, shape, err := p.measureInput(provider, model, body)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	allowance = shape.imageAllowance
	ceiling = shape.ceiling
	if shape.tools {
		allowance += toolUsePromptTokens
		ceiling += toolUsePromptTokens
	}
	if generates {
		outputTokens = p.pricer.GetMaxOutputTokens(model, provider)
		if outputLimit != nil && *outputLimit > 0 && (outputTokens == 0 || *outputLimit < outputTokens) {
			outputTokens = *outputLimit
		}
		if outputTokens == 0 {
			return 0, 0, 0, 0, fmt.Errorf("%s/%s has no maximum output and the request sets none", provider, model)
		}
		// n and best_of generate that many answers, each up to the limit
		outputTokens *= shape.completions
	}
	// The gateway's own tool search (core/injectedtools.go) serves deferred tools for a model
	// without a search of its own by calling the model up to toolsearch.MaxTurns times in this one
	// attempt, each turn sent the input and every earlier turn's output, and the attempt is
	// charged for all of them.
	if req.RequestType == schemas.ResponsesRequest || req.RequestType == schemas.ResponsesStreamRequest {
		if toolsearch.Candidate(req.ResponsesRequest) && !toolsearch.NativeSupport(provider, model) {
			turns := toolsearch.MaxTurns
			inputTokens = turns*inputTokens + turns*(turns-1)/2*outputTokens
			ceiling = turns*ceiling + turns*(turns-1)/2*outputTokens
			outputTokens *= turns
			allowance *= turns
		}
	}
	return inputTokens + allowance, outputTokens, allowance, ceiling, nil
}

// priceTiers are the prompt sizes above which a price may carry dearer rates for the whole prompt
// and its output (the engine's long-context tiers, framework/modelcatalog/datasheet/types.go).
var priceTiers = []int{100_000, 128_000, 200_000, 272_000}

// estimate returns the most this attempt can cost, in micro-SAR at the effective rate rateE6,
// rounded up, from the request's token bound (tokenBound, measured once per attempt).
//
// The input is measured at inputBytesPerToken, and a tokenizer can make a token of every byte, so a
// prompt measured under a tier can be billed above it. When ceiling, the input at a token a byte,
// is above a tier whose rates are dearer, the whole hold is priced at that tier's rates.
func (p *Plugin) estimate(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, inputTokens, outputTokens, ceiling int, boundErr error) (int64, error) {
	provider, model, _ := req.GetRequestFields()
	if model == "" {
		return 0, errors.New("request names no model")
	}
	if p.pricer.GetPricingEntryForModel(model, provider) == nil {
		return 0, fmt.Errorf("no price for %s/%s", provider, model)
	}
	if boundErr != nil {
		return 0, boundErr
	}

	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	// The input may be written to the provider's prompt cache, dearer than plain input (Anthropic:
	// 1.25x for five minutes, 2x for an hour; OpenAI's 12-hour retention), whether the caller or
	// the gateway asked for it: the hold covers the dearest write. A model without a 1-hour or a
	// 12-hour rate prices that write at its five-minute rate, so that rate is covered too.
	dearest := func(input, output int) float64 {
		usage := &schemas.BifrostLLMUsage{PromptTokens: input, CompletionTokens: output, TotalTokens: input + output}
		cost := p.pricer.CalculateCostForUsage(usage, provider, model, req.RequestType, scopes)
		for _, ttl := range []schemas.ChatCachedWriteTokenDetails{{CachedWriteTokens1h: input}, {CachedWriteTokens12h: input}} {
			written := *usage
			written.PromptTokensDetails = &schemas.ChatPromptTokensDetails{CachedWriteTokens: input, CachedWriteTokenDetails: &ttl}
			cost = max(cost, p.pricer.CalculateCostForUsage(&written, provider, model, req.RequestType, scopes))
		}
		return cost
	}
	return ceilMicroSAR(tierCost(inputTokens, outputTokens, ceiling, dearest), rateE6)
}

// tierCost is the price of a hold of input and output tokens, at the dearest price tier the input
// could reach: ceiling is the most tokens it can be. price is the engine's, for a prompt and an
// output of those sizes.
func tierCost(input, output, ceiling int, price func(input, output int) float64) float64 {
	cost := price(input, output)
	for _, tier := range priceTiers {
		if input > tier || ceiling <= tier {
			continue
		}
		// the price is dearer above the tier when its first token costs more than a token does
		above := price(tier+1, output)
		if at := price(tier, output); above-at <= 2*(at-price(tier-1, output)) {
			continue
		}
		// the tier's rates for this hold: its output, and its input at the tier's price a token
		prompt := price(tier+1, 0)
		cost = max(cost, above-prompt+prompt*float64(input)/float64(tier+1))
	}
	return cost
}

// usageOf is the attempt's token usage: the response's, or what the provider billed for
// before the attempt failed. Nil when neither says.
func usageOf(resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) *schemas.BifrostLLMUsage {
	if usage := reportedUsage(resp); usage != nil {
		return usage
	}
	if bifrostErr != nil {
		return bifrostErr.ExtraFields.BilledUsage
	}
	return nil
}

// tokenDetailsOf reads the cached and reasoning counts out of a usage the gateway has normalized:
// the cache read is prompt_tokens_details.cached_read_tokens (what OpenAI calls cached_tokens),
// the cache write cached_write_tokens, reasoning completion_tokens_details.reasoning_tokens.
func tokenDetailsOf(usage *schemas.BifrostLLMUsage) *TokenDetails {
	details := &TokenDetails{}
	if p := usage.PromptTokensDetails; p != nil {
		details.CachedTokens = int64(p.CachedReadTokens)
		details.CacheWriteTokens = int64(p.CachedWriteTokens)
	}
	if c := usage.CompletionTokensDetails; c != nil {
		details.ReasoningTokens = int64(c.ReasoningTokens)
	}
	if details.ReasoningTokens == 0 && usage.ReasoningTokens > 0 {
		// a provider that reports reasoning at the top level, not yet folded in
		details.ReasoningTokens = int64(usage.ReasoningTokens)
	}
	return details
}

// keepAlive extends a streaming attempt's hold once a third of its lifetime has passed.
// The gateway puts no limit on how long a stream runs, only on the silence between its
// chunks, so a long stream can outlive a fixed hold. A released hold would free the
// money it covers for other requests, and stop counting against the key's limit, while
// the stream goes on spending it. The update runs off the stream's path.
func (p *Plugin) keepAlive(held *hold) {
	last := held.renewedAt.Load()
	now := time.Now().UnixNano()
	if time.Duration(now-last) < p.reservationTTL/3 || !held.renewedAt.CompareAndSwap(last, now) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), ledgerTimeout)
		defer cancel()
		if _, err := p.ledger.Extend(ctx, held.reservationID, p.reservationTTL); err != nil {
			p.logger.Warn("credits: cannot extend the hold of attempt %s for organization %s: %v", held.reservationID, held.organizationID, err)
		}
	}()
}

// requestBody is the part of a text request the estimate measures, the most output it asks for,
// and whether it generates output at all (an embedding does not).
func requestBody(req *schemas.BifrostRequest) (body any, outputLimit *int, generates bool, err error) {
	generates = true
	switch {
	case req.ChatRequest != nil:
		body = req.ChatRequest
		if req.ChatRequest.Params != nil {
			outputLimit = req.ChatRequest.Params.MaxCompletionTokens
		}
	case req.ResponsesRequest != nil:
		body = req.ResponsesRequest
		if req.ResponsesRequest.Params != nil {
			outputLimit = req.ResponsesRequest.Params.MaxOutputTokens
		}
	case req.TextCompletionRequest != nil:
		body = req.TextCompletionRequest
		if req.TextCompletionRequest.Params != nil {
			outputLimit = req.TextCompletionRequest.Params.MaxTokens
		}
	case req.EmbeddingRequest != nil:
		body = req.EmbeddingRequest
		generates = false
	default:
		return nil, nil, false, fmt.Errorf("request of type %s carries no body", req.RequestType)
	}
	return body, outputLimit, generates, nil
}

// measureInput is the input tokens of a request body as it is measured: its bytes over the
// configured bytes per token, plus otherImageTokens for each image part. It is what a free
// request's input is capped by and what an answer without usage is charged for. What the body is
// held for beyond it is in the shape: its images at their model's figure (imageAllowance), and the
// most tokens it could be (ceiling).
func (p *Plugin) measureInput(provider schemas.ModelProvider, model string, body any) (int, requestShape, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return 0, requestShape{}, fmt.Errorf("measure request: %w", err)
	}
	shape, reason, err := shapeOf(encoded)
	if err != nil {
		return 0, requestShape{}, err
	}
	if reason != "" {
		return 0, requestShape{}, unboundableError{reason: reason}
	}
	shape.ceiling = len(encoded) - shape.inlineImageBytes
	for _, detail := range shape.images {
		held := max(imageTokens(provider, model, detail), otherImageTokens)
		shape.imageAllowance += held - otherImageTokens
		shape.ceiling += held
	}
	return (len(encoded)+p.inputBytesPerToken-1)/p.inputBytesPerToken + len(shape.images)*otherImageTokens, shape, nil
}

// countsTextTokens reports whether a request type's answer is charged by text tokens, which the
// gateway can count when a provider reports none (E2). Images, speech and the rest are charged by
// their own units.
func countsTextTokens(requestType schemas.RequestType) bool {
	switch requestType {
	case schemas.ChatCompletionRequest, schemas.ChatCompletionStreamRequest,
		schemas.ResponsesRequest, schemas.ResponsesStreamRequest,
		schemas.TextCompletionRequest, schemas.TextCompletionStreamRequest,
		schemas.EmbeddingRequest:
		return true
	}
	return false
}

// reportedUsage is the usage an answer reports: the engine's normalized usage, and for the final
// chunk of a Responses stream (response.completed) the usage of the response it carries, which
// the normalized usage leaves to the accumulated result (2026-12-01: without it every Responses
// stream was taken for an answer without usage, and its tokens were not recorded).
func reportedUsage(resp *schemas.BifrostResponse) *schemas.BifrostLLMUsage {
	if usage := resp.NormalizedUsage(); usage != nil {
		return usage
	}
	if resp != nil && resp.ResponsesStreamResponse != nil && resp.ResponsesStreamResponse.Response != nil &&
		resp.ResponsesStreamResponse.Response.Usage != nil {
		return resp.ResponsesStreamResponse.Response.Usage.ToBifrostLLMUsage()
	}
	return nil
}

// missingUsage reports whether an attempt answered without saying what it used: a successful
// answer whose usage is absent or all zero. An answer always reads its prompt, so zero is never
// what it used. Before E2 (2026-11-30) such an answer cost nothing.
func missingUsage(resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) bool {
	if bifrostErr != nil || resp == nil {
		return false
	}
	usage := reportedUsage(resp)
	return usage == nil || usage.TotalTokens <= 0 && usage.PromptTokens <= 0 && usage.CompletionTokens <= 0
}

// heldRequest keeps what a hold reads later from the request: its type and payloads. The engine
// returns the request itself to its pool as soon as a stream starts (core/bifrost.go,
// handleStreamRequest), so a hold that kept the pointer would read a reset request, or another
// customer's, when the stream ends without usage.
func heldRequest(req *schemas.BifrostRequest) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{
		RequestType:           req.RequestType,
		ChatRequest:           req.ChatRequest,
		ResponsesRequest:      req.ResponsesRequest,
		TextCompletionRequest: req.TextCompletionRequest,
		RerankRequest:         req.RerankRequest,
	}
}

// countMissingUsage counts what an answer without usage used, as OpenRouter counts tokens itself:
// the engine's tokenizer for the model on the prompt and the answer's text (core/streamusage;
// for a stream, the text accumulated over its chunks). A prompt the tokenizer cannot count (an
// image part) is taken from the plugin's own measure of the input, which the hold was sized on.
func (p *Plugin) countMissingUsage(ctx *schemas.BifrostContext, held *hold, model string, resp *schemas.BifrostResponse) *schemas.BifrostLLMUsage {
	answer := resp
	if bifrost.IsStreamRequestType(held.requestType) {
		if accumulated := ctx.GetAccumulatedResponse(); accumulated != nil {
			answer = accumulated
		}
	}
	usage := streamusage.EstimateAnswer(held.request, model, answer)
	if usage == nil {
		usage = &schemas.BifrostLLMUsage{Estimation: &schemas.TokenUsageEstimation{Tokenizer: "bytes"}}
	}
	if !usage.Estimation.Prompt {
		usage.PromptTokens = held.inputTokens
		usage.Estimation.Prompt = true
	}
	usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
	return usage
}

// setUsage puts counted usage on the answer, so the caller, and every hook after this one, read
// the same numbers that were charged.
func setUsage(resp *schemas.BifrostResponse, usage *schemas.BifrostLLMUsage) {
	switch {
	case resp.ChatResponse != nil:
		resp.ChatResponse.Usage = usage
	case resp.TextCompletionResponse != nil:
		resp.TextCompletionResponse.Usage = usage
	case resp.ResponsesResponse != nil:
		resp.ResponsesResponse.Usage = usage.ToResponsesResponseUsage()
	case resp.EmbeddingResponse != nil:
		resp.EmbeddingResponse.Usage = usage
	}
}
