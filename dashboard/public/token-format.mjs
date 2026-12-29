const millions = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export function tokenMillions(value) {
  return Math.abs(value) > 10_000_000 ? millions.format(value / 1_000_000) + " M" : null;
}
