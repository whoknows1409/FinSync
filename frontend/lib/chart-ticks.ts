/**
 * Chart.js x-axis tick label callback for date labels like "2026-12-14".
 * On narrow charts (phones) full dates collide, so they are shown as "14 Dec";
 * wider charts keep the label as it is.
 */
export function compactDateTick(this: any, value: any) {
  const label = String(this.getLabelForValue(Number(value)) ?? '')
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label)
  if (!match || this.chart.width >= 500) return label
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}
