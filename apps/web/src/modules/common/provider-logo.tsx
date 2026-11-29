import Image from "next/image";

/**
 * A provider's logo as staff uploaded it (SPEC C10), or a blank square when
 * there is none. Served by our API with its hash in the URL, so it is not
 * optimised again here.
 */
export const ProviderLogo = ({
  url,
  size = 24,
  name,
}: {
  readonly url: string | null;
  readonly size?: number;
  /** Its first letter stands in while the provider has no logo. */
  readonly name?: string;
}) =>
  url ? (
    <Image
      src={url}
      alt=""
      width={size}
      height={size}
      unoptimized
      className="shrink-0 rounded-sm object-contain"
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      aria-hidden
      className="bg-primary/10 text-primary inline-flex shrink-0 items-center justify-center rounded-sm font-semibold uppercase"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
    >
      {name?.charAt(0)}
    </span>
  );
