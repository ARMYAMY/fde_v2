import type { ReactNode } from 'react';
import { CheckCircle2, ChevronDown, FileText, Folder, Lightbulb, List, MessageSquare, Users } from 'lucide-react';
import { customerOverviewModel } from './customerOverviewModel';
import type { CustomerOverviewModel } from './customerOverviewModel';
import type { CumulativeOverviewItem } from './cumulativeOverviewModel';
import './CustomerOverview.css';

type CustomerOverviewProps = {
  model: CustomerOverviewModel;
  onOpenMeeting?: () => void;
  onOpenMaterials?: () => void;
  moduleStatus?: ReactNode;
  archive?: ReactNode;
  overviewEditor?: ReactNode;
};

function CumulativeFacts({ items = [], empty, showValue = true }: {
  items?: readonly CumulativeOverviewItem[];
  empty: string;
  showValue?: boolean;
}) {
  if (!items.length) return showValue ? <p className="customer-overview__empty">{empty}</p> : null;
  return <>{items.map(item => (
    <div className="customer-overview__fact" key={item.key} data-item-key={item.key}>
      {showValue && <p className="customer-overview__fact-value">{item.value}</p>}
      <details className="customer-overview__fact-source">
        <summary>
          <FileText aria-hidden="true" />第 {item.revision} 版 · 查看来源（{item.sourceRefs.length}）
          <ChevronDown aria-hidden="true" className="customer-overview__chevron" />
        </summary>
        <ul>{item.sourceRefs.map(source => (
          <li key={JSON.stringify([source.visitId, source.batchId, source.version])}>
            拜访 #{source.visitId} · 批次 #{source.batchId} · 材料第 {source.version} 版
          </li>
        ))}</ul>
      </details>
    </div>
  ))}</>;
}

export default function CustomerOverview({ model: inputModel, onOpenMeeting, onOpenMaterials, moduleStatus, archive, overviewEditor }: CustomerOverviewProps) {
  const cumulative = inputModel.cumulative;
  const sections = cumulative && 'sections' in cumulative ? cumulative.sections : undefined;
  // Even a failed cumulative read remains cumulative mode, never a visit fallback.
  const model = cumulative ? customerOverviewModel() : inputModel;
  const waiting = '累计档案读取成功后显示';
  const editorProvided = Boolean(overviewEditor) && typeof overviewEditor !== 'boolean';
  const statements = model.contacts.filter(contact => contact.attitude.trim());

  return (
    <div className="customer-overview" data-snapshot-version={cumulative && 'snapshotVersion' in cumulative ? cumulative.snapshotVersion : undefined}>
      <article className="customer-overview__paper customer-overview__summary">
        <header className="customer-overview__heading">
          <h2>客户总览</h2>
          <div className="customer-overview__tools">
            {onOpenMaterials && (
              <button type="button" onClick={onOpenMaterials}>
                <FileText aria-hidden="true" />查看依据
              </button>
            )}
            {onOpenMeeting && (
              <button type="button" onClick={onOpenMeeting}>
                <MessageSquare aria-hidden="true" />查看会议
              </button>
            )}
          </div>
        </header>
        {(cumulative || model.sourceLabel) && <p className="customer-overview__source" role="note">当前展示 · {cumulative ? '已确认累计档案' : model.sourceLabel}</p>}
        {cumulative && !sections && <p className="customer-overview__empty"
          role={cumulative.status === 'error' ? 'alert' : cumulative.status === 'loading' ? 'status' : undefined}>
          {cumulative.status === 'error' ? '无法读取累计档案，请核对权限或重新读取。' :
            cumulative.status === 'loading' ? '正在读取累计档案…' : '累计档案尚未连接。'}
        </p>}
        {cumulative && editorProvided && <div className="customer-overview__editor" key={cumulative.customerGroupId} hidden={!sections}>
          {overviewEditor}
        </div>}
        {cumulative ? <CumulativeFacts items={sections?.summary.items} showValue={!editorProvided}
          empty={sections ? '暂无可见的已确认客户总览' : waiting} /> : <p className={model.summary ? 'customer-overview__intro' : 'customer-overview__empty'}>
          {model.summary || '暂无客户概况，记录并整理拜访资料后可查看。'}
        </p>}
        {cumulative && <section className="customer-overview__profile" aria-label="客户画像">
          <h3>客户画像</h3>
          <CumulativeFacts items={sections?.profile.items} empty={sections ? '暂无可见的已确认客户画像' : waiting} />
        </section>}
      </article>

      <div className="customer-overview__columns">
        <div className="customer-overview__main">
          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title"><List aria-hidden="true" />业务与需求</h2>
              <dl className="customer-overview__rows">
                <div className="customer-overview__row customer-overview__primary">
                  <dt>核心诉求</dt>
                  <dd>
                    {cumulative ? <CumulativeFacts items={sections?.needs.items} empty={sections ? '暂无可见的已确认核心诉求' : waiting} /> : model.needs.length > 0
                      ? model.needs.map((need, index) => <p key={index}>{need}</p>)
                      : <span className="customer-overview__empty">{onOpenMeeting ? '核心诉求请在单次会议中查看' : '整理拜访后可查看核心诉求'}</span>}
                  </dd>
                </div>
                <div className="customer-overview__row">
                  <dt>当前推进</dt>
                  <dd>{cumulative ? <span className="customer-overview__empty">累计推进信息尚未接入</span> : model.workflow || <span className="customer-overview__empty">{onOpenMeeting ? '推进情况请在单次会议中查看' : '整理拜访后可查看推进情况'}</span>}</dd>
                </div>
                {(cumulative || (!moduleStatus && model.businessPains.length > 0)) && (
                  <div className="customer-overview__row">
                    <dt>已记录痛点</dt>
                    <dd>{cumulative ? <CumulativeFacts items={sections?.businessPains.items} empty={sections ? '暂无可见的已确认痛点' : waiting} /> : model.businessPains.map((pain, index) => <p key={index}>{pain}</p>)}</dd>
                  </div>
                )}
              </dl>
            </section>
          </article>

          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title">
                <Lightbulb aria-hidden="true" />痛点与潜在 POC 场景
                {cumulative ? !!sections?.scenes.items.length && <span className="customer-overview__count">{sections.scenes.items.length}</span> : !moduleStatus && model.scenes.length > 0 && <span className="customer-overview__count">{model.scenes.length}</span>}
              </h2>
              {cumulative ? <CumulativeFacts items={sections?.scenes.items} empty={sections ? '暂无可见的已确认 POC 场景' : waiting} /> : moduleStatus ?? <>
              {model.scenes.length === 0 && <p className="customer-overview__empty">暂无已记录的 POC 场景</p>}
              {model.scenes.map((scene, index) => (
                <details className="customer-overview__scene" key={`${scene.name}:${index}`} open={index === 0}>
                  <summary><ChevronDown aria-hidden="true" /><span>{scene.name}</span></summary>
                  <dl className="customer-overview__rows customer-overview__scene-content">
                    <div className="customer-overview__row">
                      <dt>验证目标</dt>
                      <dd>{scene.goal || <span className="customer-overview__empty">尚未记录验证目标</span>}</dd>
                    </div>
                    {scene.criteria.length > 0 && (
                      <div className="customer-overview__row">
                        <dt>成功标准</dt>
                        <dd>{scene.criteria.map((criterion, criterionIndex) => <p key={criterionIndex}>{criterion}</p>)}</dd>
                      </div>
                    )}
                  </dl>
                </details>
              ))}
              </>}
            </section>
            <details className="customer-overview__block customer-overview__fold">
              <summary>
                <Folder aria-hidden="true" /><span>采购与决策</span>
                <ChevronDown className="customer-overview__chevron" aria-hidden="true" />
              </summary>
              {cumulative ? <p className="customer-overview__empty">累计采购与决策信息尚未接入</p> : model.procurement.length > 0 ? (
                <dl className="customer-overview__rows">
                  {model.procurement.map((item, index) => (
                    <div className="customer-overview__row" key={index}>
                      <dt>{item.label}</dt><dd>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : <p className="customer-overview__empty">{onOpenMeeting ? '采购与决策信息请在单次会议中查看' : '整理拜访后可查看采购与决策信息'}</p>}
            </details>
          </article>
          {cumulative && <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title"><MessageSquare aria-hidden="true" />沟通参考</h2>
              <CumulativeFacts items={sections?.talkTracks.items} empty={sections ? '暂无可见的已确认沟通参考' : waiting} />
            </section>
          </article>}
        </div>

        <div className="customer-overview__rail">
          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title"><CheckCircle2 aria-hidden="true" />下一步行动</h2>
              <p className="customer-overview__empty customer-overview__action-empty">
                {cumulative ? '独立下一步行动尚未接入，承诺沿用已有档案。' : onOpenMeeting
                  ? '拜访行动项见单次会议内的 AI 拜访总结。'
                  : '记录并整理拜访后可查看行动项'}
              </p>
              {onOpenMeeting && (
                <button className="customer-overview__action-link" type="button" onClick={onOpenMeeting}>
                  打开单次会议
                </button>
              )}
            </section>
          </article>

          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title">
                <Users aria-hidden="true" />关键联系人
                {cumulative ? !!sections?.contacts.items.length && <span className="customer-overview__count">{sections.contacts.items.length}</span> : model.contacts.length > 0 && <span className="customer-overview__count">{model.contacts.length}</span>}
              </h2>
              {cumulative ? <CumulativeFacts items={sections?.contacts.items} empty={sections ? '暂无可见的已确认联系人' : waiting} /> : <>
              {model.contacts.length === 0 && <p className="customer-overview__empty">暂无已记录的联系人</p>}
              {model.contacts.map((contact, index) => (
                <div className="customer-overview__person" key={`${contact.name}:${index}`}>
                  <span className="customer-overview__avatar" aria-hidden="true">
                    {Array.from(contact.name || contact.role || '人')[0]}
                  </span>
                  <div className="customer-overview__person-body">
                    <p className="customer-overview__person-name">
                      <strong>{contact.name || '姓名未记录'}</strong>
                      {contact.role && <span>{contact.role}</span>}
                    </p>
                    {contact.concerns.map((concern, concernIndex) => (
                      <p className="customer-overview__note" key={concernIndex}>{concern}</p>
                    ))}
                  </div>
                </div>
              ))}</>}
            </section>
            <details className="customer-overview__block customer-overview__fold">
              <summary>
                <MessageSquare aria-hidden="true" /><span>关键人表态</span>
                {statements.length > 0 && <span className="customer-overview__count">{statements.length}</span>}
                <ChevronDown className="customer-overview__chevron" aria-hidden="true" />
              </summary>
              {cumulative ? <p className="customer-overview__empty">累计关键人表态尚未接入</p> : statements.length === 0 && <p className="customer-overview__empty">暂无已记录的关键人表态</p>}
              {statements.map((contact, index) => (
                <div className="customer-overview__statement" key={`${contact.name}:${index}`}>
                  <p className="customer-overview__person-name">
                    <strong>{contact.name || contact.role || '未记录姓名'}</strong>
                  </p>
                  <p className="customer-overview__note">{contact.attitude}</p>
                  {contact.quote && <blockquote>{contact.quote}</blockquote>}
                </div>
              ))}
            </details>
          </article>
        </div>
      </div>
      {archive}
    </div>
  );
}
