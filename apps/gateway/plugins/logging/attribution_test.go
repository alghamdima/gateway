package logging

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Lemru, model page stage 8: what of the app headers reaches the log.

func TestAppOrigin_KeepsOnlyTheSchemeAndHost(t *testing.T) {
	require.Equal(t, "https://myapp.example", appOrigin("https://MyApp.example/chat/123?token=secret#x"))
	require.Equal(t, "http://localhost:3000", appOrigin(" http://localhost:3000/ "))
	// credentials in the referer never reach the log
	require.Equal(t, "https://myapp.example", appOrigin("https://user:pass@myapp.example/"))
	for _, refused := range []string{
		"", "myapp.example", "javascript:alert(1)", "ftp://files.example", "https://",
		"https://" + strings.Repeat("a", 300) + ".example",
	} {
		require.Equal(t, "", appOrigin(refused), refused)
	}
}

func TestAppTitle_IsCleanedAndCapped(t *testing.T) {
	require.Equal(t, "My App", appTitle("  My\tApp\n "))
	require.Equal(t, "تطبيقي", appTitle("تطبيقي"))
	require.Equal(t, "a b", appTitle("a\x00b"))
	require.Equal(t, "", appTitle("\x1b\x07"))
	require.Len(t, []rune(appTitle(strings.Repeat("ب", 200))), maxAppTitleRunes)
}
