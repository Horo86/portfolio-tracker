import { useId } from "react";

type Props<T extends string> = {
  legend: string; // read with the group, hidden on screen
  options: readonly T[];
  value: T;
  label: (option: T) => string;
  onChange: (option: T) => void;
};

/** A row of ranges (D-206): native radio buttons drawn as 44 px buttons in one row that wraps,
 * so the arrow keys move the choice and a reader says "1 of 6, selected". */
export function RangeTabs<T extends string>({ legend, options, value, label, onChange }: Props<T>) {
  const name = useId();
  return (
    <fieldset className="range-tabs">
      <legend className="visually-hidden">{legend}</legend>
      {options.map((option) => (
        <label key={option} className="range-tab">
          <input
            type="radio"
            name={name}
            value={option}
            checked={option === value}
            onChange={() => onChange(option)}
          />
          <span>{label(option)}</span>
        </label>
      ))}
    </fieldset>
  );
}
