import type { ModelProviderState } from "@promi/protocol";
import {
  ArrowLeft,
  ArrowLeftRight,
  RefreshCw,
  Unplug,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { modelFamily, setupProviders, type ProviderFilter } from "../model-onboarding-state.js";
import { setupModelOptions } from "../model-provider-order.js";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "./ui/dropdown-menu.js";
import { ProviderMark } from "./ProviderMark.js";

export function IconAction({
  label,
  onClick,
  children,
  pressed,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
}) {
  return (
    <button className="icon" type="button" title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

function SearchBox({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (q: string) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="search">
      <Search size={20} aria-hidden />
      <input
        ref={input}
        type="search"
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <IconAction
          label="Clear search"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <X size={18} />
        </IconAction>
      )}
      {children}
    </div>
  );
}

export function ProviderButton({
  provider: p,
  onChoose,
  description,
}: {
  provider: ModelProviderState;
  onChoose: (id: string) => void;
  description?: string;
}) {
  const hint = p.configured
    ? p.enabled
      ? "Connected"
      : "Enable provider"
    : (description ??
      (p.supportsOAuth
        ? p.supportsApiKey
          ? "Sign in or API key"
          : "Sign in"
        : p.supportsApiKey
          ? "API key"
          : "Settings"));
  return (
    <button className="provider" data-semantic-id="onboarding-provider-card" onClick={() => onChoose(p.id)}>
      <ProviderMark provider={p} />
      <span className="txt">
        <strong>{p.name}</strong>
        <span className={p.configured ? "ok" : undefined}>{hint}</span>
      </span>
      <ChevronRight size={17} aria-hidden />
    </button>
  );
}

const methods: ProviderFilter[] = ["All", "Sign in", "API key"];
export function ProviderPicker({
  providers,
  adding,
  onChoose,
}: {
  providers: ModelProviderState[];
  adding: boolean;
  onChoose: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProviderFilter>("All");
  const [filters, setFilters] = useState(false);
  const [directory, setDirectory] = useState(false);
  const { all, featured } = setupProviders(providers, query, filter);
  const full = directory || !!query.trim() || filter !== "All";
  const card = (p: ModelProviderState) => <ProviderButton key={p.id} provider={p} onChoose={onChoose} />;
  return (
    <section data-semantic-id="onboarding-provider-picker">
      <div className="title">
        {directory && (
          <IconAction
            label="Back to popular providers"
            onClick={() => {
              setDirectory(false);
              setFilter("All");
              setQuery("");
            }}
          >
            <ArrowLeft size={20} />
          </IconAction>
        )}
        <h2>{directory ? "All providers" : adding ? "Connect another provider" : "What AI do you use?"}</h2>
      </div>
      <SearchBox label="Search providers or models" value={query} onChange={setQuery}>
        <IconAction
          label="Filter by connection method"
          pressed={filters || filter !== "All"}
          onClick={() => setFilters(!filters)}
        >
          <SlidersHorizontal size={19} />
        </IconAction>
      </SearchBox>
      {(filters || filter !== "All") && (
        <div className="chips" role="group" aria-label="Connection method">
          {methods.map((m) => (
            <button
              key={m}
              className="chip"
              aria-pressed={m === filter}
              onClick={() => {
                setFilter(m);
                setFilters(false);
              }}
            >
              {m}
            </button>
          ))}
        </div>
      )}
      {!providers.length ? (
        <p className="helper">No providers are available. Review your model settings.</p>
      ) : full ? (
        <>
          <div className="resulthead" role="status">
            {all.length} {all.length === 1 ? "provider" : "providers"}
          </div>
          {!all.length ? (
            <div className="empty">
              <strong>No matching providers</strong>
              <button
                className="btn secondary"
                onClick={() => {
                  setQuery("");
                  setFilter("All");
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="scroll pd" key={query + filter}>
              {all.map(card)}
            </div>
          )}
        </>
      ) : (
        <div className="common">
          <h3>{featured.some((p) => p.configured) ? "Connected and popular providers" : "Popular providers"}</h3>
          <div className="tiles">{featured.map(card)}</div>
          {all.length > featured.length && (
            <button className="btn more" onClick={() => setDirectory(true)}>
              Browse all {all.length} providers
              <ArrowRight size={18} />
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function ModelChoice({
  provider,
  initial,
  onChoose,
  onBack,
  onReconnect,
  onDisconnect,
}: {
  provider: ModelProviderState;
  initial?: string;
  onChoose: (id: string) => void;
  onBack: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [selected, setSelected] = useState(initial);
  const options = setupModelOptions(provider, "");
  const families = [...new Set(options.map(modelFamily))];
  const family = families.includes(filter) ? filter : "All";
  const visible = setupModelOptions(provider, query.trim().toLowerCase()).filter(
    (m) => family === "All" || modelFamily(m) === family,
  );
  const chosen = visible.find((m) => m.id === selected);
  return (
    <section data-semantic-id="onboarding-model-choice" className="pick">
      <div className="modelTitle">
        <h2>Choose a model</h2>
        <DropdownMenu>
          <DropdownMenuTrigger className="linked" title="Manage connection"
            aria-label={provider.name + " connected. Manage connection"}>
            <ProviderMark provider={provider} />
            <span>{provider.name}</span>
            <ChevronDown size={16} aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={7} className="setup-provider-menu">
            <DropdownMenuItem onClick={onBack}><ArrowLeftRight />Change provider</DropdownMenuItem>
            <DropdownMenuItem onClick={onReconnect}><RefreshCw />Reconnect</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDisconnect}><Unplug />Disconnect…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="helper">This will be your default for new chats.</p>
      <SearchBox label="Search by model name or ID" value={query} onChange={setQuery} />
      {families.length > 1 && (
        <div className="chips" role="group" aria-label="Model family">
          {["All", ...families].map((f) => (
            <button key={f} className="chip" aria-pressed={f === family} onClick={() => setFilter(f)}>
              {f === "All" ? "All " + options.length : f}
            </button>
          ))}
        </div>
      )}
      <div
        className="scroll ml"
        key={family + query}
        role="radiogroup"
        aria-label={provider.name + " available models"}
      >
        {visible.map((m) => (
          <label key={m.id} className="model">
            <input
              type="radio"
              name="setup-model"
              checked={selected === m.id}
              onChange={() => setSelected(m.id)}
              value={m.id}
            />
            <span className="radio">
              <Check size={15} />
            </span>
            <span className="txt">
              <strong>{m.name}</strong>
              {m.name !== m.id && <span>{m.id}</span>}
            </span>
            {modelFamily(m) === "Astra" && <Sparkles size={23} className="astramark" aria-hidden />}
          </label>
        ))}
        {!visible.length && (
          <div className="empty" role="status">
            {options.length ? (
              <>
                <strong>No matching models</strong>
                <button
                  className="btn secondary"
                  onClick={() => {
                    setFilter("All");
                    setQuery("");
                  }}
                >
                  Clear filters
                </button>
              </>
            ) : (
              "No models are available. Review this provider in Settings."
            )}
          </div>
        )}
      </div>
      <div className="commit">
        <button
          className="btn primary wide"
          data-semantic-id="onboarding-use-model"
          disabled={!chosen}
          onClick={() => chosen && onChoose(chosen.id)}
        >
          {chosen ? (initial ? "Set as default" : "Use " + chosen.name) : "Select a model"}
          <ArrowRight size={18} />
        </button>
      </div>
    </section>
  );
}
