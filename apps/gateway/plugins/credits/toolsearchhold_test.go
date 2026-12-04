package credits

import (
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/core/toolsearch"
)

// A deferred tool on a model without a tool search of its own makes the gateway call the model up
// to toolsearch.MaxTurns times in one attempt (core/injectedtools.go): the bound covers every turn,
// each sent the input and the earlier turns' output.
func TestTokenBound_CoversEveryTurnOfTheGatewaysToolSearch(t *testing.T) {
	plugin := testPlugin(&fakeLedger{}, testPricer())
	input := "find the weather tool and call it"
	request := func(deferred bool) *schemas.BifrostRequest {
		return &schemas.BifrostRequest{RequestType: schemas.ResponsesRequest, ResponsesRequest: &schemas.BifrostResponsesRequest{
			Provider: schemas.Mistral, Model: "mistral-large-latest",
			Input: []schemas.ResponsesMessage{{Role: schemas.Ptr(schemas.ResponsesInputMessageRoleUser), Content: &schemas.ResponsesMessageContent{ContentStr: &input}}},
			Params: &schemas.ResponsesParameters{MaxOutputTokens: schemas.Ptr(100), Tools: []schemas.ResponsesTool{{
				Type: schemas.ResponsesToolTypeFunction, Name: schemas.Ptr("get_weather"), DeferLoading: schemas.Ptr(deferred),
			}}},
		}}
	}

	oneIn, oneOut, _, _, err := plugin.tokenBound(request(false))
	if err != nil {
		t.Fatal(err)
	}
	in, out, _, _, err := plugin.tokenBound(request(true))
	if err != nil {
		t.Fatal(err)
	}
	turns := toolsearch.MaxTurns
	if out != turns*oneOut {
		t.Errorf("output bound %d, want %d turns of %d", out, turns, oneOut)
	}
	if want := turns*oneIn + turns*(turns-1)/2*oneOut; in < want-turns*8 || in > want+turns*8 {
		// the deferred flag itself adds a few bytes to the measured body
		t.Errorf("input bound %d, want about %d", in, want)
	}
}
