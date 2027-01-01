import { useEffect, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  DicesIcon,
  Edit3Icon,
  ImagePlusIcon,
  MicIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
  UserCircle2Icon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import type { CastProfile, LipSyncProvider } from '@/lib/v4/types';
import { useDirectorNleStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

import { copyTextSafe, readFileAsDataUrl } from './media-studio-helpers';

export interface CastLibraryPanelProps {
  onInsertCastIntoShot?: (cast: CastProfile) => void;
  activeStoryboardTitle?: string;
}

const VOICE_TIMBRE_PRESETS = [
  { id: 'zh_female_narrator_warm', label: '中文温润女声旁白', model: 'speech-02-hd' },
  { id: 'zh_male_calm_tech', label: '中文沉稳科技男声', model: 'speech-02-hd' },
  { id: 'zh_female_energetic', label: '中文灵动青年女声', model: 'speech-02-turbo' },
  { id: 'en_female_studio', label: 'English Studio Female', model: 'tts-1-hd' },
  { id: 'en_male_documentary', label: 'English Documentary Male', model: 'tts-1-hd' },
] as const;

const LIPSYNC_ADAPTERS: readonly {
  id: LipSyncProvider;
  label: string;
  desc: string;
}[] = [
  { id: 'kling', label: 'Kling 可灵 Lip-Sync', desc: '写实人像高精度口型对齐' },
  { id: 'wan', label: 'Wan 万相数字人', desc: '自然头部微动与多语言配音' },
  { id: 'omnihuman', label: 'OmniHuman 1.5', desc: '全身/半身情绪表达驱动' },
  { id: 'custom', label: '自定义中转 Relay', desc: '支持 OpenAI/企业内网自建端点' },
];

interface CastFormState {
  id?: string;
  name: string;
  roleTag: string;
  promptAnchor: string;
  referenceImages: string[];
  voiceId: string;
  voiceModel: string;
  styleSeed: string;
}

function createEmptyCastForm(): CastFormState {
  return {
    name: '',
    roleTag: '主角',
    promptAnchor: '',
    referenceImages: [],
    voiceId: 'zh_female_narrator_warm',
    voiceModel: 'speech-02-hd',
    styleSeed: String(Math.floor(Math.random() * 900_000 + 100_000)),
  };
}

/**
 * Claw v4.0 Pillar 4 角色与世界观定妆库 (Cast Bible) + 可插拔唇形同步面板：
 * - 角色 CRUD：提示词锚点、多角度参考图、音色模型绑定、风格种子锁定
 * - 一键注入当前分镜提示词，保持跨镜头角色人脸与服装一致
 * - 可插拔数字人 / 唇形同步任务提交（Kling / Wan / OmniHuman / Custom Relay）
 */
export function CastLibraryPanel({
  onInsertCastIntoShot,
  activeStoryboardTitle,
}: CastLibraryPanelProps) {
  const casts = useDirectorNleStore((s) => s.casts);
  const lipsyncJobs = useDirectorNleStore((s) => s.lipsyncJobs);
  const loading = useDirectorNleStore((s) => s.loading);
  const hydrate = useDirectorNleStore((s) => s.hydrate);
  const upsertCast = useDirectorNleStore((s) => s.upsertCast);
  const removeCast = useDirectorNleStore((s) => s.removeCast);
  const submitLipsync = useDirectorNleStore((s) => s.submitLipsync);

  // Cast editor form state
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<CastFormState>(() => createEmptyCastForm());
  const [refUrlInput, setRefUrlInput] = useState('');
  const [savingCast, setSavingCast] = useState(false);

  // Lip-sync form state
  const [lipProvider, setLipProvider] = useState<LipSyncProvider>('kling');
  const [lipEndpointUrl, setLipEndpointUrl] = useState('');
  const [lipCastId, setLipCastId] = useState<string>('none');
  const [lipPortraitUrl, setLipPortraitUrl] = useState('');
  const [lipAudioUrl, setLipAudioUrl] = useState('');
  const [lipPrompt, setLipPrompt] = useState('');
  const [submittingLip, setSubmittingLip] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const castRefFileInput = useRef<HTMLInputElement | null>(null);
  const lipPortraitFileInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (casts.length === 0) {
      void hydrate();
    }
  }, [casts.length, hydrate]);

  const openNewCast = () => {
    setForm(createEmptyCastForm());
    setRefUrlInput('');
    setLocalError(null);
    setEditorOpen(true);
  };

  const openEditCast = (cast: CastProfile) => {
    setForm({
      id: cast.id,
      name: cast.name,
      roleTag: cast.roleTag,
      promptAnchor: cast.promptAnchor,
      referenceImages: [...cast.referenceImages],
      voiceId: cast.voiceId || 'zh_female_narrator_warm',
      voiceModel: cast.voiceModel || 'speech-02-hd',
      styleSeed: String(cast.styleSeed || 0),
    });
    setRefUrlInput('');
    setLocalError(null);
    setEditorOpen(true);
  };

  const handleAddReferenceUrl = () => {
    const trimmed = refUrlInput.trim();
    if (!trimmed) return;
    if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('data:image/')) {
      setLocalError('参考图地址必须为 http(s) URL 或图片 Data URL');
      return;
    }
    setLocalError(null);
    setForm((prev) => ({
      ...prev,
      referenceImages: [...prev.referenceImages, trimmed],
    }));
    setRefUrlInput('');
  };

  const handleUploadReferenceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setForm((prev) => ({
        ...prev,
        referenceImages: [...prev.referenceImages, dataUrl],
      }));
      setLocalError(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '读取参考图失败');
    }
  };

  const handleSaveCast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setLocalError('请输入角色名称');
      return;
    }
    setSavingCast(true);
    setLocalError(null);
    try {
      const saved = await upsertCast({
        id: form.id,
        name: form.name.trim(),
        roleTag: form.roleTag.trim() || '角色',
        promptAnchor: form.promptAnchor.trim(),
        referenceImages: form.referenceImages,
        voiceId: form.voiceId.trim() || 'default',
        voiceModel: form.voiceModel.trim() || 'speech-02-hd',
        styleSeed: Number(form.styleSeed) || undefined,
      });
      setEditorOpen(false);
      setNotice(`已保存角色定妆卡「${saved.name}」`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCast(false);
    }
  };

  const handleDeleteCast = async (cast: CastProfile) => {
    await removeCast(cast.id);
    if (lipCastId === cast.id) {
      setLipCastId('none');
    }
    setNotice(`已删除角色「${cast.name}」`);
  };

  const handleInsertCast = async (cast: CastProfile) => {
    if (onInsertCastIntoShot) {
      onInsertCastIntoShot(cast);
      setNotice(`已将「${cast.name}」定妆锚点注入当前分镜`);
      return;
    }
    await copyTextSafe(`[角色:${cast.name}] ${cast.promptAnchor} (seed:${cast.styleSeed})`);
    setNotice(`已复制「${cast.name}」定妆锚点提示词`);
  };

  const handlePickCastForLipsync = (cast: CastProfile) => {
    setLipCastId(cast.id);
    if (cast.referenceImages[0]) {
      setLipPortraitUrl(cast.referenceImages[0]);
    }
    setNotice(`已载入角色「${cast.name}」至唇形同步面板`);
  };

  const handleUploadLipPortrait = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setLipPortraitUrl(dataUrl);
      setLocalError(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '读取人像图片失败');
    }
  };

  const handleSubmitLipsync = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmittingLip(true);
    try {
      const job = await submitLipsync({
        provider: lipProvider,
        endpointUrl: lipEndpointUrl.trim() || undefined,
        castId: lipCastId === 'none' ? undefined : lipCastId,
        portraitUrl: lipPortraitUrl.trim(),
        audioUrl: lipAudioUrl.trim(),
        prompt: lipPrompt.trim() || undefined,
      });
      setNotice(`唇形同步任务 ${job.jobId} 已提交（${job.provider} · ${job.status}）`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingLip(false);
    }
  };

  return (
    <div
      data-testid="cast-library-panel"
      className="claw-panel-enter space-y-4"
    >
      {/* Status / Error Alerts */}
      {localError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span className="flex items-center gap-1.5">
            <AlertCircleIcon className="size-3.5 shrink-0" />
            <span>{localError}</span>
          </span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setLocalError(null)}
            className="rounded p-0.5 hover:bg-destructive/15 cursor-pointer"
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs text-primary"
        >
          <SparklesIcon className="size-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left 7 cols: Character & World Bible */}
        <section
          aria-label="角色与世界观定妆库"
          className="space-y-3 rounded-xl border border-border/75 bg-card p-4 shadow-2xs xl:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UsersIcon className="size-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">
                角色定妆库 (Cast & World Bible)
              </h3>
              <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                {casts.length} 角色
              </Badge>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={openNewCast}
              className="claw-press h-7 gap-1 px-2.5 text-xs"
            >
              <PlusIcon className="size-3.5" />
              <span>新建角色</span>
            </Button>
          </div>

          {/* Inline Add / Edit Cast Form */}
          {editorOpen && (
            <form
              onSubmit={(e) => void handleSaveCast(e)}
              className="space-y-3 rounded-xl border border-primary/35 bg-muted/20 p-3.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  {form.id ? '编辑角色定妆卡' : '新建角色定妆卡'}
                </span>
                <button
                  type="button"
                  aria-label="取消编辑角色"
                  onClick={() => setEditorOpen(false)}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="cast-name" className="text-[11px]">
                    角色名称
                  </Label>
                  <Input
                    id="cast-name"
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="例如：林诺瓦 (Lin Nova)"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cast-role-tag" className="text-[11px]">
                    角色定位标签
                  </Label>
                  <Input
                    id="cast-role-tag"
                    value={form.roleTag}
                    onChange={(e) => setForm((p) => ({ ...p, roleTag: e.target.value }))}
                    placeholder="例如：主角 · AI 架构师"
                    className="h-8 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="cast-prompt-anchor" className="text-[11px]">
                  提示词定妆锚点 (Prompt Anchor)
                </Label>
                <Textarea
                  id="cast-prompt-anchor"
                  rows={2}
                  value={form.promptAnchor}
                  onChange={(e) => setForm((p) => ({ ...p, promptAnchor: e.target.value }))}
                  placeholder="描述稳定的外貌特征、服装材质、光影风格，注入所有分镜以防人物漂移..."
                  className="resize-none text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-[11px]">预设音色 (Voice Timbre)</Label>
                  <Select
                    value={form.voiceId}
                    onValueChange={(val) => {
                      const preset = VOICE_TIMBRE_PRESETS.find((v) => v.id === val);
                      setForm((p) => ({
                        ...p,
                        voiceId: val,
                        voiceModel: preset?.model ?? p.voiceModel,
                      }));
                    }}
                  >
                    <SelectTrigger aria-label="角色音色" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VOICE_TIMBRE_PRESETS.map((v) => (
                        <SelectItem key={v.id} value={v.id}>
                          {v.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cast-voice-model" className="text-[11px]">
                    语音模型
                  </Label>
                  <Input
                    id="cast-voice-model"
                    value={form.voiceModel}
                    onChange={(e) => setForm((p) => ({ ...p, voiceModel: e.target.value }))}
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cast-style-seed" className="text-[11px]">
                    风格种子 (Style Seed)
                  </Label>
                  <div className="flex gap-1">
                    <Input
                      id="cast-style-seed"
                      type="number"
                      value={form.styleSeed}
                      onChange={(e) => setForm((p) => ({ ...p, styleSeed: e.target.value }))}
                      className="h-8 font-mono text-xs tabular-nums"
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="随机生成种子"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          styleSeed: String(Math.floor(Math.random() * 900_000 + 100_000)),
                        }))
                      }
                      className="size-8 shrink-0"
                    >
                      <DicesIcon className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              {/* Multi-angle Reference Images */}
              <div className="space-y-1.5">
                <Label className="text-[11px]">
                  多角度定妆参考图 ({form.referenceImages.length})
                </Label>
                <div className="flex gap-1.5">
                  <Input
                    aria-label="参考图 URL"
                    value={refUrlInput}
                    onChange={(e) => setRefUrlInput(e.target.value)}
                    placeholder="粘贴正面/侧面/全身定妆图 URL..."
                    className="h-8 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleAddReferenceUrl}
                    className="h-8 shrink-0 px-2.5 text-xs"
                  >
                    添加 URL
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => castRefFileInput.current?.click()}
                    className="h-8 shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <UploadIcon className="size-3" />
                    <span>上传</span>
                  </Button>
                  <input
                    ref={castRefFileInput}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleUploadReferenceFile(e)}
                  />
                </div>

                {form.referenceImages.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {form.referenceImages.map((imgUrl, idx) => (
                      <div
                        key={`${imgUrl.slice(0, 24)}-${idx}`}
                        className="group relative size-14 overflow-hidden rounded-md border border-border/70 bg-muted"
                      >
                        <img
                          src={imgUrl}
                          alt={`参考图 ${idx + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <button
                          type="button"
                          aria-label={`移除参考图 ${idx + 1}`}
                          onClick={() =>
                            setForm((p) => ({
                              ...p,
                              referenceImages: p.referenceImages.filter((_, i) => i !== idx),
                            }))
                          }
                          className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-black/75 text-white opacity-0 transition-opacity group-hover:opacity-100 cursor-pointer"
                        >
                          <XIcon className="size-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditorOpen(false)}
                  className="h-7 text-xs"
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingCast}
                  className="claw-press h-7 gap-1 px-3 text-xs"
                >
                  {savingCast && <Spinner className="size-3" />}
                  <span>保存角色卡</span>
                </Button>
              </div>
            </form>
          )}

          {/* Cast Cards Grid */}
          {loading && casts.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>加载角色定妆库…</span>
            </div>
          ) : casts.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/75 py-10 text-center">
              <UserCircle2Icon className="size-7 text-muted-foreground/50" />
              <p className="text-xs text-muted-foreground">
                暂无角色定妆卡，点击「新建角色」沉淀跨分镜一致的主角与音色资产
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {casts.map((cast) => (
                <article
                  key={cast.id}
                  data-testid={`cast-card-${cast.id}`}
                  className="rounded-xl border border-border/75 bg-background/60 p-3 transition-colors hover:border-primary/40 dark:bg-surface-elevated/40"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-primary/10 text-primary">
                        {cast.referenceImages[0] ? (
                          <img
                            src={cast.referenceImages[0]}
                            alt={cast.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <UserCircle2Icon className="size-5" />
                        )}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">
                            {cast.name}
                          </span>
                          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                            {cast.roleTag}
                          </Badge>
                          <span className="rounded bg-muted px-1.5 py-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            seed:{cast.styleSeed}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                          {cast.promptAnchor || '未填写提示词定妆锚点'}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <MicIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                            {cast.voiceId || 'default'} · {cast.voiceModel || 'tts'}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ImagePlusIcon className="size-3" />
                            {cast.referenceImages.length} 张参考图
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void handleInsertCast(cast)}
                        title={
                          activeStoryboardTitle
                            ? `将定妆锚点快速注入「${activeStoryboardTitle}」分镜`
                            : '复制或注入角色定妆锚点'
                        }
                        className="claw-press h-7 gap-1 px-2 text-[11px]"
                      >
                        <CopyIcon className="size-3" />
                        <span>插入分镜</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handlePickCastForLipsync(cast)}
                        className="h-7 px-2 text-[11px] text-primary hover:bg-primary/10"
                      >
                        用于唇形
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`编辑角色 ${cast.name}`}
                        onClick={() => openEditCast(cast)}
                        className="size-7 text-muted-foreground hover:text-foreground"
                      >
                        <Edit3Icon className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`删除角色 ${cast.name}`}
                        onClick={() => void handleDeleteCast(cast)}
                        className="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Right 5 cols: Pluggable Lip-Sync / Digital Human Panel */}
        <section
          aria-label="可插拔唇形同步与数字人引擎"
          className="space-y-3.5 rounded-xl border border-border/75 bg-card p-4 shadow-2xs xl:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <VideoIcon className="size-4 text-violet-600 dark:text-violet-400" />
              <h3 className="text-sm font-semibold text-foreground">
                唇形同步 / 数字人中转
              </h3>
            </div>
            <Badge variant="outline" className="font-mono text-[10px]">
              Pluggable Relay
            </Badge>
          </div>

          <form onSubmit={(e) => void handleSubmitLipsync(e)} className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-[11px]">驱动引擎适配器</Label>
              <div
                role="group"
                aria-label="唇形同步适配器"
                className="grid grid-cols-2 gap-1.5"
              >
                {LIPSYNC_ADAPTERS.map((adapter) => (
                  <button
                    key={adapter.id}
                    type="button"
                    aria-pressed={lipProvider === adapter.id}
                    onClick={() => setLipProvider(adapter.id)}
                    className={cn(
                      'claw-press flex flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                      lipProvider === adapter.id
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border/70 bg-muted/20 text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span className="text-[11.5px] font-medium">{adapter.label}</span>
                    <span className="line-clamp-1 text-[10px] opacity-80">{adapter.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {lipProvider === 'custom' && (
              <div className="space-y-1">
                <Label htmlFor="lipsync-endpoint" className="text-[11px]">
                  自定义中转 Endpoint URL（经 SSRF 校验）
                </Label>
                <Input
                  id="lipsync-endpoint"
                  value={lipEndpointUrl}
                  onChange={(e) => setLipEndpointUrl(e.target.value)}
                  placeholder="https://relay.example.com/v1/lipsync"
                  className="h-8 font-mono text-xs"
                />
              </div>
            )}

            <div className="space-y-1">
              <Label className="text-[11px]">关联定妆角色（可选）</Label>
              <Select value={lipCastId} onValueChange={setLipCastId}>
                <SelectTrigger aria-label="唇形关联角色" className="h-8 text-xs">
                  <SelectValue placeholder="不绑定角色" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不绑定角色</SelectItem>
                  {casts.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({c.roleTag})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="lipsync-portrait-url" className="text-[11px]">
                人像照片 / 源视频 URL
              </Label>
              <div className="flex gap-1.5">
                <Input
                  id="lipsync-portrait-url"
                  value={lipPortraitUrl}
                  onChange={(e) => setLipPortraitUrl(e.target.value)}
                  placeholder="https://...portrait.png 或上传本地人像"
                  className="h-8 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => lipPortraitFileInput.current?.click()}
                  className="h-8 shrink-0 gap-1 px-2 text-xs"
                >
                  <UploadIcon className="size-3" />
                  <span>上传</span>
                </Button>
                <input
                  ref={lipPortraitFileInput}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleUploadLipPortrait(e)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="lipsync-audio-url" className="text-[11px]">
                驱动对白音频 URL (.mp3 / .wav)
              </Label>
              <Input
                id="lipsync-audio-url"
                value={lipAudioUrl}
                onChange={(e) => setLipAudioUrl(e.target.value)}
                placeholder="https://...voiceover.mp3"
                className="h-8 font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="lipsync-prompt" className="text-[11px]">
                表情与情绪微调指令（可选）
              </Label>
              <Input
                id="lipsync-prompt"
                value={lipPrompt}
                onChange={(e) => setLipPrompt(e.target.value)}
                placeholder="例如：自然微笑、眼神直视镜头、轻微点头"
                className="h-8 text-xs"
              />
            </div>

            <Button
              type="submit"
              size="sm"
              disabled={submittingLip || !lipPortraitUrl.trim() || !lipAudioUrl.trim()}
              className="claw-press h-8 w-full gap-1.5 text-xs font-medium"
            >
              {submittingLip ? <Spinner className="size-3.5" /> : <SendIcon className="size-3.5" />}
              <span>{submittingLip ? '正在提交唇形任务…' : '提交唇形同步任务'}</span>
            </Button>
          </form>

          {/* Recent Lip-Sync Jobs */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>近期唇形同步任务</span>
              <span className="font-mono tabular-nums">{lipsyncJobs.length} 条</span>
            </div>
            {lipsyncJobs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/60 py-4 text-center text-[11px] text-muted-foreground">
                提交人像与对白音频后，任务状态与输出链接将显示在此
              </p>
            ) : (
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                {lipsyncJobs.map((job) => (
                  <div
                    key={job.jobId}
                    data-testid={`lipsync-job-${job.jobId}`}
                    className="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-foreground">
                        <CheckCircle2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                        {job.jobId}
                      </span>
                      <div className="flex items-center gap-1">
                        <Badge variant="secondary" className="font-mono text-[10px]">
                          {job.provider}
                        </Badge>
                        <Badge
                          variant="outline"
                          className="border-emerald-500/35 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-300"
                        >
                          {job.status}
                        </Badge>
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-muted-foreground">{job.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
