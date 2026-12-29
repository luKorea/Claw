/**
 * PromptsTab — 提示词预设管理（全高 Master-Detail 视图）
 */

import { PromptsPanel } from '@/components/prompts/PromptsPanel';

export function PromptsTab() {
  return (
    <div className="h-full min-h-0 flex-1 overflow-hidden">
      <PromptsPanel className="h-full" />
    </div>
  );
}
