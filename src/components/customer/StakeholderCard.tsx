import {
  influenceLabel,
  normalizeConcerns,
  normalizeText,
  stakeholderEvidenceQuote,
} from '@contracts/stakeholders';

/** 关键人展示卡：同时兼容 AI 知识包（evidence.quote）与手工录入（evidence_quote）结构。 */
export default function StakeholderCard({ stakeholder }: { stakeholder: Record<string, unknown> }) {
  const role = normalizeText(stakeholder.role);
  const influence = normalizeText(stakeholder.influence);
  const attitude = normalizeText(stakeholder.attitude);
  const concerns = normalizeConcerns(stakeholder.concerns);
  const quote = stakeholderEvidenceQuote(stakeholder);

  const influenceText = influence.toLowerCase();
  const influenceClass = influenceText.includes('high')
    ? 'bg-red-100 text-red-600'
    : influenceText.includes('medium')
      ? 'bg-orange-100 text-orange-600'
      : 'bg-zinc-100 text-zinc-600';
  const attitudeClass = attitude.includes('积极')
    ? 'bg-green-100 text-green-600'
    : attitude.includes('谨慎')
      ? 'bg-orange-100 text-orange-600'
      : 'bg-zinc-100 text-zinc-600';

  return (
    <div data-testid="stakeholder-display" className="p-3 rounded-lg bg-[#fafafa] border border-[#f4f4f5]">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-sm font-medium text-[#18181b]">{role || '未命名关键人'}</span>
        <div className="flex flex-wrap gap-1">
          <span data-testid="stakeholder-influence" className={`px-1.5 py-0.5 text-[10px] rounded ${influenceClass}`}>影响力:{influenceLabel(influence)}</span>
          {attitude && (
            <span data-testid="stakeholder-attitude" className={`px-1.5 py-0.5 text-[10px] rounded ${attitudeClass}`}>态度:{attitude}</span>
          )}
        </div>
      </div>
      {concerns.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {concerns.map(concern => (
            <span key={concern} data-testid="stakeholder-concern" className="text-[10px] text-[#71717a] bg-white px-1.5 py-0.5 rounded border border-[#e4e4e7]">{concern}</span>
          ))}
        </div>
      )}
      {quote && <p data-testid="stakeholder-quote" className="text-xs text-[#a1a1aa] mt-1 italic">&ldquo;{quote}&rdquo;</p>}
    </div>
  );
}
