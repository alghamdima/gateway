import { Icons } from "@workspace/ui-web/icons";

/** One icon per kind of input or output, as OpenRouter's provider cards show them. */
const ICON = {
  text: Icons.Type,
  image: Icons.Image,
  audio: Icons.AudioLines,
  video: Icons.Video,
  file: Icons.FileText,
  embeddings: Icons.Boxes,
} as const;

const TONE = {
  text: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  image:
    "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  audio: "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
  video: "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300",
  file: "bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-300",
  embeddings: "bg-pink-50 text-pink-700 dark:bg-pink-950 dark:text-pink-300",
} as const;

const isKnown = (value: string): value is keyof typeof ICON => value in ICON;

/**
 * The kinds of input and output a provider's models handle (SPEC C10), each
 * once, with its name for screen readers and on hover.
 */
export const Modalities = ({
  values,
  labels,
}: {
  readonly values: readonly string[];
  readonly labels: Record<string, string>;
}) => (
  <span className="inline-flex items-center gap-1">
    {[...new Set(values)].filter(isKnown).map((value) => {
      const Icon = ICON[value];
      return (
        <span
          key={value}
          title={labels[value] ?? value}
          className={`inline-flex size-6 items-center justify-center rounded-md ${TONE[value]}`}
        >
          <Icon className="size-3.5" aria-hidden />
          <span className="sr-only">{labels[value] ?? value}</span>
        </span>
      );
    })}
  </span>
);
