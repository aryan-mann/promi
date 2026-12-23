import { Check } from "lucide-react";

import type { ModelOption } from "../model-options.js";
import { Button } from "./ui/button.js";

interface ModelOptionListProps {
  models: readonly ModelOption[];
  value: string | undefined;
  defaultOption?: { value: string; label: string };
  disabled?: boolean;
  onChange(modelRef: string): void;
}

export function ModelOptionList({
  models,
  value,
  defaultOption,
  disabled = false,
  onChange,
}: ModelOptionListProps) {
  return (
    <div className="model-control-options" data-semantic-id="model-option-list">
      {defaultOption ? (
        <section className="model-control-provider">
          <ModelOptionButton
            disabled={disabled}
            label={defaultOption.label}
            selected={value === defaultOption.value}
            onSelect={() => onChange(defaultOption.value)}
          />
        </section>
      ) : null}
      {groupModelOptions(models).map((group) => (
        <section key={group.provider} className="model-control-provider">
          <p>{group.provider}</p>
          {group.models.map((model) => {
            const ref = `${model.provider}/${model.id}`;
            return (
              <ModelOptionButton
                key={ref}
                label={model.name}
                detail={!model.authenticated ? "No credentials" : undefined}
                selected={ref === value}
                disabled={disabled || !model.authenticated}
                onSelect={() => onChange(ref)}
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}

function ModelOptionButton({
  label,
  detail,
  selected,
  disabled = false,
  onSelect,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  disabled?: boolean;
  onSelect(): void;
}) {
  return (
    <Button unstyled
      type="button"
      className="model-control-option"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span>
        {label}
        {detail ? <small>{detail}</small> : null}
      </span>
      {selected ? <Check aria-hidden="true" /> : null}
    </Button>
  );
}

export function groupModelOptions(models: readonly ModelOption[]): Array<{
  provider: string;
  models: ModelOption[];
}> {
  const providers = [...new Set(models.map((model) => model.provider))].sort();
  return providers.map((provider) => ({
    provider,
    models: models.filter((model) => model.provider === provider),
  }));
}
