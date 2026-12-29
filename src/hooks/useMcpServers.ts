import { useEffect } from 'react';

import { useMcpServersStore } from '@/stores/mcpServers';

/**
 * 读取 MCP Server 设置状态，并在首次使用时从后端 SQLite hydrate。
 * 采用细粒度 selector 订阅，避免无关状态变化触发无效重渲染与重复 useEffect。
 */
export function useMcpServers() {
  const servers = useMcpServersStore((s) => s.servers);
  const hydrated = useMcpServersStore((s) => s.hydrated);
  const loading = useMcpServersStore((s) => s.loading);
  const saving = useMcpServersStore((s) => s.saving);
  const testingIds = useMcpServersStore((s) => s.testingIds);
  const error = useMcpServersStore((s) => s.error);
  const hydrate = useMcpServersStore((s) => s.hydrate);
  const createServer = useMcpServersStore((s) => s.createServer);
  const updateServer = useMcpServersStore((s) => s.updateServer);
  const testServer = useMcpServersStore((s) => s.testServer);
  const refreshServer = useMcpServersStore((s) => s.refreshServer);
  const setServerEnabled = useMcpServersStore((s) => s.setServerEnabled);
  const deleteServer = useMcpServersStore((s) => s.deleteServer);

  useEffect(() => {
    if (!hydrated && !loading) {
      void hydrate();
    }
  }, [hydrated, loading, hydrate]);

  return {
    servers,
    hydrated,
    loading,
    saving,
    testingIds,
    error,
    hydrate,
    createServer,
    updateServer,
    testServer,
    refreshServer,
    setServerEnabled,
    deleteServer,
  };
}
