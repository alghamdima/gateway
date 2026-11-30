// Package transports carries the files at the module root that its packages
// need at run time. Lemru addition (ADR 0021).
package transports

import _ "embed"

//go:embed config.schema.json
var configSchema string

// ConfigSchema returns config.schema.json as it was at build time: the one
// written description of what a provider's key carries.
func ConfigSchema() string {
	return configSchema
}
