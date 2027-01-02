export interface BrakeScale {
  closed: number;
  open: number;
  points?: number[][];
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
  const pairs = [[scale.closed, 0], ...(scale.points ?? []), [scale.open, scale.degrees]];
  const dir = Math.sign(scale.open - scale.closed);
  if (
    pairs.some(
      ([c, a], i) =>
        !Number.isInteger(c) ||
        !Number.isFinite(a) ||
        (i > 0 && ((c - pairs[i - 1][0]) * dir <= 0 || a <= pairs[i - 1][1])),
    )
  )
    return null;
  for (let i = 1; i < pairs.length; i++) {
    const [c, a] = pairs[i],
      [prev, deg] = pairs[i - 1];
    if ((count - c) * dir <= 0) return deg + ((a - deg) * (count - prev)) / (c - prev);
  }
  return null;
}
