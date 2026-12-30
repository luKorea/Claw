import { FileTextIcon, MessageSquareTextIcon, WrenchIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { McpPrompt, McpResource, McpServer } from '@/types/mcp';

import { Spinner } from '@/components/ui/spinner';

import type { SchemaTab } from './shared';

export interface McpResourcePreview {
  uri: string;
  text: string;
}

export interface McpCapabilitiesSectionProps {
  tools: McpServer['tools'];
  resources: readonly McpResource[];
  prompts: readonly McpPrompt[];
  loadingCapabilities: boolean;
  schemaTab: SchemaTab;
  resourcePreview: McpResourcePreview | null;
  onSchemaTabChange: (tab: SchemaTab) => void;
  onInspectResource: (resource: McpResource) => void;
  onCloseResourcePreview: () => void;
}

/**
 * Live tabbed inspector rendering discovered MCP tools, resources (with inline preview),
 * and prompts for the currently selected server.
 */
export function McpCapabilitiesSection({
  tools,
  resources,
  prompts,
  loadingCapabilities,
  schemaTab,
  resourcePreview,
  onSchemaTabChange,
  onInspectResource,
  onCloseResourcePreview,
}: McpCapabilitiesSectionProps) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border bg-surface-subtle p-0.5">
          <button
            type="button"
            onClick={() => onSchemaTabChange('tools')}
            className={cn(
              'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
              schemaTab === 'tools'
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <WrenchIcon className="size-3" />
            工具 ({tools.length})
          </button>
          <button
            type="button"
            onClick={() => onSchemaTabChange('resources')}
            className={cn(
              'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
              schemaTab === 'resources'
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <FileTextIcon className="size-3" />
            资源 ({resources.length})
          </button>
          <button
            type="button"
            onClick={() => onSchemaTabChange('prompts')}
            className={cn(
              'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
              schemaTab === 'prompts'
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <MessageSquareTextIcon className="size-3" />
            提示词 ({prompts.length})
          </button>
        </div>
        {loadingCapabilities && (
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
            <Spinner size="sm" />
            同步能力清单…
          </span>
        )}
      </div>

      <div key={schemaTab} className="claw-panel-enter space-y-3">
        {(schemaTab === 'tools' || schemaTab === 'all') && (
          <div className="space-y-1.5">
            {schemaTab === 'all' && (
              <div className="text-xs font-semibold text-foreground">
                工具 ({tools.length})
              </div>
            )}
            {tools.length === 0 ? (
              <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                尚未发现工具，点击右上角「测试连接 & 刷新」拉取 Schema。
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {tools.map((tool) => (
                  <div key={tool.runtimeName} className="px-3 py-2 transition-colors duration-150 hover:bg-muted/30">
                    <div className="font-mono text-xs font-medium text-foreground">
                      {tool.originalName}
                    </div>
                    {tool.description && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {tool.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {(schemaTab === 'resources' || schemaTab === 'all') && (
          <div className="space-y-1.5">
            {schemaTab === 'all' && (
              <div className="text-xs font-semibold text-foreground">
                资源 ({resources.length})
              </div>
            )}
            {resources.length === 0 ? (
              <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                该 MCP 服务未暴露资源。
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {resources.map((res) => (
                  <button
                    key={res.uri}
                    type="button"
                    onClick={() => onInspectResource(res)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-muted/40"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{res.name}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {res.uri}
                      </div>
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-[11px] text-primary">预览</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {(schemaTab === 'prompts' || schemaTab === 'all') && (
          <div className="space-y-1.5">
            {schemaTab === 'all' && (
              <div className="text-xs font-semibold text-foreground">
                提示词 ({prompts.length})
              </div>
            )}
            {prompts.length === 0 ? (
              <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                该 MCP 服务未暴露提示词。
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {prompts.map((p) => (
                  <div key={p.name} className="px-3 py-2 transition-colors duration-150 hover:bg-muted/30">
                    <div className="font-mono text-xs font-medium">{p.name}</div>
                    {p.description && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {p.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {resourcePreview && (
        <div className="claw-panel-enter rounded-lg border bg-surface-subtle p-3">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-mono font-medium">{resourcePreview.uri}</span>
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground"
              onClick={onCloseResourcePreview}
            >
              收起预览
            </button>
          </div>
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">
            {resourcePreview.text}
          </pre>
        </div>
      )}
    </section>
  );
}
