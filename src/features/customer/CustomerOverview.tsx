import type { ReactNode } from 'react';
import { CheckCircle2, ChevronDown, FileText, Folder, Lightbulb, List, MessageSquare, Users } from 'lucide-react';
import type { CustomerOverviewModel } from './customerOverviewModel';
import './CustomerOverview.css';

type CustomerOverviewProps = {
  model: CustomerOverviewModel;
  onOpenMeeting?: () => void;
  onOpenMaterials?: () => void;
  moduleStatus?: ReactNode;
  archive?: ReactNode;
};

export default function CustomerOverview({ model, onOpenMeeting, onOpenMaterials, moduleStatus, archive }: CustomerOverviewProps) {
  const statements = model.contacts.filter(contact => contact.attitude.trim());

  return (
    <div className="customer-overview">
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
        {model.sourceLabel && <p className="customer-overview__source" role="note">当前展示 · {model.sourceLabel}</p>}
        <p className={model.summary ? 'customer-overview__intro' : 'customer-overview__empty'}>
          {model.summary || '暂无客户概况，记录并整理拜访资料后可查看。'}
        </p>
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
                    {model.needs.length > 0
                      ? model.needs.map((need, index) => <p key={index}>{need}</p>)
                      : <span className="customer-overview__empty">{onOpenMeeting ? '核心诉求请在单次会议中查看' : '整理拜访后可查看核心诉求'}</span>}
                  </dd>
                </div>
                <div className="customer-overview__row">
                  <dt>当前推进</dt>
                  <dd>{model.workflow || <span className="customer-overview__empty">{onOpenMeeting ? '推进情况请在单次会议中查看' : '整理拜访后可查看推进情况'}</span>}</dd>
                </div>
                {!moduleStatus && model.businessPains.length > 0 && (
                  <div className="customer-overview__row">
                    <dt>已记录痛点</dt>
                    <dd>{model.businessPains.map((pain, index) => <p key={index}>{pain}</p>)}</dd>
                  </div>
                )}
              </dl>
            </section>
          </article>

          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title">
                <Lightbulb aria-hidden="true" />痛点与潜在 POC 场景
                {!moduleStatus && model.scenes.length > 0 && <span className="customer-overview__count">{model.scenes.length}</span>}
              </h2>
              {moduleStatus ?? <>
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
              {model.procurement.length > 0 ? (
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
        </div>

        <div className="customer-overview__rail">
          <article className="customer-overview__paper">
            <section className="customer-overview__block">
              <h2 className="customer-overview__title"><CheckCircle2 aria-hidden="true" />下一步行动</h2>
              <p className="customer-overview__empty customer-overview__action-empty">
                {onOpenMeeting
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
                {model.contacts.length > 0 && <span className="customer-overview__count">{model.contacts.length}</span>}
              </h2>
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
              ))}
            </section>
            <details className="customer-overview__block customer-overview__fold">
              <summary>
                <MessageSquare aria-hidden="true" /><span>关键人表态</span>
                {statements.length > 0 && <span className="customer-overview__count">{statements.length}</span>}
                <ChevronDown className="customer-overview__chevron" aria-hidden="true" />
              </summary>
              {statements.length === 0 && <p className="customer-overview__empty">暂无已记录的关键人表态</p>}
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
