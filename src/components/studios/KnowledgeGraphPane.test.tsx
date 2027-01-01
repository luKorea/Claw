import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KnowledgeGraphPane } from '@/components/studios/KnowledgeGraphPane';
import { KnowledgeView } from '@/components/studios/KnowledgeView';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetSuperbrainFallbackForTest } from '@/lib/v4/superbrain';
import { resetKnowledgeStoreForTest, useKnowledgeStore } from '@/stores/knowledge';
import { useSuperbrainStore } from '@/stores/v4Workstation';
import type { KnowledgeBase } from '@/types/workstation';

const SAMPLE_KB: KnowledgeBase = {
  id: 'kb_graph_1',
  name: 'Claw v4.0 架构知识库',
  description: '覆盖 GraphRAG 与 Worktree 沙箱设计',
  embeddingModel: 'local-hybrid-fts5',
  documentCount: 3,
  chunkCount: 18,
  createdAt: 1000,
  updatedAt: 2000,
};

describe('KnowledgeGraphPane & KnowledgeView GraphRAG Integration (Pillar 5)', () => {
  beforeEach(() => {
    resetSuperbrainFallbackForTest();
    resetKnowledgeStoreForTest();
    useSuperbrainStore.setState({
      loading: false,
      error: null,
      graphSnapshot: null,
      hybridHits: [],
      lastIndexResult: null,
      lastExtractResult: null,
    });
    setBrowserFallbackOverrideForTest(true);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('渲染交互式 SVG 知识图谱、支持点击节点检视证据分片、构建向量与图谱以及三路混合检索', async () => {
    render(<KnowledgeGraphPane kbId="kb_graph_1" kbName="Claw v4.0 架构知识库" />);

    // 图谱节点与关系边渲染完成
    await waitFor(() => {
      expect(screen.getByTestId('knowledge-graph-svg')).toBeInTheDocument();
      expect(screen.getByTestId('graph-node-ent_claw_os')).toBeInTheDocument();
      expect(screen.getByTestId('graph-edge-rel_1')).toBeInTheDocument();
    });

    // 点击实体节点，右侧检视器展示摘要、关联证据分片与邻接关系
    fireEvent.click(screen.getByTestId('graph-node-ent_claw_os'));
    const inspector = await screen.findByTestId('entity-inspector');
    expect(inspector).toHaveTextContent('Claw v4.0 AGI OS');
    expect(inspector).toHaveTextContent('chk_1');
    expect(inspector).toHaveTextContent('POWERED_BY');

    // 按实体类型过滤节点
    fireEvent.click(screen.getByRole('button', { name: /核心概念/ }));
    expect(screen.queryByTestId('graph-node-ent_claw_os')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-node-ent_worktree')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^全部/ }));

    // 一键构建向量索引
    fireEvent.click(screen.getByRole('button', { name: /构建向量索引/ }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('向量化索引');
    });

    // 一键构建实体关系图谱
    fireEvent.click(screen.getByRole('button', { name: /构建实体图谱/ }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('核心实体');
    });

    // 执行三路混合 GraphRAG 检索
    fireEvent.change(screen.getByLabelText('GraphRAG 检索查询'), {
      target: { value: 'GraphRAG' },
    });
    fireEvent.click(screen.getByRole('button', { name: /三路混合检索/ }));

    await waitFor(() => {
      const hit0 = screen.getByTestId('graphrag-hit-0');
      expect(hit0).toHaveTextContent('SQLite GraphRAG');
      expect(hit0).toHaveTextContent('FTS5');
      expect(hit0).toHaveTextContent('Vector');
      expect(hit0).toHaveTextContent('Graph');
    });
  });

  it('在 KnowledgeView 中支持在「文档与检索」与「知识图谱 (GraphRAG)」标签间无缝切换', async () => {
    useKnowledgeStore.setState({
      knowledgeBases: [SAMPLE_KB],
      documentsByKb: { kb_graph_1: [] },
      selectedKbIds: ['kb_graph_1'],
      hydrated: true,
    });

    render(<KnowledgeView />);

    // 默认停留在文档与检索视图
    expect(screen.getByRole('tab', { name: /文档与检索/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('混合检索测试台')).toBeInTheDocument();

    // 切换至知识图谱 (GraphRAG) 标签页
    fireEvent.click(screen.getByRole('tab', { name: /知识图谱 \(GraphRAG\)/ }));
    expect(await screen.findByTestId('knowledge-graph-pane')).toBeInTheDocument();
    expect(await screen.findByTestId('knowledge-graph-svg')).toBeInTheDocument();
  });
});
