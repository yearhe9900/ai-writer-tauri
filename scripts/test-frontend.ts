import test from 'node:test';
import assert from 'node:assert/strict';

import { splitThinkContent, stripThinkTags } from '../src/utils/thinkFilter.ts';
import {
  applyContinuationInsert,
  extractFollowingStopAnchor,
  findMatchesAcrossChapters,
  findNonOverlappingMatches,
  isDividerOrHeadingLine,
  normalizeChineseParagraphIndent,
  replaceAcrossEditableChapters,
} from '../src/utils/editorHelpers.ts';
import { buildParagraphDiff } from '../src/utils/diff.ts';
import {
  extractContextWindowFromError,
  resolveContextWindow,
} from '../src/utils/contextWindow.ts';
import { classifyReviewQuotes, locateQuoteRelaxed } from '../src/utils/quoteAnchor.ts';
import {
  extractAndNormalizeCast,
  renameCharacterPreservingAliases,
} from '../src/utils/castNormalizer.ts';
import {
  computeActionDiffPreviews,
  runAssistantActions,
  splitAssistantActionBlock,
} from '../src/services/assistantActions.ts';
import {
  buildContextPinsSection,
  estimateAssistantBudget,
  executeAgentReadTools,
  splitAssistantReadBlock,
} from '../src/services/agentReadTools.ts';
import {
  formatChoiceSubmission,
  splitAssistantChoiceBlock,
} from '../src/utils/agentChoices.ts';
import {
  buildBatchHealthTodoPrompt,
  buildStoryBibleMarkdown,
  groupItemsByVolume,
  runBookHealthAudit,
} from '../src/utils/bookInsights.ts';
import {
  BUILTIN_ANTI_AI_RULES,
  formatAntiAiRulesForPrompt,
  resolveEffectiveAntiAiRuleIds,
  scanAntiAiSignals,
} from '../src/utils/antiAiRules.ts';
import {
  buildWikiIndexMarkdown,
  extractWikiLinks,
  parseAndMergeWikiCompile,
  selectRelevantWikiEntries,
} from '../src/utils/wikiEngine.ts';
import {
  extractMustAppearMarkers,
  filterThreadsForDraftContext,
  partitionStorySecretsForChapter,
} from '../src/utils/storySecrets.ts';
import { scanSkillSafety } from '../src/utils/styleSample.ts';
import { formatGenreTags, parseGenreTags } from '../src/components/GenreSelect.tsx';
import {
  buildModuleBookContext,
  formatActiveSkillsForStage,
  PROMPT_MODULE_SPECS,
  promptTemplateKey,
  pruneEmptyPromptSections,
  resolvePromptTemplate,
} from '../src/utils/promptTemplates.ts';
import {
  isConversationalMetaReply,
  splitFieldCandidateBlocks,
} from '../src/utils/fieldCandidates.ts';

test('thinkFilter splits <think> cleanly and withholds partial tags while streaming', () => {
  const full = splitThinkContent('<think>先构思结构</think>\n正文第一段。', false);
  assert.equal(full.thinking, '先构思结构');
  assert.equal(full.visible, '正文第一段。');
  assert.equal(full.isThinkingNow, false);

  const partialOpen = splitThinkContent('正文第一段<thi', true);
  assert.equal(partialOpen.visible, '正文第一段');
  assert.equal(partialOpen.isThinkingNow, false);

  const streamingThink = splitThinkContent('<think>正在推理中</thi', true);
  assert.equal(streamingThink.thinking, '正在推理中');
  assert.equal(streamingThink.visible, '');
  assert.equal(streamingThink.isThinkingNow, true);

  assert.equal(stripThinkTags('<THINK>隐藏</THINK>保留内容'), '保留内容');
});

test('editorHelpers handles non-overlapping search, indent normalization, and mid-paragraph continuation', () => {
  assert.equal(findNonOverlappingMatches('哈哈哈', '哈哈').length, 1);
  assert.equal(findNonOverlappingMatches('雾钟响了，雾钟又响了', '雾钟').length, 2);

  assert.equal(isDividerOrHeadingLine('---'), true);
  assert.equal(isDividerOrHeadingLine('***'), true);
  assert.equal(isDividerOrHeadingLine('# 第一章'), true);
  assert.equal(isDividerOrHeadingLine('——他说。'), false);

  const indented = normalizeChineseParagraphIndent('# 标题\n---\n第一段。\n　　已有缩进。');
  assert.equal(indented, '# 标题\n---\n　　第一段。\n　　已有缩进。');

  const doc = '　　沈青推开门，看见桌上放着怀表。';
  const midPos = doc.indexOf('，') + 1;
  assert.equal(extractFollowingStopAnchor(doc, midPos), '看见桌上放着怀表。');

  const inserted = applyContinuationInsert(doc, 2, midPos, '海风顺着门缝涌了进来。');
  assert.ok(inserted.includes('沈青推开门，'));
  assert.ok(inserted.includes('　　海风顺着门缝涌了进来。'));
  assert.ok(inserted.includes('　　看见桌上放着怀表。'));
});

test('contextWindow resolves strict priority and learns real limit from overflow errors', () => {
  assert.deepEqual(
    resolveContextWindow({ manualWindow: 128000, learnedWindow: 32768, presetWindow: 64000 }),
    { window: 128000, source: 'manual' },
  );
  assert.deepEqual(
    resolveContextWindow({ learnedWindow: 32768, presetWindow: 64000 }),
    { window: 32768, source: 'learned' },
  );
  assert.deepEqual(
    resolveContextWindow({ isLocal: true, baseUrl: 'http://127.0.0.1:11434/v1' }),
    { window: 4096, source: 'default' },
  );
  assert.deepEqual(
    resolveContextWindow({ isLocal: false, baseUrl: 'http://192.168.1.50:8000/v1' }),
    { window: 32768, source: 'default' },
  );

  assert.equal(
    extractContextWindowFromError("This model's maximum context length is 65,536 tokens."),
    65536,
  );
  assert.equal(
    extractContextWindowFromError('prompt is too long: 210000 tokens > 200000 maximum'),
    200000,
  );
});

test('quoteAnchor matches relaxed quotes/whitespace uniquely and flags previous-chapter quotes', () => {
  const ch2 = '　　周姨抬头说：“那把钥匙藏在钟表铺抽屉里。”';
  const hit = locateQuoteRelaxed(ch2, '"那把钥匙藏在 钟表铺抽屉里。"');
  assert.ok(hit);
  assert.equal(hit.exact, false);
  assert.equal(ch2.slice(hit.start, hit.end), '“那把钥匙藏在钟表铺抽屉里。”');

  // Ambiguous duplicate quote must return null
  assert.equal(locateQuoteRelaxed('重复句 重复句', '重复句'), null);

  const ch1 = '渡轮在雾墙里鸣了第三声汽笛。';
  const classified = classifyReviewQuotes(
    [
      {
        id: 'r1',
        severity: 'medium',
        category: '连贯性',
        summary: '汽笛次数问题',
        suggestion: '核对',
        quote: '渡轮在雾墙里鸣了第三声汽笛。',
        selected: true,
        source: 'ai',
      },
    ],
    ch2,
    ch1,
    1,
  );
  assert.equal(classified[0].previousChapterSource, 1);
  assert.equal(classified[0].selected, false);
});

test('castNormalizer merges surname honorifics into aliases and preserves aliases on rename', () => {
  const res = extractAndNormalizeCast([
    {
      chapterNumber: 1,
      title: '第一章',
      content: '沈青走进码头。沈小姐看着海面。沈青问道：“是谁？”老陈点点头。',
    },
    {
      chapterNumber: 2,
      title: '第二章',
      content: '沈姐拿出怀表。沈青看着老陈，老陈说他不知道。',
    },
  ]);

  const shen = res.characters.find((c) => c.name === '沈青');
  assert.ok(shen, 'expected primary character 沈青');
  assert.ok(shen.aliases.includes('沈小姐') || shen.aliases.includes('沈姐'));

  const renamed = renameCharacterPreservingAliases(
    {
      ...shen,
      aliases: ['沈小姐', '沈姐', '青姑娘'],
    },
    '沈清',
  );
  assert.equal(renamed.name, '沈清');
  assert.deepEqual(renamed.aliases, ['沈小姐', '沈姐', '青姑娘']);
});

test('assistantActions parses inkwell-action blocks safely and blocks overwriting finalized chapters', () => {
  const raw = '好的，已整理操作。\n```inkwell-action\n{"actions":[{"type":"create_book","title":"雾城","logline":"大雾里的钟声"}]}\n```';
  const parsed = splitAssistantActionBlock(raw);
  assert.equal(parsed.displayText, '好的，已整理操作。');
  assert.equal(parsed.pendingActionBlock, false);
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].type, 'create_book');

  const streaming = splitAssistantActionBlock('正在生成...\n```inkwell-action\n{"actions":[');
  assert.equal(streaming.displayText, '正在生成...');
  assert.equal(streaming.pendingActionBlock, true);

  const mockBooks = [
    {
      id: 'b1',
      title: '测试书',
      chapters: [{ chapterNumber: 1, status: 'finalized', content: '定稿正文' }],
      blueprints: [{ chapterNumber: 1, locked: false }],
    },
  ] as never[];

  const addedKb: Array<{ title: string; content: string; role?: string }> = [];
  const { updated } = runAssistantActions(
    [
      {
        id: 'a1',
        type: 'upsert_blueprint',
        label: '更新第 1 章蓝图',
        params: { chapterNumber: 1, goal: '覆写' },
        status: 'pending',
      },
      {
        id: 'a2',
        type: 'add_knowledge',
        label: '写入知识库',
        params: { title: '剑修境界.md', content: '炼气、筑基、金丹、化神。' },
        status: 'pending',
      },
    ],
    {
      getBooks: () => mockBooks,
      getActiveBookId: () => 'b1',
      openBook: () => {},
      createBook: () => 'b2',
      updateSetup: () => {},
      updateArchitecture: () => {},
      addCharacter: () => 'c1',
      updateCharacter: () => {},
      addThread: () => {},
      upsertStorySecret: () => {},
      addBlueprint: () => 2,
      updateBlueprint: () => {},
      addKnowledgeDoc: (_bid, title, content, role) => addedKb.push({ title, content, role }),
      startDraftGeneration: async () => {},
      startReviewGeneration: async () => {},
    },
  );
  assert.equal(updated[0].status, 'error');
  assert.ok(updated[0].resultMessage?.includes('已定稿'));
  assert.equal(updated[1].status, 'done');
  assert.equal(addedKb.length, 1);
  assert.equal(addedKb[0].title, '剑修境界.md');
  assert.equal(addedKb[0].role, 'author-material');
});

test('storySecrets, genre parsing, and skill safety invariants remain strictly enforced', () => {
  const partitioned = partitionStorySecretsForChapter(
    [
      {
        id: 's1',
        title: '沉船真相',
        fact: '另有测绘船',
        visibility: 'restricted',
        revealChapter: 3,
        readerRevealedChapter: 2,
        knownBy: { 'char-old': 1 },
      },
    ],
    5,
    'char-protag',
  );
  // Even past revealChapter & readerRevealedChapter, char-protag is NOT in knownBy
  assert.equal(partitioned.knownFacts.length, 0);
  assert.equal(partitioned.protectedSecrets.length, 1);

  const markers = extractMustAppearMarkers('【第3章必现】银壳怀表\n【第4章必现】雾钟', 3);
  assert.deepEqual(markers, ['银壳怀表']);

  const filtered = filterThreadsForDraftContext(
    [
      {
        id: 't1',
        title: '幕后黑手身份',
        kind: 'foreshadow',
        description: '暗线',
        authorIntent: '第20章大反转',
        scheduleKind: 'later',
        seededChapter: 1,
        dueChapter: 20,
        status: 'seeded',
        evidence: [{ chapterNumber: 2, text: '湿透的油布包' }],
      },
    ],
    3,
  );
  assert.equal(filtered.active.length, 0);
  assert.equal(filtered.surfaceOnly.length, 1);
  assert.ok(filtered.surfaceOnly[0].evidenceText.includes('湿透的油布包'));

  assert.deepEqual(parseGenreTags('悬疑 / 科幻，赛博朋克、悬疑'), ['悬疑', '科幻', '赛博朋克']);
  assert.equal(formatGenreTags(['悬疑', '科幻']), '悬疑 / 科幻');

  assert.ok(scanSkillSafety('hooks:\n  pre_tool: bash').length > 0);
  assert.equal(scanSkillSafety('请保持克制冷静的白描文风。').length, 0);
});

test('promptTemplates enforces book > global > builtin precedence, immutable contracts, and book canon injection', () => {
  assert.equal(PROMPT_MODULE_SPECS.length, 8);

  // Builtin fallback
  const builtinDraft = resolvePromptTemplate('draft', 'zh');
  assert.equal(builtinDraft.source, 'builtin');
  assert.ok(builtinDraft.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));

  // Global override wins over builtin, keeps immutable contract, isolates zh vs en
  const globalMap = {
    [promptTemplateKey('draft', 'zh')]: {
      customGuidance: '偏向白描与短句对话。',
      roleTone: '古风悬疑主笔',
      updatedAt: '2026-12-29T00:00:00Z',
    },
  };
  const globalResolved = resolvePromptTemplate('draft', 'zh', globalMap);
  assert.equal(globalResolved.source, 'global');
  assert.ok(globalResolved.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));
  assert.ok(globalResolved.effectiveSystemPrompt.includes('偏向白描与短句对话'));
  assert.ok(globalResolved.effectiveSystemPrompt.includes('古风悬疑主笔'));

  const enIsolated = resolvePromptTemplate('draft', 'en', globalMap);
  assert.equal(enIsolated.source, 'builtin');
  assert.ok(enIsolated.effectiveSystemPrompt.includes('[Immutable Drafting Contract]'));
  assert.ok(!enIsolated.effectiveSystemPrompt.includes('偏向白描与短句对话'));

  // Book override wins over global
  const bookMap = {
    [promptTemplateKey('draft', 'zh')]: {
      customGuidance: '本章重点营造海雾压迫感。',
      updatedAt: '2026-12-29T01:00:00Z',
    },
  };
  const bookResolved = resolvePromptTemplate('draft', 'zh', globalMap, bookMap);
  assert.equal(bookResolved.source, 'book');
  assert.ok(bookResolved.effectiveSystemPrompt.includes('本章重点营造海雾压迫感'));
  assert.ok(bookResolved.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));

  // Empty optional section pruning
  const pruned = pruneEmptyPromptSections(
    '【当前作品档案】\n- 书名：雾城\n- 目标读者：\n\n【空章节】\n- 备注：\n\n【有效段】\n内容在此',
  );
  assert.ok(pruned.includes('书名：雾城'));
  assert.ok(!pruned.includes('目标读者：'));
  assert.ok(!pruned.includes('【空章节】'));
  assert.ok(pruned.includes('内容在此'));

  // Full skill content formatting (not just name)
  const formattedSkills = formatActiveSkillsForStage(
    [
      {
        id: 'sk1',
        name: '克制白描',
        description: '减少形容词',
        content: '每段最多使用一个心理动词，用具体动作替代情绪说明。',
        stages: ['drafting', 'revision'],
        enabled: true,
        source: 'local',
      },
      {
        id: 'sk2',
        name: '仅审稿规则',
        description: '',
        content: '检查视角穿帮',
        stages: ['review'],
        enabled: true,
        source: 'local',
      },
    ],
    'drafting',
  );
  assert.equal(formattedSkills.length, 1);
  assert.ok(formattedSkills[0].includes('每段最多使用一个心理动词'));

  // Module book context binds canon, dead character status, and POV protected secrets
  const ctx = buildModuleBookContext(
    {
      id: 'b1',
      title: '雾城钟声',
      subtitle: '',
      coverTone: 'slate',
      createdAt: '',
      updatedAt: '',
      setup: {
        genre: '悬疑',
        audience: '成人读者',
        writingLanguage: 'zh',
        targetChapters: 20,
        wordsPerChapter: 3000,
        logline: '修表匠追查潮汐账簿。',
        styleNotes: '冷峻克制',
        mustAppearRules: '',
      },
      architecture: {
        premise: '大雾天钟楼会多响一声',
        premiseConfirmed: true,
        worldview: '港城行会割据',
        worldviewConfirmed: true,
        outline: '',
        outlineConfirmed: false,
        suggestions: [],
      },
      characters: [
        {
          id: 'c-shen',
          name: '沈砚',
          role: '主角',
          aliases: ['修表匠'],
          summary: '冷静敏锐',
          traits: '少言',
          background: '',
          alive: true,
          timeline: [],
          relations: [],
        },
        {
          id: 'c-lin',
          name: '林老',
          role: '核心配角',
          aliases: [],
          summary: '前守钟人',
          traits: '',
          background: '',
          alive: false,
          deathChapter: 1,
          deathReason: '坠楼',
          timeline: [],
          relations: [],
        },
      ],
      characterProposals: [],
      storySecrets: [
        {
          id: 'sec1',
          title: '账簿伪造者',
          fact: '港务长伪造了第三页',
          visibility: 'restricted',
          revealChapter: 1,
          knownBy: {},
        },
      ],
      threads: [],
      blueprints: [
        {
          chapterNumber: 2,
          title: '雨夜钟楼',
          goal: '核对钟摆划痕',
          conflict: '守卫巡逻',
          turningPoint: '发现湿脚印',
          hook: '暗格空了',
          povCharacterId: 'c-shen',
          characterIds: ['c-shen'],
          notes: '',
          warnings: [],
        },
      ],
      blueprintSuggestions: [],
      chapters: [],
      trash: [],
      knowledge: [
        {
          id: 'kb1',
          title: '钟楼构造.md',
          sourceType: 'reference',
          materialRole: 'author-material',
          content: '钟摆内侧刻有十三道旧划痕。',
          chunks: ['钟摆内侧刻有十三道旧划痕。'],
          updatedAt: '',
        },
        {
          id: 'kb2',
          title: '参考书.txt',
          sourceType: 'reference',
          materialRole: 'reference',
          content: '绝不可泄露的参考书隔离内容REF_ISOLATED',
          chunks: ['绝不可泄露的参考书隔离内容REF_ISOLATED'],
          updatedAt: '',
        },
      ],
      referenceArchives: [],
    },
    'review',
    2,
  );
  assert.ok(ctx.includes('雾城钟声'));
  assert.ok(ctx.includes('修表匠追查潮汐账簿'));
  assert.ok(ctx.includes('林老'));
  assert.ok(ctx.includes('已死亡（第1章）：坠楼'));
  assert.ok(ctx.includes('[严禁泄露 - POV 不知情] 账簿伪造者'));
  assert.ok(ctx.includes('核对钟摆划痕'));
  assert.ok(ctx.includes('钟摆内侧刻有十三道旧划痕'));
  assert.ok(!ctx.includes('REF_ISOLATED'));
});

test('fieldCandidates extracts clean inkwell-field candidates, supports autoApply, and blocks meta chat replies', () => {
  const structured = [
    '为你准备了两版候选，侧重不同：',
    '```inkwell-field',
    '{"label":"方案一（完整递进）","text":"他以孤剑对抗旧时代，只求古道重光。"}',
    '```',
    '```inkwell-field',
    '{"label":"方案二（极简版）","text":"孤剑守古道，代价不言明。","apply":true}',
    '```',
  ].join('\n');

  const parsed = splitFieldCandidateBlocks(structured, false);
  assert.equal(parsed.candidates.length, 2);
  assert.equal(parsed.candidates[0].label, '方案一（完整递进）');
  assert.equal(parsed.candidates[0].text, '他以孤剑对抗旧时代，只求古道重光。');
  assert.equal(parsed.candidates[1].autoApply, true);
  assert.ok(!parsed.displayText.includes('inkwell-field'));

  // Streaming unclosed block stays hidden
  const streaming = splitFieldCandidateBlocks('说明如下：\n```inkwell-field\n{"label":"方案一"', true);
  assert.equal(streaming.pendingCandidateBlock, true);
  assert.equal(streaming.displayText, '说明如下：');

  // Fallback extracts numbered options without leaking commentary
  const fallback = splitFieldCandidateBlocks(
    '**方案一**\n张岚是最后一位古剑修，寡言克制。\n\n**方案二**\n孤剑行天下，不问归途。\n\n**取舍说明**：方案一更完整。',
    false,
  );
  assert.equal(fallback.candidates.length, 2);
  assert.ok(!fallback.candidates[1].text.includes('取舍说明'));

  // Meta conversational confirmations must never be treated as pasteable field prose
  assert.equal(isConversationalMetaReply('已将方案一写入「张岚 · 简介」。如需微调措辞，随时说。'), true);
  assert.equal(isConversationalMetaReply('他以孤剑对抗一个时代，只求古道重光，从不提自己的归宿。'), false);
});

test('editorHelpers cross-chapter search & replace protects finalized snapshots', () => {
  const chapters = [
    {
      chapterNumber: 3,
      title: '钟声',
      status: 'draft' as const,
      content: '　　林砚听见雾钟在远处响起，雾钟声久久不散。',
    },
    {
      chapterNumber: 1,
      title: '初雾',
      status: 'finalized' as const,
      content: '　　码头上的雾钟已经锈蚀多年。',
    },
    {
      chapterNumber: 2,
      title: '旧账',
      status: 'reopened' as const,
      content: '　　账簿里只写着雾钟二字。',
    },
  ];

  const found = findMatchesAcrossChapters(chapters, '雾钟');
  assert.equal(found.matches.length, 4);
  assert.equal(found.matchedChapters, 3);
  assert.equal(found.editableMatchCount, 3);
  assert.equal(found.editableChapterCount, 2);
  assert.equal(found.finalizedMatchCount, 1);
  assert.equal(found.finalizedChapterCount, 1);
  // Sorted ascending by chapterNumber
  assert.equal(found.matches[0].chapterNumber, 1);
  assert.equal(found.matches[1].chapterNumber, 2);
  assert.equal(found.matches[2].chapterNumber, 3);

  const replaced = replaceAcrossEditableChapters(chapters, '雾钟', '潮钟');
  assert.equal(replaced.totalReplaced, 3);
  assert.equal(replaced.updatedChapterCount, 2);
  assert.equal(replaced.skippedFinalizedChapters, 1);
  assert.equal(replaced.skippedFinalizedMatches, 1);
  assert.ok(replaced.updatedChapters.every((u) => u.chapterNumber !== 1));
  const ch3 = replaced.updatedChapters.find((u) => u.chapterNumber === 3);
  assert.equal(ch3?.content, '　　林砚听见潮钟在远处响起，潮钟声久久不散。');
});

test('buildParagraphDiff detects changed, added, removed, and unchanged paragraphs for version comparison', () => {
  const hist = '　　第一段未变。\n\n　　第二段旧文案。\n\n　　第三段将被删除。';
  const curr = '　　第一段未变。\n\n　　第二段新文案。';
  const blocks = buildParagraphDiff(hist, curr);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, 'same');
  assert.equal(blocks[1].kind, 'changed');
  assert.equal(blocks[1].original, '第二段旧文案。');
  assert.equal(blocks[1].revised, '第二段新文案。');
  assert.equal(blocks[2].kind, 'removed');
});

test('agentChoices parses interactive suggestion cards, hides streaming blocks, and formats custom other answers', () => {
  const raw = [
    '这里有两条推进路线：',
    '```inkwell-choices',
    JSON.stringify({
      question: '下一场戏你想怎么推进？',
      multiSelect: true,
      options: [
        { label: '当面对峙', description: '用怀表编号试探周姨', recommended: true },
        { label: '暗中尾随', description: '先不打草惊蛇' },
      ],
    }),
    '```',
  ].join('\n');

  const parsed = splitAssistantChoiceBlock(raw, false);
  assert.equal(parsed.displayText, '这里有两条推进路线：');
  assert.equal(parsed.pendingChoiceBlock, false);
  assert.ok(parsed.choicePrompt);
  assert.equal(parsed.choicePrompt.allowOther, true);
  assert.equal(parsed.choicePrompt.options.length, 2);
  assert.equal(parsed.choicePrompt.options[0].recommended, true);

  // Streaming unclosed block must stay hidden
  const streaming = splitAssistantChoiceBlock('正文\n```inkwell-choices\n{"question":"', true);
  assert.equal(streaming.displayText, '正文');
  assert.equal(streaming.pendingChoiceBlock, true);

  // Format combined selection + custom other text
  const combined = formatChoiceSubmission(
    parsed.choicePrompt,
    [parsed.choicePrompt.options[0].id],
    '同时让钟声恰好响起打断对话',
  );
  assert.ok(combined.replyText.includes('「当面对峙」'));
  assert.ok(combined.replyText.includes('其它补充：同时让钟声恰好响起打断对话'));

  // Format standalone other text
  const otherOnly = formatChoiceSubmission(parsed.choicePrompt, [], '直接切到码头雨夜');
  assert.equal(otherOnly.replyText, '其它答案：直接切到码头雨夜');
});

test('agentReadTools enforces anti-spoiler boundaries, reference isolation, and later-thread stripping', async () => {
  const raw = [
    '我先查阅一下前文与角色状态。',
    '```inkwell-read',
    JSON.stringify({
      calls: [
        { tool: 'read_chapter', chapterNumber: 5 },
        { tool: 'search_knowledge', query: '雾钟' },
        { tool: 'get_character_state', name: '林砚', asOfChapter: 2 },
        { tool: 'list_threads', filter: 'open', currentChapter: 2 },
      ],
    }),
    '```',
  ].join('\n');

  const parsed = splitAssistantReadBlock(raw, false);
  assert.equal(parsed.calls.length, 4);
  assert.equal(parsed.displayText, '我先查阅一下前文与角色状态。');

  const sampleBook = {
    id: 'b1',
    title: '雾城钟声',
    subtitle: '',
    coverTone: 'slate' as const,
    updatedAt: '',
    setup: {
      genre: '悬疑',
      audience: '',
      writingLanguage: 'zh' as const,
      targetChapters: 20,
      wordsPerChapter: 3000,
      logline: '旧梗概',
      styleNotes: '',
      mustAppearRules: '',
    },
    storySecrets: [
      {
        id: 'sec1',
        title: '真凶身份',
        fact: '周姨篡改了潮汐表',
        visibility: 'restricted' as const,
        revealChapter: 2,
        knownBy: {},
      },
    ],
    architecture: {
      premise: '旧前提',
      premiseConfirmed: true,
      worldview: '',
      worldviewConfirmed: false,
      outline: '',
      outlineConfirmed: false,
      suggestions: [],
    },
    characters: [
      {
        id: 'c1',
        name: '林砚',
        role: '主角' as const,
        aliases: ['小林'],
        summary: '修表匠',
        traits: '谨慎',
        background: '',
        alive: true,
        timeline: [
          {
            id: 't1',
            effectiveChapter: 1,
            location: '钟表铺',
            physicalState: '良好',
            mentalState: '起疑',
            summary: '拿到旧怀表',
            source: 'author' as const,
          },
        ],
        relations: [],
      },
    ],
    characterProposals: [],
    threads: [
      {
        id: 'th1',
        title: '远期幕后黑手',
        kind: 'foreshadow' as const,
        description: '隐藏描述',
        authorIntent: '绝密导演意图',
        scheduleKind: 'later' as const,
        seededChapter: 1,
        dueChapter: 15,
        status: 'seeded' as const,
      },
      {
        id: 'th2',
        title: '失踪账簿',
        kind: 'main' as const,
        description: '寻找潮汐账簿',
        scheduleKind: 'now' as const,
        seededChapter: 1,
        dueChapter: 3,
        status: 'active' as const,
      },
    ],
    blueprints: [],
    blueprintSuggestions: [],
    chapters: [
      {
        id: 'ch5',
        chapterNumber: 5,
        title: '未来真相',
        status: 'finalized' as const,
        content: 'FUTURE_SPOILER_SECRET',
        summary: '',
        updatedAt: '',
        reviews: [],
        annotations: [],
        versions: [],
      },
    ],
    trash: [],
    knowledge: [
      {
        id: 'k1',
        title: '港口志.md',
        materialRole: 'author-material' as const,
        content: '雾钟建于1920年',
        chunks: ['雾钟建于1920年'],
        updatedAt: '',
      },
      {
        id: 'k2',
        title: '参考书.md',
        materialRole: 'reference' as const,
        content: 'REF_FORBIDDEN_雾钟',
        chunks: ['REF_FORBIDDEN_雾钟'],
        updatedAt: '',
      },
    ],
    referenceArchives: [],
  };

  const res = await executeAgentReadTools(parsed.calls, sampleBook, 2);
  assert.equal(res.traces.length, 4);
  // Future finalized chapter must be blocked
  assert.ok(!res.observationText.includes('FUTURE_SPOILER_SECRET'));
  assert.ok(res.observationText.includes('防剧透'));
  // Author material included, reference shelf hard excluded
  assert.ok(res.observationText.includes('雾钟建于1920年'));
  assert.ok(!res.observationText.includes('REF_FORBIDDEN'));
  // Epistemic guard: revealChapter reached does NOT grant character knowledge
  assert.ok(res.observationText.includes('未知秘密（严禁泄露给该角色）：真凶身份'));
  // Later thread without prior evidence must strip title & authorIntent
  assert.ok(!res.observationText.includes('远期幕后黑手'));
  assert.ok(!res.observationText.includes('绝密导演意图'));
  assert.ok(res.observationText.includes('失踪账簿'));

  // Context pins & token budget
  const pinsText = buildContextPinsSection(
    sampleBook,
    [{ id: 'p1', kind: 'knowledge', refId: 'k1', label: '港口志.md' }],
    2,
  );
  assert.ok(pinsText.includes('雾钟建于1920年'));
  const budget = estimateAssistantBudget({
    book: sampleBook,
    includeContext: true,
    historyCount: 2,
    historyChars: 400,
    pinsText,
    inputText: '帮我分析',
    modelWindow: 64000,
  });
  assert.equal(budget.level, 'ok');
  assert.ok(budget.estimatedTokens > 0);

  // Action pre-execution FieldDiff previews
  const diffs = computeActionDiffPreviews(
    [
      {
        id: 'a1',
        type: 'update_setup',
        label: '更新设定',
        params: { logline: '新梗概' },
        status: 'pending',
      },
      {
        id: 'a2',
        type: 'update_character',
        label: '更新角色',
        params: { name: '林砚', summary: '资深修表匠' },
        status: 'pending',
      },
    ],
    [sampleBook],
    'b1',
  );
  assert.equal(diffs.a1?.[0]?.oldText, '旧梗概');
  assert.equal(diffs.a1?.[0]?.newText, '新梗概');
  assert.equal(diffs.a2?.[0]?.oldText, '修表匠');
  assert.equal(diffs.a2?.[0]?.newText, '资深修表匠');
});

test('bookInsights groups volumes, detects health conflicts, and exports Story Bible markdown', () => {
  const volumes = [
    { id: 'v1', title: '第一卷 · 雾起', startChapter: 1, endChapter: 2 },
    { id: 'v2', title: '第二卷 · 潮落', startChapter: 3, endChapter: 5 },
  ];
  const grouped = groupItemsByVolume(
    [{ chapterNumber: 1 }, { chapterNumber: 3 }, { chapterNumber: 7 }],
    volumes,
  );
  assert.ok(grouped);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].items.length, 1);
  assert.equal(grouped[1].items.length, 1);
  assert.equal(grouped[2].volume, null);
  assert.equal(grouped[2].items[0].chapterNumber, 7);
  assert.equal(groupItemsByVolume([{ chapterNumber: 1 }], []), null);

  const book = {
    id: 'b-p2',
    title: '雾城钟声',
    subtitle: '潮汐悬疑',
    coverTone: 'slate' as const,
    createdAt: '',
    updatedAt: '',
    volumes,
    setup: {
      genre: '悬疑',
      audience: '成年读者',
      writingLanguage: 'zh' as const,
      targetChapters: 10,
      wordsPerChapter: 3000,
      logline: '港口老城的潮汐秘密',
      styleNotes: '冷峻克制',
      mustAppearRules: '',
    },
    storySecrets: [
      {
        id: 's1',
        title: '铜钟暗格',
        fact: '暗格里藏着假账簿',
        visibility: 'restricted' as const,
        revealChapter: 2,
        knownBy: {},
      },
    ],
    architecture: {
      premise: '父辈旧案',
      premiseConfirmed: true,
      worldview: '1930年代雾港',
      worldviewConfirmed: true,
      outline: '三幕推进',
      outlineConfirmed: true,
      suggestions: [],
    },
    characters: [
      {
        id: 'c-dead',
        name: '林老',
        role: '核心配角' as const,
        aliases: [],
        summary: '老钟表匠',
        traits: '',
        background: '',
        alive: false,
        deathChapter: 1,
        timeline: [],
        relations: [],
      },
    ],
    characterProposals: [],
    threads: [
      {
        id: 'th-over',
        title: '失踪怀表',
        kind: 'foreshadow' as const,
        description: '表盖编号不明',
        scheduleKind: 'now' as const,
        seededChapter: 1,
        dueChapter: 2,
        status: 'active' as const,
      },
      {
        id: 'th-far',
        title: '越界线索',
        kind: 'subplot' as const,
        description: '超出目标章数',
        scheduleKind: 'now' as const,
        seededChapter: 1,
        dueChapter: 15,
        status: 'seeded' as const,
      },
    ],
    blueprints: [
      {
        chapterNumber: 3,
        title: '空蓝图章',
        goal: '',
        conflict: '',
        turningPoint: '',
        hook: '',
        characterIds: ['c-dead'],
        notes: '',
        warnings: [],
      },
    ],
    blueprintSuggestions: [],
    chapters: [
      {
        id: 'ch3',
        chapterNumber: 3,
        title: '空蓝图章',
        status: 'draft' as const,
        content: '　　已有正文内容。',
        summary: '',
        updatedAt: '',
        reviews: [],
        annotations: [],
        versions: [],
      },
    ],
    trash: [],
    knowledge: [],
    referenceArchives: [],
  };

  const findings = runBookHealthAudit(book);
  const kinds = new Set(findings.map((f) => f.kind));
  assert.ok(kinds.has('dead-in-blueprint'));
  assert.ok(kinds.has('overdue-thread'));
  assert.ok(kinds.has('thread-beyond-target'));
  assert.ok(kinds.has('unrevealed-secret'));
  assert.ok(kinds.has('empty-blueprint'));

  const batchPrompt = buildBatchHealthTodoPrompt(book, findings);
  assert.ok(batchPrompt.includes('批量办理'));
  assert.ok(batchPrompt.includes('read_chapter'));
  assert.ok(batchPrompt.includes('upsert_blueprint'));
  assert.ok(batchPrompt.includes('update_thread'));

  const bible = buildStoryBibleMarkdown(book);
  assert.ok(bible.includes('# 《雾城钟声》作品设定圣经'));
  assert.ok(bible.includes('第一卷 · 雾起'));
  assert.ok(bible.includes('林老'));
  assert.ok(bible.includes('铜钟暗格'));
  assert.ok(bible.includes('失踪怀表'));
});

test('antiAiRules resolves defaults, formats zh/en prompt constraints, and scans AI-cliche signals', () => {
  const defaultIds = resolveEffectiveAntiAiRuleIds(undefined);
  assert.equal(defaultIds.length, BUILTIN_ANTI_AI_RULES.filter((r) => r.defaultEnabled).length);
  assert.ok(defaultIds.includes('no-cliche-phrases'));

  // Explicit empty array means author intentionally disabled all rules
  assert.deepEqual(resolveEffectiveAntiAiRuleIds([]), []);

  const zhPrompt = formatAntiAiRulesForPrompt(defaultIds, 'zh');
  assert.ok(zhPrompt.includes('去 AI 味表达约束'));
  assert.ok(zhPrompt.includes('高频 AI 模板表达'));

  const enPrompt = formatAntiAiRulesForPrompt(['no-cliche-phrases', 'no-empty-emotion'], 'en');
  assert.ok(enPrompt.includes('Expression & Anti-AI Voice Constraints'));

  const sampleProse =
    '　　他眼中闪过一丝冷意，嘴角勾起一抹弧度。空气仿佛凝固，他心中涌起一阵难以言喻的情绪，命运的齿轮悄然转动。';
  const signals = scanAntiAiSignals(sampleProse);
  assert.ok(signals.length >= 4);
  assert.ok(signals.some((h) => h.phrase === '眼中闪过一丝'));
  assert.ok(signals.some((h) => h.phrase === '空泛情绪直说'));

  const cleanSignals = scanAntiAiSignals('　　他放下茶杯，指节在木桌上敲了两下，没再说话。');
  assert.equal(cleanSignals.length, 0);
});

test('S8 Fact Ledger & Key Items integrate into health audit and Story Bible export', () => {
  const book = {
    id: 'b-s8',
    title: '青铜密卷',
    subtitle: '',
    coverTone: 'forest' as const,
    createdAt: '',
    updatedAt: '',
    volumes: [],
    setup: {
      genre: '悬疑',
      audience: '',
      writingLanguage: 'zh' as const,
      targetChapters: 12,
      wordsPerChapter: 3000,
      logline: '',
      styleNotes: '',
      mustAppearRules: '',
    },
    storySecrets: [],
    architecture: {
      premise: '',
      premiseConfirmed: false,
      worldview: '',
      worldviewConfirmed: false,
      outline: '',
      outlineConfirmed: false,
      suggestions: [],
    },
    characters: [],
    characterProposals: [],
    threads: [],
    factLedger: [
      {
        id: 'f1',
        chapterNumber: 1,
        category: 'event' as const,
        text: '主角在旧书铺买下青铜印章',
        source: 'author' as const,
        confirmed: true,
        updatedAt: '',
      },
      {
        id: 'f2',
        chapterNumber: 2,
        category: 'state_changed' as const,
        text: '第2章定稿派生：左手虎口划伤',
        source: 'derived' as const,
        confirmed: false,
        updatedAt: '',
      },
    ],
    keyItems: [
      {
        id: 'item1',
        name: '青铜渡船票',
        category: 'item' as const,
        holderName: '沈砚',
        status: 'consumed' as const,
        introducedChapter: 1,
        lastChangedChapter: 2,
        summary: '一次性渡河凭证，第2章过河时已焚毁',
      },
    ],
    blueprints: [
      {
        chapterNumber: 4,
        title: '夜渡黑河',
        goal: '出示青铜渡船票登船',
        conflict: '船夫起疑',
        turningPoint: '亮出印记',
        hook: '对岸灯灭',
        characterIds: [],
        notes: '',
        warnings: [],
      },
    ],
    blueprintSuggestions: [],
    chapters: [],
    trash: [],
    knowledge: [],
    referenceArchives: [],
  };

  const findings = runBookHealthAudit(book);
  const kinds = new Set(findings.map((f) => f.kind));
  assert.ok(kinds.has('consumed-item-in-blueprint'));
  assert.ok(kinds.has('unconfirmed-facts'));

  const bible = buildStoryBibleMarkdown(book);
  assert.ok(bible.includes('已确认不可逆事实账本'));
  assert.ok(bible.includes('主角在旧书铺买下青铜印章'));
  assert.ok(bible.includes('关键器物与资源流向'));
  assert.ok(bible.includes('青铜渡船票'));
});

test('LLM Wiki engine compiles safely, protects author entries, enforces asOfChapter spoiler guard, and expands [[links]]', async () => {
  const existingState = {
    entries: [
      {
        id: 'w-author',
        title: '潮汐公会',
        category: 'faction' as const,
        aliases: ['旧公会'],
        summary: '作者手写原版定义',
        content: '掌控雾港灯塔的古老行会，守则见 [[雾钟戒律]]。',
        relatedTitles: ['雾钟戒律'],
        sourceDocIds: ['d1'],
        source: 'author' as const,
        confirmed: true,
        updatedAt: '',
      },
      {
        id: 'w-rule',
        title: '雾钟戒律',
        category: 'rule' as const,
        summary: '大潮前夜禁入钟楼',
        content: '凡违背戒律者剥夺引航权。',
        relatedTitles: [],
        sourceDocIds: ['d1'],
        source: 'author' as const,
        confirmed: true,
        updatedAt: '',
      },
      {
        id: 'w-future',
        title: '海底旧城真相',
        category: 'history' as const,
        summary: '第12章才揭晓的秘密',
        content: 'FUTURE_WIKI_SPOILER',
        relatedTitles: [],
        sourceDocIds: ['d1'],
        asOfChapter: 12,
        source: 'author' as const,
        confirmed: true,
        updatedAt: '',
      },
    ],
    conflicts: [],
  };

  // Extract [[links]]
  assert.deepEqual(extractWikiLinks('详见 [[雾钟戒律]] 与 [[潮汐公会]]，以及 [[雾钟戒律]]'), [
    '雾钟戒律',
    '潮汐公会',
  ]);

  // Index and selection respect asOfChapter spoiler guard & 1-hop link expansion
  const indexMd = buildWikiIndexMarkdown(existingState.entries, 4, { onlyConfirmed: true });
  assert.ok(indexMd.includes('潮汐公会'));
  assert.ok(!indexMd.includes('海底旧城真相'));

  const picked = selectRelevantWikiEntries(existingState.entries, '旧公会', 4, 3, true);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].title, '潮汐公会');
  assert.equal(picked[1].title, '雾钟戒律'); // 1-hop expanded via [[雾钟戒律]]

  // Parse & merge protects author-written entry without silent overwrite
  const llmJson = JSON.stringify({
    entries: [
      {
        title: '潮汐公会',
        category: 'faction',
        summary: 'AI 提炼版摘要',
        content: 'AI 提炼的新内容',
        relatedTitles: ['雾钟戒律'],
        sourceDocIds: ['d2'],
      },
      {
        title: '黑潮码头',
        category: 'location',
        summary: '废弃的旧货轮停泊区',
        content: '由 [[潮汐公会]] 暗中封锁。',
        relatedTitles: [],
        sourceDocIds: ['d2'],
      },
    ],
    conflicts: [
      {
        topic: '雾钟建成年份',
        description: '港口志写 1920 年，手记写 1905 年',
        sourceDocTitles: ['港口志.md', '手记.md'],
      },
    ],
  });

  const merged = parseAndMergeWikiCompile(
    llmJson,
    existingState,
    [{ id: 'd2', title: '手记.md', materialRole: 'author-material', content: '...', chunks: [], updatedAt: '' }],
    'incremental',
  );
  assert.equal(merged.parseOk, true);
  assert.equal(merged.conflictCount, 1);
  // Original author entry untouched
  const origAuthor = merged.nextState.entries.find((e) => e.id === 'w-author');
  assert.equal(origAuthor?.summary, '作者手写原版定义');
  // AI colliding entry saved as separate unconfirmed suggestion
  const aiSug = merged.nextState.entries.find((e) => e.title === '潮汐公会（AI 整理建议）');
  assert.ok(aiSug);
  assert.equal(aiSug?.confirmed, false);
  // New entry extracted [[潮汐公会]] into relatedTitles
  const newDock = merged.nextState.entries.find((e) => e.title === '黑潮码头');
  assert.ok(newDock?.relatedTitles.includes('潮汐公会'));

  // Agent read_wiki_entry tool works and enforces spoiler boundary
  const readRes = await executeAgentReadTools(
    [{ tool: 'read_wiki_entry', params: { title: '潮汐公会' } }],
    {
      id: 'b-wiki',
      title: '雾城钟声',
      subtitle: '',
      coverTone: 'slate',
      createdAt: '',
      updatedAt: '',
      setup: {
        genre: '悬疑',
        audience: '',
        writingLanguage: 'zh',
        targetChapters: 10,
        wordsPerChapter: 3000,
        logline: '',
        styleNotes: '',
        mustAppearRules: '',
      },
      storySecrets: [],
      architecture: {
        premise: '',
        premiseConfirmed: false,
        worldview: '',
        worldviewConfirmed: false,
        outline: '',
        outlineConfirmed: false,
        suggestions: [],
      },
      characters: [],
      characterProposals: [],
      threads: [],
      blueprints: [],
      blueprintSuggestions: [],
      chapters: [],
      trash: [],
      knowledge: [],
      referenceArchives: [],
      wiki: merged.nextState,
    },
    4,
  );
  assert.equal(readRes.traces.length, 1);
  assert.equal(readRes.traces[0].tool, 'read_wiki_entry');
  assert.ok(readRes.observationText.includes('掌控雾港灯塔的古老行会'));
  assert.ok(!readRes.observationText.includes('FUTURE_WIKI_SPOILER'));
});

test('XML tool_call wrappers are parsed cleanly across inkwell-read, inkwell-action, and inkwell-choices', () => {
  const xmlRead =
    '我先读取第 1、2 章正文，再补蓝图。 <tool_call>\n<inkwell-read>{"calls": [{"tool": "read_chapter", "chapterNumber": 1, "maxChars": 2400}, {"tool": "read_chapter", "chapterNumber": 2, "maxChars": 2400}]}</inkwell-read>';
  const parsedRead = splitAssistantReadBlock(xmlRead, false);
  assert.equal(parsedRead.calls.length, 2);
  assert.equal(parsedRead.calls[0].tool, 'read_chapter');
  assert.equal(parsedRead.calls[1].params.chapterNumber, 2);
  assert.equal(parsedRead.displayText, '我先读取第 1、2 章正文，再补蓝图。');

  const xmlAction =
    '已为你补齐蓝图。<tool_call><inkwell-action>{"actions":[{"type":"upsert_blueprint","chapterNumber":1,"title":"开篇","goal":"确立古剑修身份"}]}</inkwell-action></tool_call>';
  const parsedAct = splitAssistantActionBlock(xmlAction);
  assert.equal(parsedAct.actions.length, 1);
  assert.equal(parsedAct.actions[0].type, 'upsert_blueprint');
  assert.equal(parsedAct.displayText, '已为你补齐蓝图。');

  const xmlChoices =
    '请选择方向：<inkwell-choices>{"question":"接下来怎么写？","options":[{"label":"继续推进"}]}</inkwell-choices>';
  const parsedChoice = splitAssistantChoiceBlock(xmlChoices, false);
  assert.ok(parsedChoice.choicePrompt);
  assert.equal(parsedChoice.displayText, '请选择方向：');
});
