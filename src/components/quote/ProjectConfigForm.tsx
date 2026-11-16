import type { PriceBookRules, ProjectQuoteConfig } from "@contracts/quote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  rules: PriceBookRules | undefined;
  value: ProjectQuoteConfig;
  onChange: (next: ProjectQuoteConfig) => void;
  disabled?: boolean;
};

function newPhaseKey(index: number) {
  return `phase-${Date.now()}-${index}`;
}

export function ProjectConfigForm({ rules, value, onChange, disabled }: Props) {
  const roles = rules?.laborRoles ?? [];
  const expenses = rules?.expenses ?? [];

  function updatePhase(index: number, patch: Partial<ProjectQuoteConfig["phases"][number]>) {
    onChange({
      ...value,
      phases: value.phases.map((phase, i) => (i === index ? { ...phase, ...patch } : phase)),
    });
  }

  function updateLine(
    phaseIndex: number,
    lineIndex: number,
    patch: Partial<ProjectQuoteConfig["phases"][number]["lines"][number]>
  ) {
    onChange({
      ...value,
      phases: value.phases.map((phase, i) =>
        i === phaseIndex
          ? { ...phase, lines: phase.lines.map((line, j) => (j === lineIndex ? { ...line, ...patch } : line)) }
          : phase
      ),
    });
  }

  const totalDays = value.phases.reduce(
    (sum, phase) => sum + phase.lines.reduce((lineSum, line) => lineSum + (line.days || 0), 0),
    0
  );

  return (
    <fieldset disabled={disabled} className="space-y-4">
      {roles.length === 0 && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
          当前价目表还没有人力角色与人天单价，请管理员先在「价目表 → 人力单价」中补充并启用新版本。
        </p>
      )}

      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-zinc-600">项目阶段与人力</p>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            共 {value.phases.length} 个阶段 · {totalDays} 人天；右侧自动汇总管理费、预备金和税
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange({
              ...value,
              phases: [
                ...value.phases,
                {
                  key: newPhaseKey(value.phases.length),
                  name: `阶段 ${value.phases.length + 1}`,
                  lines: [{ roleKey: roles[0]?.key ?? "", days: 1 }],
                },
              ],
            })
          }
        >
          添加阶段
        </Button>
      </div>

      <div className="space-y-3">
        {value.phases.map((phase, phaseIndex) => (
          <div key={phase.key} className="rounded-lg border border-zinc-200 bg-white p-3">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-medium text-zinc-500">
                {phaseIndex + 1}
              </span>
              <Input
                value={phase.name}
                onChange={event => updatePhase(phaseIndex, { name: event.target.value })}
                placeholder="阶段名称，例如：调研设计"
                className="h-9"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={value.phases.length <= 1}
                onClick={() => onChange({ ...value, phases: value.phases.filter((_, i) => i !== phaseIndex) })}
              >
                删除
              </Button>
            </div>

            <div className="mt-3 space-y-2">
              {phase.lines.map((item, lineIndex) => (
                <div key={lineIndex} className="flex items-center gap-2">
                  <select
                    value={item.roleKey}
                    onChange={event => updateLine(phaseIndex, lineIndex, { roleKey: event.target.value })}
                    className="h-9 min-w-0 flex-1 rounded-md border bg-white px-2 text-sm"
                    aria-label="人力角色"
                  >
                    <option value="">选择角色</option>
                    {roles.map(role => (
                      <option key={role.key} value={role.key}>
                        {role.name} · {role.dailyRate} 元/人天
                      </option>
                    ))}
                  </select>
                  <div className="relative w-28 shrink-0">
                    <Input
                      type="number"
                      min={0.5}
                      step={0.5}
                      value={item.days}
                      onChange={event =>
                        updateLine(phaseIndex, lineIndex, {
                          days: Math.max(0.5, Number(event.target.value) || 0),
                        })
                      }
                      className="h-9 pr-12"
                      aria-label="人天"
                    />
                    <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-zinc-500">
                      人天
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={phase.lines.length <= 1}
                    onClick={() => updatePhase(phaseIndex, { lines: phase.lines.filter((_, i) => i !== lineIndex) })}
                  >
                    删除
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  updatePhase(phaseIndex, {
                    lines: [...phase.lines, { roleKey: roles[0]?.key ?? "", days: 1 }],
                  })
                }
              >
                添加人力
              </Button>
            </div>
          </div>
        ))}
      </div>

      {expenses.length > 0 && (
        <details className="rounded-lg border border-zinc-200">
          <summary className="cursor-pointer list-none px-3 py-2.5 text-sm text-zinc-600">
            费用项（可选）
            <span className="ml-2 text-[11px] text-zinc-500">
              {value.expenses.length > 0
                ? value.expenses.map(item => `${expenses.find(e => e.key === item.key)?.name ?? item.key} × ${item.quantity}`).join("、")
                : "差旅、硬件、第三方服务"}
            </span>
          </summary>
          <div className="space-y-2 border-t border-zinc-100 p-3">
            {expenses.map(expense => {
              const selected = value.expenses.find(item => item.key === expense.key);
              return (
                <div key={expense.key} className="flex items-center gap-3">
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(selected)}
                      onChange={event =>
                        onChange({
                          ...value,
                          expenses: event.target.checked
                            ? [...value.expenses, { key: expense.key, quantity: 1 }]
                            : value.expenses.filter(item => item.key !== expense.key),
                        })
                      }
                      className="h-4 w-4 rounded border-zinc-300"
                    />
                    <span className="truncate text-zinc-700">{expense.name}</span>
                    <span className="shrink-0 text-[11px] text-zinc-500">
                      {expense.price.toLocaleString("zh-CN")} 元 · {{
                        one_time: "一次性",
                        per_day: "每天",
                        per_unit: "每单位",
                      }[expense.unit]}
                    </span>
                  </label>
                  {selected && (
                    <Input
                      type="number"
                      min={1}
                      value={selected.quantity}
                      onChange={event =>
                        onChange({
                          ...value,
                          expenses: value.expenses.map(item =>
                            item.key === expense.key
                              ? { ...item, quantity: Math.max(1, Number(event.target.value) || 1) }
                              : item
                          ),
                        })
                      }
                      className="w-20"
                      aria-label={`${expense.name} 数量`}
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
          <label className="block text-sm text-zinc-600">
            人工折扣（%）
            <Input
              className="mt-1"
              type="number"
              min={0}
              max={rules?.discountPolicy.maxManualPercent ?? 100}
              value={value.manualDiscountPercent}
              onChange={event =>
                onChange({ ...value, manualDiscountPercent: Math.max(0, Number(event.target.value) || 0) })
              }
            />
            <span className="mt-1 block text-[11px] text-zinc-500">
              上限 {rules?.discountPolicy.maxManualPercent ?? 0}%，超过 {rules?.discountPolicy.approvalThresholdPercent ?? 0}% 请核对
            </span>
          </label>
          <label className="block text-sm text-zinc-600">
            税额方式
            <select
              value={value.taxMode}
              onChange={event =>
                onChange({ ...value, taxMode: event.target.value as ProjectQuoteConfig["taxMode"] })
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
