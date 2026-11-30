package datasheet

import "testing"

func TestCanonicalProvider(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{name: "a name of its own", input: "humain", expected: "humain"},
		{name: "a standard provider", input: "openai", expected: "openai"},
		{name: "contains cohere", input: "my-cohere-proxy", expected: "cohere"},
		{name: "contains bedrock", input: "bedrock_mantle", expected: "bedrock"},
		{name: "contains together", input: "together", expected: "together_ai"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := CanonicalProvider(tt.input); got != tt.expected {
				t.Errorf("CanonicalProvider(%q) = %q, want %q", tt.input, got, tt.expected)
			}
		})
	}
}
