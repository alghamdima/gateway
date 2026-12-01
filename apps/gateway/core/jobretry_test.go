package bifrost

import (
	"net/http"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// A video the primary timed out on may already be running there: a fallback would start a second
// one the platform pays for. A chat request, or a job refused outright, still falls back.
func TestShouldTryFallbacks_NotAfterAJobMayHaveStarted(t *testing.T) {
	bifrost := &Bifrost{logger: NewDefaultLogger(schemas.LogLevelError)}
	timedOut := schemas.RequestTimedOut
	gatewayTimeout, unavailable := http.StatusGatewayTimeout, http.StatusServiceUnavailable
	video := &schemas.BifrostRequest{RequestType: schemas.VideoGenerationRequest, VideoGenerationRequest: &schemas.BifrostVideoGenerationRequest{
		Provider: provA, Model: "m", Fallbacks: []schemas.Fallback{{Provider: provB, Model: "m"}},
	}}
	chat := &schemas.BifrostRequest{RequestType: schemas.ChatCompletionRequest, ChatRequest: &schemas.BifrostChatRequest{
		Provider: provA, Model: "m", Fallbacks: []schemas.Fallback{{Provider: provB, Model: "m"}},
	}}
	ourTimeout := &schemas.BifrostError{IsBifrostError: true, StatusCode: &gatewayTimeout, Error: &schemas.ErrorField{Type: &timedOut, Message: "timed out"}}
	providerTimeout := &schemas.BifrostError{StatusCode: &gatewayTimeout, Error: &schemas.ErrorField{Message: "upstream timed out"}}
	refused := &schemas.BifrostError{StatusCode: &unavailable, Error: &schemas.ErrorField{Message: "overloaded"}}

	for _, tc := range []struct {
		name string
		req  *schemas.BifrostRequest
		err  *schemas.BifrostError
		want bool
	}{
		{"video after our timeout", video, ourTimeout, false},
		{"video after the provider's 504", video, providerTimeout, false},
		{"video refused with 503", video, refused, true},
		{"chat after our timeout", chat, ourTimeout, true},
	} {
		if got := bifrost.shouldTryFallbacks(nil, tc.req, tc.err); got != tc.want {
			t.Errorf("%s: shouldTryFallbacks = %v, want %v", tc.name, got, tc.want)
		}
	}
}
