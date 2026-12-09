import { cn } from "@/lib/utils"
import { F_PATH, LOCKUP_WIDTH, MARK_HEIGHT, MARK_WIDTH, S_PATH, WORDMARK_PATH } from "./logo-paths"

type LogoProps = {
  /** "full" is the mark with the FinSync wordmark, "icon" is the FS mark alone. */
  variant?: "full" | "icon"
  /**
   * Colour scheme. "auto" follows the site theme (navy on light, white on dark)
   * with CSS only, so the right colours are there on first paint. "light" and
   * "dark" force one scheme, for example on a fixed navy surface; "mono" uses
   * the current text colour for everything.
   */
  tone?: "auto" | "light" | "dark" | "mono"
  /** Height in px. Width follows from the logo's proportions. */
  size?: number
  /** Hide from screen readers when a visible "FinSync" label sits next to it. */
  decorative?: boolean
  title?: string
  className?: string
}

/**
 * Accent colour of the S, per surface. Class names are written out in full so
 * Tailwind generates them. "blue" is the current brand (Tailwind v4 blue-600
 * on light, blue-500 on dark); "emerald" is the original identity, kept for
 * later (its exported files are in public/brand/emerald). To switch back, set
 * BRAND_ACCENT to "emerald" and copy those files over the ones in public/.
 */
const ACCENTS = {
  blue: {
    auto: "fill-[#155DFC] dark:fill-[#2B7FFF]",
    light: "fill-[#155DFC]",
    dark: "fill-[#2B7FFF]",
  },
  emerald: {
    auto: "fill-[#10B981]",
    light: "fill-[#10B981]",
    dark: "fill-[#10B981]",
  },
} as const

export const BRAND_ACCENT: keyof typeof ACCENTS = "blue"

function inkClass(tone: NonNullable<LogoProps["tone"]>) {
  switch (tone) {
    case "light":
      return "fill-[#0F172A]"
    case "dark":
      return "fill-white"
    case "mono":
      return "fill-current"
    default:
      return "fill-[#0F172A] dark:fill-white"
  }
}

/**
 * The FinSync logo, drawn inline from the brand vectors in public/brand.
 * The width and height come from the viewBox, so it never shifts layout.
 */
export function Logo({
  variant = "full",
  tone = "auto",
  size = 32,
  decorative = false,
  title = "FinSync",
  className,
}: LogoProps) {
  const viewWidth = variant === "full" ? LOCKUP_WIDTH : MARK_WIDTH
  const width = Math.round((size * viewWidth) / MARK_HEIGHT * 100) / 100
  const ink = inkClass(tone)
  const accent = tone === "mono" ? "fill-current" : ACCENTS[BRAND_ACCENT][tone]

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${viewWidth} ${MARK_HEIGHT}`}
      width={width}
      height={size}
      className={cn("shrink-0", className)}
      {...(decorative ? { "aria-hidden": true, focusable: false } : { role: "img", "aria-label": title })}
    >
      <path className={ink} d={F_PATH} />
      <path className={accent} d={S_PATH} />
      {variant === "full" && <path className={ink} d={WORDMARK_PATH} />}
    </svg>
  )
}
