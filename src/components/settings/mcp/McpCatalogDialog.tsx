import { useEffect, useMemo, useState } from 'react';
import { SearchIcon } from 'lucide-react';

import { getMcpCatalog } from '@/lib/mcp';
import { cn } from '@/lib/utils';
import type { McpCatalogEntry, McpServer } from '@/types/mcp';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import { TRANSPORT_SHORT_LABELS, isCatalogEntryInstalled } from './shared';

export interface McpCatalogDialogProps {
  open: boolean;
  servers: readonly McpServer[];
  onOpenChange: (open: boolean) => void;
  onInstall: (entry: McpCatalogEntry) => Promise<void>;
}

/**
 * Curated MCP server template catalog dialog supporting search, category filtering,
 * installed detection, and one-click installation.
 */
export function McpCatalogDialog({
  open,
  servers,
  onOpenChange,
  onInstall,
}: McpCatalogDialogProps) {
  const [catalog, setCatalog] = useState<McpCatalogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [installingId, setInstallingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    void getMcpCatalog()
      .then((entries) => {
        if (!active) return;
        setCatalog(Array.isArray(entries) ? entries : []);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const categories = useMemo(
    () => Array.from(new Set(catalog.map((c) => c.category))),
    [catalog],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
  }, [catalog, category, query]);

  const handleInstall = async (entry: McpCatalogEntry) => {
    setInstallingId(entry.id);
    setError(null);
    try {
      await onInstall(entry);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[84vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>精选 MCP 模板库</DialogTitle>
          <DialogDescription>
            一键添加社区高频本地与远程 MCP Server，安装后可在列表中补充密钥并测试连接。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 MCP 模板..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setCategory('all')}
              className={cn(
                'claw-press rounded-md border px-2 py-1 text-xs font-medium transition-colors duration-150',
                category === 'all'
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border text-muted-foreground hover:bg-muted/40',
              )}
            >
              全部
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={cn(
                  'claw-press rounded-md border px-2 py-1 text-xs font-medium transition-colors duration-150',
                  category === cat
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-muted/40',
                )}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-1 pt-1 pr-1.5 pb-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Spinner size="sm" />
              正在加载精选模板...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              暂无匹配的 MCP 模板
            </div>
          ) : (
            filtered.map((entry) => {
              const alreadyInstalled = isCatalogEntryInstalled(entry, servers);
              const isInstalling = installingId === entry.id;
              const targetSummary =
                entry.transport === 'local-command'
                  ? [entry.command ?? '', ...(entry.args ?? [])].filter(Boolean).join(' ')
                  : (entry.url ?? '');
              return (
                <div
                  key={entry.id}
                  className="claw-panel-enter flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-3.5 transition-colors duration-150 hover:border-primary/30"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold">{entry.name}</span>
                      <Badge variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                        {entry.category}
                      </Badge>
                      <Badge variant="outline" className="shrink-0 whitespace-nowrap px-1.5 py-0 font-mono text-[10px]">
                        {TRANSPORT_SHORT_LABELS[entry.transport]}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">{entry.description}</p>
                    {targetSummary && (
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {targetSummary}
                      </p>
                    )}
                    {entry.envHints.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="whitespace-nowrap text-[10px] text-muted-foreground">需要环境变量：</span>
                        {entry.envHints.map((hint) => (
                          <code
                            key={hint}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            {hint}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant={alreadyInstalled ? 'outline' : 'default'}
                    className="shrink-0 whitespace-nowrap"
                    disabled={alreadyInstalled || isInstalling}
                    onClick={() => void handleInstall(entry)}
                  >
                    {isInstalling ? <Spinner size="sm" /> : null}
                    {alreadyInstalled ? '已安装' : '一键添加'}
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
