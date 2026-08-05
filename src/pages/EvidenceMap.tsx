import { useParams, Link } from 'react-router';
import { ArrowLeft, Quote } from 'lucide-react';
import { getCustomerById } from '@/lib/customers';
import { Card, CardContent } from '@/components/ui/card';

export default function EvidenceMap() {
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

  const evidences = customer.data.evidence_map;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          to={`/customers/${customerId}`}
          className="p-2 rounded-lg hover:bg-black/5 text-[#6b7280]"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-xl font-bold text-[#1a2332]">证据地图</h1>
          <p className="text-sm text-[#6b7280]">{customer.display_name} — 所有结论可追溯</p>
        </div>
      </div>

      <div className="space-y-4">
        {evidences.map((ev, i) => (
          <Card key={i} className="hover:shadow-sm transition-shadow">
            <CardContent className="p-5">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 bg-[#1a2332] rounded-lg flex items-center justify-center flex-shrink-0">
                  <span className="text-white text-xs font-mono font-bold">{ev.id || `E${i + 1}`}</span>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <span className="text-sm font-medium text-[#1a2332]">{ev.speaker}</span>
                    {ev.timestamp && (
                      <span className="text-xs text-[#9ca3af]">{ev.timestamp}</span>
                    )}
                  </div>

                  <div className="p-3 bg-[#fafafa] rounded-lg border border-[#f0f0ec] mb-3">
                    <Quote className="w-4 h-4 text-[#d1d5db] mb-1" />
                    <p className="text-sm text-[#374151] italic">&ldquo;{ev.quote}&rdquo;</p>
                  </div>

                  {ev.conclusion && (
                    <div className="p-3 bg-blue-50 rounded-lg border border-blue-100">
                      <p className="text-xs text-blue-600 font-medium mb-1">支撑结论:</p>
                      <p className="text-sm text-[#374151]">{ev.conclusion}</p>
                    </div>
                  )}

                  {ev.module && (
                    <div className="mt-2">
                      <span className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs rounded">
                        {ev.module}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {evidences.length === 0 && (
        <div className="text-center py-12 text-[#9ca3af]">
          <Quote className="w-12 h-12 mx-auto mb-3" />
          <p>暂无证据</p>
        </div>
      )}
    </div>
  );
}
