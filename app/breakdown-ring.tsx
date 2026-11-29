export const breakdownColors = ["#456fbb", "#d3a04d", "#45877e", "#8b74af", "#ad6572", "#6081a1", "#65715a"];

export function BreakdownRing({ shares, label, total }: { shares: number[]; label: string; total: string }) {
  let offset = 0;
  const stops = shares.map((percent, index) => {
    const start = offset;
    offset += percent;
    const color = breakdownColors[index % breakdownColors.length];
    return `${color} ${start}% ${offset}%`;
  });
  return <div className="breakdown-ring" style={{ backgroundImage: `conic-gradient(${stops.join(", ")})` }}>
    <div><span>{label}</span><strong>{total}</strong></div>
  </div>;
}
