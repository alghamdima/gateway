package logging

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Lemru (docs/platform/plans/model-page.md, stage 8): app attribution. A caller names its app with
// the HTTP-Referer and X-Title headers, as on OpenRouter. Both are free text from the caller, so
// they are cleaned here before they reach the log: the referer is cut to its origin (the path and
// query can carry tokens or customer data), and the title is trimmed, stripped of control
// characters and capped. Staff approve an origin before it is shown anywhere public; the title is
// only a suggestion for its display name.

const (
	maxAppOriginLength = 255
	maxAppTitleRunes   = 128
)

// appOrigin is the scheme and host (with its port) of an http or https referer, lowercased, or ""
// for anything else.
func appOrigin(referer string) string {
	parsed, err := url.Parse(strings.TrimSpace(referer))
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Host)
	if (scheme != "http" && scheme != "https") || host == "" || strings.ContainsAny(host, "@ ") {
		return ""
	}
	origin := scheme + "://" + host
	if len(origin) > maxAppOriginLength {
		return ""
	}
	return origin
}

// appTitle is the title with control characters removed, spaces collapsed and at most 128 runes.
func appTitle(title string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == utf8.RuneError || unicode.IsControl(r) {
			return ' '
		}
		return r
	}, title)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	if utf8.RuneCountInString(cleaned) > maxAppTitleRunes {
		cleaned = strings.TrimSpace(string([]rune(cleaned)[:maxAppTitleRunes]))
	}
	return cleaned
}
