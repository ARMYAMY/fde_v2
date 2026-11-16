import { Check } from "lucide-react";
import type { ProductQuoteConfig, PriceBookRules } from "@contracts/quote";
import { Input } from "@/components/ui/input";

type Props = {
  rules: PriceBookRules | undefined;
  value: ProductQuoteConfig;
  onChange: (next: ProductQuoteConfig) => void;
  disabled?: boolean;
};

function CompactNumber({
  label,
  hint,
  value,
  min,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block min-w-0 text-sm">
      <span className="text-zinc-600">{label}</span>
      <Input
        className="mt-1"
        type="number"
        min={min ?? 0}
        value={value}
        disabled={disabled}
        onChange={event => {
          const parsed = Number(event.target.value);
          onChange(Number.isFinite(parsed) ? parsed : 0);
        }}
      />
      {hint && <span className="mt-1 block text-[11px] text-zinc-500">{hint}</span>}
    </label>
  );
}

export function QuoteConfigForm({ rules, value, onChange, disabled }: Props) {
  const editions = rules?.editions ?? [];
  const addons = rules?.addons ?? [];
  const terms = rules?.terms ?? [];
  const edition = editions.find(item => item.key === value.editionKey);

  function toggleAddon(key: string, checked: boolean) {
    onChange({
      ...value,
      addons: checked
        ? [...value.addons, { key, quantity: 1 }]
        : value.addons.filter(item => item.key !== key),
    });
  }

  function setAddonQuantity(key: string, quantity: number) {
    onChange({
      ...value,
      addons: value.addons.map(item =>
        item.key === key ? { ...item, quantity } : item
      ),
    });
  }

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <div>
        <p className="mb-2 text-sm text-zinc-600">选择版本</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {editions.map(item => {
            const active = value.editionKey === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onChange({ ...value, editionKey: item.key })}
                aria-pressed={active}
                className={`rounded-xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2 ${
                  active
                    ? "border-zinc-900 bg-zinc-50 shadow-sm"
                    : "border-zinc-200 bg-white hover:border-zinc-400"
                }`}
              >
                <p className={`flex items-center gap-2 text-sm font-semibold ${active ? "text-zinc-900" : "text-zinc-700"}`}>
                  {item.name}
                  {active && <Check className="h-4 w-4 text-zinc-900" aria-hidden />}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-zinc-900">
                  ¥{item.basePrice.toLocaleString("zh-CN")}
                  <span className="ml-1 text-[11px] font-normal text-zinc-500">/年</span>
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                  含 {item.includedSeats} 席位 · {item.includedStorageGb} GB · {item.includedProjects} 项目
                </p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <CompactNumber
          label="席位"
          hint={edition ? `含 ${edition.includedSeats} 个，超出 ${edition.seatUnitPrice} 元/个/年` : undefined}
          value={value.seats}
          min={1}
          onChange={seats => onChange({ ...value, seats })}
        />
        <CompactNumber
          label="存储"
          hint={edition ? `含 ${edition.includedStorageGb} GB，超出 ${edition.storageUnitPricePerGb} 元/GB/年` : "单位：GB"}
          value={value.storageGb}
          onChange={storageGb => onChange({ ...value, storageGb })}
        />
        <CompactNumber
          label="项目数"
          hint={edition ? `含 ${edition.includedProjects} 个，超出 ${edition.projectUnitPrice} 元/个/年` : undefined}
          value={value.projects}
          onChange={projects => onChange({ ...value, projects })}
        />
        <label className="block text-sm text-zinc-600">
          订阅期
          <select
            value={value.termMonths}
            onChange={event => onChange({ ...value, termMonths: Number(event.target.value) })}
            className="mt-1 h-10 w-full rounded-md border bg-white px-3 text-sm"
          >
            {terms.map(term => (
              <option key={term.months} value={term.months}>
                {term.months} 个月{term.discountPercent > 0 ? `（-${term.discountPercent}%）` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      {addons.length > 0 && (
        <details className="rounded-lg border border-zinc-200">
          <summary className="cursor-pointer list-none px-3 py-2.5 text-sm text-zinc-600">
            增值服务（可选）
            <span className="ml-2 text-[11px] text-zinc-500">
              {value.addons.length > 0 ? `已选 ${value.addons.length} 项` : "培训、实施、专属支持等"}
            </span>
          </summary>
          <div className="space-y-2 border-t border-zinc-100 p-3">
            {addons.map(addon => {
              const selected = value.addons.find(item => item.key === addon.key);
              return (
                <div key={addon.key} className="flex items-center gap-3">
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(selected)}
                      onChange={event => toggleAddon(addon.key, event.target.checked)}
                      className="h-4 w-4 rounded border-zinc-300"
                    />
                    <span className="truncate text-zinc-700">{addon.name}</span>
                    <span className="shrink-0 text-[11px] text-zinc-500">
                      {addon.price.toLocaleString("zh-CN")} 元 · {{
                        one_time: "一次性",
                        per_month: "每月",
                        per_year: "每年",
                        per_day: "每天",
                      }[addon.unit]}
                    </span>
                  </label>
                  {selected && (
                    <Input
                      type="number"
                      min={1}
                      value={selected.quantity}
                      onChange={event => setAddonQuantity(addon.key, Math.max(1, Number(event.target.value) || 1))}
                      className="w-20"
                      aria-label={`${addon.name} 数量`}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}

      <details className="rounded-lg border border-zinc-200">
        <summary className="cursor-pointer list-none px-3 py-2.5 text-sm text-zinc-600">
          折扣与税（高级）
          <span className="ml-2 text-[11px] text-zinc-500">
            {value.manualDiscountPercent > 0 ? `人工折扣 ${value.manualDiscountPercent}%` : "通常不用填"}
          </span>
        </summary>
        <div className="grid gap-3 border-t border-zinc-100 p-3 sm:grid-cols-2">
          <CompactNumber
            label="人工折扣（%）"
            hint={`上限 ${rules?.discountPolicy.maxManualPercent ?? 0}%，超过 ${rules?.discountPolicy.approvalThresholdPercent ?? 0}% 请核对`}
            value={value.manualDiscountPercent}
            onChange={manualDiscountPercent => onChange({ ...value, manualDiscountPercent })}
          />
          <label className="block text-sm text-zinc-600">
            税额方式
            <select
              value={value.taxMode}
              onChange={event =>
                onChange({ ...value, taxMode: event.target.value as ProductQuoteConfig["taxMode"] })
              }
              className="mt-1 h-10 w-full rounded-md border bg-white px-3 text-sm"
            >
              <option value="inclusive">含税价（默认）</option>
              <option value="exclusive">未税价（另加增值税）</option>
            </select>
          </label>
        </div>
      </details>
    </fieldset>
  );
}
