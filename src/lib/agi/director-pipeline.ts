/**
 * AGI Swarm × 长视频导演台桥接流水线（Module C <-> Module A Bridge）
 *
 * 将 Swarm 中的 `director`（视觉导演）节点直接联通 Module A 的 `useStoryboardsStore`：
 * 1. 创建 Storyboard 草稿并执行 AI 一键剧本拆镜（`planShotsForStoryboard`）；
 * 2. 自动生成角色/场景定妆锚点图（`generateStyleAnchor`）；
 * 3. 按序执行尾帧接力视频渲染队列（`renderStoryboardSequence`）；
 * 4. 探测本机 FFmpeg 状态：可用时调用 `stitchStoryboard` 输出单支成片 MP4（含转场/旁白/字幕），
 *    未安装 FFmpeg 时自动降级导出素材包并附带安装指引与分镜成片清单。
 */

import { now, uuid } from '@/lib/utils';
import { useStoryboardsStore } from '@/stores/storyboards';
import type {
  DirectorPipelineOptions,
  DirectorPipelineResult,
  MissionArtifact,
} from '@/lib/agi/types';

function inferTargetDurationSecs(text: string): 15 | 25 | 40 | 60 {
  if (/60\s*[秒s]|一分钟|1\s*min/i.test(text)) return 60;
  if (/40\s*[秒s]|45\s*[秒s]/i.test(text)) return 40;
  if (/15\s*[秒s]|短视频/i.test(text)) return 15;
  return 25;
}

function inferAspectRatio(text: string): '16:9' | '9:16' | '1:1' {
  if (/9:16|竖屏|抖音|小红书|reels|shorts/i.test(text)) return '9:16';
  if (/1:1|方形|正方形/i.test(text)) return '1:1';
  return '16:9';
}

/**
 * 执行视觉导演全链路流水线，返回结构化成片报告与可直接供任务台右栏预览的 `MissionArtifact[]`。
 */
export async function runDirectorPipeline(
  options: DirectorPipelineOptions,
): Promise<DirectorPipelineResult> {
  const store = useStoryboardsStore.getState();
  const concept = options.concept.trim();
  const targetDurationSecs = options.targetDurationSecs ?? inferTargetDurationSecs(concept);
  const aspectRatio = options.aspectRatio ?? inferAspectRatio(concept);
  const resolution = options.resolution ?? '1080p';
  const voiceoverEnabled = options.voiceoverEnabled ?? true;
  const subtitleEnabled = options.subtitleEnabled ?? true;
  const transition = options.transition ?? 'fade';

  const report = (msg: string) => {
    options.onProgress?.(msg);
  };

  if (options.signal?.aborted) {
    throw new Error('导演流水线已中止');
  }

  report('1/5 创建长视频分镜项目并执行 AI 剧本拆镜…');
  const created = await store.createStoryboard({
    title: options.title?.trim() || concept.slice(0, 32) || 'AGI 导演长视频',
    concept,
    targetDurationSecs,
    aspectRatio,
    resolution,
    voiceoverEnabled,
    subtitleEnabled,
    transition,
    autoPlan: false,
  });
  const storyboardId = created.storyboard.id;

  const planned = await useStoryboardsStore
    .getState()
    .planShotsForStoryboard(storyboardId, concept);
  report(
    `分镜规划完成：共 ${planned.shots.length} 镜（${planned.usedLlm ? 'LLM 剧本拆镜' : '确定性结构化拆镜'}）。`,
  );

  if (options.signal?.aborted) {
    throw new Error('导演流水线已中止');
  }

  // 2. 生成角色/画风定妆锚点图（非致命：上游无图生模型时不阻断后续视频生成）
  let styleAnchorImageUrl: string | null = null;
  report('2/5 生成角色与场景定妆锚点图…');
  try {
    styleAnchorImageUrl = await useStoryboardsStore
      .getState()
      .generateStyleAnchor(storyboardId);
    report('定妆锚点图已锁定为第 1 镜首帧与全片画风基准。');
  } catch (err) {
    report(
      `定妆锚点图生成跳过（${err instanceof Error ? err.message : String(err)}），将直接按分镜提示词开拍。`,
    );
  }

  if (options.signal?.aborted) {
    throw new Error('导演流水线已中止');
  }

  // 3. 尾帧接力串行渲染全部分镜
  report('3/5 启动尾帧接力渲染队列（逐镜生视频 -> 抽尾帧 -> 注入下一镜首帧）…');
  const renderedDetail = await useStoryboardsStore
    .getState()
    .renderStoryboardSequence(storyboardId, {
      signal: options.signal,
    });

  const shots = renderedDetail.shots;
  const succeededShots = shots.filter(
    (shot) => shot.status === 'succeeded' && Boolean(shot.videoUrl),
  );
  const videoUrls = succeededShots
    .map((shot) => shot.videoUrl)
    .filter((url): url is string => typeof url === 'string' && url.length > 0);

  report(`尾帧接力渲染结束：${succeededShots.length}/${shots.length} 镜生成成功。`);

  if (options.signal?.aborted) {
    throw new Error('导演流水线已中止');
  }

  // 4. 探测本机 FFmpeg 并尝试本地无缝拼接，否则降级打包素材
  report('4/5 探测本机 FFmpeg 环境并决定合成策略…');
  const ffmpegStatus = await useStoryboardsStore.getState().refreshFfmpegStatus();
  let finalVideoPath: string | null = null;
  let bundleExported = false;

  if (ffmpegStatus.available && succeededShots.length > 0) {
    report('5/5 检测到本机 FFmpeg，正在合成单支成片 MP4（含转场/旁白/字幕）…');
    try {
      const stitched = await useStoryboardsStore.getState().stitchStoryboard(storyboardId);
      finalVideoPath = stitched.outputPath;
      report(`成片合成完成：${stitched.outputPath}（${stitched.durationSecs}s）`);
    } catch (err) {
      report(
        `FFmpeg 合成失败（${err instanceof Error ? err.message : String(err)}），保留各分镜 MP4 供无缝连播。`,
      );
    }
  } else if (succeededShots.length > 0) {
    report('5/5 未检测到本机 FFmpeg，启用无损连播与分镜素材包降级方案…');
    try {
      const bundle = await useStoryboardsStore.getState().exportBundle(storyboardId);
      bundleExported = bundle.scriptExported || bundle.srtExported || bundle.exportedClips.length > 0;
    } catch {
      bundleExported = false;
    }
  }

  // 5. 组装任务台右栏产物与 Markdown 交付报告
  const ts = now();
  const artifacts: MissionArtifact[] = [];

  if (styleAnchorImageUrl) {
    artifacts.push({
      id: `art_${uuid().slice(0, 8)}`,
      kind: 'image',
      title: `${renderedDetail.storyboard.title} · 定妆参考图`,
      url: styleAnchorImageUrl,
      createdAt: ts,
    });
  }

  if (finalVideoPath) {
    artifacts.push({
      id: `art_${uuid().slice(0, 8)}`,
      kind: 'video',
      title: `${renderedDetail.storyboard.title} · 合成终片 MP4`,
      path: finalVideoPath,
      url: videoUrls[0],
      metadata: {
        storyboardId,
        shotCount: shots.length,
        succeededShotCount: succeededShots.length,
        transition,
      },
      createdAt: ts,
    });
  } else if (videoUrls.length > 0) {
    artifacts.push({
      id: `art_${uuid().slice(0, 8)}`,
      kind: 'video',
      title: `${renderedDetail.storyboard.title} · 分镜连播成片 (${videoUrls.length} 段)`,
      url: videoUrls[0],
      metadata: {
        storyboardId,
        videoUrls,
        ffmpegAvailable: false,
      },
      createdAt: ts,
    });
  }

  const shotLines = shots.map(
    (shot) =>
      `| #${shot.seq + 1} | ${shot.durationSecs}s | ${shot.cameraMotion ?? '标准'} | ${shot.status} | ${shot.prompt.slice(0, 64)} |`,
  );

  const markdownReport = [
    `## 视觉导演成片报告 · ${renderedDetail.storyboard.title}`,
    '',
    `- **Storyboard ID**: \`${storyboardId}\``,
    `- **画面规格**: ${aspectRatio} · ${resolution} · 目标 ${targetDurationSecs}s · 转场 \`${transition}\``,
    `- **分镜渲染**: ${succeededShots.length}/${shots.length} 镜完成`,
    `- **本机 FFmpeg**: ${ffmpegStatus.available ? `可用（${ffmpegStatus.version ?? '已安装'}）` : '未安装（已降级为双视频无缝连播 + 素材包）'}`,
    finalVideoPath ? `- **最终成片路径**: \`${finalVideoPath}\`` : '',
    '',
    '| 镜号 | 时长 | 运镜 | 状态 | 画面提示词 |',
    '| --- | --- | --- | --- | --- |',
    ...shotLines,
  ]
    .filter(Boolean)
    .join('\n');

  artifacts.push({
    id: `art_${uuid().slice(0, 8)}`,
    kind: 'markdown',
    title: `${renderedDetail.storyboard.title} · 分镜与成片报告`,
    content: markdownReport,
    createdAt: ts,
  });

  return {
    storyboardId,
    title: renderedDetail.storyboard.title,
    shotCount: shots.length,
    succeededShotCount: succeededShots.length,
    styleAnchorImageUrl,
    videoUrls,
    finalVideoPath,
    ffmpegAvailable: ffmpegStatus.available,
    bundleExported,
    markdownReport,
    artifacts,
  };
}
