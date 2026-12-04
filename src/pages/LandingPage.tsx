import { Link } from 'react-router';
import { getStoredCustomers } from '@/lib/senseaudio';
import { useState } from 'react';

declare const __LANDING_CUSTOMERS__: { id: string; name: string; industry: string; summary: string }[];

const customerPills: Record<string, string> = {
  '演示制造企业': '语音',
  '演示服务企业': '金融',
  '演示会展企业': '营销',
  '演示零售企业': '运营',
};

const previewTabs = [
  {
    title: '客户速览',
    desc: '用 300 字以内讲清客户是谁、为什么需要 AI、优先机会是什么。',
    content: {
      heading: '示例：演示服务企业',
      body: '客户关注的不是泛泛的 AI 生成能力，而是证券行业中的研究过程知识沉淀、数据安全、平台开放性和业务团队上手。',
      quote: '推荐切入：先用低敏、高频、可复用的金融资讯日报 Agent 证明价值，再讨论研究过程沉淀和数据分级。',
    },
  },
  {
    title: '拜访策略',
    desc: '给出开场话术、需求挖掘问题、Demo 顺序和会后动作。',
    content: {
      heading: '示例：演示制造企业',
      body: '客户真正关心的是 AI 能否在客服、销售和外呼场景里真正解决问题：听懂客户、答准业务问题、接住打断、识别商机。',
      quote: '开场话术：上次交流里我理解演示制造企业最关注的不是单点 TTS 或 ASR，而是 AI 能不能在客服、销售和外呼场景里真正解决问题。',
    },
  },
  {
    title: '风险红线',
    desc: '明确不能承诺的能力，以及需要产品、法务、安全确认的问题。',
    content: {
      heading: '示例：演示会展企业',
      body: '合同审核场景存在 AI 法律幻觉风险，可能误导法务和业务决策。多语言内容需人工校对，不能绕过客户上线流程。',
      quote: '高风险：不能承诺 AI 直接发布生产页面，不能承诺 AI 替代法务，动态定价需业务确认。',
    },
  },
];

export default function LandingPage() {
  const [customers] = useState(() => [
    ...__LANDING_CUSTOMERS__,
    ...getStoredCustomers().map(({ id, name, industry, summary }) => ({
      id, name, industry, summary: (summary ?? '').slice(0, 120) + '...',
    })),
  ]);
  const [activeTab, setActiveTab] = useState(0);
  // HashRouter 下裸 <a href="#xxx"> 会被当成路由跳转导致白屏，改为手动滚动。
  const scrollToSection = (id: string) => (event: { preventDefault: () => void }) => {
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div
      className="min-h-screen"
      style={{
        color: '#0f172a',
        fontFamily:
          'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
        background:
          'radial-gradient(circle at 12% 8%, rgba(37, 99, 235, 0.13), transparent 30%), radial-gradient(circle at 88% 18%, rgba(124, 58, 237, 0.10), transparent 28%), radial-gradient(circle at 70% 86%, rgba(16, 185, 129, 0.10), transparent 30%), #f7f8fb',
      }}
    >
      {/* Navigation */}
      <header
        className="sticky top-0 z-20"
        style={{
          backdropFilter: 'blur(18px)',
          WebkitBackdropFilter: 'blur(18px)',
        }}
      >
        <div className="mx-auto flex items-center justify-between" style={{ width: 'min(1180px, calc(100% - 40px))', padding: '22px 0' }}>
          <Link to="/" className="inline-flex items-center gap-3 font-bold" style={{ letterSpacing: '-0.03em' }}>
            <div
              className="relative flex-shrink-0"
              style={{
                width: 36,
                height: 36,
                borderRadius: 12,
                background: 'linear-gradient(135deg, #d00018, #7c3aed)',
                boxShadow: '0 12px 30px rgba(37, 99, 235, 0.25)',
              }}
            >
              <div
                className="absolute"
                style={{
                  right: 7,
                  bottom: 7,
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: '#10b981',
                  boxShadow: '0 0 0 4px rgba(255, 255, 255, 0.82)',
                }}
              />
            </div>
            <span>AI FDE Intelligence</span>
          </Link>
          <nav className="hidden sm:flex items-center gap-6 text-sm" style={{ color: '#71717a', fontWeight: 560 }}>
            <a href="#value" onClick={scrollToSection('value')} className="hover:text-[#0f172a] transition-colors">产品价值</a>
            <a href="#customers" onClick={scrollToSection('customers')} className="hover:text-[#0f172a] transition-colors">客户学习</a>
            <a href="#flow" onClick={scrollToSection('flow')} className="hover:text-[#0f172a] transition-colors">训练流程</a>
            <Link
              to="/customers"
              className="transition-colors"
              style={{
                padding: '10px 16px',
                borderRadius: 999,
                border: '1px solid rgba(37, 99, 235, 0.16)',
                color: '#d00018',
                background: 'rgba(239, 246, 255, 0.82)',
              }}
            >
              开始学习
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto" style={{ width: 'min(1180px, calc(100% - 40px))' }}>
        {/* Hero Section */}
        <section
          className="grid items-center gap-8 lg:gap-16"
          style={{
            gridTemplateColumns: 'minmax(0, 1.02fr) minmax(390px, 0.86fr)',
            minHeight: 680,
            padding: '54px 0 74px',
          }}
        >
          {/* Left: Copy */}
          <div>
            <div
              className="inline-flex items-center gap-2"
              style={{
                padding: '8px 12px',
                borderRadius: 999,
                border: '1px solid rgba(37, 99, 235, 0.14)',
                background: 'rgba(255, 255, 255, 0.72)',
                color: '#d00018',
                fontSize: 13,
                fontWeight: 680,
                boxShadow: '0 10px 30px rgba(15, 23, 42, 0.04)',
              }}
            >
              <div
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: '#10b981',
                  boxShadow: '0 0 0 4px rgba(16, 185, 129, 0.13)',
                }}
              />
              AI FDE Customer Intelligence
            </div>

            <h1
              style={{
                maxWidth: 780,
                margin: '24px 0 22px',
                fontSize: 'clamp(36px, 5vw, 72px)',
                lineHeight: 0.98,
                letterSpacing: '-0.04em',
                fontWeight: 820,
              }}
            >
              让 FDE 在拜访前快速理解
              <span
                style={{
                  background: 'linear-gradient(100deg, #0f172a 0%, #d00018 52%, #7c3aed 100%)',
                  WebkitBackgroundClip: 'text',
                  backgroundClip: 'text',
                  color: 'transparent',
                }}
              >
                每一个客户
              </span>
            </h1>

            <p style={{ maxWidth: 700, margin: 0, color: '#71717a', fontSize: 18, lineHeight: 1.86 }}>
              从客户录音转写中提取客户画像、AI 需求、拜访策略、常用话术、FAQ、POC 建议和风险红线，生成可学习、可搜索、可复用的客户作战知识包。
            </p>

            <div className="flex flex-wrap gap-3.5" style={{ marginTop: 34 }}>
              <Link
                to="/customers"
                className="inline-flex items-center justify-center transition-all hover:-translate-y-0.5"
                style={{
                  minHeight: 48,
                  padding: '0 20px',
                  borderRadius: 999,
                  fontSize: 15,
                  fontWeight: 720,
                  color: '#fff',
                  background: 'linear-gradient(135deg, #d00018, #1d4ed8)',
                  boxShadow: '0 18px 38px rgba(37, 99, 235, 0.24)',
                }}
              >
                开始学习客户
              </Link>
              <a
                href="#preview"
                onClick={scrollToSection('preview')}
                className="inline-flex items-center justify-center transition-all hover:-translate-y-0.5"
                style={{
                  minHeight: 48,
                  padding: '0 20px',
                  borderRadius: 999,
                  fontSize: 15,
                  fontWeight: 720,
                  color: '#0f172a',
                  border: '1px solid #e4e4e7',
                  background: 'rgba(255, 255, 255, 0.78)',
                }}
              >
                查看知识包示例
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-3" style={{ marginTop: 30, color: '#a1a1aa', fontSize: 13 }}>
              已沉淀
              {['演示零售企业', '演示会展企业', '演示服务企业', '演示制造企业'].map(name => (
                <span key={name} style={{ color: '#71717a', fontWeight: 650 }}>
                  {name}
                </span>
              ))}
              等客户知识包
            </div>
          </div>

          {/* Right: Knowledge Card */}
          <div className="relative" style={{ minHeight: 530 }}>
            <div
              className="absolute"
              style={{
                inset: '42px -18px -18px 32px',
                borderRadius: 36,
                background: 'linear-gradient(135deg, rgba(37, 99, 235, 0.14), rgba(124, 58, 237, 0.12))',
                filter: 'blur(2px)',
              }}
            />
            <div
              className="relative"
              style={{
                padding: 26,
                border: '1px solid rgba(226, 232, 240, 0.92)',
                borderRadius: 34,
                background: 'rgba(255, 255, 255, 0.88)',
                boxShadow: '0 24px 80px rgba(15, 23, 42, 0.08)',
                backdropFilter: 'blur(20px)',
              }}
            >
              {/* Card Header */}
              <div className="flex items-center justify-between gap-4" style={{ paddingBottom: 20, borderBottom: '1px solid #e4e4e7' }}>
                <div>
                  <div style={{ color: '#a1a1aa', fontSize: 12, fontWeight: 760, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                    Customer Knowledge Pack
                  </div>
                  <div style={{ marginTop: 6, fontSize: 25, fontWeight: 820, letterSpacing: '-0.045em' }}>演示制造企业</div>
                </div>
                <div
                  className="inline-flex items-center gap-2 flex-shrink-0"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 999,
                    color: '#047857',
                    background: '#ecfdf5',
                    fontSize: 12,
                    fontWeight: 760,
                  }}
                >
                  <div style={{ width: 7, height: 7, borderRadius: '50%', background: '#10b981' }} />
                  Ready
                </div>
              </div>

              {/* Summary Box */}
              <div
                style={{
                  marginTop: 22,
                  padding: 20,
                  borderRadius: 24,
                  background: 'linear-gradient(135deg, #eff6ff, #f5f3ff)',
                }}
              >
                <div style={{ color: '#d00018', fontSize: 12, fontWeight: 780 }}>客户核心关注</div>
                <p style={{ margin: '9px 0 0', color: '#334155', lineHeight: 1.68, fontSize: 14 }}>
                  AI 客服、销售、外呼一体化。客户真正要验证的是能否听懂客户、答准业务问题、识别商机，并在该转人工时转人工。
                </p>
              </div>

              {/* Mini Grid */}
              <div className="grid grid-cols-2 gap-3" style={{ marginTop: 14 }}>
                {[
                  { title: '首推 POC', desc: '培育期客户 AI 外呼与商机初筛' },
                  { title: '拜访红线', desc: '不要只讲音色，不要承诺完全替代销售' },
                  { title: '关键系统', desc: '知识库、CRM、工单、外呼系统' },
                  { title: '训练重点', desc: '需求挖掘、转人工、风险澄清' },
                ].map(item => (
                  <div
                    key={item.title}
                    style={{
                      padding: 16,
                      border: '1px solid #e4e4e7',
                      borderRadius: 20,
                      background: '#ffffff',
                    }}
                  >
                    <strong style={{ display: 'block', marginBottom: 7, fontSize: 13 }}>{item.title}</strong>
                    <span style={{ color: '#71717a', fontSize: 13, lineHeight: 1.54 }}>{item.desc}</span>
                  </div>
                ))}
              </div>

              {/* Quote */}
              <div
                style={{
                  marginTop: 14,
                  padding: 16,
                  borderLeft: '3px solid #d00018',
                  borderRadius: 16,
                  background: '#f8fafc',
                  color: '#475569',
                  fontSize: 13,
                  lineHeight: 1.65,
                }}
              >
                证据片段："语音只是其中一个...最后一毫米"
              </div>
            </div>

            {/* Floating Note */}
            <div
              className="absolute hidden lg:block"
              style={{
                left: -36,
                bottom: 48,
                width: 235,
                padding: 16,
                border: '1px solid rgba(226, 232, 240, 0.9)',
                borderRadius: 22,
                background: 'rgba(255, 255, 255, 0.86)',
                boxShadow: '0 20px 50px rgba(15, 23, 42, 0.10)',
                backdropFilter: 'blur(18px)',
              }}
            >
              <strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>拜访前 5 分钟</strong>
              <span style={{ color: '#71717a', fontSize: 12, lineHeight: 1.55 }}>
                读速览、看首推 POC、复制开场话术、确认风险红线。
              </span>
            </div>
          </div>
        </section>

        {/* Value Section */}
        <section id="value" style={{ padding: '82px 0' }}>
          <div style={{ maxWidth: 700, marginBottom: 30 }}>
            <div style={{ color: '#d00018', fontSize: 13, fontWeight: 780, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Why it matters
            </div>
            <h2 style={{ margin: '10px 0 12px', fontSize: 'clamp(32px, 4vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.06em', fontWeight: 820 }}>
              不只是会议纪要，而是 FDE 的拜访训练资产。
            </h2>
            <p style={{ margin: 0, color: '#71717a', fontSize: 17, lineHeight: 1.78 }}>
              把分散在录音里的客户信息，整理成新 FDE 能直接学习、复述和使用的结构化内容。
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[
              {
                num: '01',
                title: '理解客户',
                desc: '提取客户画像、业务痛点、关键人地图和真实关注点，让新 FDE 快速进入上下文。',
              },
              {
                num: '02',
                title: '准备拜访',
                desc: '沉淀开场话术、需求挖掘问题、Demo 路径、POC 设计和会后推进动作。',
              },
              {
                num: '03',
                title: '复用经验',
                desc: '把 FAQ、风险红线、证据片段和行业场景沉淀为团队可复用的训练资产。',
              },
            ].map(card => (
              <div
                key={card.num}
                className="transition-all hover:-translate-y-1"
                style={{
                  minHeight: 248,
                  padding: 26,
                  border: '1px solid #e4e4e7',
                  borderRadius: 24,
                  background: 'rgba(255, 255, 255, 0.80)',
                  boxShadow: '0 18px 45px rgba(15, 23, 42, 0.06)',
                  cursor: 'default',
                }}
              >
                <div style={{ color: '#a1a1aa', fontSize: 13, fontWeight: 780, letterSpacing: '0.12em' }}>{card.num}</div>
                <h3 style={{ margin: '32px 0 12px', fontSize: 24, letterSpacing: '-0.045em', fontWeight: 820 }}>{card.title}</h3>
                <p style={{ margin: 0, color: '#71717a', lineHeight: 1.75, fontSize: 15 }}>{card.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Customers Section */}
        <section id="customers" style={{ padding: '82px 0' }}>
          <div style={{ maxWidth: 700, marginBottom: 30 }}>
            <div style={{ color: '#d00018', fontSize: 13, fontWeight: 780, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Start learning
            </div>
            <h2 style={{ margin: '10px 0 12px', fontSize: 'clamp(32px, 4vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.06em', fontWeight: 820 }}>
              从一个客户开始学习。
            </h2>
            <p style={{ margin: 0, color: '#71717a', fontSize: 17, lineHeight: 1.78 }}>
              每个客户知识包都包含客户速览、AI 场景、拜访方法论、话术、FAQ 和证据来源。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {customers.map(c => (
              <Link
                key={c.id}
                to={`/customers/${c.id}`}
                className="group flex flex-col transition-all hover:-translate-y-1"
                style={{
                  minHeight: 230,
                  padding: 22,
                  border: '1px solid #e4e4e7',
                  borderRadius: 26,
                  background: '#ffffff',
                  boxShadow: '0 18px 45px rgba(15, 23, 42, 0.06)',
                }}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 820, letterSpacing: '-0.04em' }}>{c.name}</div>
                    <div style={{ marginTop: 5, color: '#a1a1aa', fontSize: 12 }}>
                      {c.industry.length > 12 ? c.industry.slice(0, 12) + '...' : c.industry}
                    </div>
                  </div>
                  <span
                    className="flex-shrink-0"
                    style={{
                      padding: '7px 9px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 750,
                      color: '#d00018',
                      background: '#eff6ff',
                    }}
                  >
                    {customerPills[c.name] || 'AI'}
                  </span>
                </div>
                <p style={{ margin: '28px 0 0', color: '#475569', lineHeight: 1.7, fontSize: 14 }}>
                  {c.summary.length > 80 ? c.summary.slice(0, 80) + '...' : c.summary}
                </p>
                <div style={{ marginTop: 'auto', paddingTop: 24, color: '#d00018', fontSize: 14, fontWeight: 760 }}>
                  进入学习 →
                </div>
              </Link>
            ))}
          </div>
        </section>

        {/* Flow Section */}
        <section id="flow" style={{ padding: '82px 0' }}>
          <div style={{ maxWidth: 700, marginBottom: 30 }}>
            <div style={{ color: '#d00018', fontSize: 13, fontWeight: 780, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Training flow
            </div>
            <h2 style={{ margin: '10px 0 12px', fontSize: 'clamp(32px, 4vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.06em', fontWeight: 820 }}>
              一次客户学习，形成一套拜访能力。
            </h2>
            <p style={{ margin: 0, color: '#71717a', fontSize: 17, lineHeight: 1.78 }}>
              首页负责引导，客户详情页负责训练。FDE 按固定路径学习，减少临场准备成本。
            </p>
          </div>

          <div
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 overflow-hidden"
            style={{
              border: '1px solid #e4e4e7',
              borderRadius: 30,
              background: '#ffffff',
              boxShadow: '0 18px 45px rgba(15, 23, 42, 0.06)',
            }}
          >
            {[
              { num: '01', title: '读懂客户', desc: '理解客户是谁、业务是什么、关键人是谁、当前 AI 成熟度如何。' },
              { num: '02', title: '判断机会', desc: '识别明确需求、潜在场景和最适合优先推进的 POC。' },
              { num: '03', title: '准备表达', desc: '生成可直接使用的话术、FAQ、讲解顺序和 Demo 策略。' },
              { num: '04', title: '安全推进', desc: '明确不能承诺的能力、待确认问题和内部协同事项。' },
            ].map((step, idx) => (
              <div
                key={step.num}
                className="relative"
                style={{
                  minHeight: 230,
                  padding: 28,
                  borderRight: idx < 3 ? '1px solid #e4e4e7' : undefined,
                  borderBottom: idx < 3 ? '1px solid #e4e4e7' : undefined,
                }}
              >
                <small style={{ color: '#d00018', fontWeight: 820, letterSpacing: '0.09em' }}>{step.num}</small>
                <h3 style={{ margin: '34px 0 10px', fontSize: 22, letterSpacing: '-0.04em', fontWeight: 820 }}>{step.title}</h3>
                <p style={{ margin: 0, color: '#71717a', lineHeight: 1.7, fontSize: 14 }}>{step.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Preview Section */}
        <section id="preview" style={{ padding: '82px 0' }}>
          <div style={{ maxWidth: 700, marginBottom: 30 }}>
            <div style={{ color: '#d00018', fontSize: 13, fontWeight: 780, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Inside the pack
            </div>
            <h2 style={{ margin: '10px 0 12px', fontSize: 'clamp(32px, 4vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.06em', fontWeight: 820 }}>
              知识包按真实拜访动作组织。
            </h2>
            <p style={{ margin: 0, color: '#71717a', fontSize: 17, lineHeight: 1.78 }}>
              避免普通会议纪要式堆信息，直接围绕 FDE 怎么理解、怎么讲、怎么推进来组织内容。
            </p>
          </div>

          <div
            className="grid grid-cols-1 lg:grid-cols-5 gap-4"
            style={{
              padding: 18,
              border: '1px solid #e4e4e7',
              borderRadius: 32,
              background: '#ffffff',
              boxShadow: '0 18px 45px rgba(15, 23, 42, 0.06)',
              alignItems: 'stretch',
            }}
          >
            {/* Tabs */}
            <div className="lg:col-span-2 grid gap-2.5">
              {previewTabs.map((tab, idx) => (
                <button
                  key={idx}
                  onClick={() => setActiveTab(idx)}
                  className="text-left transition-all"
                  style={{
                    padding: 18,
                    border: activeTab === idx ? '1px solid rgba(37, 99, 235, 0.25)' : '1px solid #e4e4e7',
                    borderRadius: 20,
                    background: activeTab === idx ? '#eff6ff' : '#f8fafc',
                    cursor: 'pointer',
                  }}
                >
                  <strong style={{ display: 'block', fontSize: 15, marginBottom: 6 }}>{tab.title}</strong>
                  <span style={{ color: '#71717a', fontSize: 13, lineHeight: 1.5 }}>{tab.desc}</span>
                </button>
              ))}
            </div>

            {/* Preview Content */}
            <div
              className="lg:col-span-3"
              style={{
                padding: 28,
                borderRadius: 24,
                background: 'linear-gradient(135deg, #f8fafc, #ffffff)',
                border: '1px solid #edf2f7',
              }}
            >
              <h3 style={{ margin: '0 0 16px', fontSize: 26, letterSpacing: '-0.05em', fontWeight: 820 }}>
                {previewTabs[activeTab].content.heading}
              </h3>
              <p style={{ margin: '0 0 18px', color: '#475569', lineHeight: 1.85 }}>
                {previewTabs[activeTab].content.body}
              </p>
              <div
                style={{
                  padding: '16px 18px',
                  borderRadius: 18,
                  color: '#334155',
                  background: '#fff',
                  border: '1px solid #e4e4e7',
                  fontSize: 14,
                  lineHeight: 1.7,
                }}
              >
                {previewTabs[activeTab].content.quote}
              </div>
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section
          style={{
            margin: '72px 0 90px',
            padding: '54px 24px',
            borderRadius: 36,
            textAlign: 'center',
            background:
              'radial-gradient(circle at 18% 12%, rgba(255, 255, 255, 0.18), transparent 30%), linear-gradient(135deg, #0f172a, #1e3a8a 55%, #312e81)',
            color: '#fff',
            boxShadow: '0 32px 90px rgba(30, 58, 138, 0.24)',
          }}
        >
          <h2 style={{ margin: '0 0 14px', color: '#fff', fontSize: 'clamp(28px, 3vw, 42px)', letterSpacing: '-0.04em', fontWeight: 820 }}>
            准备好开始下一次客户拜访训练了吗？
          </h2>
          <p style={{ maxWidth: 660, margin: '0 auto 28px', color: 'rgba(255, 255, 255, 0.74)', lineHeight: 1.8, fontSize: 17 }}>
            从客户知识包开始，快速建立判断、话术和推进路径。首页保持极简，真正的客户细节进入学习页展开。
          </p>
          <Link
            to="/customers"
            className="inline-flex items-center justify-center transition-all hover:-translate-y-0.5"
            style={{
              minHeight: 48,
              padding: '0 28px',
              borderRadius: 999,
              fontSize: 15,
              fontWeight: 720,
              background: '#fff',
              color: '#1e3a8a',
            }}
          >
            进入客户知识库
          </Link>
        </section>
      </main>

      {/* Footer */}
      <footer style={{ borderTop: '1px solid #e4e4e7', padding: '24px 0' }}>
        <div
          className="mx-auto flex items-center justify-between text-xs"
          style={{ width: 'min(1180px, calc(100% - 40px))', color: '#a1a1aa' }}
        >
          <span>AI FDE Intelligence — 内部资料，请勿外传</span>
          <span>2026</span>
        </div>
      </footer>
    </div>
  );
}
