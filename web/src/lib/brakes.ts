export interface BrakeScale {
  closed: number;
  open: number;
  degrees: number;
}
export function brakeAngle(count: number | null | undefined, scale: BrakeScale | null) {
  if (
    count == null ||
    !scale ||
    ![count, scale.closed, scale.open, scale.degrees].every(Number.isFinite) ||
    scale.open === scale.closed ||
    scale.degrees <= 0 ||
    scale.degrees > 90
  )
    return null;
  const fraction = (count - scale.closed) / (scale.open - scale.closed);
  if (fraction < 0 || fraction > 1) return null;
  return fraction * scale.degrees;
}
