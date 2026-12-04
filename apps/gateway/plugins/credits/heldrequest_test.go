package credits

import (
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// The engine resets a stream's request and returns it to its pool once the stream starts; what the
// hold kept must still name this request's payload, not the reset one or a later customer's.
func TestHeldRequest_OutlivesThePooledRequest(t *testing.T) {
	chat := &schemas.BifrostChatRequest{Model: "gpt-x"}
	pooled := &schemas.BifrostRequest{RequestType: schemas.ChatCompletionStreamRequest, ChatRequest: chat}

	held := heldRequest(pooled)

	// what core's resetBifrostRequest does, then a later request taking the same object
	pooled.RequestType, pooled.ChatRequest = "", nil
	pooled.RequestType, pooled.ChatRequest = schemas.ChatCompletionRequest, &schemas.BifrostChatRequest{Model: "other"}

	if held.ChatRequest != chat || held.RequestType != schemas.ChatCompletionStreamRequest {
		t.Fatalf("hold reads the pooled request: %+v", held)
	}
}
