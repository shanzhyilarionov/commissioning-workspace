import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";

type FilterSelectProps = ComponentPropsWithoutRef<"select">;

function FilterSelect({ className = "", children, ...selectProps }: FilterSelectProps) {
  const selectRef = useRef<HTMLSelectElement>(null);
  const [label, setLabel] = useState("");

  useLayoutEffect(() => {
    const nextLabel = selectRef.current?.selectedOptions[0]?.text ?? "";

    if (nextLabel !== label) {
      setLabel(nextLabel);
    }
  });

  return (
    <span className={`filter-select ${className}`.trim()}>
      <span className="filter-select-value" aria-hidden="true">
        {label}
      </span>
      <select ref={selectRef} title={label} {...selectProps}>
        {children}
      </select>
    </span>
  );
}

export default FilterSelect;
