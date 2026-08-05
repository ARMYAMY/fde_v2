import { useParams, Link } from 'react-router';
import {
  ArrowLeft,
  ClipboardList,
  MessageSquare,
  Search,
  Presentation,
  CheckSquare,
  Clock,
} from 'lucide-react';
import { getCustomerById } from '@/lib/customers';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import CopyButton from '@/components/common/CopyButton';
import SectionCard from '@/components/common/SectionCard';

export default function VisitPlaybook() {
  const { customerId } = useParams<{ customerId: string }>();
  const customer = getCustomerById(customerId || '');

  if (!customer) {
    return (
      <div className="text-center py-12">
        <p className="text-[#6b7280]">客户未找到</p>
        <Link to="/customers" className="text-[#3b82f6] hover:underline mt-2 inline-block">
          返回客户列表
        </Link>
      </div>
    );
  }

  const d = customer.data;
  const vp = d.visit_playbook;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link
            to={`/customers/${customerId}`}
            className="p-2 rounded-lg hover:bg-black/5 text-[#6b7280]"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-[#1a2332]">拜访作战台</h1>
            <p className="text-sm text-[#6b7280]">{customer.display_name} — 拜访前10分钟打开即可用</p>
          </div>
        </div>
      </div>

      {/* Quick action banner */}
      {vp.opening_script && (
        <Card className="bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-200">
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-blue-800 flex items-center gap-2">
                <MessageSquare className="w-4 h-4" />
                会议开场话术
              </h3>
              <CopyButton text={vp.opening_script} />
            </div>
            <p className="text-sm text-[#374151] leading-relaxed">{vp.opening_script}</p>
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="pre" className="space-y-4">
        <TabsList className="bg-white border border-[#e5e5e0]">
          <TabsTrigger value="pre">
            <ClipboardList className="w-3.5 h-3.5 mr-1" />
            会前准备
          </TabsTrigger>
          <TabsTrigger value="discovery">
            <Search className="w-3.5 h-3.5 mr-1" />
            需求挖掘
          </TabsTrigger>
          <TabsTrigger value="demo">
            <Presentation className="w-3.5 h-3.5 mr-1" />
            Demo策略
          </TabsTrigger>
          <TabsTrigger value="post">
            <CheckSquare className="w-3.5 h-3.5 mr-1" />
            会后推进
          </TabsTrigger>
        </TabsList>

        {/* Pre-meeting */}
        <TabsContent value="pre" className="space-y-4">
          {vp.pre_meeting && (
            <>
              {typeof vp.pre_meeting === 'object' && !Array.isArray(vp.pre_meeting) && (
                <>
                  {vp.pre_meeting.background_to_read && vp.pre_meeting.background_to_read.length > 0 && (
                    <SectionCard title="要读的客户背景">
                      <ul className="space-y-2">
                        {vp.pre_meeting.background_to_read.map((item, i) => (
                          <li key={i} className="text-sm text-[#374151] flex items-start gap-2">
                            <span className="w-5 h-5 bg-blue-100 text-blue-600 text-xs rounded-full flex items-center justify-center flex-shrink-0">
                              {i + 1}
                            </span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </SectionCard>
                  )}
                  {vp.pre_meeting.cases_to_prepare && vp.pre_meeting.cases_to_prepare.length > 0 && (
                    <SectionCard title="要准备的案例">
                      <ul className="space-y-2">
                        {vp.pre_meeting.cases_to_prepare.map((item, i) => (
                          <li key={i} className="text-sm text-[#374151] flex items-start gap-2">
                            <span className="w-5 h-5 bg-green-100 text-green-600 text-xs rounded-full flex items-center justify-center flex-shrink-0">
                              {i + 1}
                            </span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </SectionCard>
                  )}
                  {vp.pre_meeting.demos_to_prepare && vp.pre_meeting.demos_to_prepare.length > 0 && (
                    <SectionCard title="要准备的Demo">
                      <ul className="space-y-2">
                        {vp.pre_meeting.demos_to_prepare.map((item, i) => (
                          <li key={i} className="text-sm text-[#374151] flex items-start gap-2">
                            <span className="w-5 h-5 bg-purple-100 text-purple-600 text-xs rounded-full flex items-center justify-center flex-shrink-0">
                              {i + 1}
                            </span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </SectionCard>
                  )}
                  {vp.pre_meeting.questions_to_confirm && vp.pre_meeting.questions_to_confirm.length > 0 && (
                    <SectionCard title="要提前确认的问题">
                      <ul className="space-y-2">
                        {vp.pre_meeting.questions_to_confirm.map((item, i) => (
                          <li key={i} className="text-sm text-[#374151] flex items-start gap-2">
                            <span className="w-5 h-5 bg-orange-100 text-orange-600 text-xs rounded-full flex items-center justify-center flex-shrink-0">
                              {i + 1}
                            </span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </SectionCard>
                  )}
                </>
              )}
              {Array.isArray(vp.pre_meeting) && (
                <SectionCard title="会前准备清单">
                  <ul className="space-y-2">
                    {vp.pre_meeting.map((item, i) => (
                      <li key={i} className="text-sm text-[#374151] flex items-start gap-2">
                        <span className="w-5 h-5 bg-blue-100 text-blue-600 text-xs rounded-full flex items-center justify-center flex-shrink-0">
                          {i + 1}
                        </span>
                        {item}
                      </li>
                    ))}
                  </ul>
                </SectionCard>
              )}
            </>
          )}

          {/* Communication strategy */}
          {d.communication_strategy.core_message && (
            <SectionCard title="沟通主线">
              <p className="text-sm text-[#374151]">{d.communication_strategy.core_message}</p>
            </SectionCard>
          )}
        </TabsContent>

        {/* Discovery Questions */}
        <TabsContent value="discovery" className="space-y-4">
          {vp.discovery_questions && vp.discovery_questions.length > 0 ? (
            <div className="space-y-3">
              {vp.discovery_questions.map((q, i) => (
                <Card key={i} className="hover:shadow-sm transition-shadow">
                  <CardContent className="p-5">
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 text-xs font-bold rounded ${
                          q.priority === 'P0' ? 'bg-red-100 text-red-700' :
                          q.priority === 'P1' ? 'bg-blue-100 text-blue-700' :
                          'bg-gray-100 text-gray-600'
                        }`}>
                          {q.priority}
                        </span>
                        <h3 className="text-sm font-medium text-[#1a2332]">{q.question}</h3>
                      </div>
                      <CopyButton text={q.question} />
                    </div>
                    <div className="grid sm:grid-cols-3 gap-3 mt-3">
                      {q.why_ask && (
                        <div className="p-2.5 bg-blue-50 rounded-lg">
                          <p className="text-[10px] text-blue-600 font-medium mb-0.5">为什么问</p>
                          <p className="text-xs text-[#374151]">{q.why_ask}</p>
                        </div>
                      )}
                      {q.judge_what && (
                        <div className="p-2.5 bg-green-50 rounded-lg">
                          <p className="text-[10px] text-green-600 font-medium mb-0.5">判断什么</p>
                          <p className="text-xs text-[#374151]">{q.judge_what}</p>
                        </div>
                      )}
                      {q.follow_up && (
                        <div className="p-2.5 bg-purple-50 rounded-lg">
                          <p className="text-[10px] text-purple-600 font-medium mb-0.5">后续接话</p>
                          <p className="text-xs text-[#374151]">{q.follow_up}</p>
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="p-6 text-center text-[#6b7280]">
                <Search className="w-8 h-8 mx-auto mb-2" />
                <p>暂无需求挖掘问题</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Demo Strategy */}
        <TabsContent value="demo" className="space-y-4">
          {vp.demo_strategy ? (
            <>
              {vp.demo_strategy.goal && (
                <SectionCard title="Demo目标">
                  <p className="text-sm text-[#374151]">{vp.demo_strategy.goal}</p>
                </SectionCard>
              )}
              {vp.demo_strategy.demo_data && (
                <SectionCard title="Demo数据">
                  <p className="text-sm text-[#374151]">{vp.demo_strategy.demo_data}</p>
                </SectionCard>
              )}
              {vp.demo_strategy.steps && vp.demo_strategy.steps.length > 0 && (
                <SectionCard title="Demo步骤">
                  <div className="space-y-2">
                    {vp.demo_strategy.steps.map((s, i) => (
                      <div key={i} className="flex items-start gap-2">
                        <span className="w-6 h-6 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0">
                          {i + 1}
                        </span>
                        <span className="text-sm text-[#374151]">{s}</span>
                      </div>
                    ))}
                  </div>
                </SectionCard>
              )}
              {vp.demo_strategy.key_points && vp.demo_strategy.key_points.length > 0 && (
                <SectionCard title="关键讲解点">
                  <ul className="space-y-1.5">
                    {vp.demo_strategy.key_points.map((p, i) => (
                      <li key={i} className="text-sm text-[#374151] flex items-center gap-2">
                        <span className="w-1.5 h-1.5 bg-[#3b82f6] rounded-full" />
                        {p}
                      </li>
                    ))}
                  </ul>
                </SectionCard>
              )}
              {vp.demo_strategy.likely_questions && vp.demo_strategy.likely_questions.length > 0 && (
                <SectionCard title="可能被问到的问题">
                  <div className="flex flex-wrap gap-2">
                    {vp.demo_strategy.likely_questions.map(q => (
                      <span key={q} className="px-3 py-1 bg-orange-50 text-orange-600 text-sm rounded-full border border-orange-100">
                        {q}
                      </span>
                    ))}
                  </div>
                </SectionCard>
              )}
              {vp.demo_strategy.fallback && (
                <Card className="border-orange-200 bg-orange-50/50">
                  <CardContent className="p-4">
                    <p className="text-sm text-orange-700 flex items-center gap-2">
                      <span className="font-medium">兜底方案:</span>
                      {vp.demo_strategy.fallback}
                    </p>
                  </CardContent>
                </Card>
              )}
            </>
          ) : (
            <Card>
              <CardContent className="p-6 text-center text-[#6b7280]">
                <Presentation className="w-8 h-8 mx-auto mb-2" />
                <p>暂无Demo策略</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Post-meeting */}
        <TabsContent value="post" className="space-y-4">
          {vp.post_meeting ? (
            <>
              {vp.post_meeting.action_24h && vp.post_meeting.action_24h.length > 0 && (
                <Card className="border-blue-200">
                  <CardContent className="p-5">
                    <h3 className="text-sm font-semibold text-blue-800 flex items-center gap-2 mb-3">
                      <Clock className="w-4 h-4" />
                      24小时内动作
                    </h3>
                    <ul className="space-y-2">
                      {vp.post_meeting.action_24h.map((a, i) => (
                        <li key={i} className="text-sm text-[#374151] flex items-center gap-2">
                          <span className="w-4 h-4 bg-blue-100 text-blue-600 text-[10px] rounded-full flex items-center justify-center">
                            {i + 1}
                          </span>
                          {a}
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
              {vp.post_meeting.action_3d && vp.post_meeting.action_3d.length > 0 && (
                <Card className="border-purple-200">
                  <CardContent className="p-5">
                    <h3 className="text-sm font-semibold text-purple-800 flex items-center gap-2 mb-3">
                      <Clock className="w-4 h-4" />
                      3天内动作
                    </h3>
                    <ul className="space-y-2">
                      {vp.post_meeting.action_3d.map((a, i) => (
                        <li key={i} className="text-sm text-[#374151] flex items-center gap-2">
                          <span className="w-4 h-4 bg-purple-100 text-purple-600 text-[10px] rounded-full flex items-center justify-center">
                            {i + 1}
                          </span>
                          {a}
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
              {vp.post_meeting.next_meeting_goal && (
                <SectionCard title="下一次会议目标">
                  <p className="text-sm text-[#374151]">{vp.post_meeting.next_meeting_goal}</p>
                </SectionCard>
              )}
              <div className="grid sm:grid-cols-2 gap-4">
                {vp.post_meeting.needs_customer && vp.post_meeting.needs_customer.length > 0 && (
                  <SectionCard title="需要客户配合">
                    <ul className="space-y-1.5">
                      {vp.post_meeting.needs_customer.map((n, i) => (
                        <li key={i} className="text-sm text-[#374151] flex items-center gap-2">
                          <span className="w-1.5 h-1.5 bg-orange-400 rounded-full" />
                          {n}
                        </li>
                      ))}
                    </ul>
                  </SectionCard>
                )}
                {vp.post_meeting.needs_internal && vp.post_meeting.needs_internal.length > 0 && (
                  <SectionCard title="需要内部准备">
                    <ul className="space-y-1.5">
                      {vp.post_meeting.needs_internal.map((n, i) => (
                        <li key={i} className="text-sm text-[#374151] flex items-center gap-2">
                          <span className="w-1.5 h-1.5 bg-blue-400 rounded-full" />
                          {n}
                        </li>
                      ))}
                    </ul>
                  </SectionCard>
                )}
              </div>
            </>
          ) : (
            <Card>
              <CardContent className="p-6 text-center text-[#6b7280]">
                <CheckSquare className="w-8 h-8 mx-auto mb-2" />
                <p>暂无会后推进计划</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
