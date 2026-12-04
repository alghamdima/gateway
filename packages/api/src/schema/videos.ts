import * as z from "zod";

/** An image given by URL, as OpenRouter's frame and reference images are. */
const imagePart = z.object({
  type: z.literal("image_url").optional(),
  image_url: z.object({ url: z.string().min(1) }),
});

/**
 * A video's create, OpenRouter's shape (C8, docs/platform/plans/videos.md). `size`, or
 * `resolution` with `aspect_ratio`, names its size; `duration` its seconds. What OpenRouter takes
 * that is not offered here (continuing a job, a callback, upscaling) is refused by name.
 */
export const createVideoSchema = z
  .object({
    model: z
      .string()
      .regex(/^[^/\s]+\/\S+$/, "Name the model as provider/model"),
    prompt: z.string().min(1).max(32_000),
    duration: z.number().int().min(1).max(600).optional(),
    resolution: z.string().max(16).optional(),
    aspect_ratio: z
      .string()
      .regex(/^\d{1,3}:\d{1,3}$/, "Write an aspect ratio as 16:9")
      .optional(),
    size: z
      .string()
      .regex(/^[1-9]\d{1,4}x[1-9]\d{1,4}$/, "Write a size as WIDTHxHEIGHT")
      .optional(),
    // a first frame only: no provider offered makes a video toward a last one yet
    frame_images: z
      .array(imagePart.extend({ frame_type: z.literal("first_frame") }))
      .max(1)
      .optional(),
    input_references: z.array(imagePart).max(1).optional(),
    generate_audio: z.boolean().optional(),
    seed: z.number().int().optional(),
    // what OpenRouter takes for routing and tracing: accepted, not used
    provider: z.record(z.string(), z.unknown()).optional(),
    session_id: z.string().optional(),
    user: z.string().optional(),
    trace: z.record(z.string(), z.unknown()).optional(),
    previous_job_id: z.never().optional(),
    callback_url: z.never().optional(),
    upscale_factor: z.never().optional(),
    creativity: z.never().optional(),
  })
  .strict();

export type CreateVideoInput = z.infer<typeof createVideoSchema>;
