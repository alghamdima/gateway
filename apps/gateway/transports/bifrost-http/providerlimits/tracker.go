package providerlimits

import (
	"slices"
	"strings"
	"sync"
	"time"
)

// Window is how far back the tracker remembers: the lowest remaining share of each limit and the
// refusals each key met, per minute.
const Window = time.Hour

const windowMinutes = int64(Window / time.Minute)

// defaultMaxReadings bounds how many (provider, key, model) readings are kept. Keys come from the
// gateway's own configuration and models from what it serves, so the bound is a guard, not a
// working limit; past it the reading seen longest ago goes.
const defaultMaxReadings = 2000

// RefusalClass is a kind of refusal a provider gave a key, as the engine classed it.
type RefusalClass string

const (
	// RefusalRateLimit: the account is over a rate limit (429).
	RefusalRateLimit RefusalClass = "rate_limit"
	// RefusalQuota: the account has no credit left or is over a spend cap, which no header
	// reports: this is how a monthly spend limit shows.
	RefusalQuota RefusalClass = "quota"
	// RefusalCredential: the key was refused (revoked, wrong, without permission).
	RefusalCredential RefusalClass = "credential"
	// RefusalAccess: the key cannot reach the model, or the provider refuses the account's location.
	RefusalAccess RefusalClass = "access"
)

// refusalClasses is every class, in the order they are reported.
var refusalClasses = [...]RefusalClass{RefusalRateLimit, RefusalQuota, RefusalCredential, RefusalAccess}

type keyRef struct {
	provider string
	keyID    string
}

type readingKey struct {
	keyRef
	model string
}

// minuteLow is the lowest remaining a limit was seen at during one minute.
type minuteLow struct {
	minute    int64
	remaining int64
	limit     int64
	at        time.Time
}

type reading struct {
	observedAt    time.Time
	reportsLimits bool
	dimensions    map[string]*Dimension
	// lows holds, per limit, the lowest remaining seen in each minute of the window.
	lows map[string]*[windowMinutes]minuteLow
}

type refusalMinute struct {
	minute int64
	counts [len(refusalClasses)]int
}

type refusals struct {
	minutes [windowMinutes]refusalMinute
	last    [len(refusalClasses)]time.Time
}

// Tracker keeps the latest limits each provider reported per key and model, and the refusals each
// key met, in memory. It is safe for concurrent use. With one gateway instance (ADR 0006) it sees
// every request; after a restart it starts empty and fills with the next answers.
type Tracker struct {
	mu          sync.Mutex
	maxReadings int
	readings    map[readingKey]*reading
	refusals    map[keyRef]*refusals
}

// NewTracker returns an empty tracker.
func NewTracker() *Tracker {
	return &Tracker{
		maxReadings: defaultMaxReadings,
		readings:    map[readingKey]*reading{},
		refusals:    map[keyRef]*refusals{},
	}
}

// Observe records the limits in one answer of provider to a request served by keyID for model.
// answered says the provider served the request. A served answer whose headers report no limit is
// recorded too, so the provider can be shown as one that does not report them; an error without
// limits says nothing either way (Anthropic reports them on its answers, not on an empty-balance
// error), and an empty set of headers means no provider answered. Both are ignored.
func (t *Tracker) Observe(provider, keyID, model string, headers map[string]string, answered bool, now time.Time) {
	if provider == "" || keyID == "" || model == "" || len(headers) == 0 {
		return
	}
	dimensions := Parse(headers, now)
	if len(dimensions) == 0 && !answered {
		return
	}
	key := readingKey{keyRef{provider, keyID}, model}

	t.mu.Lock()
	defer t.mu.Unlock()
	r := t.readings[key]
	if r == nil {
		if len(t.readings) >= t.maxReadings {
			t.evictOldestLocked()
		}
		r = &reading{lows: map[string]*[windowMinutes]minuteLow{}}
		t.readings[key] = r
	}
	r.observedAt = now
	r.reportsLimits = len(dimensions) > 0
	r.dimensions = dimensions
	minute := now.Unix() / 60
	for name, d := range dimensions {
		if d.Limit == nil || d.Remaining == nil {
			continue
		}
		lows := r.lows[name]
		if lows == nil {
			lows = &[windowMinutes]minuteLow{}
			r.lows[name] = lows
		}
		slot := &lows[minute%windowMinutes]
		if slot.minute != minute || *d.Remaining < slot.remaining {
			*slot = minuteLow{minute: minute, remaining: *d.Remaining, limit: *d.Limit, at: now}
		}
	}
}

// Refuse records that provider refused keyID for class.
func (t *Tracker) Refuse(provider, keyID string, class RefusalClass, now time.Time) {
	index := slices.Index(refusalClasses[:], class)
	if provider == "" || keyID == "" || index < 0 {
		return
	}
	key := keyRef{provider, keyID}
	minute := now.Unix() / 60

	t.mu.Lock()
	defer t.mu.Unlock()
	r := t.refusals[key]
	if r == nil {
		r = &refusals{}
		t.refusals[key] = r
	}
	slot := &r.minutes[minute%windowMinutes]
	if slot.minute != minute {
		*slot = refusalMinute{minute: minute}
	}
	slot.counts[index]++
	r.last[index] = now
}

// evictOldestLocked drops the reading seen longest ago. t.mu is held.
func (t *Tracker) evictOldestLocked() {
	var oldest readingKey
	var oldestAt time.Time
	first := true
	for key, r := range t.readings {
		if first || r.observedAt.Before(oldestAt) {
			oldest, oldestAt, first = key, r.observedAt, false
		}
	}
	if !first {
		delete(t.readings, oldest)
	}
}

// LimitReading is one limit of one model as last reported, with the lowest it was seen at in the window.
type LimitReading struct {
	Name      string     `json:"name"`
	Limit     *int64     `json:"limit"`
	Remaining *int64     `json:"remaining"`
	ResetsAt  *time.Time `json:"resets_at"`
	// ResetRaw is the reset as the provider sent it, when it could not be read as a time.
	ResetRaw string `json:"reset_raw,omitempty"`
	// LowestRemaining is the lowest remaining seen in the window, with the limit then and when.
	// A limit that refills continuously reads almost full on any one answer; this says how close
	// to it the account came.
	LowestRemaining *int64     `json:"lowest_remaining"`
	LowestLimit     *int64     `json:"lowest_limit"`
	LowestAt        *time.Time `json:"lowest_at"`
}

// ModelReading is the limits a provider last reported for one model on one key.
type ModelReading struct {
	Model      string    `json:"model"`
	ObservedAt time.Time `json:"observed_at"`
	// ReportsLimits is false when the provider answered without reporting any limit.
	ReportsLimits bool           `json:"reports_limits"`
	Limits        []LimitReading `json:"limits"`
}

// RefusalCount is how often a key met one class of refusal in the window, and when last.
type RefusalCount struct {
	Class    RefusalClass `json:"class"`
	InWindow int          `json:"in_window"`
	LastAt   *time.Time   `json:"last_at"`
}

// KeyReading is everything known about one key of one provider.
type KeyReading struct {
	Provider string         `json:"provider"`
	KeyID    string         `json:"key_id"`
	Models   []ModelReading `json:"models"`
	Refusals []RefusalCount `json:"refusals"`
}

// Snapshot returns every key with a reading or a refusal, sorted by provider and key, with
// models and limits sorted by name.
func (t *Tracker) Snapshot(now time.Time) []KeyReading {
	since := now.Unix()/60 - windowMinutes
	t.mu.Lock()
	defer t.mu.Unlock()

	byKey := map[keyRef]*KeyReading{}
	entry := func(key keyRef) *KeyReading {
		if k := byKey[key]; k != nil {
			return k
		}
		k := &KeyReading{Provider: key.provider, KeyID: key.keyID, Models: []ModelReading{}, Refusals: []RefusalCount{}}
		byKey[key] = k
		return k
	}
	for key, r := range t.readings {
		model := ModelReading{Model: key.model, ObservedAt: r.observedAt, ReportsLimits: r.reportsLimits, Limits: []LimitReading{}}
		for name, d := range r.dimensions {
			limit := LimitReading{Name: name, Limit: d.Limit, Remaining: d.Remaining, ResetRaw: d.ResetRaw}
			if !d.ResetsAt.IsZero() {
				at := d.ResetsAt
				limit.ResetsAt = &at
			}
			if lows := r.lows[name]; lows != nil {
				for _, slot := range lows {
					if slot.minute <= since || slot.at.IsZero() {
						continue
					}
					if limit.LowestRemaining == nil || slot.remaining < *limit.LowestRemaining {
						remaining, ceiling, at := slot.remaining, slot.limit, slot.at
						limit.LowestRemaining, limit.LowestLimit, limit.LowestAt = &remaining, &ceiling, &at
					}
				}
			}
			model.Limits = append(model.Limits, limit)
		}
		slices.SortFunc(model.Limits, func(a, b LimitReading) int { return strings.Compare(a.Name, b.Name) })
		k := entry(key.keyRef)
		k.Models = append(k.Models, model)
	}
	for key, r := range t.refusals {
		var counts [len(refusalClasses)]int
		seen := false
		for _, slot := range r.minutes {
			if slot.minute <= since {
				continue
			}
			for i, n := range slot.counts {
				counts[i] += n
				seen = seen || n > 0
			}
		}
		if !seen {
			continue
		}
		k := entry(key)
		for i, class := range refusalClasses {
			if counts[i] == 0 {
				continue
			}
			last := r.last[i]
			k.Refusals = append(k.Refusals, RefusalCount{Class: class, InWindow: counts[i], LastAt: &last})
		}
	}

	out := make([]KeyReading, 0, len(byKey))
	for _, k := range byKey {
		slices.SortFunc(k.Models, func(a, b ModelReading) int { return strings.Compare(a.Model, b.Model) })
		out = append(out, *k)
	}
	slices.SortFunc(out, func(a, b KeyReading) int {
		if c := strings.Compare(a.Provider, b.Provider); c != 0 {
			return c
		}
		return strings.Compare(a.KeyID, b.KeyID)
	})
	return out
}
