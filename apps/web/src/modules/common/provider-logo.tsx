import Image from "next/image";

/**
 * A provider's logo as staff uploaded it (SPEC C10), or a blank square when
 * there is none. Served by our API with its hash in the URL, so it is not
 * optimised again here.
 */
export const ProviderLogo = ({
  url,
  size = 24,
}: {
  readonly url: string | null;
  readonly size?: number;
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
      className="bg-muted inline-block shrink-0 rounded-sm"
      style={{ width: size, height: size }}
    />
  );
