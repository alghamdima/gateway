package credits

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// fakePricer prices by token: input and output rates are USD per token.
type fakePricer struct {
	inputRate, outputRate float64
	// batchRatio is the batch rate as a share of the standard one; 0: the model has no batch rate
	batchRatio float64
	// videoPerSecond is the USD of a second of video by size ("" for any size); none: no video rate
	videoPerSecond map[string]float64
	// videoTokenMetered gives the model a per-video-token rate (Gemini Omni's)
	videoTokenMetered bool
	maxOutput         int
	// cacheWrite1hRate is the USD of an input token written to the prompt cache for an hour; 0: input rate
	cacheWrite1hRate float64
	// tierInputRate and tierOutputRate price a prompt of more than tierTokens tokens (272,000 when
	// 0), as the engine's long-context tiers do (the whole prompt and its output); 0: no such tier
	tierTokens                    int
	tierInputRate, tierOutputRate float64
	unknown                       bool
	// cost overrides what a finished response costs; nil prices its usage
	cost *float64
	// override is the name of the pricing override that priced the attempt; "" for none
	override string
	// perImage is the USD of one image by quality ("" for any other); imageTokenRate the USD
	// of one output image token, 0 when images are not priced by tokens (images_test.go)
	perImage       map[string]float64
	imageTokenRate float64
	// imageInputTokenRate and perInputImage price an edit's reference images (images_test.go)
	imageInputTokenRate, perInputImage float64
	// perCharacter, audioTokenRate and perSecond price speech (speech_test.go)
	perCharacter, audioTokenRate, perSecond float64
	// audioInputPerSecond and audioInputTokenRate price transcriptions (transcription_test.go)
	audioInputPerSecond, audioInputTokenRate float64
}

// CalculateTranscriptionCostForUsage prices as the engine does: tokens where reported, else seconds.
func (f *fakePricer) CalculateTranscriptionCostForUsage(u *schemas.TranscriptionUsage, _ schemas.ModelProvider, _ string, _ *modelcatalog.PricingLookupScopes) float64 {
	if u.InputTokenDetails != nil && f.audioInputTokenRate > 0 && (u.InputTokenDetails.AudioTokens > 0 || u.InputTokenDetails.TextTokens > 0) {
		output := 0
		if u.OutputTokens != nil {
			output = *u.OutputTokens
		}
		return float64(u.InputTokenDetails.AudioTokens)*f.audioInputTokenRate + float64(u.InputTokenDetails.TextTokens)*f.inputRate + float64(output)*f.outputRate
	}
	if u.Seconds != nil {
		return *u.Seconds * f.audioInputPerSecond
	}
	return 0
}

// CalculateSpeechCostForUsage prices as the engine does: input by characters where the row prices
// them, else by tokens; output by audio tokens where reported, else by seconds.
func (f *fakePricer) CalculateSpeechCostForUsage(u *schemas.SpeechUsage, _ schemas.ModelProvider, _ string, _ *modelcatalog.PricingLookupScopes) float64 {
	cost := float64(u.InputTokens) * f.inputRate
	if u.InputChars > 0 && f.perCharacter > 0 {
		cost = float64(u.InputChars) * f.perCharacter
	}
	switch {
	case u.OutputTokens > 0:
		cost += float64(u.OutputTokens) * f.audioTokenRate
	case u.AudioSeconds > 0:
		cost += float64(u.AudioSeconds) * f.perSecond
	}
	return cost
}

// CalculateImageCostForUsage prices as the engine does: by tokens where the row prices them and
// the usage has them, else per image at the quality's rate.
func (f *fakePricer) CalculateImageCostForUsage(u *schemas.ImageUsage, _, quality string, _ schemas.RequestType, _ schemas.ModelProvider, _ string, _ *modelcatalog.PricingLookupScopes) float64 {
	// as the engine: the token breakdown where there is one, else the input tokens as text; reference
	// images by their tokens where the row prices them, else per image
	input := float64(u.InputTokens) * f.inputRate
	if d := u.InputTokensDetails; d != nil {
		input = float64(d.TextTokens)*f.inputRate + float64(d.ImageTokens)*f.imageInputTokenRate
	}
	if f.imageInputTokenRate == 0 && f.perInputImage > 0 {
		input += float64(u.NumInputImages) * f.perInputImage
	}
	if f.imageTokenRate > 0 && u.OutputTokens > 0 {
		// as the engine: the text and thinking tokens among them at the text rate
		text := 0
		if d := u.OutputTokensDetails; d != nil && d.ImageTokens+d.TextTokens > 0 {
			text = u.OutputTokens - d.ImageTokens
		}
		return input + float64(u.OutputTokens-text)*f.imageTokenRate + float64(text)*f.outputRate
	}
	images := 1
	if u.OutputTokensDetails != nil && u.OutputTokensDetails.NImages > 0 {
		images = u.OutputTokensDetails.NImages
	}
	rate, ok := f.perImage[quality]
	if !ok {
		rate = f.perImage[""]
	}
	return input + float64(images)*rate
}

func (f *fakePricer) GetPricingEntryForModel(string, schemas.ModelProvider) *modelcatalog.PricingEntry {
	if f.unknown {
		return nil
	}
	entry := &modelcatalog.PricingEntry{}
	if f.batchRatio > 0 {
		entry.InputCostPerTokenBatches = schemas.Ptr(f.inputRate * f.batchRatio)
	}
	if f.videoTokenMetered {
		entry.OutputCostPerVideoToken = schemas.Ptr(12e-6)
	}
	return entry
}
func (f *fakePricer) CalculateVideoCostDetails(dims modelcatalog.VideoPricingDimensions, _ schemas.ModelProvider, _ *modelcatalog.PricingLookupScopes) modelcatalog.VideoCostDetails {
	rate, ok := f.videoPerSecond[dims.Size]
	if !ok {
		rate, ok = f.videoPerSecond[""]
	}
	if !ok || dims.Seconds == nil {
		return modelcatalog.VideoCostDetails{}
	}
	return modelcatalog.VideoCostDetails{Cost: rate * float64(*dims.Seconds), Priced: true}
}
func (f *fakePricer) CalculateBatchCostDetailsForUsage(u *schemas.BifrostLLMUsage, provider schemas.ModelProvider, model string, requestType schemas.RequestType, s *modelcatalog.PricingLookupScopes) modelcatalog.BatchCostDetails {
	return modelcatalog.BatchCostDetails{Cost: f.CalculateCostForUsage(u, provider, model, requestType, s) * f.batchRatio}
}
func (f *fakePricer) GetMaxOutputTokens(string, schemas.ModelProvider) int { return f.maxOutput }
func (f *fakePricer) PricingOverrideName(string, schemas.RequestType, *modelcatalog.PricingLookupScopes) string {
	return f.override
}
func (f *fakePricer) CalculateCostForUsage(u *schemas.BifrostLLMUsage, _ schemas.ModelProvider, _ string, _ schemas.RequestType, _ *modelcatalog.PricingLookupScopes) float64 {
	cost := float64(u.PromptTokens)*f.inputRate + float64(u.CompletionTokens)*f.outputRate
	if tier := cmp.Or(f.tierTokens, 272_000); f.tierInputRate > 0 && u.PromptTokens > tier {
		cost = float64(u.PromptTokens)*f.tierInputRate + float64(u.CompletionTokens)*f.tierOutputRate
	}
	if d := u.PromptTokensDetails; f.cacheWrite1hRate > 0 && d != nil && d.CachedWriteTokenDetails != nil {
		cost += float64(d.CachedWriteTokenDetails.CachedWriteTokens1h) * (f.cacheWrite1hRate - f.inputRate)
	}
	return cost
}
func (f *fakePricer) CalculateCost(r *schemas.BifrostResponse, s *modelcatalog.PricingLookupScopes) float64 {
	if f.cost != nil {
		return *f.cost
	}
	if r.ChatResponse != nil && r.ChatResponse.Usage != nil {
		return f.CalculateCostForUsage(r.ChatResponse.Usage, "", "", "", s)
	}
	if rr := r.RerankResponse; rr != nil && rr.Usage != nil {
		return f.CalculateCostForUsage(rr.Usage, "", "", schemas.RerankRequest, s)
	}
	if t := r.TranscriptionResponse; t != nil && t.Usage != nil {
		return f.CalculateTranscriptionCostForUsage(t.Usage, "", "", s)
	}
	if speech := r.SpeechResponse; speech != nil && speech.Usage != nil {
		return f.CalculateSpeechCostForUsage(speech.Usage, "", "", s)
	}
	if image := r.ImageGenerationResponse; image != nil {
		usage := schemas.ImageUsage{}
		if image.Usage != nil {
			usage = *image.Usage.DeepCopy()
		}
		if usage.OutputTokensDetails == nil {
			usage.OutputTokensDetails = &schemas.ImageTokenDetails{NImages: len(image.Data)}
		}
		quality := ""
		if image.ImageGenerationResponseParameters != nil {
			quality = image.Quality
		}
		return f.CalculateImageCostForUsage(&usage, "", quality, r.ImageGenerationResponse.ExtraFields.RequestType, "", "", s)
	}
	return 0
}

// fakeLedger records calls and can be made to fail.
type fakeLedger struct {
	mu          sync.Mutex
	balance     int64
	reserved    []int64
	fxs         []fxRate // the rate each hold was taken at
	settled     []Settlement
	reserveErr  error
	settleErr   error
	reserveCall atomic.Int64
	ttls        []time.Duration    // the lifetime each hold was taken for
	jobHolds    map[string]jobHold // a batch's hold by the request that created it
	markErr     error
	virtualKeys []string // the key each Reserve call named
	keyLimited  bool     // refuse every hold as over the key's limit
	// workspaceLimited refuses every hold as over a budget of the key's workspace
	workspaceLimited bool

	unmapped  map[string]bool // customers OrganizationFor does not know
	lookupErr error
	lookups   int

	accountClosed  bool          // Settle finds no account: the organization was deleted
	settleFailures int           // fail this many Settle calls before succeeding
	settleGate     chan struct{} // when set, Settle waits until it is closed
	settleCall     atomic.Int64

	extended atomic.Int64 // Extend calls

	freePlan  bool      // refuse every hold as from an account on the Free plan
	free      FreeCount // what CountFree answers
	freeErr   error
	freeCalls atomic.Int64
	freeInput atomic.Int64 // the input CountFree was last given

	rateBreach   *RateBreach // when set, CountRequest refuses with it
	rateErr      error
	rateCalls    atomic.Int64
	rateTokens   atomic.Int64 // the tokens AddRateTokens was given, in all
	rateReserved atomic.Int64 // the tokens the last CountRequest reserved
	rateSettled  atomic.Int64 // used minus reserved, in all, from SettleRateTokens
	rateSettles  atomic.Int64 // how many reservations were settled
}

func (f *fakeLedger) CountRequest(_ context.Context, _ string, reserveTokens int64) (RateCount, error) {
	f.rateCalls.Add(1)
	f.rateReserved.Store(reserveTokens)
	return RateCount{Breach: f.rateBreach, MinuteStart: time.Now().Truncate(time.Minute)}, f.rateErr
}

func (f *fakeLedger) SettleRateTokens(_ context.Context, _ string, used, reserved int64, _ time.Time) error {
	f.rateSettled.Add(used - reserved)
	f.rateSettles.Add(1)
	return nil
}

func (f *fakeLedger) AddRateTokens(_ context.Context, _ string, tokens int64) error {
	f.rateTokens.Add(tokens)
	return nil
}

func (f *fakeLedger) CountFree(_ context.Context, _, _ string, inputTokens int) (FreeCount, error) {
	f.freeCalls.Add(1)
	f.freeInput.Store(int64(inputTokens))
	return f.free, f.freeErr
}

func (f *fakeLedger) Extend(context.Context, string, time.Duration) (bool, error) {
	f.extended.Add(1)
	return true, nil
}

// Shortfall reports the fake's balance, and the key as at its limit when keyLimited is set.
func (f *fakeLedger) Shortfall(context.Context, string, string) (Shortfall, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := Shortfall{HasAccount: true, Balance: f.balance}
	if f.keyLimited {
		limit := int64(10 * usd)
		out.KeyLimit, out.KeySpent, out.KeyReset = &limit, limit, "daily"
	}
	if f.workspaceLimited {
		limit := int64(20 * usd)
		out.WorkspaceLimit, out.WorkspaceSpent, out.WorkspaceWindow = &limit, limit, "monthly"
	}
	return out, nil
}

func (f *fakeLedger) settlements() []Settlement {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Settlement(nil), f.settled...)
}

// OrganizationFor maps each customer to the organization of the same id, unless unmapped
// lists it.
func (f *fakeLedger) OrganizationFor(_ context.Context, customerID string) (string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lookupErr != nil {
		return "", false, f.lookupErr
	}
	f.lookups++
	if f.unmapped[customerID] {
		return "", false, nil
	}
	return customerID, true, nil
}

func (f *fakeLedger) Reserve(_ context.Context, _, virtualKeyID string, amount int64, fx fxRate, ttl time.Duration) (string, ReserveOutcome, error) {
	f.reserveCall.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ttls = append(f.ttls, ttl)
	f.virtualKeys = append(f.virtualKeys, virtualKeyID)
	if f.reserveErr != nil {
		return "", InsufficientCredits, f.reserveErr
	}
	if f.keyLimited {
		return "", KeyLimitReached, nil
	}
	if f.workspaceLimited {
		return "", WorkspaceBudgetReached, nil
	}
	if f.freePlan {
		return "", FreePlanOnly, nil
	}
	if amount > f.balance {
		return "", InsufficientCredits, nil
	}
	f.reserved = append(f.reserved, amount)
	f.fxs = append(f.fxs, fx)
	return "res_1", Reserved, nil
}

func (f *fakeLedger) MarkJob(_ context.Context, reservationID, requestID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.markErr != nil {
		return f.markErr
	}
	if f.jobHolds == nil {
		f.jobHolds = map[string]jobHold{}
	}
	h := jobHold{reservationID: reservationID, organizationID: testOrg}
	if n := len(f.reserved); n > 0 {
		h.amount, h.fx = f.reserved[n-1], f.fxs[n-1]
	}
	f.jobHolds[requestID] = h
	return nil
}

func (f *fakeLedger) JobHold(_ context.Context, requestID string) (jobHold, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	h, ok := f.jobHolds[requestID]
	return h, ok, nil
}

func (f *fakeLedger) Settle(_ context.Context, st Settlement) (SettleResult, error) {
	f.settleCall.Add(1)
	if f.settleGate != nil {
		<-f.settleGate
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.settleFailures > 0 {
		f.settleFailures--
		return SettleResult{}, errors.New("connection reset")
	}
	if f.settleErr != nil {
		return SettleResult{}, f.settleErr
	}
	if f.accountClosed {
		return SettleResult{AccountClosed: st.Cost > 0}, nil
	}
	f.settled = append(f.settled, st)
	return SettleResult{Charged: st.Cost > 0, Released: true}, nil
}

const testOrg = "org_test"

// 1 USD per million input tokens, 2 USD per million output tokens, 1000 tokens of output at most
func testPricer() *fakePricer {
	return &fakePricer{inputRate: 1e-6, outputRate: 2e-6, maxOutput: 1000}
}

// testPlugin is ready to serve: its rate loaded at parity and the test model published.
func testPlugin(l ledger, p pricer) *Plugin {
	plugin := newPlugin(l, p, bifrost.NewNoOpLogger(), &Config{})
	plugin.settleBackoff = time.Millisecond
	return readyAtParity(plugin)
}

// atParity is a USD to SAR rate of exactly 1. The tests of holds and bounds use it,
// so their amounts read as micro-USD; the tests of the conversion set the peg (pegRate).
const (
	atParity = int64(1_000_000)
	pegRate  = int64(3_750_000)
)

// fxAt is the rate with a spread, as LoadRate would publish it.
func fxAt(rateE6, spreadBps int64) fxRate {
	fx, err := newFXRate(rateE6, spreadBps)
	if err != nil {
		panic(err)
	}
	return fx
}

// testFX is what the store tests record on holds and charges: the peg with a 2.5% spread.
var testFX = fxAt(pegRate, 250)

// testModel is the model the tests send (chatRequest), published as staff would in the admin.
var testModel = [2]string{string(schemas.OpenAI), "gpt-4o-mini"}

// readyAtParity makes the plugin ready to serve, as its first successful loads from the
// database would: a rate of exactly 1, and the test model published.
func readyAtParity(p *Plugin) *Plugin {
	offered := newOfferedModels([][2]string{testModel})
	p.offers = staticOffers{offered}
	p.offered.Store(&offered)
	return withRate(p, atParity, 0)
}

// withRate publishes another USD to SAR rate and spread, as staff changing them in the admin
// would.
func withRate(p *Plugin, rateE6, spreadBps int64) *Plugin {
	fx := fxAt(rateE6, spreadBps)
	p.rate.Store(&fx)
	return p
}

func testContext(organizationID string) *schemas.BifrostContext {
	ctx := schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
	if organizationID != "" {
		ctx.SetValue(schemas.BifrostContextKeyGovernanceCustomerID, organizationID)
	}
	ctx.SetValue(schemas.BifrostContextKeyRequestID, "req_1")
	return ctx
}

func chatRequest(requestType schemas.RequestType, maxTokens *int) *schemas.BifrostRequest {
	content := "hello"
	req := &schemas.BifrostChatRequest{
		Provider: schemas.OpenAI,
		Model:    "gpt-4o-mini",
		Input:    []schemas.ChatMessage{{Role: schemas.ChatMessageRoleUser, Content: &schemas.ChatMessageContent{ContentStr: &content}}},
	}
	if maxTokens != nil {
		req.Params = &schemas.ChatParameters{MaxCompletionTokens: maxTokens}
	}
	return &schemas.BifrostRequest{RequestType: requestType, ChatRequest: req}
}

func chatResponse(requestType schemas.RequestType, prompt, completion int) *schemas.BifrostResponse {
	return &schemas.BifrostResponse{ChatResponse: &schemas.BifrostChatResponse{
		Usage: &schemas.BifrostLLMUsage{PromptTokens: prompt, CompletionTokens: completion, TotalTokens: prompt + completion},
		ExtraFields: schemas.BifrostResponseExtraFields{
			RequestType: requestType, Provider: schemas.OpenAI, OriginalModelRequested: "gpt-4o-mini",
		},
	}}
}

func refusalOf(t *testing.T, sc *schemas.LLMPluginShortCircuit) (int, string) {
	t.Helper()
	if sc == nil || sc.Error == nil || sc.Error.StatusCode == nil || sc.Error.Type == nil {
		t.Fatalf("expected a refusal, got %+v", sc)
	}
	if sc.Error.AllowFallbacks == nil || *sc.Error.AllowFallbacks {
		t.Error("a refusal must not fall back to another provider")
	}
	return *sc.Error.StatusCode, *sc.Error.Type
}

func TestPreLLMHook_HoldsTheMaximumCostOfTheAttempt(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)

	_, sc, err := plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	if err != nil || sc != nil {
		t.Fatalf("PreLLMHook: sc=%+v err=%v", sc, err)
	}
	if len(ledger.reserved) != 1 {
		t.Fatalf("reservations: %v", ledger.reserved)
	}
	// 1000 output tokens at 2 micro-USD is 2000; the input is a handful of tokens on top
	if got := ledger.reserved[0]; got < 2000 || got > 2100 {
		t.Fatalf("held %d micro-USD, want a little over 2000", got)
	}
	if held, _ := ctx.Value(holdContextKey).(*hold); held == nil || held.organizationID != testOrg || held.amount != ledger.reserved[0] {
		t.Fatalf("hold on the context: %+v", held)
	}
}

// The input may be written to the provider's prompt cache at a dearer rate than plain input, whoever
// asked for it: the hold covers the dearest write, and is the plain price for a model without one.
func TestEstimate_CoversTheDearestCacheWrite(t *testing.T) {
	req := chatRequest(schemas.ChatCompletionRequest, nil)
	plain := testPricer()
	cached := testPricer()
	cached.cacheWrite1hRate = 2e-6
	for name, tc := range map[string]struct {
		pricer *fakePricer
		want   int64
	}{
		"no cache write price": {plain, 1000},
		"2x for an hour":       {cached, 2000},
	} {
		got, err := testPlugin(&fakeLedger{}, tc.pricer).estimate(testContext(testOrg), req, atParity, 1000, 0, 0, nil)
		// the hold rounds up, so a float a hair over the exact amount holds one more micro-unit
		if err != nil || got < tc.want || got > tc.want+1 {
			t.Errorf("%s: held %d (err %v), want %d micro-USD for 1000 input tokens", name, got, err, tc.want)
		}
	}
}

func TestPreLLMHook_TheRequestsOwnLimitLowersTheHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	limit := 100
	above := 50_000

	if _, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, &limit)); sc != nil {
		t.Fatalf("refused: %+v", sc.Error)
	}
	// a limit above what the model can produce does not raise the hold past the model's maximum
	if _, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, &above)); sc != nil {
		t.Fatalf("refused: %+v", sc.Error)
	}
	if ledger.reserved[0] < 200 || ledger.reserved[0] > 300 {
		t.Errorf("with max_tokens 100: held %d, want a little over 200", ledger.reserved[0])
	}
	if ledger.reserved[1] < 2000 || ledger.reserved[1] > 2100 {
		t.Errorf("with max_tokens above the model's maximum: held %d, want a little over 2000", ledger.reserved[1])
	}
}

func TestPreLLMHook_Refuses(t *testing.T) {
	cases := []struct {
		name       string
		ledger     *fakeLedger
		pricer     *fakePricer
		org        string
		req        *schemas.BifrostRequest
		wantStatus int
		wantType   string
		wantCalls  int64
		wantSource string
		wantReason string
	}{
		{"a balance that does not cover the hold", &fakeLedger{balance: 100}, testPricer(), testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 402, ErrorTypeInsufficientCredits, 1, "credits", ReasonRequestExceedsBalance},
		{"a workspace over its budget", &fakeLedger{balance: 10 * usd, workspaceLimited: true}, testPricer(), testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 403, ErrorTypeWorkspaceBudget, 1, "workspace_budget", ReasonWorkspaceBudgetReached},
		{"a key over its spending limit", &fakeLedger{balance: 10 * usd, keyLimited: true}, testPricer(), testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 403, ErrorTypeKeyLimit, 1, "key_limit", ReasonKeyLimitReached},
		{"a key that belongs to no organization", &fakeLedger{balance: 10 * usd}, testPricer(), "",
			chatRequest(schemas.ChatCompletionRequest, nil), 403, ErrorTypeNoOrganization, 0, "key", ReasonKeyHasNoOrganization},
		{"a model with no price", &fakeLedger{balance: 10 * usd}, &fakePricer{unknown: true}, testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 400, ErrorTypeUnpriced, 0, "credits", ReasonModelNotPriced},
		{"a model with no maximum output and no limit on the request", &fakeLedger{balance: 10 * usd}, &fakePricer{inputRate: 1e-6, outputRate: 2e-6}, testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 400, ErrorTypeUnpriced, 0, "credits", ReasonModelNotPriced},
		{"a ledger that cannot be reached", &fakeLedger{balance: 10 * usd, reserveErr: errors.New("connection refused")}, testPricer(), testOrg,
			chatRequest(schemas.ChatCompletionRequest, nil), 503, ErrorTypeLedgerUnavailable, 1, "service", ReasonLedgerUnavailable},
		{"a request type it cannot bound: video remix", &fakeLedger{balance: 10 * usd}, testPricer(), testOrg,
			&schemas.BifrostRequest{RequestType: schemas.VideoRemixRequest}, 403, ErrorTypeUnsupportedRequest, 0, "request_type", ReasonRequestTypeNotEnabled},
		{"a request type it cannot bound: decision", &fakeLedger{balance: 10 * usd}, testPricer(), testOrg,
			&schemas.BifrostRequest{RequestType: schemas.DecisionRequest}, 403, ErrorTypeUnsupportedRequest, 0, "request_type", ReasonRequestTypeNotEnabled},
		{"a request type it has never heard of", &fakeLedger{balance: 10 * usd}, testPricer(), testOrg,
			&schemas.BifrostRequest{RequestType: schemas.RequestType("something_new")}, 403, ErrorTypeUnsupportedRequest, 0, "request_type", ReasonRequestTypeNotEnabled},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ctx := testContext(c.org)
			_, sc, err := testPlugin(c.ledger, c.pricer).PreLLMHook(ctx, c.req)
			if err != nil {
				t.Fatal(err)
			}
			status, errorType := refusalOf(t, sc)
			if status != c.wantStatus || errorType != c.wantType {
				t.Fatalf("refused with %d %s, want %d %s", status, errorType, c.wantStatus, c.wantType)
			}
			refusal := sc.Error.Error.Refusal
			if refusal == nil || refusal.StatusCode != c.wantStatus || refusal.LimitSource != c.wantSource || refusal.Reason != c.wantReason || refusal.RemedyHint == "" {
				t.Fatalf("refusal metadata %+v, want %d %s %s with a remedy hint", refusal, c.wantStatus, c.wantSource, c.wantReason)
			}
			if got := c.ledger.reserveCall.Load(); got != c.wantCalls {
				t.Errorf("ledger was asked %d times, want %d", got, c.wantCalls)
			}
			if ctx.Value(holdContextKey) != nil {
				t.Error("a refused request left a hold on the context")
			}
		})
	}
}

func TestPreLLMHook_NamesTheVirtualKeyToTheLedger(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	ctx := testContext(testOrg)
	ctx.SetValue(schemas.BifrostContextKeyGovernanceVirtualKeyID, "vk_123")
	if _, sc, err := testPlugin(ledger, testPricer()).PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil)); err != nil || sc != nil {
		t.Fatalf("hook: %v %+v", err, sc)
	}
	if len(ledger.virtualKeys) != 1 || ledger.virtualKeys[0] != "vk_123" {
		t.Fatalf("ledger was given keys %q, want [vk_123]", ledger.virtualKeys)
	}
}

func TestPreLLMHook_LetsModelListingsThroughWithoutAHold(t *testing.T) {
	ledger := &fakeLedger{}
	plugin := testPlugin(ledger, testPricer())
	for _, requestType := range []schemas.RequestType{schemas.ListModelsRequest, schemas.ModelRetrieveRequest} {
		// even with no organization and no balance
		if _, sc, err := plugin.PreLLMHook(testContext(""), &schemas.BifrostRequest{RequestType: requestType}); sc != nil || err != nil {
			t.Errorf("%s: sc=%+v err=%v", requestType, sc, err)
		}
	}
	if ledger.reserveCall.Load() != 0 {
		t.Error("a model listing reached the ledger")
	}
}

// markFree publishes the test model as offered free, as staff mark it in the catalog (SPEC C3).
func markFree(p *Plugin) *Plugin {
	offered := newOfferedModelsWithFree([][2]string{testModel}, [][2]string{testModel})
	p.offers = staticOffers{offered}
	p.offered.Store(&offered)
	return p
}

func TestPreLLMHook_AFreeModelIsCountedNotHeldAndItsReplyCapped(t *testing.T) {
	ledger := &fakeLedger{free: FreeCount{Outcome: FreeAllowed, Limit: 50, MaxOutputTokens: 256}}
	plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
	ctx := testContext(testOrg)
	asked := 4000
	req := chatRequest(schemas.ChatCompletionRequest, &asked)
	got, sc, err := plugin.PreLLMHook(ctx, req)
	if sc != nil || err != nil {
		t.Fatalf("sc=%+v err=%v", sc, err)
	}
	if ledger.reserveCall.Load() != 0 || ctx.Value(holdContextKey) != nil {
		t.Error("a request that costs nothing was held")
	}
	if ledger.freeCalls.Load() != 1 {
		t.Errorf("counted %d times", ledger.freeCalls.Load())
	}
	if limit := got.ChatRequest.Params.MaxCompletionTokens; limit == nil || *limit != 256 {
		t.Errorf("reply not capped: %v", limit)
	}
	// a request that named no limit gets the cap; one under it keeps its own
	none := chatRequest(schemas.ChatCompletionRequest, nil)
	if got, _, _ := plugin.PreLLMHook(testContext(testOrg), none); got.ChatRequest.Params == nil || *got.ChatRequest.Params.MaxCompletionTokens != 256 {
		t.Error("a request with no limit was not capped")
	}
	small := 100
	if got, _, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, &small)); *got.ChatRequest.Params.MaxCompletionTokens != 100 {
		t.Error("a smaller limit was raised")
	}
}

func TestPreLLMHook_AFreeRequestGetsOneAnswerAndItsInputIsMeasured(t *testing.T) {
	ledger := &fakeLedger{free: FreeCount{Outcome: FreeAllowed, Limit: 50, MaxOutputTokens: 256, MaxInputTokens: 8192}}
	plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
	req := chatRequest(schemas.ChatCompletionRequest, nil)
	four := 4
	req.ChatRequest.Params = &schemas.ChatParameters{N: &four}
	got, sc, _ := plugin.PreLLMHook(testContext(testOrg), req)
	if sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if n := got.ChatRequest.Params.N; n == nil || *n != 1 {
		t.Errorf("n not limited to one answer: %v", n)
	}
	if ledger.freeInput.Load() <= 0 {
		t.Error("the input was not measured")
	}
}

func TestPreLLMHook_RefusesAFreeRequestOverTheInputCeiling(t *testing.T) {
	ledger := &fakeLedger{free: FreeCount{Outcome: FreeTooLarge, MaxInputTokens: 10}}
	plugin := markFree(testPlugin(ledger, &fakePricer{maxOutput: 1000}))
	_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if sc == nil || *sc.Error.StatusCode != 400 || sc.Error.Error.Refusal.Reason != ReasonFreeRequestTooLarge {
		t.Fatalf("refusal %+v", sc)
	}
}

func TestPreLLMHook_APriceOfZeroWithoutTheFreeMarkIsRefused(t *testing.T) {
	ledger := &fakeLedger{}
	plugin := testPlugin(ledger, &fakePricer{maxOutput: 1000})
	_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if sc == nil || *sc.Error.StatusCode != 400 || sc.Error.Error.Refusal.Reason != ReasonModelPricedZero {
		t.Fatalf("refusal %+v", sc)
	}
	if ledger.freeCalls.Load() != 0 || ledger.reserveCall.Load() != 0 {
		t.Error("an unmarked free request reached the ledger")
	}
}

func TestPreLLMHook_RefusesAFreeRequestOffOverTheLimitOrThroughAStoppingKey(t *testing.T) {
	cases := []struct {
		name   string
		count  FreeCount
		err    error
		status int
		reason string
	}{
		{"free models switched off", FreeCount{Outcome: FreeModelsOff}, nil, 403, ReasonFreeModelsDisabled},
		{"the key of a member who left", FreeCount{Outcome: FreeKeyStopping}, nil, 401, ReasonKeyDisabled},
		{"today's free requests used", FreeCount{Outcome: FreeDailyLimitReached, Limit: 50}, nil, 429, ReasonFreeDailyLimit},
		{"the ledger cannot be read", FreeCount{}, errors.New("down"), 503, ReasonLedgerUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plugin := markFree(testPlugin(&fakeLedger{free: tc.count, freeErr: tc.err}, &fakePricer{maxOutput: 1000}))
			_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
			if sc == nil || *sc.Error.StatusCode != tc.status || sc.Error.Error.Refusal.Reason != tc.reason {
				t.Fatalf("refusal %+v", sc)
			}
		})
	}
}

func TestFreeDailyLimitRefusal_SaysTheLimitAndWhenItResets(t *testing.T) {
	// midnight in Riyadh is 21:00 UTC
	sc := freeDailyLimitRefusal(50, time.Date(2026, 11, 29, 21, 0, 0, 0, time.UTC), time.Date(2026, 11, 29, 19, 30, 0, 0, time.UTC))
	refusal := sc.Error.Error.Refusal
	if refusal.Details["limit"] != 50 || refusal.Details["resets_at"] != "2026-11-29T21:00:00Z" || refusal.RetryAfterSeconds() != 5400 {
		t.Fatalf("refusal %+v, retry after %d", refusal, refusal.RetryAfterSeconds())
	}
}

func TestPreLLMHook_TheFreePlanIsRefusedAPaidModel(t *testing.T) {
	ledger := &fakeLedger{balance: 100 * usd, freePlan: true}
	plugin := testPlugin(ledger, &fakePricer{inputRate: 0.000001, outputRate: 0.000002, maxOutput: 1000})
	_, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if sc == nil || *sc.Error.StatusCode != 402 || sc.Error.Error.Refusal.Reason != ReasonFreePlanOnly {
		t.Fatalf("refusal %+v", sc)
	}
}

func TestRefusingPlugin_RefusesEverythingThatCouldCost(t *testing.T) {
	plugin := Refusing("database_url is empty", bifrost.NewNoOpLogger())
	_, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if err != nil {
		t.Fatal(err)
	}
	if status, errorType := refusalOf(t, sc); status != 503 || errorType != ErrorTypeLedgerUnavailable {
		t.Fatalf("refused with %d %s", status, errorType)
	}
	if strings.Contains(sc.Error.Error.Message, "database_url") {
		t.Error("the configuration error leaked to the caller")
	}
}

func TestInit_AMisconfiguredPluginLoadsAndRefuses(t *testing.T) {
	for name, config := range map[string]*Config{
		"no configuration": nil,
		"no database url":  {},
		"unset env var":    {DatabaseURL: "env.CREDITS_TEST_SURELY_UNSET"},
		"unparsable url":   {DatabaseURL: "not a url ://"},
	} {
		plugin, err := Init(context.Background(), config, bifrost.NewNoOpLogger(), &modelcatalog.ModelCatalog{})
		if err != nil || plugin == nil {
			t.Errorf("%s: Init returned %v, %v; it must return a plugin so the gateway cannot run without one", name, plugin, err)
			continue
		}
		if _, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil)); sc == nil || sc.Error == nil {
			t.Errorf("%s: the plugin let a request through", name)
		}
	}
	// and without a catalog there is nothing to price with
	if plugin, _ := Init(context.Background(), &Config{DatabaseURL: "postgres://x/y"}, bifrost.NewNoOpLogger(), nil); plugin == nil {
		t.Error("no catalog: Init returned no plugin")
	} else if _, sc, _ := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil)); sc == nil {
		t.Error("no catalog: the plugin let a request through")
	}
}

func TestPostLLMHook_ChargesTheRealCostAndReleasesTheHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))

	// 1000 input tokens and 500 output tokens: 0.001 + 0.001 = 0.002 USD, at parity
	resp := chatResponse(schemas.ChatCompletionRequest, 1000, 500)
	gotResp, gotErr, err := plugin.PostLLMHook(ctx, resp, nil)
	if err != nil || gotResp != resp || gotErr != nil {
		t.Fatalf("PostLLMHook changed the response: %v %v %v", gotResp, gotErr, err)
	}
	if len(ledger.settled) != 1 {
		t.Fatalf("settlements: %+v", ledger.settled)
	}
	st := ledger.settled[0]
	if st.Cost != 2000 || st.OrganizationID != testOrg || st.ReservationID != "res_1" || st.Reference != "req_1" || st.IdempotencyKey != "usage:res_1" {
		t.Fatalf("settlement: %+v", st)
	}
	if st.Metadata["provider_cost_usd"] != 0.002 || st.Metadata["model"] != "gpt-4o-mini" || st.Metadata["failed"] != false {
		t.Fatalf("metadata: %+v", st.Metadata)
	}
	if st.Metadata["prompt_tokens"] != 1000 || st.Metadata["completion_tokens"] != 500 || st.Metadata["total_tokens"] != 1500 {
		t.Fatalf("token counts: %+v", st.Metadata)
	}
	// there is no markup to record: the charge is the provider's cost at the rate
	if _, ok := st.Metadata["markup_bps"]; ok {
		t.Fatalf("the entry records a markup: %+v", st.Metadata)
	}

	// the pipeline calling the hook again for the same attempt settles nothing more
	plugin.PostLLMHook(ctx, resp, nil)
	if len(ledger.settled) != 1 {
		t.Fatalf("settled %d times", len(ledger.settled))
	}
}

func TestPostLLMHook_RecordsTheProviderKeyThatServedTheAttempt(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())

	served := testContext(testOrg)
	plugin.PreLLMHook(served, chatRequest(schemas.ChatCompletionRequest, nil))
	served.SetValue(schemas.BifrostContextKeySelectedKeyID, "key-in-kingdom")
	plugin.PostLLMHook(served, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)

	// an attempt that ended before a key was chosen names none
	unserved := testContext(testOrg)
	plugin.PreLLMHook(unserved, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(unserved, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)

	settled := ledger.settlements()
	if len(settled) != 2 || settled[0].Metadata["provider_key_id"] != "key-in-kingdom" {
		t.Fatalf("settlements: %+v", settled)
	}
	if _, named := settled[1].Metadata["provider_key_id"]; named {
		t.Fatalf("a key was named for an attempt that chose none: %+v", settled[1].Metadata)
	}
}

func TestPostLLMHook_RecordsThePriceOverrideThatPricedTheAttempt(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	pricer := testPricer()
	pricer.override = "lemru-price:42"
	plugin := testPlugin(ledger, pricer)
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)

	// priced by the datasheet alone: nothing to name
	pricer.override = ""
	alone := testContext(testOrg)
	plugin.PreLLMHook(alone, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(alone, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)

	settled := ledger.settlements()
	if len(settled) != 2 || settled[0].Metadata["price_override"] != "lemru-price:42" {
		t.Fatalf("settlements: %+v", settled)
	}
	if _, named := settled[1].Metadata["price_override"]; named {
		t.Fatalf("an override was named for an attempt the datasheet priced: %+v", settled[1].Metadata)
	}
}

func TestPostLLMHook_AStreamIsChargedOnceOnItsFinalChunk(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionStreamRequest, nil))

	for range 5 {
		plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionStreamRequest, 0, 0), nil)
	}
	if len(ledger.settled) != 0 {
		t.Fatalf("settled before the stream ended: %+v", ledger.settled)
	}

	ctx.SetValue(schemas.BifrostContextKeyStreamEndIndicator, true)
	plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionStreamRequest, 1000, 500), nil)
	plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionStreamRequest, 1000, 500), nil)
	if len(ledger.settled) != 1 || ledger.settled[0].Cost != 2000 {
		t.Fatalf("settlements after the final chunk: %+v", ledger.settled)
	}
	if ledger.settled[0].Metadata["total_tokens"] != 1500 {
		t.Fatalf("stream token counts: %+v", ledger.settled[0].Metadata)
	}
}

// SPEC D7 (owner, 2026-11-29): a failed attempt is never charged to the customer
func TestPostLLMHook_AFailedAttemptReleasesTheHoldAndChargesNothing(t *testing.T) {
	failure := func(billed *schemas.BifrostLLMUsage) *schemas.BifrostError {
		status := 500
		return &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "upstream failed"},
			ExtraFields: schemas.BifrostErrorExtraFields{RequestType: schemas.ChatCompletionStreamRequest, Provider: schemas.OpenAI, OriginalModelRequested: "gpt-4o-mini", BilledUsage: billed}}
	}

	t.Run("nothing billed", func(t *testing.T) {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		// a stream that fails before its final chunk still ends the attempt
		plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionStreamRequest, nil))
		plugin.PostLLMHook(ctx, nil, failure(nil))
		if len(ledger.settled) != 1 || ledger.settled[0].Cost != 0 || ledger.settled[0].Metadata["failed"] != true {
			t.Fatalf("settlements: %+v", ledger.settled)
		}
	})

	t.Run("a reply the caller stopped is charged what was billed", func(t *testing.T) {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionStreamRequest, nil))
		cancelled := failure(&schemas.BifrostLLMUsage{PromptTokens: 1000, CompletionTokens: 100, TotalTokens: 1100})
		status, kind := 499, schemas.RequestCancelled
		cancelled.StatusCode, cancelled.Error.Type = &status, &kind
		plugin.PostLLMHook(ctx, nil, cancelled)
		if len(ledger.settled) != 1 || ledger.settled[0].Cost != 1200 || ledger.settled[0].Metadata["provider_billed_not_charged"] != nil {
			t.Fatalf("settlements: %+v", ledger.settled)
		}
	})

	t.Run("tokens billed before the failure", func(t *testing.T) {
		ledger := &fakeLedger{balance: 10 * usd}
		plugin := testPlugin(ledger, testPricer())
		ctx := testContext(testOrg)
		plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionStreamRequest, nil))
		plugin.PostLLMHook(ctx, nil, failure(&schemas.BifrostLLMUsage{PromptTokens: 1000, CompletionTokens: 100, TotalTokens: 1100}))
		// nothing charged, but what the provider billed us stays for reconciliation
		if len(ledger.settled) != 1 || ledger.settled[0].Cost != 0 || ledger.settled[0].CostMicroUSD <= 0 {
			t.Fatalf("settlements: %+v", ledger.settled)
		}
		if ledger.settled[0].Metadata["provider_billed_not_charged"] != true {
			t.Fatalf("the uncharged provider cost is not marked: %+v", ledger.settled[0].Metadata)
		}
		if ledger.settled[0].Metadata["prompt_tokens"] != 1000 || ledger.settled[0].Metadata["completion_tokens"] != 100 {
			t.Fatalf("billed token counts: %+v", ledger.settled[0].Metadata)
		}
	})
}

func TestPostLLMHook_ARunningStreamKeepsItsHoldAlive(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	// A third of the lifetime (1s) is long next to a burst of chunks, so a loaded machine
	// cannot stretch one burst across it; the sleeps between bursts are lower bounds.
	plugin.reservationTTL = 3 * time.Second
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionStreamRequest, nil))
	extendsAfter := func(chunks int, want int64) int64 {
		t.Helper()
		for range chunks {
			plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionStreamRequest, 0, 0), nil)
		}
		// The extension runs off the stream's path: wait for the one expected (bounded),
		// then give a duplicate a moment to show before counting.
		waitFor(t, "the hold's extension", func() bool { return ledger.extended.Load() >= want })
		time.Sleep(20 * time.Millisecond)
		return ledger.extended.Load()
	}

	if n := extendsAfter(5, 0); n != 0 {
		t.Fatalf("extended a fresh hold %d times", n)
	}
	time.Sleep(plugin.reservationTTL / 3)
	if n := extendsAfter(5, 1); n != 1 {
		t.Fatalf("after a third of the lifetime, %d extensions for 5 chunks, want 1", n)
	}
	time.Sleep(plugin.reservationTTL / 3)
	if n := extendsAfter(1, 2); n != 2 {
		t.Fatalf("extensions %d, want 2", n)
	}
}

func TestPostLLMHook_ANonStreamingAttemptIsNotExtended(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	plugin.reservationTTL = 30 * time.Millisecond
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	time.Sleep(plugin.reservationTTL)
	plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)
	time.Sleep(20 * time.Millisecond)
	if n := ledger.extended.Load(); n != 0 {
		t.Fatalf("extended %d times", n)
	}
}

func TestPostLLMHook_DoesNothingForARequestItDidNotHold(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	resp := chatResponse(schemas.ChatCompletionRequest, 1000, 500)
	if got, _, err := plugin.PostLLMHook(testContext(testOrg), resp, nil); err != nil || got != resp {
		t.Fatalf("PostLLMHook: %v %v", got, err)
	}
	if len(ledger.settled) != 0 {
		t.Fatalf("settled a request that was never held: %+v", ledger.settled)
	}
}

func TestPostLLMHook_AnUnusableCostIsNotGuessed(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	negative := -1.0
	pricer := testPricer()
	pricer.cost = &negative
	plugin := testPlugin(ledger, pricer)
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 1, 1), nil)
	// the hold is released and nothing is charged: a negative cost must never become a credit
	if len(ledger.settled) != 1 || ledger.settled[0].Cost != 0 {
		t.Fatalf("settlements: %+v", ledger.settled)
	}
}

func TestPostLLMHook_ALedgerFailureDoesNotBreakTheResponse(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	ledger.settleErr = errors.New("connection reset")

	resp := chatResponse(schemas.ChatCompletionRequest, 1000, 500)
	got, gotErr, err := plugin.PostLLMHook(ctx, resp, nil)
	if err != nil || got != resp || gotErr != nil {
		t.Fatalf("the customer's response was affected: %v %v %v", got, gotErr, err)
	}
}

// The hooks against real Postgres with the gateway role: the whole path the money takes.
func TestHooks_AgainstTheRealLedger(t *testing.T) {
	db := newTestDB(t)
	store := NewStore(db.ledger)
	plugin := newPlugin(store, testPricer(), bifrost.NewNoOpLogger(), &Config{})
	// the rate comes from the database, as staff would set it: the peg the migration seeds
	plugin.rates = store
	if err := plugin.refreshRate(context.Background()); err != nil {
		t.Fatal(err)
	}
	// so do the published models: the model the requests name, published as staff would
	db.publish(t, testModel[0], testModel[1])
	plugin.offers = store
	if err := plugin.refreshOffered(context.Background()); err != nil {
		t.Fatal(err)
	}
	org := db.organization(t, 17_000) // 0.017 SAR

	// held: a little over 2000 x 3.75 = 7500. Two fit in 17000, a third does not.
	first, second, third := testContext(org), testContext(org), testContext(org)
	if _, sc, _ := plugin.PreLLMHook(first, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
		t.Fatalf("first refused: %+v", sc.Error)
	}
	if _, sc, _ := plugin.PreLLMHook(second, chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
		t.Fatalf("second refused: %+v", sc.Error)
	}
	_, sc, _ := plugin.PreLLMHook(third, chatRequest(schemas.ChatCompletionRequest, nil))
	if status, errorType := refusalOf(t, sc); status != 402 || errorType != ErrorTypeInsufficientCredits {
		t.Fatalf("third: %d %s", status, errorType)
	}
	if s := db.consistent(t, org); s.Balance != 17_000 || s.Held < 15_000 || s.Held > 16_900 {
		t.Fatalf("state while two requests are in flight: %+v", s)
	}

	// the first costs 0.002 USD x 3.75 = 7500 micro-SAR; the second fails with nothing billed
	plugin.PostLLMHook(first, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)
	status := 502
	plugin.PostLLMHook(second, nil, &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "bad gateway"},
		ExtraFields: schemas.BifrostErrorExtraFields{RequestType: schemas.ChatCompletionRequest, Provider: schemas.OpenAI}})

	s := db.consistent(t, org)
	if s.Balance != 9_500 || s.Held != 0 || s.UsageEntries != 1 {
		t.Fatalf("state after both settled: %+v", s)
	}

	// and now the third fits
	if _, sc, _ := plugin.PreLLMHook(testContext(org), chatRequest(schemas.ChatCompletionRequest, nil)); sc != nil {
		t.Fatalf("a request that fits the remaining balance was refused: %+v", sc.Error)
	}
}

func TestPostLLMHook_RecordsCachedAndReasoningTokens(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	resp := chatResponse(schemas.ChatCompletionRequest, 1000, 500)
	resp.ChatResponse.Usage.PromptTokensDetails = &schemas.ChatPromptTokensDetails{CachedReadTokens: 400, CachedWriteTokens: 30}
	resp.ChatResponse.Usage.CompletionTokensDetails = &schemas.ChatCompletionTokensDetails{ReasoningTokens: 120}
	plugin.PostLLMHook(ctx, resp, nil)

	settled := ledger.settlements()
	if len(settled) != 1 || settled[0].Tokens == nil {
		t.Fatalf("settlements: %+v", settled)
	}
	if got := *settled[0].Tokens; got != (TokenDetails{CachedTokens: 400, CacheWriteTokens: 30, ReasoningTokens: 120}) {
		t.Fatalf("token details: %+v", got)
	}

	// a usage with no details records zeros, not nothing: the provider reported none
	plain := testContext(testOrg)
	plugin.PreLLMHook(plain, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(plain, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)
	if got := ledger.settlements()[1].Tokens; got == nil || *got != (TokenDetails{}) {
		t.Fatalf("plain usage: %+v", got)
	}
}

// CHARGE-06 and ROUTE-04 (decision D7 still open, behaviour unchanged): an attempt that failed with
// nothing billed settles at 0, which writes no ledger entry and releases the hold, so a request
// that fell back is charged once, for the attempt that answered; an attempt the provider billed
// before failing is charged what it billed.
func TestPostLLMHook_AFailedFallbackAttemptIsNeverCharged(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	status := 500
	failed := &schemas.BifrostError{StatusCode: &status, Error: &schemas.ErrorField{Message: "upstream failed"},
		ExtraFields: schemas.BifrostErrorExtraFields{RequestType: schemas.ChatCompletionRequest, Provider: schemas.OpenAI, OriginalModelRequested: "gpt-4o-mini"}}

	// the first attempt fails, the fallback answers: one request id, two attempts, two holds
	first := testContext(testOrg)
	plugin.PreLLMHook(first, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(first, nil, failed)
	fallback := testContext(testOrg)
	fallback.SetValue(schemas.BifrostContextKeyFallbackIndex, 1)
	plugin.PreLLMHook(fallback, chatRequest(schemas.ChatCompletionRequest, nil))
	plugin.PostLLMHook(fallback, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil)

	settled := ledger.settlements()
	if len(settled) != 2 {
		t.Fatalf("settlements: %+v", settled)
	}
	if settled[0].Cost != 0 || settled[0].Metadata["failed"] != true || settled[0].Tokens != nil {
		t.Fatalf("the failed attempt was charged or given tokens: %+v", settled[0])
	}
	if settled[1].Cost != 2000 || settled[1].Metadata["fallback_index"] != 1 || settled[1].Reference != settled[0].Reference {
		t.Fatalf("the answering attempt: %+v", settled[1])
	}
}

// A provider that answers without reporting usage is not free (E2): the gateway counts the
// prompt and the answer's text, charges by that count, puts it on the answer, and records that
// it counted them.
func TestPostLLMHook_AnAnswerWithoutUsageIsChargedForTheTokensCounted(t *testing.T) {
	for _, tc := range []struct {
		name  string
		usage *schemas.BifrostLLMUsage
	}{
		{"no usage at all", nil},
		{"usage of zeros", &schemas.BifrostLLMUsage{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ledger := &fakeLedger{balance: 10 * usd}
			plugin := testPlugin(ledger, testPricer())
			ctx := testContext(testOrg)
			plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))

			text := "Here is a fairly long answer, long enough to be counted as more than a handful of tokens."
			resp := chatResponse(schemas.ChatCompletionRequest, 0, 0)
			resp.ChatResponse.Usage = tc.usage
			resp.ChatResponse.Choices = []schemas.BifrostResponseChoice{{ChatNonStreamResponseChoice: &schemas.ChatNonStreamResponseChoice{
				Message: &schemas.ChatMessage{Role: schemas.ChatMessageRoleAssistant, Content: &schemas.ChatMessageContent{ContentStr: &text}},
			}}}
			if _, _, err := plugin.PostLLMHook(ctx, resp, nil); err != nil {
				t.Fatal(err)
			}
			if len(ledger.settled) != 1 {
				t.Fatalf("settlements: %+v", ledger.settled)
			}
			st := ledger.settled[0]
			if st.Cost <= 0 {
				t.Fatalf("an answer without usage was charged %d", st.Cost)
			}
			if st.Metadata["usage_counted_by_gateway"] != true || st.Metadata["usage_tokenizer"] == "" {
				t.Fatalf("metadata: %+v", st.Metadata)
			}
			// the answer carries what was charged
			usage := resp.ChatResponse.Usage
			if usage == nil || usage.PromptTokens <= 0 || usage.CompletionTokens <= 0 || usage.Estimation == nil {
				t.Fatalf("usage on the answer: %+v", usage)
			}
			if st.Metadata["prompt_tokens"] != usage.PromptTokens || st.Metadata["completion_tokens"] != usage.CompletionTokens {
				t.Fatalf("ledger tokens differ from the answer's: %+v vs %+v", st.Metadata, usage)
			}
		})
	}
}

// An answer that reports its usage is charged on it, as before: nothing is counted by the gateway.
func TestPostLLMHook_AnAnswerWithUsageIsNotCountedAgain(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	ctx := testContext(testOrg)
	plugin.PreLLMHook(ctx, chatRequest(schemas.ChatCompletionRequest, nil))
	if _, _, err := plugin.PostLLMHook(ctx, chatResponse(schemas.ChatCompletionRequest, 1000, 500), nil); err != nil {
		t.Fatal(err)
	}
	if st := ledger.settled[0]; st.Metadata["usage_counted_by_gateway"] != nil || st.Cost != 2000 {
		t.Fatalf("settlement: %+v", st)
	}
}

// A Responses stream's usage comes on its final chunk (response.completed), inside the response it
// carries: it is charged and recorded from it, and is not taken for an answer without usage.
func TestPostLLMHook_AResponsesStreamIsChargedAndRecordedFromItsFinalChunk(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	pricer := testPricer()
	cost := 0.002
	pricer.cost = &cost
	plugin := testPlugin(ledger, pricer)
	ctx := testContext(testOrg)
	input := "hello"
	plugin.PreLLMHook(ctx, &schemas.BifrostRequest{RequestType: schemas.ResponsesStreamRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
		Provider: schemas.OpenAI, Model: "gpt-4o-mini", Input: []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentStr: &input}}},
		Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(100)},
	}})
	ctx.SetValue(schemas.BifrostContextKeyStreamEndIndicator, true)
	final := &schemas.BifrostResponse{ResponsesStreamResponse: &schemas.BifrostResponsesStreamResponse{
		Type:     schemas.ResponsesStreamResponseTypeCompleted,
		Response: &schemas.BifrostResponsesResponse{Usage: &schemas.ResponsesResponseUsage{InputTokens: 1000, OutputTokens: 500, TotalTokens: 1500}},
		ExtraFields: schemas.BifrostResponseExtraFields{
			RequestType: schemas.ResponsesStreamRequest, Provider: schemas.OpenAI, OriginalModelRequested: "gpt-4o-mini",
		},
	}}
	if _, _, err := plugin.PostLLMHook(ctx, final, nil); err != nil {
		t.Fatal(err)
	}
	st := ledger.settled[0]
	if st.Metadata["prompt_tokens"] != 1000 || st.Metadata["completion_tokens"] != 500 || st.Metadata["usage_counted_by_gateway"] != nil {
		t.Fatalf("metadata: %+v", st.Metadata)
	}
}

// Nothing is kept at the provider: a stored or chained response is refused, and every Responses
// request is sent with store false.
func TestPreLLMHook_NothingIsKeptAtTheProvider(t *testing.T) {
	input := "hi"
	responses := func(params *schemas.ResponsesParameters) *schemas.BifrostRequest {
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: schemas.OpenAI, Model: "gpt-4o-mini",
			Input:  []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentStr: &input}}},
			Params: params,
		}}
	}
	for name, params := range map[string]*schemas.ResponsesParameters{
		"a chain":    {PreviousResponseID: schemas.Ptr("resp_123"), MaxOutputTokens: schemas.Ptr(10)},
		"store true": {Store: schemas.Ptr(true), MaxOutputTokens: schemas.Ptr(10)},
		"background": {Background: schemas.Ptr(true), MaxOutputTokens: schemas.Ptr(10)},
	} {
		_, sc, _ := testPlugin(&fakeLedger{balance: 10 * usd}, testPricer()).PreLLMHook(testContext(testOrg), responses(params))
		if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
			t.Errorf("%s: %d %s", name, status, kind)
		}
	}
	// a tool whose schema names such properties is no request to keep anything
	schema := map[string]any{"type": "object", "properties": map[string]any{
		"conversation": map[string]any{"type": "string"}, "store": map[string]any{"type": "boolean"},
		"background": map[string]any{"type": "boolean"}, "previous_response_id": map[string]any{"type": "string"},
	}}
	tool := schemas.ResponsesTool{Type: schemas.ResponsesToolTypeFunction, Name: schemas.Ptr("save"),
		ResponsesToolFunction: &schemas.ResponsesToolFunction{Parameters: &schemas.ToolFunctionParameters{}}}
	raw, _ := json.Marshal(schema)
	if err := json.Unmarshal(raw, tool.ResponsesToolFunction.Parameters); err != nil {
		t.Fatal(err)
	}
	withTool := responses(&schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(10), Tools: []schemas.ResponsesTool{tool}})
	if _, sc, _ := testPlugin(&fakeLedger{balance: 10 * usd}, testPricer()).PreLLMHook(testContext(testOrg), withTool); sc != nil {
		t.Fatalf("a tool's schema was refused: %+v", sc.Error.Error)
	}
	req := responses(&schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(10)})
	if _, sc, _ := testPlugin(&fakeLedger{balance: 10 * usd}, testPricer()).PreLLMHook(testContext(testOrg), req); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	if s := req.ResponsesRequest.Params.Store; s == nil || *s {
		t.Fatalf("store sent: %v", s)
	}
}
