import {
  BookProject,
  ChapterBlueprint,
  DiffBlock,
  ModelConfig,
  ReviewIssue,
  RippleChapterProposal,
  RunDiagnosticItem,
  SkippedReviewNote,
} from '../types/novel';
import { estimateTokens } from '../utils/format';
import {
  applyParagraphPatch,
  indexParagraphs,
  ParagraphPatchEdit,
} from '../utils/paragraphPatch';
import {
  extractMustAppearMarkers,
  filterThreadsForDraftContext,
  partitionStorySecretsForChapter,
} from '../utils/storySecrets';

export interface StreamHandlers {
  onChunk: (fullText: string, progress: number) => void;
  signal: AbortSignal;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function buildChapterDiagnostics(
  book: BookProject,
  chapterNumber: number,
  activeSkills: string[],
): { diagnostics: RunDiagnosticItem[]; knowledgeUseSummary: string } {
  const bp = book.blueprints.find((b) => b.chapterNumber === chapterNumber);
  const prevChapter = book.chapters.find((c) => c.chapterNumber === chapterNumber - 1);

  const threadFilter = filterThreadsForDraftContext(book.threads, chapterNumber);
  const secretPartition = partitionStorySecretsForChapter(
    book.storySecrets,
    chapterNumber,
    bp?.povCharacterId,
  );
  const mustAppear = extractMustAppearMarkers(book.setup.mustAppearRules, chapterNumber);

  // 分道统计：创作资料道 vs 定稿章节道（硬排除参考书）
  const authorDocs = book.knowledge.filter((k) => k.materialRole === 'author-material');
  const finalizedDocs = book.knowledge.filter(
    (k) => k.materialRole === 'finalized-chapter' && (k.sourceChapter ?? 0) < chapterNumber,
  );

  const authorChunks = Math.min(16, authorDocs.reduce((acc, d) => acc + d.chunks.length, 0));
  const finalChunks = Math.min(5, finalizedDocs.reduce((acc, d) => acc + d.chunks.length, 0));

  const diagnostics: RunDiagnosticItem[] = [
    {
      label: '创作资料道（单独成段）',
      detail: authorDocs.length
        ? `${authorDocs.map((d) => d.title).join('、')} · ${authorChunks} 段`
        : '无创作资料',
      tokensEstimate: Math.min(640, authorChunks * 110 + 16),
      lane: 'author-material',
    },
    {
      label: '故事秘密视角守卫',
      detail: `POV 可知 ${secretPartition.knownFacts.length} 条 · 已保护隔离 ${secretPartition.protectedSecrets.length} 条未公开秘密`,
      tokensEstimate: secretPartition.knownFacts.length * 48,
      lane: 'secret-guard',
    },
    {
      label: '章节蓝图与必现标记',
      detail: `${bp ? `第 ${chapterNumber} 章 · ${bp.title}` : `第 ${chapterNumber} 章（暂未配置蓝图）`}${mustAppear.length ? ` · 必现 ${mustAppear.length} 条` : ''}`,
      tokensEstimate: bp ? estimateTokens(`${bp.goal}${bp.conflict}${bp.turningPoint}${bp.hook}`) : 20,
      lane: 'core',
    },
    {
      label: '角色时间线（按章取值）',
      detail: `${book.characters.length} 名角色，仅取生效章 ≤ ${chapterNumber} 的记录`,
      tokensEstimate: 280 + book.characters.length * 65,
      lane: 'core',
    },
    {
      label: '待处理线索（远期已剥离意图）',
      detail: `激活 ${threadFilter.active.length} 条 · 仅表面线索 ${threadFilter.surfaceOnly.length} 条 · 隐藏远期 ${threadFilter.hiddenLaterCount} 条`,
      tokensEstimate: threadFilter.active.length * 58 + 20,
      lane: 'core',
    },
    {
      label: '定稿章节道（防剧透）',
      detail: `${finalizedDocs.length} 章定稿可见 · 召回 ${finalChunks} 段${prevChapter ? `（含第 ${prevChapter.chapterNumber} 章全文）` : ''}`,
      tokensEstimate: (prevChapter ? estimateTokens(prevChapter.content) : 0) + finalChunks * 90,
      lane: 'finalized-chapter',
    },
    {
      label: '激活写作规则',
      detail: activeSkills.length ? activeSkills.join('、') : '未绑定额外规则',
      tokensEstimate: activeSkills.length * 64 + 12,
      lane: 'core',
    },
  ];

  const knowledgeUseSummary = `创作资料道用了 ${authorChunks} 段；定稿章节道 ${finalChunks} 段；参考书已硬隔离。`;
  return { diagnostics, knowledgeUseSummary };
}

export async function mockStreamDraft(
  book: BookProject,
  chapterNumber: number,
  authorNote: string,
  handlers: StreamHandlers,
): Promise<string> {
  const bp = book.blueprints.find((b) => b.chapterNumber === chapterNumber);
  const noteHint = authorNote.trim()
    ? `　　风声擦过檐角时，她想起临行前反复叮嘱自己的那句话：${authorNote.trim()}。\n\n`
    : '';

  const draft = `　　雨后石阶泛着一层发冷的青光。沈青沿着山崖小径赶到灯塔南墙时，空气里仍浮着一股极淡的铁锈与松脂气味。${bp ? `她把“${bp.title}”这一步的去留暗暗掂量了一遍。` : ''}\n\n${noteHint}　　封条是从右上角斜着撕开的，毛边整齐得不像被风扯断。沈青蹲下身，用指尖轻轻挑起残留在砖缝里的一点暗红蜡末——和第一晚拿到那把铜钥匙齿槽里的碎屑，连脆裂的色泽都几乎一模一样。\n\n　　老陈站在三步外的阴影里，始终没有把马灯往前递。等沈青抬起眼看他，他才低低吐出一口气：“那一晚海面雾太大，我只替人往北礁递过一次信。真要问船上是谁，你该去问档案里那个早就被抹掉的名字。”\n\n　　话音未落，头顶青铜雾钟台毫无征兆地颤了一下。正午无风，阳光却被低云压得发灰。第一声钟鸣沉沉滚过海面，连脚下的砖石都跟着嗡鸣起来。`;

  const step = 20;
  for (let i = step; i <= draft.length + step; i += step) {
    const slice = draft.slice(0, Math.min(i, draft.length));
    const progress = Math.min(100, Math.round((slice.length / draft.length) * 100));
    handlers.onChunk(slice, progress);
    await wait(50, handlers.signal);
  }
  return draft;
}

/**
 * 段落级补丁修稿 Mock：未命中段字节级原样保留，返回 edits 与 skipped 原因
 */
export async function mockParagraphPatchRevise(
  originalText: string,
  selectedIssues: ReviewIssue[],
  customInstruction: string,
  handlers: StreamHandlers,
): Promise<{ blocks: DiffBlock[]; skippedNotes: SkippedReviewNote[] }> {
  const paras = indexParagraphs(originalText);
  const edits: ParagraphPatchEdit[] = [];
  const skipped: SkippedReviewNote[] = [];

  for (const issue of selectedIssues) {
    if (issue.category === '细节质感') {
      const target = paras.find((p) => p.text.includes('不是船名，而是一组坐标'));
      if (target) {
        edits.push({
          op: 'replace',
          p: target.index,
          forIds: [issue.id],
          text: target.text.replace(
            '表盖内侧刻着一行极细的小字——不是船名，而是一组坐标。',
            '表盖内侧冰凉贴手，凑近台灯才能辨清那一排极细的凿痕——不是船名，而是一组被反复摩挲过的坐标。',
          ),
        });
      }
    } else if (issue.category === '语言一致') {
      const target = paras.find((p) => p.text.includes('wet——不，湿透的新潮汐表'));
      if (target) {
        edits.push({
          op: 'replace',
          p: target.index,
          forIds: [issue.id],
          text: target.text.replace('wet——不，湿透的新潮汐表', '泡透了的新潮汐表'),
        });
      }
    } else if (issue.category === '伏笔照应' && issue.source === 'ai') {
      skipped.push({
        id: issue.id,
        category: issue.category,
        summary: issue.summary,
        reason: '当前段末尾阿木即将撞门打断，补写追问会削弱紧迫节奏，建议留到第 4 章开头回应。',
      });
    } else if (issue.source === 'author' || issue.authorReopened) {
      // 作者意见禁止跳过，强制写入末尾修改提示
      const last = paras[paras.length - 1];
      if (last) {
        edits.push({
          op: 'insert_after',
          p: last.index,
          forIds: [issue.id],
          text: `　　（按作者意见补充）${issue.summary}`,
        });
      }
    }
  }

  if (customInstruction.trim()) {
    edits.push({
      op: 'insert_after',
      p: paras.length,
      text: `　　门外海风骤然收紧，周姨轻轻扣上铁皮抽屉：“若你真要去南墙，记住——别信第一眼看到的潮水线。”`,
    });
  }

  for (let p = 20; p <= 100; p += 20) {
    handlers.onChunk(`正在生成段落级补丁（P1..P${paras.length}）…… ${p}%`, p);
    await wait(95, handlers.signal);
  }

  return applyParagraphPatch(originalText, edits, skipped, selectedIssues);
}

export async function mockAutoRecheck(
  issues: ReviewIssue[],
  newContent: string,
): Promise<Array<{ id: string; status: 'fixed' | 'unfixed' | 'uncertain'; note: string }>> {
  await wait(350);
  return issues.map((issue) => {
    if (issue.category === '语言一致' && !newContent.includes('wet')) {
      return { id: issue.id, status: 'fixed', note: '已清除混入英文词，语体恢复统一。' };
    }
    if (issue.category === '细节质感' && newContent.includes('冰凉贴手')) {
      return { id: issue.id, status: 'fixed', note: '已补足器物触感与辨认停顿。' };
    }
    if (issue.category === '伏笔照应') {
      return { id: issue.id, status: 'unfixed', note: '本轮补丁跳过或未检测到明确追问动作。' };
    }
    return { id: issue.id, status: 'uncertain', note: '正文已更新，请作者快速目检确认。' };
  });
}

export async function mockStreamAnnotateBatch(
  originalText: string,
  annotationQuotes: string[],
  handlers: StreamHandlers,
): Promise<{ blocks: DiffBlock[] }> {
  const paras = indexParagraphs(originalText);
  const edits: ParagraphPatchEdit[] = [];

  for (const para of paras) {
    if (annotationQuotes.some((q) => q && para.text.includes(q.slice(0, 8)))) {
      edits.push({
        op: 'replace',
        p: para.index,
        text: para.text.replace(
          '错落得像一阵密集的雨点。',
          '错落得像一阵密集的雨点，木壳与旧发条的干燥气息扑面而来。',
        ),
      });
    }
  }

  for (let p = 30; p <= 100; p += 35) {
    handlers.onChunk(`正在按批注生成行内差异…… ${p}%`, p);
    await wait(90, handlers.signal);
  }
  const res = applyParagraphPatch(originalText, edits, [], []);
  return { blocks: res.blocks };
}

export async function mockGenerateReview(
  book: BookProject,
  chapterNumber: number,
  chapterText: string,
  signal: AbortSignal,
): Promise<ReviewIssue[]> {
  await wait(650, signal);
  const mustAppears = extractMustAppearMarkers(book.setup.mustAppearRules, chapterNumber);
  const issues: ReviewIssue[] = [
    {
      id: `rev-${Date.now()}-1`,
      severity: 'medium',
      category: '节奏推进',
      summary: '中段环境与动作交替自然，但可进一步压缩重复过渡句以拉紧悬疑张力。',
      suggestion: '将说明性短句合并进角色动作中，让线索直接推动下一段对话。',
      quote: chapterText.slice(0, 32).trim(),
      selected: true,
      source: 'ai',
    },
  ];
  if (mustAppears.length > 0) {
    issues.push({
      id: `rev-${Date.now()}-must`,
      severity: 'high',
      category: '本章必现核对',
      summary: `已核查「本章必现」要求：${mustAppears[0]}`,
      suggestion: '请确认正文中是否已有可定位的物理动作证据。',
      selected: false,
      source: 'ai',
    });
  }
  return issues;
}

/**
 * 零定稿章节也可运行的蓝图 AI 检查（含视角越界 epistemic_leak 检测）
 */
export async function mockCheckBlueprints(
  book: BookProject,
  blueprints: ChapterBlueprint[],
  signal: AbortSignal,
): Promise<Array<{ chapterNumber: number; category: 'ok' | 'continuity' | 'epistemic_leak'; finding: string }>> {
  await wait(650, signal);
  const results: Array<{ chapterNumber: number; category: 'ok' | 'continuity' | 'epistemic_leak'; finding: string }> = [];

  for (const bp of blueprints) {
    const part = partitionStorySecretsForChapter(
      book.storySecrets,
      bp.chapterNumber,
      bp.povCharacterId,
    );
    const leaked = part.protectedSecrets.find(
      (sec) =>
        bp.goal.includes(sec.title.slice(0, 4)) ||
        bp.turningPoint.includes('声纳') ||
        bp.notes.includes('撕走了那一页'),
    );

    if (leaked) {
      results.push({
        chapterNumber: bp.chapterNumber,
        category: 'epistemic_leak',
        finding: `视角越界（epistemic_leak）：当前视角角色在第 ${bp.chapterNumber} 章尚无权得知秘密「${leaked.title}」，建议改为仅呈现表面物证。`,
      });
    } else if (bp.chapterNumber === 3) {
      results.push({
        chapterNumber: 3,
        category: 'continuity',
        finding: '建议清理草稿末段混入的英文词“wet”，并确保怀表坐标出现后与第 5 章北礁标尺呼应。',
      });
    } else if (bp.chapterNumber === 4) {
      results.push({
        chapterNumber: 4,
        category: 'continuity',
        finding: '人物时间线冲突提示：老陈在前 3 章一直回避关键事实，第 4 章建议改成“被迫承认一部分、仍隐瞒船名”。',
      });
    }
  }
  if (!results.length && blueprints.length > 0) {
    results.push({
      chapterNumber: blueprints[0].chapterNumber,
      category: 'ok',
      finding: '未发现明显跨章时间线矛盾或视角越界，可继续推进写作。',
    });
  }
  return results;
}

export async function mockSingleFieldPatch(
  fieldLabel: string,
  originalText: string,
  instruction: string,
): Promise<{ patchedText: string; summary: string }> {
  await wait(420);
  if (!originalText.trim()) {
    return {
      patchedText: `${fieldLabel}补充：${instruction.trim() || '依据当前作品题材与视角补足具体物理细节与约束。'}`,
      summary: '为空栏生成初稿建议',
    };
  }
  return {
    patchedText: `${originalText.trim()}\n（微调补充：${instruction.trim()}）`,
    summary: `按指令调整了「${fieldLabel}」，保留原有主体内容`,
  };
}

export async function mockBlueprintRipplePatch(
  book: BookProject,
  startChapter: number,
  endChapter: number,
  targetField: 'all' | 'goal' | 'conflict' | 'turningPoint' | 'hook' | 'notes',
  instruction: string,
): Promise<{ proposals: RippleChapterProposal[]; downstreamWarning?: string }> {
  await wait(650);
  const targets = book.blueprints.filter(
    (bp) => bp.chapterNumber >= startChapter && bp.chapterNumber <= endChapter && !bp.locked,
  );
  const finalizedNums = new Set(
    book.chapters.filter((c) => c.status === 'finalized').map((c) => c.chapterNumber),
  );

  const proposals: RippleChapterProposal[] = targets
    .filter((bp) => !finalizedNums.has(bp.chapterNumber))
    .map((bp) => {
      const fields: RippleChapterProposal['fields'] = [];
      if (targetField === 'all' || targetField === 'conflict') {
        fields.push({
          field: 'conflict',
          label: '核心冲突',
          oldText: bp.conflict,
          newText: `${bp.conflict}（联动调整：${instruction.trim() || '收紧节奏与信息差'}）`,
          accepted: true,
        });
      }
      if (targetField === 'all' || targetField === 'notes') {
        fields.push({
          field: 'notes',
          label: '补充备注',
          oldText: bp.notes,
          newText: `${bp.notes}［接缝锚点校验通过：不倒灌第 ${endChapter + 1} 章后状态］`,
          accepted: true,
        });
      }
      return {
        chapterNumber: bp.chapterNumber,
        title: bp.title,
        reason: `围绕「${instruction.trim() || '局部节奏微调'}」同步微调本区间铺垫，未触碰已定稿章与锁定栏。`,
        fields,
      };
    });

  const downstreamWarning =
    book.blueprints.some((bp) => bp.chapterNumber > endChapter)
      ? `第 ${endChapter + 1} 章及之后蓝图可能受此次联动调整影响，采纳后可顺延微调下一批。`
      : undefined;

  return { proposals, downstreamWarning };
}

export async function mockSelectionTransform(
  action: 'continue' | 'polish' | 'expand' | 'dialogue' | 'custom',
  selectedText: string,
  signal: AbortSignal,
  customInstruction?: string,
): Promise<string> {
  await wait(450, signal);
  switch (action) {
    case 'continue':
      return `${selectedText} 海雾顺着门缝钻进半寸，灯影在桌沿微微一晃，仿佛有人在更远的地方回应了这声轻响。`;
    case 'polish':
      return selectedText.replace(/很/g, '颇').replace(/非常/g, '格外').replace(/突然/g, '骤然');
    case 'expand':
      return `${selectedText} 细看之下，器物边沿留着极浅的陈年指痕，潮湿空气里混着淡淡的盐味与旧纸气味，令人不自觉放慢了呼吸。`;
    case 'dialogue':
      return `“你确定要现在看清它？”对方没有抬头，声音却压得极低，“${selectedText.slice(0, 26).trim()}${selectedText.length > 26 ? '……' : ''}”`;
    case 'custom':
      return `${selectedText}（按指令改写：${customInstruction?.trim() || '增强氛围'}）`;
  }
}

export async function mockTestModelConnection(model: ModelConfig): Promise<{ ok: boolean; message: string }> {
  await wait(400);
  if (!model.baseUrl.trim() || !model.modelName.trim()) {
    return { ok: false, message: '请填写完整的服务地址与模型名' };
  }
  const latency = model.isLocal ? 12 + Math.floor(Math.random() * 18) : 110 + Math.floor(Math.random() * 140);
  return { ok: true, message: `模拟连通成功 · ${latency}ms（窗口 ${model.contextWindow.toLocaleString()}）` };
}

export async function mockFetchModelList(preset: ModelConfig['providerPreset']): Promise<string[]> {
  await wait(350);
  switch (preset) {
    case 'deepseek':
      return ['deepseek-chat', 'deepseek-reasoner'];
    case 'mimo':
      return ['mimo-v2.6-pro', 'mimo-v2.6-flash', 'mimo-v2-pro', 'mimo-v2-flash'];
    case 'siliconflow':
      return ['Qwen/Qwen3-32B', 'deepseek-ai/DeepSeek-V3'];
    case 'bigmodel':
      return ['glm-4.5', 'glm-4-air'];
    case 'ollama':
    case 'lmstudio':
      return ['qwen3:14b', 'gemma3:12b', 'bge-m3'];
    case 'antigravity-cli':
      return ['gemini-4-neon-high', 'gemini-4-carbon-high', 'claude-sonnet-5-5-medium'];
    case 'opencode-cli':
      return ['opencode-go/deepseek-v4.1-flash', 'opencode-go/mimo-v2.6-pro'];
    case 'mimocode-cli':
      return ['xiaomi/mimo-v2.6-flash', 'xiaomi/mimo-v2.6-pro'];
    default:
      return ['gpt-4.1-mini', 'gpt-4.1', 'claude-3-7-sonnet', 'gemini-2.5-pro'];
  }
}

/**
 * 分道检索：创作资料道与定稿章节道各占独立名额，硬排除拆书参考书
 */
export function searchKnowledgeLocal(
  book: BookProject,
  query: string,
  currentChapter: number,
  laneFilter: 'all' | 'author-material' | 'finalized-chapter' = 'all',
): Array<{
  docId: string;
  docTitle: string;
  materialRole: 'author-material' | 'finalized-chapter';
  sourceChapter?: number;
  snippet: string;
  score: number;
}> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q
    .split(/[\s,，。；;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const authorHits: Array<{
    docId: string;
    docTitle: string;
    materialRole: 'author-material';
    sourceChapter?: number;
    snippet: string;
    score: number;
  }> = [];
  const chapterHits: Array<{
    docId: string;
    docTitle: string;
    materialRole: 'finalized-chapter';
    sourceChapter?: number;
    snippet: string;
    score: number;
  }> = [];

  for (const doc of book.knowledge) {
    // 严格隔离参考书语料
    if (doc.materialRole === 'reference') continue;
    // 防剧透边界：不返回 >= 当前写作章节的定稿正文
    if (doc.materialRole === 'finalized-chapter' && (doc.sourceChapter ?? 0) >= currentChapter) {
      continue;
    }
    if (laneFilter !== 'all' && doc.materialRole !== laneFilter) continue;

    for (const chunk of doc.chunks) {
      const lower = chunk.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (lower.includes(term)) score += 10;
        for (let i = 0; i < term.length - 1; i += 1) {
          const bi = term.slice(i, i + 2);
          if (bi.trim().length === 2 && lower.includes(bi)) score += 2;
        }
      }
      if (score > 0) {
        if (doc.materialRole === 'author-material') {
          authorHits.push({
            docId: doc.id,
            docTitle: doc.title,
            materialRole: 'author-material',
            snippet: chunk,
            score,
          });
        } else {
          chapterHits.push({
            docId: doc.id,
            docTitle: doc.title,
            materialRole: 'finalized-chapter',
            sourceChapter: doc.sourceChapter,
            snippet: chunk,
            score,
          });
        }
      }
    }
  }

  // 分道配额：创作资料道最多 16 段，定稿章节道最多 5 段
  const aTop = authorHits.sort((a, b) => b.score - a.score).slice(0, 16);
  const cTop = chapterHits.sort((a, b) => b.score - a.score).slice(0, 5);
  return [...aTop, ...cTop];
}
