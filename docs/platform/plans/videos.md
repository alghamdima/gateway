# Videos (C8, 2026-12-01)

The owner's order after batches. OpenRouter's Video API, for every provider the engine runs video on.

## What OpenRouter does (its docs, 2026-12-01)

- `POST /api/v1/videos` `{model, prompt, duration?, resolution?, aspect_ratio?, size?, frame_images?, input_references?, generate_audio?, seed?}` answers 202 `{id, polling_url, status: "pending"}`; `GET /api/v1/videos/{id}` answers `{id, generation_id, status (pending, in_progress, completed, failed, cancelled, expired), polling_url, unsigned_urls, expires_at, usage {cost, is_byok} (completed only), error, progress}`; `GET /api/v1/videos/{id}/content?index=0` streams the video; `GET /api/v1/videos/models` lists the models with `pricing_skus`.
- Priced per second of output, by resolution and with or without audio; a hold for the estimate at submit, the charge on completion (`usage.cost`); a failed, cancelled or expired job is not charged. Not offered under zero data retention. One key reads every job of its workspace.

## What the engine has (mapped 2026-12-01)

- `/v1/videos` (create JSON `{model, prompt, input_reference, seconds, size, ...}`, retrieve, content, delete, list, remix, edits), ids `<id>:<provider>`, statuses queued, in_progress, completed, failed.
- `CalculateVideoCostDetails(dims)` prices from plain dimensions (seconds, size band: `output_cost_per_video_per_second_{480p,720p,1024p,1080p,4k}`, else per second), so a request can be priced before it runs.
- The video sweeper (every 30 s, `batch_jobs` kind video) prices a completed video and reports to the same reporter as batches; a failed one is reported at 0; a content-filtered one is left unpriced. Ownership per virtual key covers videos (404 for another key's). Nothing deletes a video at the provider.
- Today the credits plugin refuses every video request: none runs unbilled.

## OpenAI shut its video API (found 2026-12-01)

OpenAI shut down the Sora 2 models and its Videos API on 2026-09-24, with no replacement (its deprecations page); the engine's price list marks them deprecated and OpenRouter lists no OpenAI video model. The build below is done and proven against a mock of OpenAI's API, but no video can be made live until a provider that still makes video is connected (the engine settles Google's Gemini and Vertex, MiniMax, ByteDance, Runway, Replicate, Runware) and opened in `videoProviders` once its bill is proven. Google's Veo prices with and without audio apart, which the engine does not: its videos are always asked for with audio, the price the list carries (`videoWithAudio`), and a silent one is refused until audio is priced apart. The owner chose Google (2026-12-01); Veo was shut in the Gemini API on 2026-10-22, and the owner chose Gemini Omni Flash, its replacement there, made through the Interactions API (`core/providers/gemini/omnivideo.go`, measured with one direct call first). Live on staging 2026-12-01: 3 s at 720p, 23 s to make, charged 0.2143545 USD = Google's 17,376 video tokens x 12/M + 647 thinking x 9/M + 13 input x 1.5/M; the interaction deleted, the file kept 48 hours by Google.

## The build

1. **The hold (credits plugin, `video.go`).** A video create is billable, for the providers whose video is proven against their bill (OpenAI first: it sends no audio flag, which the engine does not price). Staff set each video model's durations and sizes on the admin model page (`catalog_model_endpoint.video_durations`, `video_sizes`, the first of each its default), as OpenRouter publishes `supported_durations` and `supported_resolutions`: a request outside them is refused, one that names none is sent the defaults, so what is held is what runs (OpenAI turns an unknown size into 720x1280, and a size priced in another row, sora-2-pro at 1792x1024, is simply not listed). Priced before the call with the engine's video function at those values, refused without the figures or a video rate, and held as a job named after the request (`credit_reservation.batch_request_id`, now any job's) for `catalog_settings.video_hold_hours`. Edits, remixes and extra parameters are refused. Retrieve, content, list and delete are free. The post-hook never charges a video, even one answered completed at create: only the report does.
2. **The charge.** `ReportUsage` charges any job its hold names (the report's `Kind` names it): a video at what the engine priced it, a failed one at 0 (the hold released), idempotent per provider job.
3. **The public API (control plane, `modules/videos`).** OpenRouter's request mapped to the engine's (`duration` to `seconds`, `resolution` and `aspect_ratio` to `size`, the first frame or reference image to `input_reference`); our `video-` id, `polling_url`, `unsigned_urls` to our `/content`, OpenRouter's statuses, `usage.cost` in SAR from the ledger; the content passed through; a `video` table; the content passed through as a stream (`asKey` reads text); refused under a zero-retention policy; kept only as long as the provider keeps it (its `expires_at`; OpenRouter offers no delete either); `GET /api/v1/videos/models` from the catalog.
4. **Proof.** Unit tests of the bound; the credits e2e with a mock OpenAI video provider (held, polled, charged, failed released); the module's tests; live on staging with sora-2.
5. **Records.** As batches.

Kept as found: the hold column keeps its name (`batch_request_id`) while a live batch settles on it. Not in this piece: `previous_job_id`, webhooks, remix and edits, workspace-wide visibility, audio pricing (the engine does not price it apart).
