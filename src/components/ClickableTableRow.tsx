import type { ComponentPropsWithRef, MouseEvent } from "react";

interface ClickableTableRowProps
  extends Omit<ComponentPropsWithRef<"tr">, "onClick"> {
  onOpen: () => void;
}

const independentControlSelector =
  "button, a, input, select, textarea, label, [data-project-action-menu]";

function ClickableTableRow({
  className,
  onOpen,
  ...rowProps
}: ClickableTableRowProps) {
  function handleClick(event: MouseEvent<HTMLTableRowElement>) {
    if (
      event.defaultPrevented ||
      !(event.target instanceof Element) ||
      event.target.closest(independentControlSelector)
    ) {
      return;
    }

    onOpen();
  }

  return (
    <tr
      {...rowProps}
      className={["clickable-table-row", className].filter(Boolean).join(" ")}
      onClick={handleClick}
    />
  );
}

export default ClickableTableRow;
