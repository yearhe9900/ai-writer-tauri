import {
  BookProject,
  ChapterBlueprint,
  CharacterProfile,
  PromptModuleKey,
  PromptTemplateMap,
  PromptTemplateOverride,
  SkillStage,
  WritingSkill,
} from '../types/novel';
import { partitionStorySecretsForChapter } from './storySecrets';

export type WritingLang = 'zh' | 'en';

export interface PromptModuleSpec {
  key: PromptModuleKey;
  label: string;
  stageBadge: string;
  summary: string;
  skillStage?: SkillStage;
  requiredContexts: string[];
  builtinRole: Record<WritingLang, string>;
  immutableContract: Record<WritingLang, string>;
  defaultGuidance: Record<WritingLang, string>;
}

export interface ResolvedPromptTemplate {
  moduleKey: PromptModuleKey;
  writingLanguage: WritingLang;
  source: 'book' | 'global' | 'builtin';
  roleTone: string;
  customGuidance: string;
  immutableContract: string;
  requiredContexts: string[];
  effectiveSystemPrompt: string;
  updatedAt?: string;
}

export const PROMPT_MODULE_SPECS: PromptModuleSpec[] = [
  {
    key: 'draft',
    label: '正文起草（单章 / 批量）',
    stageBadge: '正文写作',
    summary: '严格依据当前作品档案、故事架构、人物状态、本章蓝图、视角秘密边界与前文衔接起草正文，禁止脱稿自由发挥。',
    skillStage: 'drafting',
    requiredContexts: [
      '作品基础档案（书名 / 题材 / 读者 / 梗概 / 文风 / 目标字数）',
      '故事架构（前提 / 世界观 / 整体大纲）',
      '本章蓝图与写前细纲',
      '出场与核心角色档案（含生死与最新时间线）',
      'POV 视角已知事实与受保护秘密名单',
      '当前活跃伏笔与远期暗线表面线索',
      '本章必现规则（【第N章必现】）',
      '上一章摘要 / 结尾衔接与续写锚点',
      '分道知识库（创作资料道优先，定稿章节道防剧透）',
    ],
    builtinRole: {
      zh: '你是服务于当前作品的长篇小说主笔助手，写作必须完全扎根于本作品的世界观、人物关系、叙事基调与本章蓝图。',
      en: 'You are the dedicated long-form fiction drafting assistant for this specific book. Every scene must stay strictly grounded in its worldbuilding, cast states, voice, and chapter blueprint.',
    },
    immutableContract: {
      zh: [
        '【硬性创作边界（不可覆盖）】',
        '1. 事实锚定：只能基于提供的作品档案、架构、角色档案、本章蓝图、前文与知识库推进情节，严禁脱离当前作品随意另起无关故事，严禁复活已死亡角色或篡改既有设定。',
        '2. 视角隔离：受保护秘密名单中的真相绝不可被未入知情名单的角色知晓、说破或暗示；远期暗线仅允许保留表面线索。',
        '3. 输出格式：只输出纯净小说正文段落；不要输出章节标题、前言、大纲说明、字数统计或写作解释。',
        '4. 篇幅与衔接：围绕作品单章目标字数自然展开场景，紧接上一章或当前草稿末尾，不重复已写段落。',
      ].join('\n'),
      en: [
        '[Immutable Drafting Contract]',
        '1. Story Grounding: Build strictly from the provided book profile, architecture, character states, chapter blueprint, prior continuity, and knowledge lanes. Never invent an unrelated story, revive dead characters, or contradict established facts.',
        '2. Epistemic Isolation: Characters outside a protected secret\'s knownBy list must never know, infer, or hint at that secret. Future threads may only surface prior physical clues.',
        '3. Pure Prose Output: Output ONLY narrative prose paragraphs. Do not output chapter headings, preambles, outlines, word counts, or meta commentary.',
        '4. Pacing & Continuity: Aim near the book\'s target words per chapter and continue seamlessly from prior text without repeating it.',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '以具体动作、环境物象与对话潜台词推进场景，少用抽象总结和直白情绪形容；在章末自然落到蓝图指定的悬念或情绪转折上。',
      en: 'Drive scenes through concrete actions, sensory environment details, and dialogue subtext rather than abstract exposition; land cleanly on the chapter blueprint\'s ending hook.',
    },
  },
  {
    key: 'review',
    label: 'AI 审稿',
    stageBadge: '审稿闭环',
    summary: '对照作品设定、角色生死、视角秘密边界、必现核对项与本章蓝图，逐条审查当前章节正文问题。',
    skillStage: 'review',
    requiredContexts: [
      '作品核心设定（书名 / 题材 / 梗概 / 文风）',
      '本章蓝图与 POV 角色',
      '出场角色生死状态与视角受保护秘密',
      '知识库创作资料道（硬排除拆书参考）',
      '本章必现规则与写前细纲（标注非事实）',
      '当前章节正文原文',
    ],
    builtinRole: {
      zh: '你是严谨挑剔的小说责编，负责依据作品既定设定与本章正文给出可定位、可执行的审稿意见。',
      en: 'You are a sharp fiction line editor auditing a chapter against the book\'s established canon, character states, and epistemic rules.',
    },
    immutableContract: {
      zh: [
        '【硬性审稿边界（不可覆盖）】',
        '1. 证据限定：只能引用当前章节正文真实存在的原句作为 quote，严禁错引上一章或编造引文。',
        '2. 细纲区分：写前细纲仅作规划参考，绝不能视为已经在正文发生过的事实。',
        '3. 必查红线：优先核查视角越界泄密、已死角色异常出场、人设矛盾、以及【第N章必现】是否具备正文证据。',
        '4. 输出格式：仅输出合法 JSON 数组 [{"severity":"high|medium|low","category":"...","summary":"...","suggestion":"...","quote":"原文摘录"}]。',
      ].join('\n'),
      en: [
        '[Immutable Review Contract]',
        '1. Evidence Only: Every quote must come verbatim from the current chapter text; never cite the previous chapter or invent quotes.',
        '2. Plan vs Fact: Any pre-write beat sheet is planning reference only, never already-happened canon.',
        '3. Priority Checks: Flag epistemic leaks, dead-character contradictions, continuity breaks, and missing must-appear evidence.',
        '4. Output Format: Return ONLY a valid JSON array [{"severity":"high|medium|low","category":"...","summary":"...","suggestion":"...","quote":"verbatim excerpt"}].',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '聚焦影响阅读沉浸感的硬伤（设定矛盾、视角穿帮、节奏拖沓、人物动机断裂、对话失真），每条建议给出明确修改方向，避免空泛夸奖。',
      en: 'Focus on concrete immersion breaks (canon conflicts, POV leaks, pacing drags, motivation gaps, flat dialogue) with actionable fixes.',
    },
  },
  {
    key: 'patch-revision',
    label: '段落补丁修稿 / 批注统一修改',
    stageBadge: '修稿润色',
    summary: '在保持作品文风与人设的前提下，仅针对待处理意见或批注输出 [P1]..[Pn] 局部段落补丁。',
    skillStage: 'revision',
    requiredContexts: [
      '作品文风约束与题材基调',
      '出场角色性格语气与生死状态',
      '知识库创作资料道（硬排除拆书参考）',
      '编号正文段落（[P1]..[Pn]）',
      '已勾选审稿意见 / 作者意见 / 批注清单',
    ],
    builtinRole: {
      zh: '你是精准克制的文字修订编辑，负责在最小改动范围内落实每条待修意见，并严格维持本作品原有叙事口吻。',
      en: 'You are a surgical fiction revision editor applying requested fixes with minimal disruption while preserving the book\'s voice.',
    },
    immutableContract: {
      zh: [
        '【硬性修稿边界（不可覆盖）】',
        '1. 局部修改：仅修改与意见直接相关的段落，未命中段落绝对禁止改写或顺手润色。',
        '2. 必改保护：严禁跳过作者意见或重开意见；同一意见不得同时出现在 edits 与 skipped。',
        '3. 输出格式：仅输出合法 JSON：{"edits":[{"op":"replace|insert_after|delete","p":1,"text":"...","for":["id"]}],"skipped":[{"id":"...","reason":"..."}]}。',
      ].join('\n'),
      en: [
        '[Immutable Patch Contract]',
        '1. Surgical Scope: Edit ONLY paragraphs required by the listed notes; never rewrite untouched paragraphs.',
        '2. Protected Notes: Never skip author notes or reopened notes; never list the same issue ID in both edits and skipped.',
        '3. Output Format: Return ONLY valid JSON: {"edits":[{"op":"replace|insert_after|delete","p":1,"text":"...","for":["id"]}],"skipped":[{"id":"...","reason":"..."}]}.',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '修稿时保留原作段落缩进、节奏和用词习惯，不要引入现代解释腔或破坏前文伏笔。',
      en: 'Preserve the original paragraph indentation, rhythm, and diction without injecting meta commentary or breaking foreshadowing.',
    },
  },
  {
    key: 'recheck',
    label: '审后自动复查',
    stageBadge: '审稿闭环',
    summary: '在补丁合并后，仅针对上一轮勾选的审稿意见逐条核验修复状态，不扩大审查范围。',
    skillStage: 'review',
    requiredContexts: [
      '合并后的当前章节正文',
      '上一轮勾选待核验的审稿意见列表',
    ],
    builtinRole: {
      zh: '你是审后复核助手，只负责逐条验证指定意见在修订后正文中是否已经解决。',
      en: 'You are a post-revision verifier checking only whether each previously selected issue is now resolved.',
    },
    immutableContract: {
      zh: [
        '【硬性复查边界（不可覆盖）】',
        '1. 单一职责：仅核对给出的意见 ID 列表，严禁新增未要求的审稿条目或重审无关段落。',
        '2. 输出格式：仅输出合法 JSON 数组 [{"id":"...","status":"fixed|unfixed|uncertain","note":"简短依据"}]。',
      ].join('\n'),
      en: [
        '[Immutable Recheck Contract]',
        '1. Narrow Scope: Verify ONLY the supplied issue IDs; do not invent new issues or audit unrelated paragraphs.',
        '2. Output Format: Return ONLY a valid JSON array [{"id":"...","status":"fixed|unfixed|uncertain","note":"brief evidence"}].',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '判定标准偏保守：仅当正文中能看到明确落地的修改证据时标为 fixed，否则标为 unfixed 或 uncertain 并写清原因。',
      en: 'Be conservative: mark fixed only when clear textual evidence confirms the fix; otherwise mark unfixed or uncertain with a brief reason.',
    },
  },
  {
    key: 'blueprint-check',
    label: '蓝图连贯性与视角检查',
    stageBadge: '规划蓝图',
    summary: '在起草之前，对照作品梗概、世界观、角色生死与故事秘密，检查所有章节蓝图的时间线矛盾与视角提前泄密。',
    skillStage: 'planning',
    requiredContexts: [
      '作品设定与故事架构摘要',
      '角色生死章节与身份档案',
      '故事秘密与知情边界（knownBy / revealChapter）',
      '全部章节蓝图列表',
    ],
    builtinRole: {
      zh: '你是长篇结构统筹编辑，专门在动笔前拦截蓝图中的时间线冲突、人物生死矛盾与视角越界泄密。',
      en: 'You are a structural fiction editor auditing chapter blueprints for timeline conflicts, character death errors, and epistemic leaks.',
    },
    immutableContract: {
      zh: [
        '【硬性蓝图检查边界（不可覆盖）】',
        '1. 视角红线：revealChapter 或 readerRevealedChapter 已到绝不自动赋予未在 knownBy 名单内角色知情权；若蓝图让不知情 POV 提前知晓秘密，必须标为 epistemic_leak。',
        '2. 零定稿兼容：即使当前作品尚未定稿任何章节，也必须依据蓝图、角色与秘密完成检查。',
        '3. 输出格式：仅输出合法 JSON 数组 [{"chapterNumber":1,"category":"ok|continuity|epistemic_leak","finding":"..."}]。',
      ].join('\n'),
      en: [
        '[Immutable Blueprint Audit Contract]',
        '1. Epistemic Rule: Reaching revealChapter or readerRevealedChapter never auto-grants knowledge to characters outside knownBy; flag unauthorized POV knowledge as epistemic_leak.',
        '2. Zero-Finalized Support: Audit fully even when zero chapters are finalized.',
        '3. Output Format: Return ONLY a valid JSON array [{"chapterNumber":1,"category":"ok|continuity|epistemic_leak","finding":"..."}].',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '重点核查因果顺序是否倒置、角色跨章状态是否衔接、每章目标与冲突是否清晰可写。',
      en: 'Check causal ordering, cross-chapter character state continuity, and whether each chapter goal and conflict is concrete enough to draft.',
    },
  },
  {
    key: 'selection',
    label: '选区局部写作（续写 / 润色 / 扩写 / 对话）',
    stageBadge: '正文写作',
    summary: '在绑定当前作品题材、文风与本章蓝图语境的前提下，对选中文本执行局部续写、润色、扩写、对话增强或批注修订。',
    skillStage: 'revision',
    requiredContexts: [
      '作品书名 / 题材 / 文风要求',
      '当前章节蓝图摘要与角色简要档案',
      '知识库创作资料道（硬排除拆书参考）',
      '选区原文与具体局部指令（含后文止点锚）',
    ],
    builtinRole: {
      zh: '你是贴合本作品笔法的小说润色与续写助手，只在当前作品语境与选区范围内落笔。',
      en: 'You are a passage-level fiction assistant rewriting or continuing only the selected excerpt in this book\'s exact voice.',
    },
    immutableContract: {
      zh: [
        '【硬性选区边界（不可覆盖）】',
        '1. 语境服从：必须保持当前作品的题材、文风与人设，不得引入与设定冲突的新事实或提前泄露秘密。',
        '2. 止点约束：当存在后文止点锚句时，必须在到达该句前自然衔接收束，绝不重复后文已写内容。',
        '3. 纯净输出：只输出可直接替换或插入的正文片段，不要输出说明文字、引号包裹或 Markdown 标题。',
      ].join('\n'),
      en: [
        '[Immutable Selection Contract]',
        '1. Voice & Canon Lock: Match the book\'s genre, style notes, and characters without inventing contradicting canon or leaking secrets.',
        '2. Stop Anchor: When a following stop-point anchor is given, transition smoothly before it without repeating any already-written following text.',
        '3. Clean Output: Output ONLY the replacement or continuation prose with no explanations or markdown headings.',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '增强画面细节与潜台词张力，句式长短交错，避免套路化成语堆砌。',
      en: 'Sharpen sensory specificity and subtext with varied sentence cadence; avoid generic clichés.',
    },
  },
  {
    key: 'style-extract',
    label: '参考书文风脱敏提取',
    stageBadge: '拆书学习',
    summary: '从参考书五分位采样章节中抽象出可复用的叙事节奏、句式与感官技法，严格剥离原书一切专有名词与剧情。',
    skillStage: 'planning',
    requiredContexts: [
      '参考书五分位抽样正文片段',
      '零模型专名防泄漏检查规则',
    ],
    builtinRole: {
      zh: '你是文学文体分析顾问，只提炼可迁移的写作技法与节奏特征，严格执行零专名脱敏。',
      en: 'You are a literary craft analyst extracting transferable prose style patterns while strictly stripping all source proper nouns.',
    },
    immutableContract: {
      zh: [
        '【硬性脱敏边界（不可覆盖）】',
        '1. 绝对去专名：严禁在结果中出现原书的任何角色名、地名、势力名、功法/器物专名、书名或具体剧情事件。',
        '2. 仅提技法：聚焦叙事视角、句长节奏、动作/环境描写密度、对话留白与悬念推进手法。',
      ].join('\n'),
      en: [
        '[Immutable Style-Extraction Contract]',
        '1. Zero Proper Nouns: Never include character names, locations, factions, unique artifacts, book titles, or plot events from the source text.',
        '2. Craft Only: Summarize POV distance, sentence cadence, sensory density, dialogue restraint, and tension pacing.',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '按「叙事视角与距离」「句式与节奏」「环境与感官」「对话质感」「可直接套用的写作守则（3-5条）」输出简洁条目，便于一键写入作品文风要求。',
      en: 'Structure the summary into POV distance, sentence cadence, imagery density, dialogue texture, and 3-5 actionable craft rules.',
    },
  },
  {
    key: 'assistant',
    label: 'AI 写作助手（对话与工作台动作）',
    stageBadge: '全局助手',
    summary: '右上角对话栏助手，结合当前作品状态与所处模块提供构思建议，并在明确请求时输出可撤销的工作台动作。',
    requiredContexts: [
      '书房作品列表与当前打开作品完整摘要',
      '知识库创作资料道（支持问答与入库）',
      '当前所处创作阶段与活跃章节状态',
      '工作台可执行动作白名单与定稿只读保护',
    ],
    builtinRole: {
      zh: '你是「砚台」工作台内置的 AI 写作助手，负责围绕作者当前作品答疑、推演剧情，并在作者明确要求时通过工作台动作落盘。',
      en: 'You are the built-in Inkwell Studio AI writing assistant, helping brainstorm around the active book and executing approved workbench actions.',
    },
    immutableContract: {
      zh: [
        '【硬性助手边界（不可覆盖）】',
        '1. 作品绑定：回答必须基于当前打开的作品事实，不得混淆其他作品或臆造未存在的章节/角色。',
        '2. 安全落盘：仅当作者明确要求创建/修改设定或触发起草审稿时，才输出 ```inkwell-action``` JSON 动作块；严禁直接覆盖已定稿章节。',
      ].join('\n'),
      en: [
        '[Immutable Assistant Contract]',
        '1. Active-Book Grounding: Ground advice in the active book\'s real state; never fabricate nonexistent chapters or cast.',
        '2. Safe Action Protocol: Emit an ```inkwell-action``` JSON block only when the author explicitly asks to modify workspace data or launch a workflow; never overwrite finalized chapters.',
      ].join('\n'),
    },
    defaultGuidance: {
      zh: '回答简洁、直接、可落地，优先给出 2-3 个有冲突张力的具体方案，而非泛泛写作大道理。',
      en: 'Keep replies concise and actionable, offering 2-3 concrete dramatic options rather than generic writing platitudes.',
    },
  },
];

export const PROMPT_MODULE_SPEC_MAP: Record<PromptModuleKey, PromptModuleSpec> = Object.fromEntries(
  PROMPT_MODULE_SPECS.map((s) => [s.key, s]),
) as Record<PromptModuleKey, PromptModuleSpec>;

export function promptTemplateKey(moduleKey: PromptModuleKey, writingLanguage: WritingLang): string {
  return `${moduleKey}:${writingLanguage}`;
}

/**
 * 清理可选上下文段中空标题或纯空值行，避免把空标签发给模型导致幻觉。
 */
export function pruneEmptyPromptSections(raw: string): string {
  const blocks = raw
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  const kept: string[] = [];
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => !/^[-•]\s*[^：:]+[：:]\s*$/.test(l.trim()));

    if (lines.length === 0) continue;
    // 若仅剩标题行（如 【xxx】 或 [xxx]）而无正文行，整体裁掉
    if (lines.length === 1 && /^(【[^】]+】|\[[^\]]+\]|#{1,4}\s+.+)$/.test(lines[0].trim())) {
      continue;
    }
    kept.push(lines.join('\n'));
  }
  return kept.join('\n\n');
}

/**
 * 三层优先级解析提示词模板：当前作品覆盖 > 全局覆盖 > 内置默认。
 * 无论用户如何编辑，不可变系统约束（immutableContract）始终保留在最终 system prompt 中。
 */
export function resolvePromptTemplate(
  moduleKey: PromptModuleKey,
  writingLanguage: WritingLang,
  globalMap?: PromptTemplateMap,
  bookMap?: PromptTemplateMap,
): ResolvedPromptTemplate {
  const spec = PROMPT_MODULE_SPEC_MAP[moduleKey];
  const lang: WritingLang = writingLanguage === 'en' ? 'en' : 'zh';
  const mapKey = promptTemplateKey(moduleKey, lang);

  const bookOv: PromptTemplateOverride | undefined = bookMap?.[mapKey];
  const globalOv: PromptTemplateOverride | undefined = globalMap?.[mapKey];

  const hasOverrideContent = (ov?: PromptTemplateOverride) =>
    Boolean(ov && (ov.customGuidance.trim() || (ov.roleTone ?? '').trim()));

  let source: 'book' | 'global' | 'builtin' = 'builtin';
  let chosen: PromptTemplateOverride | undefined;
  if (hasOverrideContent(bookOv)) {
    source = 'book';
    chosen = bookOv;
  } else if (hasOverrideContent(globalOv)) {
    source = 'global';
    chosen = globalOv;
  }

  const roleTone = chosen?.roleTone?.trim() ?? '';
  const customGuidance = chosen?.customGuidance?.trim() || spec.defaultGuidance[lang];
  const immutableContract = spec.immutableContract[lang];

  const parts = [
    spec.builtinRole[lang],
    roleTone
      ? lang === 'en'
        ? `[Custom Role Emphasis]\n${roleTone}`
        : `【补充角色侧重】\n${roleTone}`
      : '',
    immutableContract,
    customGuidance
      ? lang === 'en'
        ? `[Module Creative Guidance]\n${customGuidance}`
        : `【本模块创作指导】\n${customGuidance}`
      : '',
  ].filter(Boolean);

  return {
    moduleKey,
    writingLanguage: lang,
    source,
    roleTone,
    customGuidance,
    immutableContract,
    requiredContexts: spec.requiredContexts,
    effectiveSystemPrompt: parts.join('\n\n'),
    updatedAt: chosen?.updatedAt,
  };
}

/**
 * 按阶段提取已启用写作规则的完整内容（不再只传标题！），供 Rust / 前端工作流注入。
 */
export function formatActiveSkillsForStage(
  skills: WritingSkill[],
  stage: SkillStage,
): string[] {
  return skills
    .filter((sk) => sk.enabled && sk.stages.includes(stage))
    .map((sk) => {
      const body = sk.content.trim();
      const desc = sk.description.trim();
      if (body) return `【${sk.name}】\n${body}`;
      if (desc) return `【${sk.name}】${desc}`;
      return `【${sk.name}】`;
    });
}

function summarizeCharacter(c: CharacterProfile, chapterNumber?: number, isEn = false): string {
  const status = !c.alive
    ? isEn
      ? `DEAD${c.deathChapter ? ` (Ch ${c.deathChapter})` : ''}${c.deathReason ? `: ${c.deathReason}` : ''}`
      : `已死亡${c.deathChapter ? `（第${c.deathChapter}章）` : ''}${c.deathReason ? `：${c.deathReason}` : ''}`
    : isEn
      ? 'Alive'
      : '存活';

  const relevantTimeline = chapterNumber
    ? c.timeline
        .filter((t) => t.effectiveChapter <= chapterNumber)
        .sort((a, b) => b.effectiveChapter - a.effectiveChapter)[0]
    : c.timeline[c.timeline.length - 1];

  const bits: string[] = [
    `${c.name}（${c.role}${c.aliases.length ? `，别名：${c.aliases.join('/')}` : ''}）[${status}]`,
  ];
  if (c.summary.trim()) bits.push(c.summary.trim());
  if (c.traits.trim()) bits.push(`${isEn ? 'Traits' : '特质'}：${c.traits.trim()}`);
  if (relevantTimeline) {
    const loc = relevantTimeline.location.trim();
    const phy = relevantTimeline.physicalState.trim();
    const men = relevantTimeline.mentalState.trim();
    const stateDesc = [loc && `地点:${loc}`, phy && `身体:${phy}`, men && `心理:${men}`]
      .filter(Boolean)
      .join(' / ');
    if (stateDesc) {
      bits.push(`Ch${relevantTimeline.effectiveChapter}状态：${stateDesc}`);
    }
  }
  return `- ${bits.join('｜')}`;
}

function formatBlueprintSummary(bp: ChapterBlueprint | undefined, isEn: boolean): string {
  if (!bp) return '';
  const lines = [
    isEn ? `[Chapter ${bp.chapterNumber} Blueprint]` : `【第 ${bp.chapterNumber} 章蓝图】`,
    `- ${isEn ? 'Title' : '章名'}：${bp.title || ''}`,
    `- ${isEn ? 'Goal' : '本章目标'}：${bp.goal || ''}`,
    `- ${isEn ? 'Conflict' : '核心冲突'}：${bp.conflict || ''}`,
    `- ${isEn ? 'Turning Point' : '转折点'}：${bp.turningPoint || ''}`,
    `- ${isEn ? 'Hook' : '章末钩子'}：${bp.hook || ''}`,
    `- ${isEn ? 'Start State' : '起始状态'}：${bp.startState || ''}`,
    `- ${isEn ? 'End State' : '结束状态'}：${bp.endState || ''}`,
    `- ${isEn ? 'Must Avoid' : '本章禁区'}：${bp.mustAvoid || ''}`,
    `- ${isEn ? 'Notes' : '作者备注'}：${bp.notes || ''}`,
  ];
  return lines.join('\n');
}

/**
 * 为非起草模块（review / patch-revision / blueprint-check / selection）构建精炼且受防剧透守卫约束的作品上下文包。
 * 确保任何 AI 模块都严格围绕当前作品信息工作，而不是脱离作品盲写。
 */
export function buildModuleBookContext(
  book: BookProject,
  moduleKey: Exclude<PromptModuleKey, 'draft' | 'style-extract' | 'assistant'>,
  chapterNumber?: number,
): string {
  const isEn = book.setup.writingLanguage === 'en';
  const bp = chapterNumber
    ? book.blueprints.find((b) => b.chapterNumber === chapterNumber)
    : undefined;

  const sections: string[] = [];

  // 1. 作品核心档案（所有模块必带）
  const profileLines = [
    isEn ? '[Book Profile]' : '【当前作品档案】',
    `- ${isEn ? 'Title' : '书名'}：${book.title}${book.subtitle ? ` — ${book.subtitle}` : ''}`,
    `- ${isEn ? 'Genre' : '题材'}：${book.setup.genre}`,
    `- ${isEn ? 'Audience' : '目标读者'}：${book.setup.audience}`,
    `- ${isEn ? 'Logline' : '一句话梗概'}：${book.setup.logline}`,
    `- ${isEn ? 'Style Notes' : '文风与叙事要求'}：${book.setup.styleNotes}`,
  ];
  if (moduleKey === 'review' || moduleKey === 'blueprint-check') {
    if (book.architecture.premise.trim()) {
      profileLines.push(`- ${isEn ? 'Premise' : '故事前提'}：${book.architecture.premise.trim()}`);
    }
    if (book.architecture.worldview.trim()) {
      profileLines.push(
        `- ${isEn ? 'Worldview' : '世界观要点'}：${book.architecture.worldview.trim().slice(0, 600)}`,
      );
    }
  }
  sections.push(profileLines.join('\n'));

  // 2. 本章蓝图（审稿 / 选区 / 修稿带本章，避免脱离本章主线）
  if (bp && (moduleKey === 'review' || moduleKey === 'selection' || moduleKey === 'patch-revision')) {
    sections.push(formatBlueprintSummary(bp, isEn));
  }

  // 3. 角色与生死状态（按出场优先筛选，最多 12 位）
  if (book.characters.length > 0 && moduleKey !== 'recheck') {
    const featuredIds = new Set<string>([
      ...(bp?.povCharacterId ? [bp.povCharacterId] : []),
      ...(bp?.characterIds ?? []),
    ]);
    const sorted = [...book.characters].sort((a, b) => {
      const aFeat = featuredIds.has(a.id) ? 0 : 1;
      const bFeat = featuredIds.has(b.id) ? 0 : 1;
      return aFeat - bFeat;
    });
    const picked = sorted.slice(0, 12);
    const charHeader = isEn ? '[Cast & Continuity States]' : '【角色档案与当前状态】';
    sections.push(
      [charHeader, ...picked.map((c) => summarizeCharacter(c, chapterNumber, isEn))].join('\n'),
    );
  }

  // 4. 视角秘密守卫（审稿必带受保护秘密以便查出视角越界！）
  if (moduleKey === 'review' && chapterNumber && book.storySecrets.length > 0) {
    const { knownFacts, protectedSecrets } = partitionStorySecretsForChapter(
      book.storySecrets,
      chapterNumber,
      bp?.povCharacterId,
    );
    const povName = bp?.povCharacterId
      ? book.characters.find((c) => c.id === bp.povCharacterId)?.name ?? bp.povCharacterId
      : isEn
        ? 'Unspecified POV'
        : '未指定 POV';

    const secretLines = [
      isEn
        ? `[Epistemic Secret Boundaries (POV: ${povName})]`
        : `【视角秘密守卫（本章 POV：${povName}）】`,
    ];
    for (const s of knownFacts) {
      secretLines.push(
        `- ${isEn ? '[POV Knows]' : '[POV 已知]'} ${s.title}：${s.fact}`,
      );
    }
    for (const s of protectedSecrets) {
      secretLines.push(
        `- ${isEn ? '[PROTECTED - POV MUST NOT KNOW]' : '[严禁泄露 - POV 不知情]'} ${s.title}：${s.fact}`,
      );
    }
    sections.push(secretLines.join('\n'));
  }

  // 5. 知识库创作资料道（硬排除 reference 拆书参考与未来定稿章节！）
  const authorMaterialDocs = book.knowledge.filter(
    (d) => d.materialRole === 'author-material' && d.content.trim().length > 0,
  );
  if (authorMaterialDocs.length > 0 && moduleKey !== 'recheck') {
    const querySeed = `${book.title} ${bp?.title ?? ''} ${bp?.goal ?? ''} ${bp?.conflict ?? ''} ${bp?.notes ?? ''}`
      .toLowerCase();
    const scoredChunks: Array<{ docTitle: string; snippet: string; score: number }> = [];
    for (const doc of authorMaterialDocs) {
      const chunks = doc.chunks.length > 0 ? doc.chunks : [doc.content.trim()];
      for (const ch of chunks) {
        const clean = ch.trim();
        if (!clean) continue;
        let score = 1;
        const lower = clean.toLowerCase();
        for (const token of querySeed.split(/[\s,，。；;、：:]+/).filter((t) => t.length >= 2)) {
          if (lower.includes(token)) score += 3;
        }
        scoredChunks.push({ docTitle: doc.title, snippet: clean.slice(0, 360), score });
      }
    }
    scoredChunks.sort((a, b) => b.score - a.score);
    const pickedChunks = scoredChunks.slice(0, moduleKey === 'review' ? 8 : 5);
    if (pickedChunks.length > 0) {
      const kbHeader = isEn
        ? '[Author Knowledge Materials (Canon Reference — Do Not Contradict)]'
        : '【知识库创作资料道（权威参考，不得与设定矛盾）】';
      sections.push(
        [
          kbHeader,
          ...pickedChunks.map((item) => `- 【${item.docTitle}】${item.snippet}`),
        ].join('\n'),
      );
    }
  }

  return pruneEmptyPromptSections(sections.join('\n\n'));
}
