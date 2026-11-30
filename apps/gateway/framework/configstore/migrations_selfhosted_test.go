package configstore

import (
	"context"
	"testing"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore/tables"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// newKeyAndProviderDB is a database with the provider, key and virtual key
// tables as this build creates them.
func newKeyAndProviderDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	require.NoError(t, db.Exec(`CREATE TABLE IF NOT EXISTS migrations (id VARCHAR(255) PRIMARY KEY)`).Error)
	require.NoError(t, db.AutoMigrate(
		&tables.TableProvider{},
		&tables.TableKey{},
		&tables.TableVirtualKeyProviderConfig{},
		&tables.TableVirtualKeyProviderConfigKey{},
		&tables.TableBudget{},
		&tables.TableRateLimit{},
	))
	return db
}

func namesIn(t *testing.T, db *gorm.DB, table string, column string) []string {
	t.Helper()
	names := []string{}
	require.NoError(t, db.Table(table).Order(column).Pluck(column, &names).Error)
	return names
}

func TestMigrationDropSelfHostedProviders(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	log := bifrost.NewDefaultLogger(schemas.LogLevelError)

	t.Run("a database from before the removal loses the providers, their keys and the columns", func(t *testing.T) {
		t.Parallel()
		db := newKeyAndProviderDB(t)
		for _, column := range []string{"vllm_url", "vllm_model_name", "ollama_url", "sgl_url"} {
			require.NoError(t, db.Exec("ALTER TABLE config_keys ADD COLUMN "+column+" TEXT").Error)
		}
		for _, name := range []string{"ollama", "openai", "sgl", "vllm"} {
			provider := tables.TableProvider{Name: name}
			require.NoError(t, db.Create(&provider).Error)
			require.NoError(t, db.Create(&tables.TableKey{
				Name:       name + "-key",
				ProviderID: provider.ID,
				Provider:   name,
				KeyID:      name + "-key-id",
				Value:      *schemas.NewSecretVar("v"),
			}).Error)
		}
		require.NoError(t, db.Exec("UPDATE config_keys SET ollama_url = ? WHERE provider = ?", "http://10.0.0.5:11434", "ollama").Error)
		for _, name := range []string{"ollama", "openai"} {
			require.NoError(t, db.Create(&tables.TableVirtualKeyProviderConfig{VirtualKeyID: "vk1", Provider: name}).Error)
		}

		require.NoError(t, migrationDropSelfHostedProviders(ctx, db, log))

		assert.Equal(t, []string{"openai"}, namesIn(t, db, "config_providers", "name"))
		assert.Equal(t, []string{"openai-key"}, namesIn(t, db, "config_keys", "name"))
		assert.Equal(t, []string{"openai"}, namesIn(t, db, "governance_virtual_key_provider_configs", "provider"))
		for _, column := range []string{"vllm_url", "vllm_model_name", "ollama_url", "sgl_url"} {
			assert.False(t, db.Migrator().HasColumn("config_keys", column), column)
		}
	})

	t.Run("a new database, which never had them, is left as it is", func(t *testing.T) {
		t.Parallel()
		db := newKeyAndProviderDB(t)
		require.NoError(t, db.Create(&tables.TableProvider{Name: "openai"}).Error)

		require.NoError(t, migrationDropSelfHostedProviders(ctx, db, log))

		assert.Equal(t, []string{"openai"}, namesIn(t, db, "config_providers", "name"))
	})
}

func TestMigrationDropOpenRouterAndSageMaker(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	log := bifrost.NewDefaultLogger(schemas.LogLevelError)
	columns := []string{
		"sagemaker_access_key", "sagemaker_secret_key", "sagemaker_session_token", "sagemaker_region",
		"sagemaker_role_arn", "sagemaker_external_id", "sagemaker_role_session_name", "sagemaker_endpoints_json",
	}

	t.Run("a database from before the removal loses the providers, their keys and the columns", func(t *testing.T) {
		t.Parallel()
		db := newKeyAndProviderDB(t)
		for _, column := range columns {
			require.NoError(t, db.Exec("ALTER TABLE config_keys ADD COLUMN "+column+" TEXT").Error)
		}
		for _, name := range []string{"openai", "openrouter", "sagemaker"} {
			provider := tables.TableProvider{Name: name}
			require.NoError(t, db.Create(&provider).Error)
			require.NoError(t, db.Create(&tables.TableKey{
				Name:       name + "-key",
				ProviderID: provider.ID,
				Provider:   name,
				KeyID:      name + "-key-id",
				Value:      *schemas.NewSecretVar("v"),
			}).Error)
		}
		require.NoError(t, db.Exec("UPDATE config_keys SET sagemaker_region = ? WHERE provider = ?", "us-east-1", "sagemaker").Error)
		for _, name := range []string{"openai", "openrouter"} {
			require.NoError(t, db.Create(&tables.TableVirtualKeyProviderConfig{VirtualKeyID: "vk1", Provider: name}).Error)
		}

		require.NoError(t, migrationDropOpenRouterAndSageMaker(ctx, db, log))

		assert.Equal(t, []string{"openai"}, namesIn(t, db, "config_providers", "name"))
		assert.Equal(t, []string{"openai-key"}, namesIn(t, db, "config_keys", "name"))
		assert.Equal(t, []string{"openai"}, namesIn(t, db, "governance_virtual_key_provider_configs", "provider"))
		for _, column := range columns {
			assert.False(t, db.Migrator().HasColumn("config_keys", column), column)
		}
		// the key that stays still reads and writes
		var key tables.TableKey
		require.NoError(t, db.Where("name = ?", "openai-key").First(&key).Error)
		assert.Equal(t, "v", key.Value.GetValue())
	})

	t.Run("a new database, which never had them, is left as it is", func(t *testing.T) {
		t.Parallel()
		db := newKeyAndProviderDB(t)
		require.NoError(t, db.Create(&tables.TableProvider{Name: "openai"}).Error)

		require.NoError(t, migrationDropOpenRouterAndSageMaker(ctx, db, log))

		assert.Equal(t, []string{"openai"}, namesIn(t, db, "config_providers", "name"))
	})
}
