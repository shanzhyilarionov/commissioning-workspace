export type ImmediateAttentionItem =
  | "critical_issues"
  | "overdue_issues"
  | "failed_test_items"
  | "blocked_assets";

export type ImmediateAttentionCounts = Record<ImmediateAttentionItem, number>;

interface ImmediateAttentionPanelProps {
  counts: ImmediateAttentionCounts;
  onOpen: (item: ImmediateAttentionItem) => void;
}

const items: { key: ImmediateAttentionItem; label: string }[] = [
  { key: "critical_issues", label: "Critical active" },
  { key: "overdue_issues", label: "Overdue active" },
  { key: "failed_test_items", label: "Failed test items" },
  { key: "blocked_assets", label: "Blocked assets" },
];

export default function ImmediateAttentionPanel({
  counts,
  onOpen,
}: ImmediateAttentionPanelProps) {
  return (
    <section
      className="home-panel home-attention-panel"
      aria-label="Immediate attention"
      title="Critical active and overdue active issue counts may overlap."
    >
      <h4>Immediate attention</h4>
      <div className="home-attention-items">
        {items.map((item) => (
          <button
            key={item.key}
            className="home-attention-item"
            type="button"
            aria-label={`View ${item.label.toLowerCase()} (${counts[item.key]})`}
            onClick={() => onOpen(item.key)}
          >
            <span>{item.label}</span>
            <strong>{counts[item.key]}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}
